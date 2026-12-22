import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {
  discoverLocalClis,
  resolveWindowsCodexInstallation,
} from '../../src/main/providers/local-cli-discovery.ts';
import {
  classifyCliExit,
  gracefulInterruptOrReap,
  NdjsonLineFramer,
} from '../../src/main/providers/jsonl-rpc-transport.ts';
import {answerNativeProviderPrompt} from '../../src/main/providers/native-provider-prompts.ts';
import type {NativeProviderPrompt} from '../../src/shared/native-provider-prompt.ts';
import {PersistentCliUnsupportedError} from '../../src/main/codex/codex-app-server-session.ts';
import {PersistentCliPool} from '../../src/main/session/persistent-cli/persistent-cli-pool.ts';
import {
  buildPersistentIdentity,
  type PersistentCliHandle,
  type PersistentCliLaunchSpec,
} from '../../src/main/session/persistent-cli/persistent-cli-types.ts';
import {
  extractPiSkippedEvent,
  PiExtensionDialogBridge,
} from '../../src/main/session/persistent-cli/pi-extension-dialogs.ts';

describe('Persistent CLI runtime invariants & fallbacks', () => {
  it('reopens a Codex handle when the requested model changes on the same conversation', () => {
    const spec: PersistentCliLaunchSpec = {
      key: 'project::main',
      cwd: '/project',
      cliId: 'codex',
      resumeSessionId: 'same-history',
      model: 'model-a',
    };
    const identity = buildPersistentIdentity(spec);
    assert.notEqual(
      identity,
      buildPersistentIdentity({...spec, model: 'model-b'}),
    );
    assert.notEqual(
      identity,
      buildPersistentIdentity({...spec, model: undefined}),
    );
    assert.equal(
      identity,
      buildPersistentIdentity({
        ...spec,
        model: ' model-a ',
        thinkingLevel: 'high',
      }),
    );
  });

  it(
    'uses a pinned Windows Codex runtime, then the registered desktop, then complete npm shims',
    {skip: process.platform !== 'win32'},
    () => {
      const root = mkdtempSync(join(tmpdir(), 'hl-cli-path-'));
      const desktop = join(root, 'desktop', 'codex.exe');
      const shim = join(root, 'npm', 'codex.cmd');
      const entry = join(
        root,
        'npm',
        'node_modules',
        '@openai',
        'codex',
        'bin',
        'codex.js',
      );
      const previous = {
        APPDATA: process.env.APPDATA,
        CODEX_APP_RUNTIME_CLI_PATH: process.env.CODEX_APP_RUNTIME_CLI_PATH,
      };
      const discover = () =>
        discoverLocalClis(true).clis.find(c => c.id === 'codex')!;
      try {
        process.env.APPDATA = root;
        process.env.CODEX_APP_RUNTIME_CLI_PATH = desktop;
        mkdirSync(dirname(desktop), {recursive: true});
        mkdirSync(dirname(entry), {recursive: true});
        writeFileSync(desktop, '');
        writeFileSync(shim, '@echo off');
        assert.equal(discover().resolvedPath, desktop);
        writeFileSync(entry, '');
        const pinned = discover();
        assert.equal(pinned.resolvedPath, desktop);
        assert.equal(pinned.directNodeEntry, null);
        process.env.CODEX_APP_RUNTIME_CLI_PATH = join(root, 'missing.exe');
        assert.equal(
          resolveWindowsCodexInstallation([desktop])?.resolvedPath,
          desktop,
        );
        delete process.env.CODEX_APP_RUNTIME_CLI_PATH;
        assert.equal(
          resolveWindowsCodexInstallation([desktop])?.resolvedPath,
          desktop,
        );
        const selected = resolveWindowsCodexInstallation([])!;
        assert.equal(selected.resolvedPath, shim);
        assert.equal(selected.directNodeEntry, entry);
      } finally {
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        discoverLocalClis(true);
        rmSync(root, {recursive: true, force: true});
      }
    },
  );

  it('limits larger replies to the pending resume ID and resets the cap for the next line', () => {
    const received: unknown[] = [];
    const dropped: number[] = [];
    const framer = new NdjsonLineFramer({
      maxLineBytes: 256,
      allowLargeResponse: id => id === 7,
      onRecord: record => received.push(record.id),
      onOversizedLine: line => dropped.push(line.maxLineBytes),
    });
    const reply = (id: number, size: number) =>
      JSON.stringify({id, result: {text: 'x'.repeat(size)}}) + '\n';
    const large = reply(7, 330);
    framer.push(large.slice(0, 180));
    framer.push(large.slice(180) + reply(8, 330) + reply(7, 600) + reply(9, 1));
    assert.deepEqual(received, [7, 9]);
    assert.deepEqual(dropped, [256, 512]);
  });

  it('NdjsonLineFramer tolerates non-JSON startup warnings and recovers lifecycle headers from oversized lines', () => {
    const records: Record<string, unknown>[] = [];
    const nonJson: string[] = [];
    const oversized: {prefix: string; observedBytes: number}[] = [];

    const framer = new NdjsonLineFramer({
      maxLineBytes: 256,
      prefixBytes: 180,
      onRecord: rec => records.push(rec),
      onNonJsonLine: line => nonJson.push(line),
      onOversizedLine: info =>
        oversized.push({
          prefix: info.prefix,
          observedBytes: info.observedBytes,
        }),
    });

    const hugePayload = 'x'.repeat(1024);
    const oversizedToolEnd = `{"type":"tool_execution_end","toolCallId":"call-42","toolName":"bash","result":"${hugePayload}"}\n`;

    framer.push(
      'Warning: Extension package "pi-antigravity": peerDependencies notice\n',
    );
    framer.push('{"type":"session","id":"sess-1"}\n');
    framer.push(oversizedToolEnd.slice(0, 90));
    framer.push(oversizedToolEnd.slice(90));
    framer.push('{"type":"agent_end"}\n');
    framer.flush();

    assert.equal(nonJson.length, 1);
    assert.match(nonJson[0]!, /Warning: Extension package/);
    assert.equal(records.length, 2);
    assert.equal(records[0]?.type, 'session');
    assert.equal(records[1]?.type, 'agent_end');
    assert.equal(oversized.length, 1);
    assert.ok(oversized[0]!.observedBytes > 1000);

    const recovered = extractPiSkippedEvent(oversized[0]!.prefix);
    assert.deepEqual(
      {
        type: recovered?.type,
        toolCallId: recovered?.toolCallId,
        toolName: recovered?.toolName,
      },
      {
        type: 'tool_execution_end',
        toolCallId: 'call-42',
        toolName: 'bash',
      },
    );
  });

  it('classifyCliExit distinguishes missing CLI, unsupported protocol, refused mcp-config, and auth errors', () => {
    const missing = classifyCliExit({
      cliId: 'codex',
      spawnError: Object.assign(new Error('spawn ENOENT'), {code: 'ENOENT'}),
    });
    assert.equal(missing.category, 'cli_missing');
    assert.equal(missing.recoverable, false);

    const unsupported = classifyCliExit({
      cliId: 'codex',
      exitCode: 2,
      stderr: "error: unrecognized subcommand 'app-server'",
    });
    assert.equal(unsupported.category, 'protocol_unsupported');
    assert.equal(unsupported.recoverable, true);

    const mcpRefused = classifyCliExit({
      cliId: 'claude',
      exitCode: 1,
      stderr: 'Error: --mcp-config is not permitted by managed policy',
    });
    assert.equal(mcpRefused.category, 'mcp_config_refused');
    assert.equal(mcpRefused.recoverable, true);

    const auth = classifyCliExit({
      cliId: 'claude',
      exitCode: 1,
      stderr: 'Error: Not logged in. Please run login first.',
    });
    assert.equal(auth.category, 'auth_required');
    assert.equal(auth.recoverable, false);
  });

  it('PiExtensionDialogBridge bridges interactive confirm/select prompts and auto-cancels headless/detached dialogs', async () => {
    const sent: Record<string, unknown>[] = [];
    const published: NativeProviderPrompt[] = [];
    const bridge = new PiExtensionDialogBridge(frame => {
      sent.push(frame);
      return true;
    });

    // Headless (no UI listener attached): must auto-cancel immediately without hanging.
    bridge.handleRequest({
      type: 'extension_ui_request',
      id: 'dlg-headless',
      method: 'confirm',
      title: 'Proceed?',
    });
    assert.deepEqual(sent.at(-1), {
      type: 'extension_ui_response',
      id: 'dlg-headless',
      cancelled: true,
    });

    // Non-blocking notification methods must not emit responses.
    const countBeforeNotify = sent.length;
    bridge.handleRequest({
      type: 'extension_ui_request',
      id: 'dlg-notify',
      method: 'notify',
      message: 'Extension loaded',
    });
    assert.equal(sent.length, countBeforeNotify);

    // Interactive confirm answered via NativeProviderPrompt.
    let waiting = false;
    bridge.attachTurn({
      publish: prompt => published.push(prompt),
      onWaiting: next => {
        waiting = next;
      },
    });
    bridge.handleRequest({
      type: 'extension_ui_request',
      id: 'dlg-confirm',
      method: 'confirm',
      title: 'Run migration?',
      message: 'Will update local schema.',
    });
    assert.equal(waiting, true);
    assert.equal(published.length, 1);
    assert.equal(published[0]!.provider, 'pi');
    assert.equal(published[0]!.status, 'pending');

    await answerNativeProviderPrompt(published[0]!.id, {action: 'allow'});
    assert.equal(waiting, false);
    assert.deepEqual(sent.at(-1), {
      type: 'extension_ui_response',
      id: 'dlg-confirm',
      confirmed: true,
    });

    // Detached turn cancels any still-pending select dialog cleanly.
    bridge.handleRequest({
      type: 'extension_ui_request',
      id: 'dlg-select',
      method: 'select',
      title: 'Pick target',
      options: ['staging', 'prod'],
    });
    bridge.detachTurn();
    assert.deepEqual(sent.at(-1), {
      type: 'extension_ui_response',
      id: 'dlg-select',
      cancelled: true,
    });
  });

  it('PersistentCliPool reuses live handles, routes live steer & graceful interrupt, rebuilds on identity change, and caches unsupported protocol', async () => {
    let createdCount = 0;
    let closedCount = 0;
    let bridgeCloseCount = 0;
    const steeredTexts: string[] = [];
    let interruptCalls = 0;

    class FakeHandle implements PersistentCliHandle {
      readonly cliId;
      readonly key;
      readonly identity;
      readonly capabilities = {rewind: true, fork: true, steer: true};
      isAlive = true;
      isRunning = false;
      lastUsedAt = Date.now();

      constructor(spec: PersistentCliLaunchSpec) {
        createdCount += 1;
        this.cliId = spec.cliId;
        this.key = spec.key;
        this.identity = buildPersistentIdentity(spec);
      }

      async runTurn() {
        this.lastUsedAt = Date.now();
        return {
          ok: true,
          cliId: this.cliId,
          model: 'test-model',
          text: 'done',
          stderr: '',
          durationMs: 5,
          exitCode: 0,
          timedOut: false,
        };
      }

      async steer(text: string) {
        if (!this.isRunning) return false;
        steeredTexts.push(text);
        return true;
      }

      async interrupt() {
        interruptCalls += 1;
        this.isRunning = false;
        return 'graceful' as const;
      }

      async close() {
        if (!this.isAlive) return;
        this.isAlive = false;
        closedCount += 1;
      }
    }

    const pool = new PersistentCliPool({
      idleTtlMs: 60_000,
      createHandle: spec => {
        if (spec.cliId === 'codex') {
          throw new PersistentCliUnsupportedError(
            'codex',
            'old codex without app-server',
          );
        }
        return new FakeHandle(spec);
      },
      startBridge: async opts => {
        let handler = opts.onToolCall;
        return {
          url: 'http://127.0.0.1:1',
          token: 'tok',
          config: {daemonUrl: 'http://127.0.0.1:1', sessionId: opts.sessionId},
          env: {},
          setToolCallHandler: next => {
            handler = next;
            void handler;
          },
          close: async () => {
            bridgeCloseCount += 1;
          },
        };
      },
    });

    try {
      const baseSpec = {
        key: 'sess-a::chan-1',
        cliId: 'pi' as const,
        cwd: '/repo',
        sessionFile: '/tmp/pi.jsonl',
      };

      const first = await pool.acquire({
        spec: baseSpec,
        dataDir: '/tmp',
        sessionId: 'sess-a',
        hostTools: [{name: 'plan_update', description: 'p', inputSchema: {}}],
        onToolCall: async () => ({ok: true}),
      });
      assert.equal(first.reused, false);
      assert.equal(createdCount, 1);

      // Second acquire with same identity reuses handle and bridge.
      const second = await pool.acquire({
        spec: baseSpec,
        dataDir: '/tmp',
        sessionId: 'sess-a',
        hostTools: [{name: 'plan_update', description: 'p', inputSchema: {}}],
        onToolCall: async () => ({ok: true}),
      });
      assert.equal(second.reused, true);
      assert.equal(second.handle, first.handle);
      assert.equal(createdCount, 1);

      // Live steer works while running and fails cleanly when idle.
      assert.equal(await pool.steer('sess-a::chan-1', 'idle msg'), false);
      (first.handle as FakeHandle).isRunning = true;
      assert.equal(
        await pool.steer('sess-a::chan-1', 'switch to file B'),
        true,
      );
      assert.deepEqual(steeredTexts, ['switch to file B']);

      await assert.rejects(
        pool.acquire({
          spec: baseSpec,
          dataDir: '/tmp',
          sessionId: 'sess-a',
          hostTools: [],
          onToolCall: async () => ({}),
        }),
        /active writer/,
      );
      assert.equal(pool.getActive(baseSpec.key), first.handle);
      // Graceful interrupt by session prefix stops the active channel.
      assert.equal(await pool.interruptBySessionPrefix('sess-a'), true);
      assert.equal(interruptCalls, 1);

      // Changing cwd/readOnly rebuilds handle & closes old one + old bridge.
      const rebuilt = await pool.acquire({
        spec: {...baseSpec, readOnly: true},
        dataDir: '/tmp',
        sessionId: 'sess-a',
        hostTools: [{name: 'plan_update', description: 'p', inputSchema: {}}],
        onToolCall: async () => ({ok: true}),
      });
      assert.equal(rebuilt.reused, false);
      assert.equal(createdCount, 2);
      assert.equal(closedCount, 1);
      assert.equal(bridgeCloseCount, 1);

      // Unsupported protocol error caches cliId and cleans up its bridge.
      await assert.rejects(
        () =>
          pool.acquire({
            spec: {key: 'sess-b::chan-1', cliId: 'codex', cwd: '/repo'},
            dataDir: '/tmp',
            sessionId: 'sess-b',
            hostTools: [
              {name: 'plan_update', description: 'p', inputSchema: {}},
            ],
            onToolCall: async () => ({ok: true}),
          }),
        PersistentCliUnsupportedError,
      );
      assert.equal(pool.isProtocolUnsupported('codex'), true);
      assert.equal(bridgeCloseCount, 2);
    } finally {
      await pool.closeAll();
    }
    assert.equal(closedCount, 2);
    assert.equal(bridgeCloseCount, 3);
  });

  it('closes a connecting host bridge without starting a late CLI', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pool-close-'));
    const pool = new PersistentCliPool({
      createHandle: () => {
        throw Error('CLI started after shutdown');
      },
    });
    try {
      const pending = pool.acquire({
        spec: {key: 'session::project', cliId: 'codex', cwd: dir},
        dataDir: dir,
        sessionId: 'session',
        hostTools: [
          {name: 'plan_update', description: 'Plan', inputSchema: {}},
        ],
        onToolCall: async () => ({ok: true}),
      });
      await Promise.all([assert.rejects(pending, /disposed/), pool.closeAll()]);
      assert.equal(pool.getActive('session::project'), null);
    } finally {
      await pool.closeAll();
      rmSync(dir, {recursive: true, force: true});
    }
  });

  it('gracefulInterruptOrReap settles cleanly without killing when protocol abort succeeds', async () => {
    let killed = false;
    let resolveSettled!: () => void;
    const waitSettled = new Promise<void>(r => {
      resolveSettled = r;
    });

    const outcome = await gracefulInterruptOrReap({
      child: {
        pid: 999999,
        exitCode: null,
        signalCode: null,
        kill: () => {
          killed = true;
          return true;
        },
      },
      graceMs: 500,
      waitSettled,
      sendInterrupt: () => {
        setTimeout(resolveSettled, 20);
        return true;
      },
    });

    assert.equal(outcome, 'graceful');
    assert.equal(killed, false);
  });
});
