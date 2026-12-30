import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {
  CodexAppServerSession,
  invokeCodexAppServer,
} from '../../src/main/codex/codex-app-server-session.ts';
import {
  linkOrCopyCodexDirectory,
  migrateLegacyCodexRollout,
  prepareIsolatedCodexHome,
  resolveCodexMetadataPaths,
  resolveIsolatedCodexHome,
  sameFsPath,
  syncCodexAuthJson,
} from '../../src/main/codex/codex-home-isolation.ts';
import {probeAgentModelsSync} from '../../src/main/providers/agent-model-probe.ts';
import {nativeProviderImages} from '../../src/main/providers/native-provider-images.ts';
import {
  executeScopedBotEdit,
  resolveScopedWorkerResumeSession,
  validateScopedWorkerSessionPersistence,
} from '../../src/main/bots/scoped-bot-edit.ts';
import {GitWorktreeManager} from '../../src/main/git/git-worktree.ts';
import {renderTaskPlan} from '../../src/main/spec-workflow/task-plan.ts';
import {initChiefThreadSchema} from '../../src/main/persistence/chief-thread-schema.ts';
import {
  buildInteractivePtySpec,
  discoverLocalClis,
  resolveWindowsCodexInstallation,
} from '../../src/main/providers/local-cli-discovery.ts';
import type {ModelGatewayEngine} from '../../src/main/providers/model-gateway.ts';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';
import {nodeExecutable} from '../../src/main/verification/sandbox/node-host.ts';
import type {RepositoryEntry} from '../../src/shared/types.ts';

function withEnv(
  overrides: Readonly<Record<string, string | undefined>>,
  fn: () => Promise<void> | void,
): Promise<void> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
}

test('auth.json syncs bidirectionally by mtime atomically and refuses corrupt JSON overwrites', () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-codex-auth-'));
  const sourceHome = join(root, 'user-codex');
  const isolatedHome = join(root, 'isolated-codex');
  try {
    mkdirSync(sourceHome, {recursive: true});
    mkdirSync(isolatedHome, {recursive: true});

    // Missing auth.json on both sides skips safely without creating files.
    assert.equal(syncCodexAuthJson(sourceHome, isolatedHome), 'skipped');
    assert.equal(existsSync(join(isolatedHome, 'auth.json')), false);

    // Source -> isolated initial sync.
    const sourceAuth = join(sourceHome, 'auth.json');
    const isolatedAuth = join(isolatedHome, 'auth.json');
    const initialToken = JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: {access_token: 'token-v1'},
    });
    writeFileSync(sourceAuth, initialToken, 'utf8');
    utimesSync(
      sourceAuth,
      new Date(1_700_000_000_000),
      new Date(1_700_000_000_000),
    );

    assert.equal(
      syncCodexAuthJson(sourceHome, isolatedHome),
      'source-to-isolated',
    );
    assert.equal(readFileSync(isolatedAuth, 'utf8'), initialToken);
    assert.equal(syncCodexAuthJson(sourceHome, isolatedHome), 'unchanged');

    // Newer isolated auth.json syncs back to source atomically.
    const refreshedToken = JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: {access_token: 'token-v2'},
    });
    writeFileSync(isolatedAuth, refreshedToken, 'utf8');
    utimesSync(
      isolatedAuth,
      new Date(1_700_000_100_000),
      new Date(1_700_000_100_000),
    );
    assert.equal(
      syncCodexAuthJson(sourceHome, isolatedHome),
      'isolated-to-source',
    );
    assert.equal(readFileSync(sourceAuth, 'utf8'), refreshedToken);

    // Corrupted newer source auth.json must NOT overwrite valid isolated auth.json or mutate source.
    writeFileSync(sourceAuth, '{"tokens": broken', 'utf8');
    utimesSync(
      sourceAuth,
      new Date(1_700_000_200_000),
      new Date(1_700_000_200_000),
    );
    assert.equal(
      syncCodexAuthJson(sourceHome, isolatedHome),
      'skipped-invalid',
    );
    assert.equal(readFileSync(isolatedAuth, 'utf8'), refreshedToken);
    assert.equal(readFileSync(sourceAuth, 'utf8'), '{"tokens": broken');

    // Restore valid source auth.json, then corrupt isolated auth.json with newer mtime:
    // valid source must never be overwritten, and isolated recovers from valid source.
    writeFileSync(sourceAuth, refreshedToken, 'utf8');
    utimesSync(
      sourceAuth,
      new Date(1_700_000_300_000),
      new Date(1_700_000_300_000),
    );
    writeFileSync(isolatedAuth, '', 'utf8');
    utimesSync(
      isolatedAuth,
      new Date(1_700_000_400_000),
      new Date(1_700_000_400_000),
    );
    assert.equal(
      syncCodexAuthJson(sourceHome, isolatedHome),
      'source-to-isolated',
    );
    assert.equal(readFileSync(sourceAuth, 'utf8'), refreshedToken);
    assert.equal(readFileSync(isolatedAuth, 'utf8'), refreshedToken);

    // No temp files remain after atomic renames.
    for (const dir of [sourceHome, isolatedHome]) {
      const leftover = readdirSync(dir).filter(name => name.endsWith('.tmp'));
      assert.deepEqual(leftover, []);
    }
  } finally {
    rmSync(root, {recursive: true, force: true, maxRetries: 4});
  }
});

