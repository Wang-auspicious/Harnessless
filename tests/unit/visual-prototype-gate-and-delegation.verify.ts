import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {restrictedCodexLaunchArgs} from '../../src/main/codex/codex-thread-config.ts';
import {
  buildUiMockPrototype,
  readVisualPrototypeState,
  requiresVisualPrototypeReview,
  saveVisualPrototypeState,
} from '../../src/main/spec-workflow/ui-mock-prototype.ts';
import {
  checkFrontendPrototypeStage,
  evaluateDelegationStrategy,
  isPrototypeConfirmedByUser,
} from '../../src/main/bots/chief-stage-routing.ts';

test('scoped worktree Codex launch args enable native shell while keeping external hooks isolated', () => {
  const enabled = restrictedCodexLaunchArgs(true);
  assert.ok(enabled.includes('--enable'));
  const shellIdx = enabled.indexOf('shell_tool');
  assert.equal(enabled[shellIdx - 1], '--enable');
  const execIdx = enabled.indexOf('unified_exec');
  assert.equal(enabled[execIdx - 1], '--enable');
  const hooksIdx = enabled.indexOf('hooks');
  assert.equal(hooksIdx > 0 && enabled[hooksIdx - 1], '--disable');

  const toolFree = restrictedCodexLaunchArgs(false);
  assert.equal(toolFree[toolFree.indexOf('shell_tool') - 1], '--disable');
  assert.equal(toolFree[toolFree.indexOf('unified_exec') - 1], '--disable');
});

test('frontend prototype stage preserves authored HTML and unlocks after natural conversational confirmation', () => {
  const ws = mkdtempSync(join(tmpdir(), 'hl-proto-stage-'));
  try {
    const changeDir = join(ws, 'docs', 'changes', 'hbh-exhibition');
    const protoDir = join(changeDir, 'prototype');
    mkdirSync(protoDir, {recursive: true});
    writeFileSync(
      join(changeDir, 'prd.md'),
      '| REQ-01 | 五屏水墨长卷 | WHEN opened, THE SYSTEM SHALL render ink scroll |\n',
      'utf8',
    );
    const customHtml =
      '<!doctype html><html><head><title>水墨原型</title></head><body><main>Interactive Ink Prototype</main></body></html>';
    writeFileSync(join(protoDir, 'index.html'), customHtml, 'utf8');

    const saved = saveVisualPrototypeState(ws, 'hbh-exhibition', {
      status: 'in_review',
      summary: '交互原型已生成，等待对话中微调定稿。',
    });
    assert.equal(saved.status, 'in_review');
    assert.equal(saved.customAuthored, true);

    // Calling buildUiMockPrototype must preserve the authored prototype instead of overwriting it.
    const built = buildUiMockPrototype(ws, 'hbh-exhibition');
    assert.equal(built.customAuthored, true);
    assert.equal(built.html, customHtml);
    assert.equal(
      readFileSync(join(protoDir, 'index.html'), 'utf8'),
      customHtml,
    );

    // Production frontend dispatch waits until confirmed, while prototype edits stay allowed.
    const reqCheck = requiresVisualPrototypeReview(ws, 'hbh-exhibition', [
      'src/app/exhibition.html',
    ]);
    assert.equal(reqCheck.required, true);
    assert.equal(reqCheck.approved, false);

    const blocked = checkFrontendPrototypeStage({
      instruction: '开始实现展厅前端页面',
      tool: 'thread_spawn',
      args: {botId: 'core-builder', targetFiles: ['src/app/exhibition.html']},
      workspacePath: ws,
      changeId: 'hbh-exhibition',
      prototypeApproved: false,
      hasCustomPrototype: true,
      language: 'zh-CN',
    });
    assert.ok(blocked && blocked.includes('前端原型阶段'));
    assert.ok(!blocked.includes('门禁') && !blocked.includes('20%'));

    const protoAllowed = checkFrontendPrototypeStage({
      instruction: '更新交互原型',
      tool: 'thread_spawn',
      args: {
        botId: 'core-builder',
        targetFiles: ['docs/changes/hbh-exhibition/prototype/index.html'],
      },
      workspacePath: ws,
      changeId: 'hbh-exhibition',
      prototypeApproved: false,
      hasCustomPrototype: true,
      language: 'zh-CN',
    });
    assert.equal(protoAllowed, null);

    // Natural chat confirmation immediately unblocks production frontend coding.
    assert.equal(isPrototypeConfirmedByUser('行，就按这个原型开始做吧'), true);
    const chatConfirmed = checkFrontendPrototypeStage({
      instruction: '行，就按这个原型开始做吧',
      tool: 'thread_spawn',
      args: {botId: 'core-builder', targetFiles: ['src/app/exhibition.html']},
      workspacePath: ws,
      changeId: 'hbh-exhibition',
      prototypeApproved: false,
      hasCustomPrototype: true,
      language: 'zh-CN',
    });
    assert.equal(chatConfirmed, null);

    const approved = saveVisualPrototypeState(ws, 'hbh-exhibition', {
      status: 'approved',
    });
    assert.equal(approved.status, 'approved');
    assert.ok(approved.approvedAt);
    assert.equal(
      readVisualPrototypeState(ws, 'hbh-exhibition').status,
      'approved',
    );
  } finally {
    rmSync(ws, {recursive: true, force: true});
  }
});

test('pragmatic delegation avoids formalistic worker spawn for single or overlapping tasks', () => {
  assert.equal(
    evaluateDelegationStrategy({
      readyTasks: [{id: 'T1', scope: ['src/a.ts']}],
    }).strategy,
    'direct',
  );
  assert.equal(
    evaluateDelegationStrategy({
      readyTasks: [
        {id: 'T1', scope: ['src/screen-map.js']},
        {id: 'T2', scope: ['src/screen-river.js']},
      ],
    }).strategy,
    'parallel_workers',
  );
  assert.equal(
    evaluateDelegationStrategy({
      readyTasks: [
        {id: 'T1', scope: ['src/shared.js']},
        {id: 'T2', scope: ['src/shared.js', 'src/other.js']},
      ],
    }).strategy,
    'direct',
  );
  assert.equal(
    evaluateDelegationStrategy({
      readyTasks: [
        {id: 'QA-1', scope: ['tests/visual.spec.mjs'], kind: 'verification'},
      ],
    }).strategy,
    'independent_review',
  );
});
