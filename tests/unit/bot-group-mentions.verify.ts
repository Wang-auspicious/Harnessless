import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  botGroupMentions,
  botGroupOwnerTargets,
  botGroupReplyMentions,
} from '../../src/shared/bot-group-mentions.ts';

const members = [
  {id: 'pm-analyst', name: 'PM 需求 Bot'},
  {id: 'architect-lead', name: '架构与规格 Bot'},
  {id: 'independent-reviewer', name: '审校 Bot'},
  {id: 'pm-short', name: 'PM'},
];

test('botGroupMentions masks code blocks, inline code, blockquotes, quotes, and file paths', () => {
  const prose = [
    '```ts',
    'const x = "@PM 需求 Bot"; // @架构与规格 Bot',
    '```',
    'Inline `@审校 Bot` and quote "问一下 @PM 需求 Bot" and “@架构与规格 Bot”',
    '> @审校 Bot quoted line',
    'File ref @src/main/bots/bot-group-runtime.ts and @"docs/bots-and-bot-group-design.md"',
    '<quoted_room_history>@PM 需求 Bot earlier</quoted_room_history>',
    'Real call: @审校 Bot please check.',
  ].join('\n');

  const hits = botGroupMentions(prose, members, 'owner');
  assert.deepEqual(
    hits.filter(h => h.match === 'member').map(h => h.ids),
    [['independent-reviewer']],
  );
});

test('longer closing fences keep explicit group mentions outside code addressable', () => {
  const text = ['````md', '```', '@PM', '`````', '@审校 Bot 请检查'].join('\n');
  assert.deepEqual(botGroupOwnerTargets(text, members, 'all'), [
    'independent-reviewer',
  ]);

  const reply = ['~~~ts', '@PM', '~~~~', '@审校 Bot 请检查'].join('\r\n');
  assert.deepEqual(botGroupReplyMentions(reply, members, 'architect-lead'), [
    {id: 'independent-reviewer', start: 18},
  ]);
});

test('botGroupMentions handles Chinese no-space boundaries and longest-name precedence without ASCII gluing', () => {
  // Longest name wins over prefix "PM" AND ASCII-ending name immediately followed by CJK is valid
  const targets = botGroupOwnerTargets(
    '请 @PM 需求 Bot请核对接口，并与 @架构与规格 Bot、@审校 Bot共同评审',
    members,
    'mentions_only',
  );
  assert.deepEqual(targets, [
    'pm-analyst',
    'architect-lead',
    'independent-reviewer',
  ]);

  // ASCII word continuation must NOT match prefix "@PM" inside "@PMBot"
  const glued = botGroupOwnerTargets('@PMBot hello', members, 'mentions_only');
  assert.deepEqual(glued, []);
});

test('botGroupMentions rejects ambiguous duplicates and everyone clash', () => {
  const dupMembers = [
    {id: 'a', name: 'Reviewer'},
    {id: 'b', name: 'reviewer'},
    {id: 'c', name: 'Everyone'},
  ];
  const mentions = botGroupMentions(
    '@Reviewer and @everyone',
    dupMembers,
    'owner',
  );
  assert.equal(mentions[0]?.match, 'ambiguous');
  assert.equal(mentions[1]?.match, 'ambiguous');
  assert.deepEqual(
    botGroupOwnerTargets(
      '@Reviewer and @everyone',
      dupMembers,
      'mentions_only',
    ),
    [],
  );
});

test('botGroupReplyMentions ignores @everyone and never self-wakes the speaker', () => {
  const hits = botGroupReplyMentions(
    '@everyone 我完成了，@PM 需求 Bot 自己不重入，请 @架构与规格 Bot看看边界，再给 @审校 Bot。',
    members,
    'pm-analyst',
  );
  assert.deepEqual(
    hits.map(h => h.id),
    ['architect-lead', 'independent-reviewer'],
  );
});

test('botGroupMentions matches both display name and canonical bot id', () => {
  const mentions = botGroupMentions(
    '@pm-analyst @architect-lead 请核对需求变更',
    members,
  );
  assert.deepEqual(
    mentions.map(m => m.ids),
    [['pm-analyst'], ['architect-lead']],
  );
});

test('ambiguous addresses suppress all-mode broadcast and variable-length code spans mask targets', () => {
  const members = [
    {id: 'a', name: '架构'},
    {id: 'b', name: 'QA'},
    {id: 'c', name: 'QA'},
  ];
  assert.deepEqual(botGroupOwnerTargets('@QA', members, 'all'), []);
  assert.deepEqual(
    botGroupOwnerTargets('`` @QA `` @架构请检查', members, 'mentions_only'),
    ['a'],
  );
  assert.deepEqual(
    botGroupOwnerTargets('`` @架构 ``', members, 'mentions_only'),
    [],
  );
});