test('prepareIsolatedCodexHome syncs config/models/version/installation_id, links skills/rules, and excludes hooks.json and state sqlite', () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-codex-cfg-'));
  const sourceHome = join(root, 'source-codex');
  const userDataDir = join(root, 'user-data');
  try {
    mkdirSync(join(sourceHome, 'skills', 'demo-skill'), {recursive: true});
    mkdirSync(join(sourceHome, 'rules'), {recursive: true});
    writeFileSync(
      join(sourceHome, 'config.toml'),
      'model = "gpt-6-luna"\nmodel_provider = "openai"\n',
      'utf8',
    );
    writeFileSync(
      join(sourceHome, 'models_cache.json'),
      JSON.stringify({
        models: [
          {slug: 'gpt-6-luna', display_name: 'GPT-6 Luna', visibility: 'list'},
        ],
      }),
      'utf8',
    );
    writeFileSync(
      join(sourceHome, 'version.json'),
      JSON.stringify({latest_version: '0.100.0'}),
      'utf8',
    );
    writeFileSync(join(sourceHome, 'installation_id'), 'inst-0001', 'utf8');
    writeFileSync(
      join(sourceHome, 'hooks.json'),
      JSON.stringify({
        hooks: {
          Stop: [{hooks: [{type: 'command', command: 'echo desktop-hook'}]}],
        },
      }),
      'utf8',
    );
    writeFileSync(
      join(sourceHome, 'state_5.sqlite'),
      'personal-desktop-db',
      'utf8',
    );
    writeFileSync(
      join(sourceHome, 'skills', 'demo-skill', 'SKILL.md'),
      '# Demo Skill\n',
      'utf8',
    );
    writeFileSync(
      join(sourceHome, 'rules', 'default.rules'),
      'rule-a\n',
      'utf8',
    );

    const resolvedDefault = resolveIsolatedCodexHome({
      userDataDir,
      skipElectronLookup: true,
      env: {},
    });
    assert.equal(
      sameFsPath(resolvedDefault, join(userDataDir, 'codex-home')),
      true,
    );

    const prepared = prepareIsolatedCodexHome({
      sourceHome,
      userDataDir,
      skipElectronLookup: true,
      env: {},
    });
    assert.equal(prepared.isolated, true);
    assert.equal(prepared.files['config.toml'], 'copied');
    assert.equal(prepared.files['models_cache.json'], 'copied');
    assert.equal(prepared.files['version.json'], 'copied');
    assert.equal(prepared.files['installation_id'], 'copied');
    assert.equal(prepared.directories['skills'], 'linked');
    assert.equal(prepared.directories['rules'], 'linked');

    // hooks.json and personal state_5.sqlite must NOT leak into isolated home.
    assert.equal(existsSync(join(prepared.isolatedHome, 'hooks.json')), false);
    assert.equal(
      existsSync(join(prepared.isolatedHome, 'state_5.sqlite')),
      false,
    );

    // skills/ and rules/ are live links pointing to source directories.
    const skillsLink = join(prepared.isolatedHome, 'skills');
    const rulesLink = join(prepared.isolatedHome, 'rules');
    assert.equal(lstatSync(skillsLink).isSymbolicLink(), true);
    assert.equal(lstatSync(rulesLink).isSymbolicLink(), true);
    assert.equal(
      sameFsPath(
        realpathSync(skillsLink),
        realpathSync(join(sourceHome, 'skills')),
      ),
      true,
    );
    assert.equal(
      readFileSync(join(skillsLink, 'demo-skill', 'SKILL.md'), 'utf8'),
      '# Demo Skill\n',
    );
    assert.equal(
      readFileSync(join(rulesLink, 'default.rules'), 'utf8'),
      'rule-a\n',
    );

    // Second prepare is idempotent and read-only metadata discovery resolves synced config/cache.
    const second = prepareIsolatedCodexHome({
      sourceHome,
      userDataDir,
      skipElectronLookup: true,
      env: {},
    });
    assert.equal(second.files['config.toml'], 'unchanged');
    assert.equal(second.directories['skills'], 'unchanged');

    const meta = resolveCodexMetadataPaths({
      sourceHome,
      userDataDir,
      skipElectronLookup: true,
      env: {},
    });
    assert.equal(meta.authReady, false);
    assert.ok(meta.configPath?.endsWith('config.toml'));
    assert.ok(meta.modelsCachePath?.endsWith('models_cache.json'));
  } finally {
    rmSync(root, {recursive: true, force: true, maxRetries: 4});
  }
});

