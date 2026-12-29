import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIELD_LIMITS, TaskValidationError, createTaskService, deadlineStatus, groupTasks, validateTask
} from '../src/tasks.js';

process.env.TZ = 'Asia/Shanghai';
const NOW = '2026-12-22T10:00';
const NOW_ISO = '2026-12-22T02:00:00.000Z';
const T = {
  title: '线性代数作业', course: '数学', dueAt: '2026-12-24T10:00',
  priority: 'high', description: '完成习题'
};
const T2 = {
  title: '线代作业修订', course: '数学', dueAt: '2026-12-25T10:00',
  priority: 'medium', description: '完成第2章'
};

function fixture(initial = []) {
  const records = new Map(initial.map(task => [task.id, { ...task }]));
  const writes = [];
  let nextId = 0;
  let time = NOW;
  const storage = {
    async list() { return [...records.values()]; },
    async get(id) { return records.get(id); },
    async add(task) {
      if (records.has(task.id)) throw new Error('重复主键');
      writes.push('add');
      records.set(task.id, task);
    },
    async put(task) {
      writes.push('put');
      records.set(task.id, task);
    },
    async delete(id) {
      writes.push('delete');
      records.delete(id);
    }
  };
  const options = { clock: () => time, idFactory: () => `task-${++nextId}` };
  const open = () => createTaskService(storage, options);
  return { service: open(), open, storage, records, writes, setTime(value) { time = value; } };
}

// 独立预期由验收输入给出，不调用生产模块的排序或校验函数。
function assertPendingOrder(groups, expected) {
  assert.deepEqual(groups.pending.map(task => task.title), expected);
  assert.ok(groups.pending.every(task => task.completedAt === null));
  assert.ok(groups.completed.every(task => task.completedAt !== null));
  const ids = [...groups.pending, ...groups.completed].map(task => task.id);
  assert.equal(new Set(ids).size, ids.length);
}

test('AC-01 逻辑：T 新增、T2 编辑、完成与撤销、取消及确认删除', async () => {
  const { service, records, writes, open } = fixture();
  assert.deepEqual(await service.list(), { pending: [], completed: [] });
  const added = await service.add(T);
  const expected = {
    id: 'task-1', ...T, dueAt: '2026-12-24T02:00:00.000Z',
    createdAt: NOW_ISO, updatedAt: NOW_ISO, completedAt: null
  };
  assert.deepEqual(added, expected);
  assert.deepEqual([...records.values()], [expected]);
  assert.deepEqual(await service.list(), { pending: [expected], completed: [] });

  const edited = await service.edit(added.id, T2);
  const revised = { ...expected, ...T2, dueAt: '2026-12-25T02:00:00.000Z' };
  assert.deepEqual(edited, revised);
  assert.deepEqual([...records.values()], [revised]);
  assert.deepEqual(await open().list(), { pending: [revised], completed: [] });

  const done = await service.setCompleted(added.id, true);
  assert.deepEqual(done, { ...revised, completedAt: NOW_ISO });
  assert.deepEqual(await open().list(), { pending: [], completed: [done] });
  assert.equal(deadlineStatus(done, NOW), 'completed');
  assert.deepEqual(await service.setCompleted(added.id, false), revised);
  assert.deepEqual(await service.list(), { pending: [revised], completed: [] });

  assert.equal(await service.remove(added.id), false);
  assert.equal(await service.remove(added.id, false), false);
  assert.deepEqual([...records.values()], [revised]);
  assert.deepEqual(writes, ['add', 'put', 'put', 'put']);
  assert.equal(await service.remove(added.id, true), true);
  assert.equal(records.size, 0);
  assert.deepEqual(await open().list(), { pending: [], completed: [] });
  assert.deepEqual(writes, ['add', 'put', 'put', 'put', 'delete']);
});

test('AC-01 逻辑：无效新增及编辑关联字段错误且不写入，纠正后可保存', async () => {
  const invalid = [
    ['title', ''], ['title', '   '], ['dueAt', 'not-a-date'], ['dueAt', '2026-02-30T10:00'],
    ['dueAt', '2026-12-24T24:00'], ['priority', 'urgent'], ['course', 123], ['description', null]
  ];
  for (const field of ['title', 'course', 'description']) {
    const limit = FIELD_LIMITS[field];
    assert.ok(Number.isInteger(limit) && limit > 0);
    const boundary = '甲'.repeat(limit);
    assert.equal(validateTask({ ...T, [field]: boundary })[field], boundary);
    invalid.push([field, boundary + '甲']);
  }
  for (const [field, value] of invalid) {
    const { service, records, writes } = fixture();
    const bad = { ...T, [field]: value };
    const fieldError = error => error instanceof TaskValidationError &&
      typeof error.errors[field] === 'string' && error.errors[field].length > 0;
    await assert.rejects(service.add(bad), fieldError);
    assert.equal(records.size, 0);
    assert.deepEqual(writes, []);
    const original = await service.add(T);
    const snapshot = { ...original };
    await assert.rejects(service.edit(original.id, bad), fieldError);
    assert.deepEqual([...records.values()], [snapshot]);
    assert.deepEqual(writes, ['add']);
    const repaired = await service.edit(original.id, T2);
    assert.deepEqual(repaired, { ...snapshot, ...T2, dueAt: '2026-12-25T02:00:00.000Z' });
    assert.deepEqual([...records.values()], [repaired]);
  }
});

