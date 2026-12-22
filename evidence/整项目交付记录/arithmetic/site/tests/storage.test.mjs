import test from 'node:test';
import assert from 'node:assert/strict';
import { HISTORY_KEY, readHistory, saveRecord } from '../src/storage.mjs';

class MemoryStorage {
  data = new Map();
  get length() { return this.data.size; }
  key(index) { return [...this.data.keys()][index] ?? null; }
  getItem(key) { return this.data.has(key) ? this.data.get(key) : null; }
  setItem(key, value) { this.data.set(key, String(value)); }
  removeItem(key) { this.data.delete(key); }
}
const record = (id) => ({ id, completedAt: '2026-12-17T00:00:00.000Z', type: 'normal', questions: [], summary: { correctCount: 1, totalCount: 1, percentage: 100, wrongAnswers: [] } });

test('保存完成记录后可读取相同记录', async () => {
  const storage = new MemoryStorage();
  const entry = record('exercise-1');
  const saved = await saveRecord(entry, { storage });
  assert.equal(saved.ok, true);
  assert.deepEqual(readHistory({ storage }).records, [entry]);
});

test('无效 JSON 降级为空历史且不崩溃', () => {
  const storage = new MemoryStorage();
  storage.setItem(HISTORY_KEY, '{bad json');
  const result = readHistory({ storage });
  assert.deepEqual(result.records, []);
  assert.equal(result.ok, false);
});

test('存储读取或写入异常安全降级', async () => {
  const storage = { get length() { throw new Error('denied'); }, getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  assert.doesNotThrow(() => readHistory({ storage }));
  assert.equal(readHistory({ storage }).ok, false);
  const result = await saveRecord(record('unavailable'), { storage });
  assert.equal(result.ok, false);
  assert.deepEqual(result.records, []);
});

test('重复 ID 保存保持幂等且不产生副本', async () => {
  const storage = new MemoryStorage();
  await saveRecord(record('same-id'), { storage });
  const repeated = await saveRecord(record('same-id'), { storage });
  assert.equal(repeated.ok, true);
  assert.equal(repeated.duplicate, true);
  assert.equal(readHistory({ storage }).records.filter((item) => item.id === 'same-id').length, 1);
});

test('负例：独立历史校验器拒绝违反唯一 ID 不变量的输出', () => {
  const validator = (history) => {
    const ids = history.map((item) => item.id);
    assert.equal(new Set(ids).size, ids.length, 'history IDs must be unique');
  };
  const mutatedOutput = [record('x'), record('x')];
  assert.throws(() => validator(mutatedOutput), (error) => error?.code === 'ERR_ASSERTION');
});

test('persists and reads exercise history with safe storage failure handling', async () => {
  const storage = new MemoryStorage();
  const exerciseRecord = {
    id: 'exercise-history-1',
    completedAt: '2026-12-17T00:00:00.000Z',
    type: 'normal',
    questions: [{ a: 2, operation: '+', b: 3, answer: 5, userAnswer: 5, correct: true }],
    summary: { correctCount: 1, totalCount: 1, percentage: 100, wrongAnswers: [] },
  };
  const saved = await saveRecord(exerciseRecord, { storage });
  assert.equal(saved.ok, true);
  assert.deepEqual(readHistory({ storage }).records, [exerciseRecord]);

  const failingStorage = {
    get length() { return 0; },
    key() { return null; },
    getItem() { return null; },
    setItem() { throw new Error('storage is disabled'); },
  };
  const failed = await saveRecord(exerciseRecord, { storage: failingStorage });
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.records, []);
  assert.doesNotThrow(() => readHistory({ storage: failingStorage }));
});

test('skips malformed history records, warns, and preserves complete records including empty question lists', async () => {
  const storage = new MemoryStorage();
  const complete = record('complete-record');
  const emptyQuestions = { ...record('empty-questions'), questions: [] };
  storage.setItem(HISTORY_KEY, JSON.stringify([complete, { id: 'id-only' }, emptyQuestions]));

  const result = readHistory({ storage });
  assert.equal(result.ok, false);
  assert.ok(result.error);
  assert.deepEqual(result.records, [complete, emptyQuestions]);

  const mutatedOutput = [complete, { id: 'id-only' }];
  assert.throws(() => {
    assert.ok(mutatedOutput.every((item) => Array.isArray(item.questions) && item.summary));
  }, (error) => error?.code === 'ERR_ASSERTION');

  const saved = await saveRecord(record('new-record'), { storage });
  assert.equal(saved.ok, true);
  assert.deepEqual(readHistory({ storage }).records.map(({ id }) => id).sort(), ['complete-record', 'empty-questions', 'new-record']);
});
