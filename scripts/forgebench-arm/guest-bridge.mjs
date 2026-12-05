import process from 'node:process';
import {URL} from 'node:url';
import {createHash, randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const runFile = promisify(execFile);
export const MODEL = 'opencode-go/deepseek-v4.1-flash';
export const sha = data => createHash('sha256').update(data).digest('hex');
const hex40 = /^[a-f\d]{40}$/;
const positive = (value, name) => {
  if (!Number.isSafeInteger(value) || value <= 0)
    throw Error('Invalid budget: ' + name);
  return value;
};
export function makeContract(guestHome, target, budgetFile, serviceUrl) {
  if (!['vaultstream', 'shortmark', 'graphlens'].includes(target))
    throw Error('Unknown public target');
  if (
    !budgetFile.endsWith('.json') ||
    !lstatSync(budgetFile).isFile() ||
    lstatSync(budgetFile).size > 8192 ||
    /(?:^|[\\/])(?:benchmark-vault|vault|\.ssh|\.aws|\.pi)(?:[\\/]|$)/i.test(
      budgetFile,
    )
  )
    throw Error('Expected an explicit benchmark budget JSON');
  const raw = JSON.parse(readFileSync(budgetFile, 'utf8')),
    budget = {};
  for (const key of [
    'wallSeconds',
    'reportedTokens',
    'outputTokens',
    'shellSeconds',
  ])
    budget[key] = positive(raw[key], key);
  budget.maxToolCalls =
    raw.maxToolCalls === undefined
      ? null
      : positive(raw.maxToolCalls, 'maxToolCalls');
  const publicDir = join(guestHome, '..', 'a0-preflight', 'public', target);
  const names = [
    '01_INITIAL_INTENT.md',
    '03_PUBLIC_SURFACE_CONTRACT.md',
    '04_DEPENDENCY_AND_ENV_MANIFEST.json',
    target === 'graphlens'
      ? '05_PUBLIC_SMOKE_CHECK.mjs'
      : '05_PUBLIC_SMOKE_CHECK.py',
  ];
  const publicBase = resolve(guestHome, '../a0-preflight/public');
  if (
    realpathSync(publicBase) !== publicBase ||
    realpathSync(publicDir) !== resolve(publicDir)
  )
    throw Error('Public input directory is redirected');
  const publicFiles = Object.fromEntries(
    names.map(name => {
      const file = join(publicDir, name);
      if (!lstatSync(file).isFile() || realpathSync(file) !== resolve(file))
        throw Error('Public input must be a regular file');
      return [name, sha(readFileSync(file))];
    }),
  );
  let gate = {
    kind: 'python',
    argv: ['python3', '/public/05_PUBLIC_SMOKE_CHECK.py'],
  };
  if (target === 'shortmark') {
    const endpoint = new URL(serviceUrl || 'http://127.0.0.1:8080');
    if (
      endpoint.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname) ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash
    )
      throw Error('The guest service URL must be loopback HTTP');
    gate.argv.push(endpoint.toString());
  }
  if (target === 'graphlens')
    gate = {kind: 'public-browser', argv: ['05_PUBLIC_SMOKE_CHECK.mjs']};
  return {
    protocol: 1,
    target,
    budget,
    submittedIntentSha256: sha(
      readFileSync(join(publicDir, '01_INITIAL_INTENT.md'), 'utf8').trim(),
    ),
    model: MODEL,
    thinking: 'low',
    temperature: null,
    temperatureMode: 'provider default; not numerically attested',
    publicFiles,
    gate,
  };
}
const json = (path, value) =>
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', {mode: 0o600});
function cleanEnvironment() {
  const env = {};
  for (const key of [
    'SystemRoot',
    'WINDIR',
    'PATH',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'LOCALAPPDATA',
    'SystemDrive',
    'PATHEXT',
  ])
    if (process.env[key]) env[key] = process.env[key];
  env.WSLENV = '';
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = process.platform === 'win32' ? 'NUL' : '/dev/null';
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_ALLOW_PROTOCOL = 'file';
  return env;
}
async function run(exe, args, cwd, timeout, extra = {}) {
  return (
    await runFile(exe, args, {
      cwd,
      env: {...cleanEnvironment(), ...extra},
      windowsHide: true,
      timeout,
      maxBuffer: 2 * 1024 * 1024,
      encoding: 'utf8',
    })
  ).stdout.trim();
}
async function git(cwd, args, timeout = 30000, extra = {}) {
  return run(
    'git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'submodule.recurse=false',
      ...args,
    ],
    cwd,
    timeout,
    extra,
  );
}
export function newGuestBridge({guestHome, slot, out, arm, contract}) {
  if (!['A1', 'A2'].includes(arm) || !/^[a-z][a-z0-9-]{0,47}$/.test(slot))
    throw Error('Invalid treatment or slot');
  guestHome = realpathSync(guestHome);
  const exchange = join(guestHome, 'product-exchange', slot),
    bare = join(exchange, 'candidate.git'),
    control = join(out, 'control');
  const profileDir = join(out, 'controller');
  mkdirSync(profileDir);
  const usagePath = join(out, 'model-usage.jsonl'),
    toolPath = join(out, 'guest-tools.jsonl');
  const profileFile = join(profileDir, 'guest-extension.mjs');
  const phase = join(out, 'budget-state.json');
  let end = Date.now() + 180000,
    started = null;
  let transport = null,
    used = 0,
    output = 0,
    repoId = null,
    threadId = null,
    head = null,
    reserved = false,
    blocked = null;
  const append = (file, data) =>
    appendFileSync(file, JSON.stringify(data) + '\n', {mode: 0o600});
  function remaining() {
    if (blocked) throw Error(blocked);
    const ms = end - Date.now();
    if (ms < 1) throw Error('Wall-clock budget exhausted');
    if (
      used >= contract.budget.reportedTokens ||
      output >= contract.budget.outputTokens
    )
      throw Error('Model token budget exhausted');
    return ms;
  }
  function observe(usage, source) {
    if (
      !usage ||
      !Number.isSafeInteger(usage.totalTokens) ||
      !Number.isSafeInteger(usage.output)
    ) {
      blocked = 'No provider token receipt';
      throw Error(blocked);
    }
    used += usage.totalTokens;
    output += usage.output;
    append(usagePath, {
      source,
      model: MODEL,
      usage,
      used,
      output,
      at: new Date().toISOString(),
    });
    if (
      used > contract.budget.reportedTokens ||
      output > contract.budget.outputTokens
    ) {
      blocked = 'Model token ceiling exceeded on completed response';
      throw Error(blocked);
    }
  }
  function bindCheck() {
    const binding = JSON.parse(
      readFileSync(join(guestHome, 'reservations', 'active.json'), 'utf8'),
    );
    if (
      binding.allowedSlot !== slot ||
      binding.productSession !== slot ||
      binding.arm !== arm ||
      binding.target !== contract.target ||
      binding.namespaceOwner !==
        readFileSync(join(guestHome, 'active-case'), 'utf8').trim()
    )
      throw Error('Guest lease mismatch');
  }
  const script = (name, args, timeout) =>
    run('python', [join(guestHome, name), ...args], guestHome, timeout);
  function transfer(raw) {
    const receipt = JSON.parse(raw);
    if (
      receipt.slot !== slot ||
      !hex40.test(receipt.hostCommit) ||
      !hex40.test(receipt.hostTree) ||
      receipt.guestCommit !== receipt.hostCommit ||
      receipt.guestTree !== receipt.hostTree ||
      !/^([\da-f]{64})$/.test(receipt.packSha256)
    )
      throw Error('Guest/host transfer receipt mismatch');
    append(join(out, 'transfers.jsonl'), receipt);
    return {
      commit: receipt.hostCommit,
      tree: receipt.hostTree,
      parent: receipt.parent ?? null,
      packSha256: receipt.packSha256,
      packBytes: receipt.packBytes,
    };
  }
  async function exportCandidate(label, localWorktree) {
    bindCheck();
    remaining();
    const parent = head.commit;
    const next = transfer(
      await script(
        'guest-handoff.py',
        [
          'export',
          '--slot',
          slot,
          '--expected-commit',
          parent,
          '--label',
          label,
        ],
        remaining(),
      ),
    );
    if (next.parent !== parent) throw Error('Guest export parent mismatch');
    // Only Git objects and refs enter the host control repo. No generated files are checked out or run.
    await git(
      localWorktree,
      [
        'fetch',
        '--no-tags',
        '--no-write-fetch-head',
        '--no-recurse-submodules',
        bare,
        '+refs/heads/product:refs/guest/' + slot,
      ],
      remaining(),
    );
    if (
      (await git(localWorktree, ['rev-parse', 'refs/guest/' + slot])) !==
        next.commit ||
      (await git(localWorktree, ['rev-parse', next.commit + '^{tree}'])) !==
        next.tree
    )
      throw Error('Host object identity mismatch');
    head = next;
    return next;
  }
  async function definitions() {
    bindCheck();
    const mod = await import(
      pathToFileURL(join(guestHome, 'product-guest-tools.mjs')).href
    );
    const defs = await mod.productGuestTools(slot);
    if ([...defs.map(d => d.name)].sort().join(',') !== 'bash,edit,read,write')
      throw Error('Unexpected tool surface');
    return defs;
  }
  async function trustedGuestBash(command) {
    const defs = await definitions(),
      bash = defs.find(d => d.name === 'bash');
    const ms = Math.min(remaining(), contract.budget.shellSeconds * 1000),
      nonce = 'GATE_' + randomUUID().replaceAll('-', '');
    const wrapped =
      '( ' + command + ' ); rc=$?; printf "\\n' + nonce + '=%s\\n" "$rc"';
    const result = await bash.execute(
      randomUUID(),
      {command: wrapped, timeout: Math.max(1, Math.floor(ms / 1000))},
      globalThis.AbortSignal.timeout(ms),
      undefined,
      {},
    );
    const text = (result.content ?? [])
      .filter(x => x.type === 'text')
      .map(x => x.text)
      .join('\n');
    const match = new RegExp('\\n' + nonce + '=(\\d+)\\s*$').exec(text);
    if (!match) throw Error('Missing guest process exit receipt');
    return {
      code: Number(match[1]),
      text: text.slice(0, match.index).slice(-2400),
    };
  }
  const quote = x => "'" + x.replaceAll("'", "'\"'\"'") + "'";
  return {
    arm,
    control,
    profileDir,
    startBudget() {
      if (started !== null) throw Error('Budget already started');
      started = Date.now();
      end = started + contract.budget.wallSeconds * 1000;
      json(phase, {
        slot,
        arm,
        target: contract.target,
        deadline: end,
        maxToolCalls: contract.budget.maxToolCalls,
        shellSeconds: contract.budget.shellSeconds,
      });
      return started;
    },
    accepts: id => repoId !== null && repoId === id,
    bindRepo: id => {
      if (repoId && id !== repoId) throw Error('Control repo already bound');
      repoId = id;
    },
    bindThread: id => {
      if (threadId && threadId !== id)
        throw Error(
          'GUEST_SLOTS_UNAVAILABLE: single namespace already leased to another thread',
        );
      threadId = id;
    },
    profile: {
      identity: slot,
      extensionFile: profileFile,
      controllerCwd: profileDir,
      remainingMs: remaining,
      observeModel(line) {
        const msg = JSON.parse(line).message;
        if (msg?.role !== 'assistant') return;
        if (msg.provider + '/' + msg.model !== MODEL) {
          blocked = 'Unexpected model identity';
          throw Error(blocked);
        }
        observe(transport.parsePiJsonlOutput(line).usage, 'worker');
      },
    },
    async invokeChief(input) {
      if (arm !== 'A2') throw Error('A1 forbids Chief model calls');
      const response = await transport.invokeLocalCli({
        ...input,
        cliId: 'pi',
        model: MODEL,
        enableTools: false,
        requirePinnedPi: true,
        thinkingLevel: 'low',
        timeoutMs: Math.min(input.timeoutMs ?? 180000, remaining()),
      });
      if (!response.ok || response.attestedModel !== MODEL)
        throw Error('No Chief model attestation');
      observe(response.usage, 'chief');
      return response;
    },
    async prepare() {
      transport =
        await import('../../src/main/providers/local-cli-discovery.ts');
      if (existsSync(exchange))
        throw Error(
          'A fresh experiment requires a previously unused exchange slot',
        );
      await script(
        'reserve-product.py',
        ['--session', slot, '--arm', arm, '--target', contract.target],
        remaining(),
      );
      reserved = true;
      bindCheck();
      mkdirSync(join(guestHome, 'product-exchange'), {recursive: true});
      mkdirSync(exchange);
      await git(exchange, [
        'init',
        '--bare',
        '--object-format=sha1',
        '--initial-branch=product',
        bare,
      ]);
      mkdirSync(control);
      await git(control, [
        'init',
        '--object-format=sha1',
        '--initial-branch=product',
      ]);
      // A clean, empty commit; the fixture never imports reference code.
      await git(
        control,
        [
          '-c',
          'user.name=Benchmark',
          '-c',
          'user.email=benchmark@localhost',
          '-c',
          'commit.gpgSign=false',
          'commit',
          '--allow-empty',
          '-m',
          'Empty clean-room candidate',
        ],
        30000,
        {
          GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
          GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
        },
      );
      const c = await git(control, ['rev-parse', 'HEAD']),
        t = await git(control, ['rev-parse', 'HEAD^{tree}']);
      if (t !== '4b825dc642cb6eb9a060e54bf8d69288fbee4904')
        throw Error('Initial tree must be empty');
      await git(control, ['push', bare, 'HEAD:refs/heads/product']);
      head = transfer(
        await script(
          'guest-handoff.py',
          [
            'import',
            '--slot',
            slot,
            '--expected-commit',
            c,
            '--expected-tree',
            t,
          ],
          remaining(),
        ),
      );
      const items = Object.keys(contract.publicFiles);
      const pathArgs = items.map(name => quote('/public/' + name)).join(' ');
      const locked = items
        .map(name => 'test ! -w ' + quote('/public/' + name))
        .join(' && ');
      const check = await trustedGuestBash(
        locked + ' && sha256sum -- ' + pathArgs,
      );
      if (check.code !== 0)
        throw Error('Guest public input verification failed');
      const verified = {};
      for (const line of check.text.trim().split(/\r?\n/)) {
        const match = /^([0-9a-f]{64})\s+\/?public\/([A-Za-z0-9_.-]+)$/.exec(
          line.trim(),
        );
        if (match) verified[match[2]] = match[1];
      }
      if (items.some(name => verified[name] !== contract.publicFiles[name]))
        throw Error('Guest public bundle differs from registered host input');
      json(join(out, 'public-parity.json'), {
        target: contract.target,
        files: verified,
        readOnly: true,
        slot,
      });
      json(phase, {
        slot,
        arm,
        target: contract.target,
        deadline: end,
        maxToolCalls: contract.budget.maxToolCalls,
        shellSeconds: contract.budget.shellSeconds,
      });
      const helper = pathToFileURL(
        join(guestHome, 'product-guest-tools.mjs'),
      ).href;
      const wrapper = pathToFileURL(
        join(import.meta.dirname, 'guest-extension.mjs'),
      ).href;
      writeFileSync(
        profileFile,
        'import {makeExtension} from ' +
          JSON.stringify(wrapper) +
          ';export default makeExtension(' +
          [helper, slot, phase, toolPath]
            .map(x => JSON.stringify(x))
            .join(',') +
          ');\n',
        {mode: 0o600},
      );
      return head;
    },
    current() {
      if (!head) throw Error('No imported candidate');
      return head;
    },
    exportCandidate,
    async probe() {
      const result = await trustedGuestBash(
        'git status --short --branch && git ls-files | head -160',
      );
      return {
        backend: 'isolated-guest',
        exitCode: result.code,
        files: result.text,
      };
    },
    async verify(id, worktree) {
      if (id !== threadId) throw Error('Guest thread mismatch');
      const input = head,
        start = Date.now(),
        command = contract.gate.argv.map(quote).join(' ');
      let result,
        timeout = false;
      try {
        if (contract.gate.kind === 'public-browser') {
          bindCheck();
          const dir = join(out, 'public-browser-' + start);
          try {
            await script(
              'graph-public-smoke.py',
              ['A', slot, dir],
              Math.min(remaining(), 120000),
            );
            result = {
              code: 0,
              text: readFileSync(join(dir, 'public-smoke.json'), 'utf8').slice(
                -2400,
              ),
            };
          } catch (error) {
            result = {
              code: Number.isInteger(error.code) ? error.code : null,
              text: String(error.stderr || error.message).slice(-2400),
            };
          }
        } else {
          result = await trustedGuestBash(command);
        }
      } catch (e) {
        timeout = /timeout|abort/i.test(String(e));
        result = {code: null, text: String(e).slice(-800)};
      }
      const after = await exportCandidate('Post-public-gate', worktree);
      const changed = after.tree !== input.tree;
      const receipt = {
        passed: result.code === 0 && !timeout && !changed,
        exitCode: result.code,
        commitSha: after.commit,
        treeSha: after.tree,
        command,
        stdout: result.text,
        stderr: '',
        timedOut: timeout,
        inputsChanged: changed,
        durationMs: Date.now() - start,
      };
      append(join(out, 'gates.jsonl'), receipt);
      return receipt;
    },
    async release() {
      if (!reserved) return;
      bindCheck();
      try {
        await script('release-product.py', ['--session', slot], 120000);
      } catch (error) {
        if (!head) throw error;
        bindCheck();
        head = transfer(
          await script(
            'guest-handoff.py',
            [
              'export',
              '--slot',
              slot,
              '--expected-commit',
              head.commit,
              '--label',
              'Preserve incomplete run before release',
            ],
            120000,
          ),
        );
        append(join(out, 'recovery.jsonl'), {
          reason: 'release required a clean checkpoint',
          candidate: head,
          verified: false,
        });
        await script('release-product.py', ['--session', slot], 120000);
      }
      reserved = false;
    },
    totals: () => ({
      reportedTokens: used,
      outputTokens: output,
      workStartedAt: started,
      deadline: end,
      blocked,
    }),
  };
}