test('AC-01 逻辑：仅允许业务字段更新，保留原始文本、身份与完成时间', async () => {
  const { service, setTime, records } = fixture();
  const text = '<img src=x onerror=alert(1)>';
  const task = await service.add({ ...T, title: text, course: text, description: text });
  for (const field of ['title', 'course', 'description']) assert.equal(task[field], text);
  setTime('2026-12-22T11:00');
  const done = await service.setCompleted(task.id, true);
  assert.equal(done.completedAt, '2026-12-22T03:00:00.000Z');
  assert.equal(done.updatedAt, done.completedAt);
  setTime('2026-12-22T12:00');
  assert.deepEqual(await service.setCompleted(task.id, true), done);
  const result = await service.edit(task.id, { ...T2, id: 'other', createdAt: '', completedAt: null });
  assert.equal(result.id, task.id);
  assert.equal(result.createdAt, NOW_ISO);
  assert.equal(result.completedAt, done.completedAt);
  assert.equal(result.updatedAt, '2026-12-22T04:00:00.000Z');
  assert.deepEqual([...records.values()], [result]);
});

test('AC-01 逻辑：仓储拒绝写入时传播失败且原记录不变', async () => {
  const { service, storage, records } = fixture();
  const failure = new Error('事务中止');
  const reject = async () => { throw failure; };
  const originalAdd = storage.add;
  storage.add = reject;
  await assert.rejects(service.add(T), error => error === failure);
  assert.equal(records.size, 0);
  storage.add = originalAdd;
  const task = await service.add(T);
  const snapshot = { ...task };
  storage.put = reject;
  storage.delete = reject;
  await assert.rejects(service.edit(task.id, T2), error => error === failure);
  await assert.rejects(service.setCompleted(task.id, true), error => error === failure);
  await assert.rejects(service.remove(task.id, true), error => error === failure);
  assert.deepEqual([...records.values()], [snapshot]);
  assert.deepEqual(await service.list(), { pending: [snapshot], completed: [] });
});

const schedule = [
  ['H72', 'high', '2026-12-25T10:00'],
  ['L12', 'low', '2026-12-22T22:00'],
  ['M-1', 'medium', '2026-12-22T09:00'],
  ['H24', 'high', '2026-12-23T10:00']
];

async function addSchedule(service) {
  for (const [title, priority, dueAt] of schedule) {
    await service.add({ ...T, title, priority, dueAt });
  }
}

test('AC-02 逻辑：固定 2026-12-22T10:00，优先级、期限、48 小时边界及动态重排', async () => {
  const { service } = fixture();
  await addSchedule(service);
  const groups = await service.list();
  assertPendingOrder(groups, ['H24', 'H72', 'M-1', 'L12']);
  assert.deepEqual(groups.completed, []);
  assert.deepEqual(groups.pending.map(task => deadlineStatus(task, NOW)), ['soon', 'normal', 'overdue', 'soon']);

  const h48 = await service.add({ ...T, title: 'H48' });
  const plus = await service.add({ ...T, title: 'H48plus', dueAt: '2026-12-24T10:01' });
  assert.equal(deadlineStatus(h48, NOW), 'soon');
  assert.equal(deadlineStatus(plus, NOW), 'normal');
  assert.equal(deadlineStatus({ ...T, dueAt: NOW }, NOW), 'soon');
  assert.equal(deadlineStatus({ ...T, dueAt: '2026-12-22T09:59:59.999' }, NOW), 'overdue');
  assert.equal(deadlineStatus({ ...T, dueAt: '2026-12-24T10:00:00.001' }, NOW), 'normal');
  assertPendingOrder(await service.list(), ['H24', 'H48', 'H48plus', 'H72', 'M-1', 'L12']);

  const h72 = groups.pending.find(task => task.title === 'H72');
  await service.edit(h72.id, { ...T, title: 'H72', dueAt: '2026-12-22T11:00' });
  assertPendingOrder(await service.list(), ['H72', 'H24', 'H48', 'H48plus', 'M-1', 'L12']);
  const done = await service.setCompleted(h72.id, true);
  const final = await service.list();
  assertPendingOrder(final, ['H24', 'H48', 'H48plus', 'M-1', 'L12']);
  assert.deepEqual(final.completed, [done]);
  assert.equal(deadlineStatus(done, NOW), 'completed');
});

test('AC-02 逻辑：同级同期限按创建时间和 ID 排序，重新读取仍为 c、a、b', async () => {
  const input = ['b', 'a', 'c'].map(id => {
    const createdAt = id === 'c' ? '2026-12-20T08:00:00+08:00' : '2026-12-20T09:00:00+08:00';
    return { ...T, id, title: id, dueAt: '2026-12-23T10:00', createdAt, updatedAt: createdAt, completedAt: null };
  });
  const { service, open } = fixture(input);
  assert.deepEqual(groupTasks(input).pending.map(task => task.id), ['c', 'a', 'b']);
  assert.deepEqual(input.map(task => task.id), ['b', 'a', 'c']);
  assertPendingOrder(await service.list(), ['c', 'a', 'b']);
  assertPendingOrder(await open().list(), ['c', 'a', 'b']);
});

test('AC-02 反例：独立断言能拒绝被篡改的同优先级期限顺序', async () => {
  const { service } = fixture();
  await addSchedule(service);
  const output = await service.list();
  const expected = ['H24', 'H72', 'M-1', 'L12'];
  assertPendingOrder(output, expected);
  [output.pending[0], output.pending[1]] = [output.pending[1], output.pending[0]];
  assert.throws(() => assertPendingOrder(output, expected), { code: 'ERR_ASSERTION' });
  assertPendingOrder(await service.list(), expected);
});