test('legacy single rollout migrates read-only on thread/resume and degrades cleanly to thread/start when absent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-codex-migrate-'));
  const sourceHome = join(root, 'legacy-codex');
  const isolatedHome = join(root, 'isolated-codex');
  const cwd = join(root, 'workspace');
  const rpc = join(root, 'fake-codex-rpc.mjs');
  try {
    const legacyRel = join(
      '2026',
      '12',
      '22',
      'rollout-2026-12-22T10-00-00-legacy-thread-001.jsonl',
    );
    const legacyFile = join(sourceHome, 'sessions', legacyRel);
    mkdirSync(join(sourceHome, 'sessions', '2026', '12', '22'), {
      recursive: true,
    });
    mkdirSync(isolatedHome, {recursive: true});
    mkdirSync(cwd, {recursive: true});
    const rolloutContent =
      '{"type":"session_meta","payload":{"id":"legacy-thread-001"}}\n';
    writeFileSync(legacyFile, rolloutContent, 'utf8');
    utimesSync(
      legacyFile,
      new Date(1_700_000_500_000),
      new Date(1_700_000_500_000),
    );
    const sourceStatBefore = statSync(legacyFile);

    // Path traversal threadId must be rejected safely.
    assert.equal(
      migrateLegacyCodexRollout({
        threadId: '../escape',
        sourceHome,
        isolatedHome,
      }).reason,
      'invalid-thread-id',
    );

    // Fake app-server that enforces isolated CODEX_HOME and looks up rollouts in CODEX_HOME/sessions.
    writeFileSync(
      rpc,
      `
      import {existsSync, readdirSync} from 'node:fs';
      import {join} from 'node:path';
      import {createInterface} from 'node:readline';
      const send = frame => console.log(JSON.stringify(frame));
      const trace = [];
      function hasRollout(root, id) {
        const dir = join(root, 'sessions');
        if (!existsSync(dir)) return false;
        const walk = current => {
          for (const entry of readdirSync(current, {withFileTypes: true})) {
            const p = join(current, entry.name);
            if (entry.isDirectory() && walk(p)) return true;
            if (entry.isFile() && entry.name.endsWith('-' + id + '.jsonl')) return true;
          }
          return false;
        };
        return walk(dir);
      }
      for await (const line of createInterface({input: process.stdin})) {
        const {id, method, params} = JSON.parse(line);
        if (method === 'initialize' || method === 'config/read') {
          send({id, result: {config: {}}});
        } else if (method === 'thread/resume') {
          trace.push({method, threadId: params.threadId, codexHome: process.env.CODEX_HOME});
          if (hasRollout(process.env.CODEX_HOME, params.threadId)) {
            send({id, result: {model: params.model, thread: {id: params.threadId}}});
          } else {
            send({id, error: {code: -32600, message: 'no rollout found for thread id ' + params.threadId}});
          }
        } else if (method === 'thread/start') {
          trace.push({
            method,
            ephemeral: params.ephemeral,
            developerInstructions: params.developerInstructions ?? null,
            codexHome: process.env.CODEX_HOME,
          });
          send({id, result: {model: params.model, thread: {id: 'fresh-thread-fallback'}}});
        } else if (method === 'turn/start') {
          send({id, result: {turn: {id: 'turn-1'}}});
          send({
            method: 'item/completed',
            params: {
              threadId: params.threadId,
              turnId: 'turn-1',
              item: {type: 'agentMessage', text: JSON.stringify(trace)},
            },
          });
          send({
            method: 'turn/completed',
            params: {threadId: params.threadId, turn: {id: 'turn-1', status: 'completed'}},
          });
        }
      }
      `,
      'utf8',
    );

    await withEnv(
      {
        HARNESSLESS_CODEX_HOME: isolatedHome,
        HARNESSLESS_SOURCE_CODEX_HOME: sourceHome,
      },
      async () => {
        // Case A: legacy rollout exists in sourceHome -> first thread/resume misses,
        // single rollout is copied read-only into isolatedHome, second thread/resume succeeds.
        const migratedSession = new CodexAppServerSession({
          key: 'migrate-case',
          cliId: 'codex',
          cwd,
          model: 'gpt-6-luna',
          resumeSessionId: 'legacy-thread-001',
          commandOverride: {executable: process.execPath, prefix: [rpc]},
        });
        try {
          const res = await migratedSession.runTurn({
            prompt: 'continue task',
            model: 'gpt-6-luna',
            idleTimeoutMs: 5000,
            signal: AbortSignal.timeout(9000),
          });
          assert.equal(res.ok, true, res.stderr);
          assert.equal(res.providerSessionId, 'legacy-thread-001');
          const calls = JSON.parse(res.text) as Array<Record<string, unknown>>;
          assert.equal(calls.length, 2);
          assert.equal(calls[0]?.method, 'thread/resume');
          assert.equal(calls[1]?.method, 'thread/resume');
          assert.equal(
            sameFsPath(String(calls[0]?.codexHome), isolatedHome),
            true,
          );
          const migratedTarget = join(isolatedHome, 'sessions', legacyRel);
          assert.equal(readFileSync(migratedTarget, 'utf8'), rolloutContent);
          // Original source file must be 100% untouched.
          assert.equal(existsSync(legacyFile), true);
          assert.equal(readFileSync(legacyFile, 'utf8'), rolloutContent);
          assert.equal(statSync(legacyFile).mtimeMs, sourceStatBefore.mtimeMs);
        } finally {
          await migratedSession.close();
        }

        // Case B: missing rollout in both homes -> gracefully degrades to thread/start with summary note.
        const fallbackSession = new CodexAppServerSession({
          key: 'fallback-case',
          cliId: 'codex',
          cwd,
          model: 'gpt-6-luna',
          resumeSessionId: 'missing-thread-999',
          commandOverride: {executable: process.execPath, prefix: [rpc]},
        });
        try {
          const res = await fallbackSession.runTurn({
            prompt: 'continue missing task',
            model: 'gpt-6-luna',
            idleTimeoutMs: 5000,
            signal: AbortSignal.timeout(9000),
          });
          assert.equal(res.ok, true, res.stderr);
          assert.equal(res.providerSessionId, 'fresh-thread-fallback');
          const calls = JSON.parse(res.text) as Array<Record<string, unknown>>;
          assert.equal(calls[0]?.method, 'thread/resume');
          assert.equal(calls[1]?.method, 'thread/start');
          assert.equal(calls[1]?.ephemeral, false);
          assert.match(
            String(calls[1]?.developerInstructions ?? ''),
            /missing-thread-999/,
          );
        } finally {
          await fallbackSession.close();
        }

        // Case C: stateless ephemeral call passes ephemeral: true on thread/start.
        const ephemeralRes = await invokeCodexAppServer(
          process.execPath,
          [rpc],
          {
            cliId: 'codex',
            cwd,
            userPrompt: 'short judgment',
            enableTools: true,
            ephemeral: true,
            signal: AbortSignal.timeout(9000),
          },
          'gpt-6-luna',
        );
        assert.equal(ephemeralRes.ok, true, ephemeralRes.stderr);
        const ephemeralCalls = JSON.parse(ephemeralRes.text) as Array<
          Record<string, unknown>
        >;
        assert.equal(ephemeralCalls[0]?.method, 'thread/start');
        assert.equal(ephemeralCalls[0]?.ephemeral, true);
      },
    );
  } finally {
    rmSync(root, {recursive: true, force: true, maxRetries: 4});
  }
});

test('real local codex app-server initialize/model/list runs in isolated CODEX_HOME without touching personal state_5.sqlite', async t => {
  const winInstall =
    process.platform === 'win32'
      ? resolveWindowsCodexInstallation()
      : undefined;
  const discovered = discoverLocalClis(true).clis.find(c => c.id === 'codex');
  const executable =
    winInstall?.directNodeEntry || discovered?.directNodeEntry
      ? nodeExecutable()
      : (winInstall?.resolvedPath ?? discovered?.resolvedPath);
  const directNode =
    winInstall?.directNodeEntry ?? discovered?.directNodeEntry ?? null;
  if (!executable || !existsSync(executable)) {
    t.skip('Local codex CLI is not installed on this machine.');
    return;
  }

  const realUserCodexHome = join(homedir(), '.codex');
  const realStateDb = join(realUserCodexHome, 'state_5.sqlite');
  const stateBefore = existsSync(realStateDb) ? statSync(realStateDb) : null;

  const root = mkdtempSync(join(tmpdir(), 'hl-codex-live-iso-'));
  const isolatedHome = join(root, 'codex-home');
  try {
    await withEnv({HARNESSLESS_CODEX_HOME: isolatedHome}, async () => {
      const models = await CodexAppServerSession.listModels({
        executable,
        prefix: directNode ? [directNode] : [],
      });
      assert.ok(
        models.length > 0,
        'Expected at least one model from codex model/list',
      );
    });

    assert.equal(existsSync(isolatedHome), true);
    if (stateBefore) {
      const stateAfter = statSync(realStateDb);
      assert.equal(
        stateAfter.mtimeMs,
        stateBefore.mtimeMs,
        'Personal ~/.codex/state_5.sqlite mtime must remain untouched by isolated Codex probe',
      );
      assert.equal(
        stateAfter.size,
        stateBefore.size,
        'Personal ~/.codex/state_5.sqlite size must remain untouched by isolated Codex probe',
      );
    }
  } finally {
    rmSync(root, {recursive: true, force: true, maxRetries: 4});
  }
});

