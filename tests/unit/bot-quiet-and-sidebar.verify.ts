import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  rankBotsBySignal,
  resolveCanonicalBotId,
} from '../../src/shared/bot-group.ts';
import {
  BOT_QUIET_MARKER,
  isQuietBotResult,
  quietBotAnswer,
  quietBotResultText,
} from '../../src/shared/bot-quiet-result.ts';
import {cleanThreadInstruction} from '../../src/shared/thread-conversation.ts';

test('quietBotAnswer suppresses NO_REPLY during streaming and settled turns while preserving normal text', () => {
  assert.equal(isQuietBotResult(BOT_QUIET_MARKER), true);
  assert.equal(isQuietBotResult('`NO_REPLY`'), true);
  assert.equal(isQuietBotResult('**NO_REPLY.**'), true);
  assert.equal(isQuietBotResult('Real finding.\nNO_REPLY'), false);
  assert.equal(quietBotResultText('Real finding.\nNO_REPLY'), 'Real finding.');

  // Streaming partial prefix is held back so raw NO_REPLY never flashes
  const partial = quietBotAnswer('NO_REP', {
    botAnswer: true,
    streaming: true,
    inAutomationTurn: false,
    inActingTurn: false,
  });
  assert.equal(partial.words, '');
  assert.equal(partial.quiet, false);

  const settledSilent = quietBotAnswer('NO_REPLY', {
    botAnswer: true,
    streaming: false,
    inAutomationTurn: false,
    inActingTurn: true,
  });
  assert.equal(settledSilent.quiet, true);
  assert.equal(settledSilent.words, '');
  assert.equal(settledSilent.nothingToReport, false);
});

test('cleanThreadInstruction completely removes legacy dispatch boilerplate including leading Chinese comma', () => {
  assert.equal(
    cleanThreadInstruction(
      '已派发线程「DiskSentry W0-4：实现单盘目录浏览」，小队正在独立工作区内推进。',
    ),
    '',
  );
  assert.equal(cleanThreadInstruction('，小队正在独立工作区内推进。'), '');
  assert.equal(
    cleanThreadInstruction(
      'Dispatched thread "DiskSentry W0-4". Working inside isolated scope.',
    ),
    '',
  );
  assert.equal(
    cleanThreadInstruction(
      '已派发只读分析「DiskSentry 审查」。\n\n检查单盘目录浏览接口边界',
    ),
    '检查单盘目录浏览接口边界',
  );
});

test('resolveCanonicalBotId normalizes legacy agent-* IDs and returns null for unknown bots to prevent orphans', () => {
  const known = new Set([
    'chief-supervisor',
    'pm-analyst',
    'architect-lead',
    'core-builder',
    'independent-critic',
    'qa-visual-verifier',
  ]);
  assert.equal(resolveCanonicalBotId('agent-pm', known), 'pm-analyst');
  assert.equal(resolveCanonicalBotId('agent-engineer', known), 'core-builder');
  assert.equal(
    resolveCanonicalBotId('agent-critic', known),
    'independent-critic',
  );
  assert.equal(resolveCanonicalBotId('agent-qa', known), 'qa-visual-verifier');
  assert.equal(resolveCanonicalBotId('deleted-custom-bot', known), null);

  const ranked = rankBotsBySignal([
    {id: 'idle', signal: null},
    {id: 'work', signal: 'working'},
    {id: 'unread', signal: 'unread'},
    {id: 'attn', signal: 'attention'},
  ]);
  assert.deepEqual(
    ranked.map(x => x.id),
    ['attn', 'unread', 'work', 'idle'],
  );
});
