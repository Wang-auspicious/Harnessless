import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseNaturalBotEdit} from '../../src/shared/bot-chat.ts';

test('recognizes an explicit Chinese delivery without rewriting the goal', () => {
  const text =
    '我第一次用这个工具。请帮我做好一个工时小计：我给一组分钟数，返回总分钟数，没记录就是零。请交付 minutes.mjs，导出 totalMinutes；15 和 25 要合成 40。项目已经有 npm test，你安排好怎么做，完成后告诉我去哪里看。';
  assert.deepEqual(parseNaturalBotEdit(text), {
    kind: 'write',
    paths: ['minutes.mjs'],
    goal: text,
  });
  const multiple =
    '@coordinator 请修改 `./src/合计.ts`、`test\\合计.test.ts`。请创建 `README.md`。';
  assert.deepEqual(parseNaturalBotEdit(multiple), {
    kind: 'write',
    paths: ['src/合计.ts', 'test/合计.test.ts', 'README.md'],
    goal: multiple,
  });
  const coordinated = '请修改 README.md，并同步更新 CHANGELOG.md。';
  assert.deepEqual(parseNaturalBotEdit(coordinated), {
    kind: 'write',
    paths: ['README.md', 'CHANGELOG.md'],
    goal: coordinated,
  });
});

test('analysis, quoted instructions, and conditions authorize no edit', () => {
  for (const text of [
    '请分析 minutes.mjs 应该如何实现，只给建议。',
    '请分析这句：“请修改 minutes.mjs。请创建 test.mjs。”',
    '这句话是“第一种说法“参考方案”。请修改 minutes.mjs。还有说明”。',
    '请检查 "引号是\\"这里只是引用。请修改 minutes.mjs。"',
    '上一条回复写的是：\n请修改 minutes.mjs。',
    '> 请修改 minutes.mjs。',
    '```md\n请修改 minutes.mjs。\n```',
    '    请修改 minutes.mjs。',
    '假设已获得授权。请修改 minutes.mjs。',
    '如果分钟数有小数，请修改 minutes.mjs。',
    '请修改 minutes.mjs 是否可行？',
    '请修改 minutes.mjs？',
    '请只分析。请修改 minutes.mjs。',
    '/delegate-edit minutes.mjs -- Implement totalMinutes',
    '请修改 README.md。等我确认后再执行。',
    '请修改 README.md。先不要执行。',
    '请修改 README.md，先别动文件，只讨论方案。',
    '请修改 README.md。等我通知后再开始。',
    '用户的原话如下：\n请修改 README.md。',
    '同事转发给我的消息如下：\n请修改 README.md。',
    '甲项目还是乙项目还没决定。请修改 README.md。',
  ]) {
    assert.equal(parseNaturalBotEdit(text), null, text);
  }
});

test('asks for paths without taking a partial or ambiguous scope', () => {
  for (const text of [
    '请修改工时小计。',
    '请交付 minutes.mjs 或 counter.mjs。',
    '请交付 minutes.mjs、未命名的测试。',
    '请修改 minutes.mjs。请修改相关测试。',
    '请交付 minutes.mjs、C:\\Temp\\counter.mjs。',
    '请交付自己决定位置的实现。',
    '请修改 README.md。另一个改动是 CHANGELOG.md 也要同步更新。',
    '请修改 README.md。另一个改动是 docs/README.md 也要同步更新。',
    '请修改 README.md，并同步更新相关文档。',
  ]) {
    assert.equal(parseNaturalBotEdit(text), 'needs-file-scope', text);
  }
});

test('普通 Go 导入路径保留为需求上下文，不扩大写入授权', () => {
  for (const text of [
    '请新增 armor/stream_chunks_test.go。测试要从 filippo.io/age/armor 导入公开 API。',
    '请新增 armor/stream_chunks_test.go，导出所需内容时使用 filippo.io/age/armor。',
    '请新增 armor/stream_chunks_test.go。请读取 go.mod 确认导入路径。',
  ]) {
    assert.deepEqual(parseNaturalBotEdit(text), {
      kind: 'write',
      paths: ['armor/stream_chunks_test.go'],
      goal: text,
    });
  }
});
