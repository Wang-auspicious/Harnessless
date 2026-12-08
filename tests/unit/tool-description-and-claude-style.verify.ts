import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {
  compactToolInputForJournal,
  extractToolDescription,
  stripInjectedDescriptionArg,
  withToolDescriptionSchema,
} from '../../src/shared/tool-description-fields.ts';
import {turnCommunicationContract} from '../../src/shared/turn-communication-contract.ts';
import {chiefToolSchemas} from '../../src/main/bots/chief-tool-contract.ts';
import {ensurePiShellDescriptionExtension} from '../../src/main/providers/pi-shell-description-extension.ts';
import {getDiscoveredCli} from '../../src/main/providers/local-cli-discovery.ts';
import {ShellToolCalls} from '../../src/main/providers/shell-tool-trace.ts';
import {
  formatToolLabel,
  inferToolDisplayKind,
} from '../../src/renderer/src/components/session/tool-label-catalog.ts';
import type {ShellToolTrace} from '../../src/shared/v4-types.ts';

test('withToolDescriptionSchema adds optional description without breaking strict chiefToolSchemas parsing', () => {
  const rawSchema = chiefToolSchemas.workspace_probe_repo.json;
  const augmented = withToolDescriptionSchema(rawSchema);
  const props = augmented.properties as Record<string, unknown>;
  assert.ok(
    props.description,
    'expected description field on host tool schema',
  );
  assert.ok(
    !(augmented.required as string[]).includes('description'),
    'description must remain optional so older callers stay valid',
  );

  // Strict dslObject rejects unexpected properties unless stripped before parse.
  const modelArgs = {
    repoId: 'repo-main',
    focusQuery: 'auth',
    description: '探查认证模块结构',
  };
  assert.throws(() => chiefToolSchemas.workspace_probe_repo.parse(modelArgs));
  const cleaned = stripInjectedDescriptionArg(rawSchema, modelArgs);
  const parsed = chiefToolSchemas.workspace_probe_repo.parse(cleaned);
  assert.equal(parsed.repoId, 'repo-main');
  assert.equal(parsed.focusQuery, 'auth');
});

test('extractToolDescription and compactToolInputForJournal sanitize raw commands and large payloads', () => {
  assert.equal(
    extractToolDescription({
      command: 'npm run test',
      description: '运行权限策略单测',
    }),
    '运行权限策略单测',
  );
  assert.equal(
    extractToolDescription({
      command: 'npm run test',
      description: 'npm run test',
    }),
    undefined,
  );
  assert.equal(
    extractToolDescription({description: '{"raw":"json"}'}),
    undefined,
  );
  assert.equal(
    extractToolDescription({toolSummary: '检查本地配置'}),
    '检查本地配置',
  );

  const compacted = compactToolInputForJournal({
    path: 'src/main/index.ts',
    content: 'x'.repeat(50_000),
    description: '读取主入口文件',
  });
  assert.deepEqual(compacted, {
    description: '读取主入口文件',
    path: 'src/main/index.ts',
  });
});

test('ShellToolCalls captures toolSummary and description across shell providers', () => {
  const tracker = new ShellToolCalls();
  tracker.observe({
    type: 'tool_execution_start',
    toolCallId: 'call-1',
    toolName: 'bash',
    args: {command: 'npm run typecheck', description: '检查全仓类型'},
  });
  tracker.observe({
    type: 'tool_execution_start',
    toolCallId: 'call-2',
    toolName: 'run_command',
    args: {CommandLine: 'git status', toolSummary: '查看仓库状态'},
  });
  assert.equal(tracker.calls.get('call-1')?.shell.description, '检查全仓类型');
  assert.equal(tracker.calls.get('call-2')?.shell.description, '查看仓库状态');
});