test('engineering scoped edit persists providerSessionId to chief_threads and resumes in-place on rework with fallback', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-scoped-resume-'));
  const repoDir = join(root, 'repo');
  const worktreesRoot = join(root, 'worktrees');
  const dbPath = join(root, 'state.sqlite');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(
      'CREATE TABLE IF NOT EXISTS v4_master_sessions(id TEXT PRIMARY KEY);',
    );
    initChiefThreadSchema(db);
    db.prepare("INSERT INTO v4_master_sessions(id) VALUES('sess-1')").run();
    db.prepare(
      `INSERT INTO chief_threads
         (id, session_id, repo_id, bot_id, title, goal, mode, status, branch, worktree_path, scope_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'th-eng-1',
      'sess-1',
      'repo-1',
      'core-builder',
      'Implement counter',
      'Update value',
      'coding',
      'running',
      'harnessless/th-eng-1',
      repoDir,
      JSON.stringify(['app.mjs']),
      new Date().toISOString(),
    );

    mkdirSync(repoDir, {recursive: true});
    mkdirSync(worktreesRoot, {recursive: true});
    writeFileSync(
      join(repoDir, 'app.mjs'),
      'export const value = 1;\n',
      'utf8',
    );
    execFileSync('git', ['init', '-q'], {cwd: repoDir, windowsHide: true});
    execFileSync('git', ['config', 'user.email', 'bot@example.test'], {
      cwd: repoDir,
      windowsHide: true,
    });
    execFileSync('git', ['config', 'user.name', 'Test Bot'], {
      cwd: repoDir,
      windowsHide: true,
    });
    execFileSync('git', ['add', 'app.mjs'], {cwd: repoDir, windowsHide: true});
    execFileSync('git', ['commit', '-q', '-m', 'init'], {
      cwd: repoDir,
      windowsHide: true,
    });

    const runner = new SandboxProcessRunner();
    const worktrees = new GitWorktreeManager(runner);
    const nowIso = new Date().toISOString();
    const repo: RepositoryEntry = {
      id: 'repo-1',
      hubId: 'hub-1',
      name: 'demo',
      tier: 'service',
      localPath: repoDir,
      defaultBranch: 'main',
      verifyCommand: 'node -e "process.exit(0)"',
      verifyCommandRevision: 1,
      contractSummary: '',
      boundedContext: '',
      lastHumanInteractionAt: nowIso,
      spacedReviewCount: 0,
      createdAt: nowIso,
    };

    const persistCallback = (
      providerSessionId: string,
      meta: {readonly providerName: string | null; readonly modelLabel: string},
    ) => {
      const row = db
        .prepare('SELECT worktree_path FROM chief_threads WHERE id=?')
        .get('th-eng-1') as {worktree_path?: string | null} | undefined;
      const valid = validateScopedWorkerSessionPersistence({
        providerSessionId,
        providerName: meta.providerName,
        modelLabel: meta.modelLabel,
        expectedCliId: 'codex',
        savedWorktreePath: row?.worktree_path,
        currentWorktreePath: repoDir,
      });
      if (!valid) return;
      db.prepare(
        'UPDATE chief_threads SET provider_session_id=?, model_label=? WHERE id=?',
      ).run(valid.providerSessionId, valid.modelLabel, 'th-eng-1');
    };

    const recordedCalls: Array<{
      resumeSessionId?: string;
      persistSession?: boolean;
      promptLength: number;
      prompt: string;
    }> = [];

    const bigSpecContext = 'SPEC_SECTION '.repeat(2_000); // > 24KB

    // Attempt 1: fresh engineering run persists providerSessionId into chief_threads.
    const gateway1: Pick<ModelGatewayEngine, 'invokeAgentModel'> = {
      invokeAgentModel: async input => {
        recordedCalls.push({
          resumeSessionId: input.resumeSessionId,
          persistSession: input.persistSession,
          promptLength: Buffer.byteLength(input.userPrompt),
          prompt: input.userPrompt,
        });
        writeFileSync(
          join(input.cwd!, 'app.mjs'),
          'export const value = 2;\n',
          'utf8',
        );
        return {
          mode: 'live-cli',
          providerName: 'codex',
          modelLabel: 'codex · gpt-6-luna',
          attestedModel: 'gpt-6-luna',
          providerSessionId: 'codex-thread-001',
          text: 'Updated value to 2.',
        };
      },
    };

    const firstResult = await executeScopedBotEdit({
      gateway: gateway1,
      worktrees,
      runner,
      worktreesRoot,
      repo,
      currentRepository: () => repo,
      agentId: 'core-builder',
      threadId: 'wk-1',
      goal: 'Change value to 2',
      paths: ['app.mjs'],
      context: bigSpecContext,
      isEn: true,
      allowCli: true,
      onProviderSessionId: persistCallback,
      record: () => {},
    });
    assert.equal(firstResult.status, 'done');
    assert.equal(firstResult.providerSessionId, 'codex-thread-001');
    assert.equal(recordedCalls[0]?.resumeSessionId, undefined);
    assert.equal(recordedCalls[0]?.persistSession, true);

    const savedRow = db
      .prepare(
        'SELECT provider_session_id, model_label, worktree_path FROM chief_threads WHERE id=?',
      )
      .get('th-eng-1') as {
      provider_session_id?: string | null;
      model_label?: string | null;
      worktree_path?: string | null;
    };
    assert.equal(savedRow.provider_session_id, 'codex-thread-001');
    assert.equal(savedRow.model_label, 'codex · gpt-6-luna');

    // Resume eligibility invariants: matches same worktree+CLI+model+bot, rejects changes.
    assert.equal(
      resolveScopedWorkerResumeSession({
        savedProviderSessionId: savedRow.provider_session_id,
        savedModelLabel: savedRow.model_label,
        savedWorktreePath: savedRow.worktree_path,
        currentWorktreePath: repoDir,
        expectedCliId: 'codex',
        expectedModel: 'gpt-6-luna',
        savedBotId: 'core-builder',
        expectedBotId: 'core-builder',
      }),
      'codex-thread-001',
    );
    assert.equal(
      resolveScopedWorkerResumeSession({
        savedProviderSessionId: savedRow.provider_session_id,
        savedModelLabel: savedRow.model_label,
        savedWorktreePath: savedRow.worktree_path,
        currentWorktreePath: repoDir,
        expectedCliId: 'codex',
        expectedModel: 'gpt-6.1-sol',
        savedBotId: 'core-builder',
        expectedBotId: 'core-builder',
      }),
      undefined,
    );
    assert.equal(
      resolveScopedWorkerResumeSession({
        savedProviderSessionId: savedRow.provider_session_id,
        savedModelLabel: savedRow.model_label,
        savedWorktreePath: savedRow.worktree_path,
        currentWorktreePath: repoDir,
        expectedCliId: 'codex',
        expectedModel: 'gpt-6-luna',
        savedBotId: 'core-builder',
        expectedBotId: 'qa-visual-verifier',
      }),
      undefined,
    );
    assert.equal(
      validateScopedWorkerSessionPersistence({
        providerSessionId: 'codex-thread-999',
        providerName: 'codex',
        modelLabel: 'codex · gpt-6.1-sol',
        expectedCliId: 'codex',
        expectedModel: 'gpt-6-luna',
        savedBotId: 'core-builder',
        expectedBotId: 'core-builder',
        savedWorktreePath: repoDir,
        currentWorktreePath: repoDir,
      }),
      null,
    );
    assert.equal(
      resolveScopedWorkerResumeSession({
        savedProviderSessionId: savedRow.provider_session_id,
        savedModelLabel: savedRow.model_label,
        savedWorktreePath: savedRow.worktree_path,
        currentWorktreePath: join(root, 'other-worktree'),
        expectedCliId: 'codex',
      }),
      undefined,
    );
    assert.equal(
      resolveScopedWorkerResumeSession({
        savedProviderSessionId: savedRow.provider_session_id,
        savedModelLabel: savedRow.model_label,
        savedWorktreePath: savedRow.worktree_path,
        currentWorktreePath: repoDir,
        expectedCliId: 'claude',
      }),
      undefined,
    );

    // Attempt 2: rework passes saved resumeSessionId and uses compact delta prompt (< full 26KB context).
    const resumeId = resolveScopedWorkerResumeSession({
      savedProviderSessionId: savedRow.provider_session_id,
      savedModelLabel: savedRow.model_label,
      savedWorktreePath: savedRow.worktree_path,
      currentWorktreePath: repoDir,
      expectedCliId: 'codex',
    });
    const gateway2: Pick<ModelGatewayEngine, 'invokeAgentModel'> = {
      invokeAgentModel: async input => {
        recordedCalls.push({
          resumeSessionId: input.resumeSessionId,
          persistSession: input.persistSession,
          promptLength: Buffer.byteLength(input.userPrompt),
          prompt: input.userPrompt,
        });
        return {
          mode: 'live-cli',
          providerName: 'codex',
          modelLabel: 'codex · gpt-6-luna',
          attestedModel: 'gpt-6-luna',
          providerSessionId: 'codex-thread-001',
          text: JSON.stringify([
            {
              path: 'app.mjs',
              replacements: [{before: 'value = 1', after: 'value = 3'}],
            },
          ]),
        };
      },
    };
    await assert.rejects(
      executeScopedBotEdit({
        gateway: {
          invokeAgentModel: async input => {
            if (!input.resumeSessionId) return gateway2.invokeAgentModel(input);
            throw Error(
              'thread/resume: Codex app-server hard ceiling exceeded',
            );
          },
        },
        worktrees,
        runner,
        worktreesRoot,
        repo,
        currentRepository: () => repo,
        agentId: 'core-builder',
        threadId: 'wk-hard-ceiling',
        goal: 'Change value to 3',
        paths: ['app.mjs'],
        context: bigSpecContext,
        resumeSessionId: resumeId,
        isEn: true,
        allowCli: true,
        record: () => {},
      }),
      /hard ceiling exceeded/,
    );
    const secondResult = await executeScopedBotEdit({
      gateway: gateway2,
      worktrees,
      runner,
      worktreesRoot,
      repo,
      currentRepository: () => repo,
      agentId: 'core-builder',
      threadId: 'wk-2',
      goal: 'Change value to 3',
      paths: ['app.mjs'],
      context: bigSpecContext,
      resumeSessionId: resumeId,
      resumeSummary: 'Fix review defect: value should be 3.',
      onProviderSessionId: persistCallback,
      isEn: true,
      allowCli: true,
      record: () => {},
    });
    assert.equal(secondResult.status, 'done');
    assert.equal(recordedCalls[1]?.resumeSessionId, 'codex-thread-001');
    assert.equal(recordedCalls[1]?.persistSession, true);
    assert.ok(
      recordedCalls[1]!.promptLength < recordedCalls[0]!.promptLength / 4,
      'Resumed rework should send compact delta prompt instead of re-feeding full 26KB context',
    );
    assert.match(
      recordedCalls[1]!.prompt,
      /Fix review defect: value should be 3/,
    );
    assert.match(recordedCalls[1]!.prompt, /\[skill implementation@\d+\]/);
    assert.match(recordedCalls[1]!.prompt, /"path":"app.mjs","exists":true/);
    assert.match(recordedCalls[1]!.prompt, /export const value = 1;/);
    assert.equal(
      execFileSync(
        'git',
        ['-C', repoDir, 'show', secondResult.artifact.commitSha + ':app.mjs'],
        {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 10000,
        },
      ).trim(),
      'export const value = 3;',
    );

    // Attempt 3: if resume fails with missing rollout error, falls back to fresh thread with full prompt.
    let attempt3Count = 0;
    const gateway3: Pick<ModelGatewayEngine, 'invokeAgentModel'> = {
      invokeAgentModel: async input => {
        attempt3Count += 1;
        recordedCalls.push({
          resumeSessionId: input.resumeSessionId,
          persistSession: input.persistSession,
          promptLength: Buffer.byteLength(input.userPrompt),
          prompt: input.userPrompt,
        });
        if (input.resumeSessionId) {
          throw new Error('thread/resume failed: no rollout found');
        }
        writeFileSync(
          join(input.cwd!, 'app.mjs'),
          'export const value = 4;\n',
          'utf8',
        );
        return {
          mode: 'live-cli',
          providerName: 'codex',
          modelLabel: 'codex · gpt-6-luna',
          attestedModel: 'gpt-6-luna',
          providerSessionId: 'codex-thread-fresh-002',
          text: 'Updated value to 4 on fresh thread.',
        };
      },
    };
    const thirdResult = await executeScopedBotEdit({
      gateway: gateway3,
      worktrees,
      runner,
      worktreesRoot,
      repo,
      currentRepository: () => repo,
      agentId: 'core-builder',
      threadId: 'wk-3',
      goal: 'Change value to 4',
      paths: ['app.mjs'],
      context: bigSpecContext,
      resumeSessionId: 'codex-thread-001',
      resumeSummary: 'Rework on missing rollout.',
      onProviderSessionId: persistCallback,
      isEn: true,
      allowCli: true,
      record: () => {},
    });
    assert.equal(thirdResult.status, 'done');
    assert.equal(attempt3Count, 2);
    assert.equal(recordedCalls[2]?.resumeSessionId, 'codex-thread-001');
    assert.equal(recordedCalls[3]?.resumeSessionId, undefined);
    assert.ok(
      recordedCalls[3]!.prompt.includes('SPEC_SECTION'),
      'Fallback fresh start must receive full task context',
    );
    assert.equal(thirdResult.providerSessionId, 'codex-thread-fresh-002');
    const updatedRow = db
      .prepare('SELECT provider_session_id FROM chief_threads WHERE id=?')
      .get('th-eng-1') as {provider_session_id?: string | null};
    assert.equal(updatedRow.provider_session_id, 'codex-thread-fresh-002');

    // Attempt 4: silent thread/resume -> thread/start degradation with a spec-blind disk edit
    // must discard the blind edit (and untracked scratch files) and rerun with full userPrompt.
    let attempt4Calls = 0;
    let secondCallSawCleanBaseline = false;
    let secondCallPrompt = '';
    const gateway4: Pick<ModelGatewayEngine, 'invokeAgentModel'> = {
      invokeAgentModel: async input => {
        attempt4Calls += 1;
        if (attempt4Calls === 1) {
          assert.equal(input.resumeSessionId, 'codex-thread-fresh-002');
          assert.equal(input.userPrompt.includes('SPEC_SECTION'), false);
          // Simulate spec-blind edit + untracked scratch file produced by silently degraded thread/start.
          writeFileSync(
            join(input.cwd!, 'app.mjs'),
            'export const value = 999;\n',
            'utf8',
          );
          writeFileSync(join(input.cwd!, 'blind-scratch.tmp'), 'junk', 'utf8');
          return {
            mode: 'live-cli',
            providerName: 'codex',
            modelLabel: 'codex · gpt-6-luna',
            attestedModel: 'gpt-6-luna',
            providerSessionId: 'codex-thread-degraded-blind',
            text: 'Wrote blind edit without spec context.',
          };
        }
        assert.equal(input.resumeSessionId, undefined);
        secondCallPrompt = input.userPrompt;
        const restoredContent = readFileSync(
          join(input.cwd!, 'app.mjs'),
          'utf8',
        ).replace(/\r\n/g, '\n');
        assert.equal(restoredContent, 'export const value = 1;\n');
        assert.equal(existsSync(join(input.cwd!, 'blind-scratch.tmp')), false);
        secondCallSawCleanBaseline = true;
        writeFileSync(
          join(input.cwd!, 'app.mjs'),
          'export const value = 42;\n',
          'utf8',
        );
        return {
          mode: 'live-cli',
          providerName: 'codex',
          modelLabel: 'codex · gpt-6-luna',
          attestedModel: 'gpt-6-luna',
          providerSessionId: 'codex-thread-clean-004',
          text: 'Implemented value = 42 with full specification.',
        };
      },
    };
    const fourthResult = await executeScopedBotEdit({
      gateway: gateway4,
      worktrees,
      runner,
      worktreesRoot,
      repo,
      currentRepository: () => repo,
      agentId: 'core-builder',
      threadId: 'wk-4',
      goal: 'Change value to 42',
      paths: ['app.mjs'],
      context: bigSpecContext,
      resumeSessionId: 'codex-thread-fresh-002',
      resumeSummary: 'Silent degrade check.',
      onProviderSessionId: persistCallback,
      isEn: true,
      allowCli: true,
      record: () => {},
    });
    assert.equal(fourthResult.status, 'done');
    assert.equal(attempt4Calls, 2);
    assert.equal(secondCallSawCleanBaseline, true);
    assert.ok(secondCallPrompt.includes('SPEC_SECTION'));
    assert.equal(fourthResult.providerSessionId, 'codex-thread-clean-004');
    const committedBlob = execFileSync(
      'git',
      ['show', `${fourthResult.artifact.commitSha}:app.mjs`],
      {cwd: repoDir, encoding: 'utf8', windowsHide: true},
    );
    assert.equal(committedBlob, 'export const value = 42;\n');
    const qaFile = 'docs/changes/demo/test.md';
    const draftTest = [
      '---',
      'id: demo-test',
      'project: demo',
      'description: Save',
      'type: test',
      'version: 1.0.0',
      'status: draft',
      'depends_on: []',
      'updated_at: 2026-12-28',
      '---',
      '## Runtime environment',
      'Run node --test tests/save.mjs in the project.',
      '```acceptance-plan',
      '{"criteria":[{"id":"AC-01","taskId":"T1","requirementId":"REQ-01","required":true,"kind":"integration","condition":"saves","sourceIds":["S1.1"]}],"policy":{"tasks":{"Store/File":{"framework":"node","level":"integration","files":["tests/save.mjs"],"acceptanceCases":{"AC-01":"saves"}}},"integrationGroups":[]}}',
      '```',
      '',
    ].join('\n');
    const before = '"S1.1"';
    const after = '"S1.1","S1.2"';
    const complete = draftTest.replace(before, after);
    for (const rejectedTest of [undefined, '+' + draftTest]) {
      const proposed = await executeScopedBotEdit({
        gateway: {
          invokeAgentModel: async input => {
            if (!input.toolFree || !input.outputSchema)
              throw Error('No file tools available');
            const text = rejectedTest
              ? {edits: [{path: qaFile, replacements: [{before, after}]}]}
              : {[qaFile]: complete};
            return {
              mode: 'live-cli',
              providerName: 'codex',
              modelLabel: 'codex · gpt-6-luna',
              attestedModel: 'gpt-6-luna',
              text: JSON.stringify(text),
            };
          },
        },
        worktrees,
        runner,
        worktreesRoot,
        repo,
        currentRepository: () => repo,
        agentId: 'qa-visual-verifier',
        threadId: rejectedTest ? 'wk-qa-repair' : 'wk-qa-new',
        goal: 'Verify the save contract.',
        paths: [qaFile],
        context: bigSpecContext,
        isEn: true,
        allowCli: true,
        draftSources: new Map([[qaFile, null]]),
        rejectedTest,
        draftStillCurrent: () => true,
        checkTestPlan: text =>
          text === complete
            ? undefined
            : {errorCode: 'REQUIREMENT_TRACE', recoverable: true},
        record: () => {},
      });
      assert.equal(proposed.status, 'done');
      assert.equal(
        execFileSync(
          'git',
          ['show', proposed.artifact.commitSha + ':' + qaFile],
          {cwd: repoDir, encoding: 'utf8', windowsHide: true},
        ),
        complete,
      );
    }
    const tasksFile = 'docs/changes/demo/tasks.md';
    const tasks = renderTaskPlan(
      {
        stages: [
          {
            name: 'Storage',
            gate: 'module',
            tasks: [
              {
                key: 'write',
                title: 'Save',
                scope: ['save.mjs', 'tests/save.test.mjs'],
                deps: [],
                req: ['REQ-01'],
                steps: ['Write records.'],
                limits: 'Local files',
                verify: 'node --test tests/save.test.mjs',
                expected: 'Reports success',
              },
            ],
          },
        ],
      },
      {
        changeId: 'demo',
        project: 'demo',
        dependencies: [],
        formal: true,
        needsBootstrap: true,
      },
    );
    const correction = {
      before: 'Reports success',
      after: 'Reports success only after the write completes',
    };
    const revised = await executeScopedBotEdit({
      gateway: {
        invokeAgentModel: async input => {
          if (
            !input.toolFree ||
            !input.outputSchema ||
            !input.userPrompt.includes(correction.before)
          )
            throw Error(
              'Expected a proposal against the current task document',
            );
          return {
            mode: 'live-cli',
            providerName: 'codex',
            modelLabel: 'codex · gpt-6-luna',
            attestedModel: 'gpt-6-luna',
            text: JSON.stringify({
              edits: [{path: tasksFile, replacements: [correction]}],
            }),
          };
        },
      },
      worktrees,
      runner,
      worktreesRoot,
      repo,
      currentRepository: () => repo,
      agentId: 'architect-lead',
      threadId: 'wk-revise-tasks',
      goal: 'Clarify when success is reported.',
      paths: [tasksFile],
      context: bigSpecContext,
      isEn: true,
      allowCli: true,
      draftSources: new Map([[tasksFile, tasks]]),
      draftStillCurrent: () => true,
      sourceWorkflow: {
        changeId: 'demo',
        userInput: {versions: []},
        requirements: [{reqId: 'REQ-01'}],
        triage: {requiresHumanSignOff: true},
        reviewRounds: [],
        grounding: {
          probes: {
            testsAndVcs: {isGitRepo: true, otherFileCount: 0},
            structure: {sourceRoots: [], configFiles: []},
          },
        },
      } as unknown as Parameters<
        typeof executeScopedBotEdit
      >[0]['sourceWorkflow'],
      record: () => {},
    });
    assert.equal(revised.status, 'done');
    assert.equal(
      execFileSync(
        'git',
        ['show', revised.artifact.commitSha + ':' + tasksFile],
        {cwd: repoDir, encoding: 'utf8', windowsHide: true},
      ),
      tasks.replace(correction.before, correction.after),
    );
    for (const type of ['design', 'prd']) {
      const document = 'docs/changes/demo/' + type + '.md';
      const draft = [
        '---',
        'id: demo',
        'project: demo',
        'description: Result storage',
        'type: ' + type,
        'version: 1.0.0',
        'status: draft',
        'depends_on: []',
        'updated_at: 2026-12-08',
        '---',
        '# Storage',
        'REQ-01 WHEN a write fails THE SYSTEM SHALL report the failure.',
        'GIVEN an existing record WHEN save fails THEN it remains readable.',
        'save(value) returns the record.',
        'Other verified behavior.\n'.repeat(type === 'design' ? 900 : 1),
        'Example: read the return value.',
        '',
      ].join('\n');
      let phase: string | undefined;
      const patch = await executeScopedBotEdit({
        onExchange(kind, _text, _result, details) {
          if (kind === 'worker-request' && typeof details?.phase === 'string')
            phase = details.phase;
        },
        gateway: {
          invokeAgentModel: async input => {
            assert.equal(input.toolFree, true);
            assert.ok(input.outputSchema);
            assert.ok(
              input.userPrompt.includes('Example: read the return value.'),
            );
            const fix = phase === 'correction';
            const contract = {
              before: 'save(value) returns the record.',
              after: 'save(value) returns void and throws on failure.',
            };
            const example = {
              before: 'Example: read the return value.',
              after:
                'Example: catch the failure and leave the prior record intact.',
            };
            return {
              mode: 'live-cli',
              providerName: 'codex',
              modelLabel: 'codex · gpt-6-luna',
              attestedModel: 'gpt-6-luna',
              text: JSON.stringify({
                edits: [
                  {
                    path: document,
                    replacements:
                      type === 'prd'
                        ? [contract, example]
                        : fix
                          ? [example]
                          : [
                              contract,
                              {
                                ...example,
                                before: 'Example: read returned value.',
                              },
                            ],
                  },
                ],
              }),
            };
          },
        },
        worktrees,
        runner,
        worktreesRoot,
        repo,
        currentRepository: () => repo,
        agentId: type === 'design' ? 'architect-lead' : 'pm-analyst',
        threadId: 'wk-draft-' + type,
        goal: 'Synchronize API and example.',
        paths: [document],
        context: bigSpecContext,
        isEn: true,
        allowCli: true,
        draftSources: new Map([[document, draft]]),
        draftStillCurrent: () => true,
        record: () => {},
      });
      assert.equal(patch.status, 'done');
      const published = execFileSync(
        'git',
        ['show', patch.artifact.commitSha + ':' + document],
        {cwd: repoDir, encoding: 'utf8', windowsHide: true},
      );
      assert.equal(
        published,
        draft
          .replace(
            'save(value) returns the record.',
            'save(value) returns void and throws on failure.',
          )
          .replace(
            'Example: read the return value.',
            'Example: catch the failure and leave the prior record intact.',
          ),
      );
    }
  } finally {
    db.close();
    rmSync(root, {recursive: true, force: true, maxRetries: 4});
  }
});