test('formatToolLabel renders Claude-style descriptions for bash and host tools while preserving Read/Edit paths', () => {
  const formatShellStub = (
    shellItem: Partial<ShellToolTrace> & {name: string; state: string},
  ) => ({
    verb: shellItem.description || shellItem.command || shellItem.name,
    summary: '',
  });
  const bashLabel = formatToolLabel(
    {
      name: 'Bash',
      command: 'npm run typecheck',
      input: {command: 'npm run typecheck', description: '检查全仓类型错误'},
      state: 'done',
    },
    'bash',
    'zh-CN',
    formatShellStub,
  );
  assert.equal(bashLabel.verb, '检查全仓类型错误');
  assert.equal(bashLabel.summary, '');

  const hostLabel = formatToolLabel(
    {
      name: 'spec_workflow_run',
      input: {action: 'ground', description: '初始化规格工作流'},
      state: 'busy',
    },
    inferToolDisplayKind({name: 'spec_workflow_run', state: 'busy'}),
    'zh-CN',
    formatShellStub,
  );
  assert.equal(hostLabel.verb, '初始化规格工作流');
  assert.equal(hostLabel.summary, '');
  assert.equal(hostLabel.primarySummary, true);

  const hostFailed = formatToolLabel(
    {
      name: 'qa_acceptance_run',
      description: '执行回归验收检查',
      state: 'failed',
    },
    'mcp',
    'zh-CN',
    formatShellStub,
  );
  assert.equal(hostFailed.verb, '执行失败');
  assert.equal(hostFailed.summary, '执行回归验收检查');

  const readLabel = formatToolLabel(
    {
      name: 'Read',
      target: 'src/shared/cli-permission-mode.ts',
      description: 'should not override Read path style',
      state: 'done',
    },
    'read',
    'zh-CN',
    formatShellStub,
  );
  assert.equal(readLabel.verb, '读取了');
  assert.equal(readLabel.summary, 'src/shared/cli-permission-mode.ts');
});

test('turnCommunicationContract covers Claude-style narration and description field rules in EN and ZH', () => {
  const zh = turnCommunicationContract(false);
  const en = turnCommunicationContract(true);
  assert.match(zh, /description/);
  assert.match(zh, /句号不用冒号/);
  assert.match(en, /description/);
  assert.match(en, /period instead of a colon/);
});

test('Pi shell description extension adds description to bash in full mode and never leaks bash in read-only mode', t => {
  const pi = getDiscoveredCli('pi');
  if (!pi?.available || !pi.directNodeEntry) {
    t.skip('Pi CLI not installed in this environment');
    return;
  }
  const directNodeEntry: string = pi.directNodeEntry;
  const tmp = mkdtempSync(join(tmpdir(), 'hl-pi-shell-desc-'));
  try {
    const extPath = ensurePiShellDescriptionExtension({
      baseDir: tmp,
      directNodeEntry,
    });
    const probeExt = join(tmp, 'probe.mjs');
    writeFileSync(
      probeExt,
      `export default function(pi) {
  pi.on('session_start', () => {
    const active = pi.getActiveTools();
    const bash = pi.getAllTools().find(item => item.name === 'bash');
    console.error('PROBE_RESULT=' + JSON.stringify({
      active,
      bashProps: bash ? Object.keys(bash.parameters?.properties || {}) : null,
    }));
  });
}
`,
      'utf8',
    );
    for (const readonly of [false, true]) {
      const cliArgs: string[] = [
        directNodeEntry,
        '--mode',
        'rpc',
        '--no-extensions',
        '--no-session',
        '-e',
        extPath,
        '-e',
        probeExt,
        ...(readonly ? ['--tools', 'read,grep,find,ls'] : []),
      ];
      const res = spawnSync(process.execPath, cliArgs, {
        input: JSON.stringify({id: '1', type: 'get_state'}) + '\n',
        encoding: 'utf8',
        timeout: 15_000,
      });
      assert.equal(
        res.status,
        0,
        `Pi RPC failed (readonly=${readonly}): ${res.stderr}`,
      );
      assert.match(res.stdout, /"command":"get_state","success":true/);
      const match = /PROBE_RESULT=(\{[^\r\n]+\})/.exec(res.stderr);
      assert.ok(match, `Missing PROBE_RESULT in stderr: ${res.stderr}`);
      const parsed = JSON.parse(match[1]!) as {
        active: string[];
        bashProps: string[] | null;
      };
      if (readonly) {
        assert.ok(!parsed.active.includes('bash'));
      } else {
        assert.ok(parsed.active.includes('bash'));
        assert.ok(parsed.bashProps?.includes('description'));
      }
    }
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
});