test('non-recursive junction replacement preserves old target and agent-model-probe/images/pty use isolated CODEX_HOME', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-codex-p2-'));
  const oldTarget = join(root, 'old-skills');
  const newSource = join(root, 'source-codex');
  const isolatedHome = join(root, 'isolated-codex');
  const cwd = join(root, 'workspace');
  const rpc = join(root, 'env-rpc.mjs');
  try {
    mkdirSync(oldTarget, {recursive: true});
    mkdirSync(join(newSource, 'skills'), {recursive: true});
    mkdirSync(isolatedHome, {recursive: true});
    mkdirSync(cwd, {recursive: true});
    writeFileSync(join(oldTarget, 'precious.txt'), 'do-not-delete', 'utf8');
    writeFileSync(join(newSource, 'skills', 'fresh.md'), 'fresh-skill', 'utf8');

    // Create a stale junction/symlink at isolatedHome/skills pointing to oldTarget.
    const destSkills = join(isolatedHome, 'skills');
    symlinkSync(
      oldTarget,
      destSkills,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    assert.equal(
      linkOrCopyCodexDirectory(join(newSource, 'skills'), destSkills),
      'linked',
    );
    assert.equal(
      readFileSync(join(destSkills, 'fresh.md'), 'utf8'),
      'fresh-skill',
    );
    // Non-recursive removal must leave oldTarget and its files 100% untouched.
    assert.equal(
      readFileSync(join(oldTarget, 'precious.txt'), 'utf8'),
      'do-not-delete',
    );

    // agent-model-probe reads models_cache.json from isolated CODEX_HOME.
    writeFileSync(
      join(newSource, 'models_cache.json'),
      JSON.stringify({
        models: [
          {
            slug: 'legacy-only-model',
            display_name: 'Legacy',
            visibility: 'list',
          },
        ],
      }),
      'utf8',
    );
    utimesSync(
      join(newSource, 'models_cache.json'),
      new Date(1_700_000_000_000),
      new Date(1_700_000_000_000),
    );
    writeFileSync(
      join(isolatedHome, 'models_cache.json'),
      JSON.stringify({
        models: [
          {
            slug: 'isolated-probed-model',
            display_name: 'Isolated Probed',
            visibility: 'list',
          },
        ],
      }),
      'utf8',
    );
    utimesSync(
      join(isolatedHome, 'models_cache.json'),
      new Date(1_700_000_500_000),
      new Date(1_700_000_500_000),
    );

    // Minimal valid 1x1 PNG inside isolatedHome/generated_images/<uuid>/shot.png
    const sessionUuid = '11111111-2222-3333-4444-555555555555';
    const genDir = join(isolatedHome, 'generated_images', sessionUuid);
    mkdirSync(genDir, {recursive: true});
    const png1x1 = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
      'base64',
    );
    writeFileSync(join(genDir, 'shot.png'), png1x1);

    writeFileSync(
      rpc,
      `
      import {createInterface} from 'node:readline';
      const send = frame => console.log(JSON.stringify(frame));
      for await (const line of createInterface({input: process.stdin})) {
        const {id, method, params} = JSON.parse(line);
        if (method === 'initialize' || method === 'config/read') send({id, result: {config: {}}});
        if (method === 'thread/start') send({id, result: {model: params.model, thread: {id: 'env-check'}}});
        if (method === 'turn/start') {
          send({id, result: {turn: {id: 't1'}}});
          send({
            method: 'item/completed',
            params: {
              threadId: 'env-check',
              turnId: 't1',
              item: {type: 'agentMessage', text: process.env.CODEX_HOME ?? ''},
            },
          });
          send({
            method: 'turn/completed',
            params: {threadId: 'env-check', turn: {id: 't1', status: 'completed'}},
          });
        }
      }
      `,
      'utf8',
    );

    await withEnv(
      {
        HARNESSLESS_CODEX_HOME: isolatedHome,
        HARNESSLESS_SOURCE_CODEX_HOME: newSource,
        CODEX_HOME: undefined,
      },
      async () => {
        const probed = probeAgentModelsSync('codex', {forceRefresh: true});
        assert.equal(probed.ok, true);
        assert.equal(probed.catalogOrigin, 'cache-file');
        assert.deepEqual(
          probed.models.map(m => m.id),
          ['isolated-probed-model'],
        );

        const ptySpec = buildInteractivePtySpec('codex', {model: 'gpt-6-luna'});
        assert.equal(
          sameFsPath(ptySpec.env?.CODEX_HOME ?? '', isolatedHome),
          true,
        );

        const images = nativeProviderImages(
          'codex',
          {
            type: 'item.completed',
            item: {
              type: 'imageGeneration',
              status: 'completed',
              savedPath: 'shot.png',
            },
          },
          cwd,
          sessionUuid,
          isolatedHome,
        );
        assert.equal(images.length, 1);
        assert.match(images[0]!.url, /^data:image\/png;base64,/);

        // Even if caller passes extraEnv.CODEX_HOME pointing at personal sourceHome,
        // CodexAppServerSession forces isolatedHome instead.
        const guarded = new CodexAppServerSession({
          key: 'force-isolated',
          cliId: 'codex',
          cwd,
          model: 'gpt-6-luna',
          extraEnv: {CODEX_HOME: newSource},
          commandOverride: {executable: process.execPath, prefix: [rpc]},
        });
        try {
          const res = await guarded.runTurn({
            prompt: 'check env',
            model: 'gpt-6-luna',
            idleTimeoutMs: 5000,
            signal: AbortSignal.timeout(9000),
          });
          assert.equal(res.ok, true, res.stderr);
          assert.equal(sameFsPath(res.text.trim(), isolatedHome), true);
        } finally {
          await guarded.close();
        }
      },
    );
  } finally {
    rmSync(root, {recursive: true, force: true, maxRetries: 4});
  }
});
