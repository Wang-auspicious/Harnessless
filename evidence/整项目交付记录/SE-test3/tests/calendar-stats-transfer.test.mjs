import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTask, FIELD_LIMITS } from '../src/tasks.js';
import { createViews, localDay, monthDays, shiftMonth, tasksForDay, mountCalendar } from '../src/calendar.js';
import { aggregateStatistics, mountStatistics } from '../src/statistics.js';
import { createTransfer, mountTransfer, parseTasks, serializeTasks, replaceAtomically, PreviewConflict } from '../src/transfer.js';

process.env.TZ = 'Asia/Shanghai';
const now = new Date('2026-12-22T10:00:00+08:00');
const iso = value => new Date(value).toISOString();
const createdAt = iso('2026-12-15T08:00');
const input = { title: '线性代数作业', course: '数学', dueAt: '2026-12-24T10:00', priority: 'high', description: '完成习题' };
function record(id, changes = {}, completed = null) {
  const completedAt = completed && iso(completed);
  return { id, ...validateTask({ ...input, ...changes }), completedAt, createdAt, updatedAt: completedAt || createdAt };
}
const T = record('T');
const T2 = { ...record('T', { title: '线代作业修订', dueAt: '2026-12-25T10:00', priority: 'medium', description: '完成第2章' }), updatedAt: now.toISOString() };
const A = record('A', { title: 'A', course: '数学', dueAt: '2026-12-24T10:00', priority: 'medium', description: '安排A' });
const B = record('B', { title: 'B', course: '英语', dueAt: '2026-12-25T10:00', priority: 'medium', description: '安排B' });
const M1 = record('M1', { title: 'M1' }, '2026-12-22T09:00');
const M2 = record('M2', { title: 'M2', dueAt: '2026-12-25T10:00' });
const E1 = record('E1', { title: 'E1', course: '英语', dueAt: '2026-12-23T10:00' }, '2026-12-16T09:00');
const X = '<img src=x onerror=alert(1)>';

// 只实现模块使用的 DOM 接口；任何 HTML 解析入口均使断言失败。
class Node {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.dataset = {};
    this.style = {};
    this.attributes = {};
    this.events = new Map();
    this.text = '';
    this.disabled = false;
  }
  set innerHTML(value) { assert.fail(`HTML 解析：${value}`); }
  set outerHTML(value) { assert.fail(`HTML 替换：${value}`); }
  insertAdjacentHTML() { assert.fail('不得插入 HTML'); }
  set textContent(value) { this.children = []; this.text = String(value); }
  get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.text = ''; this.children = nodes; }
  setAttribute(name, value) {
    assert.doesNotMatch(name, /^on/i);
    this.attributes[name] = String(value);
  }
  addEventListener(name, handler) {
    const listeners = this.events.get(name) || [];
    listeners.push(handler);
    this.events.set(name, listeners);
  }
  async emit(name, detail) {
    for (const handler of this.events.get(name) || []) await handler({ detail, target: this });
  }
  async click() { if (!this.disabled) await this.emit('click'); }
  all() { return [this, ...this.children.flatMap(child => child.all())]; }
  getElementById(id) { return this.all().find(node => node.id === id); }
  createElement(tag) {
    assert.doesNotMatch(tag, /^(img|script|iframe|object|embed)$/i);
    return new Node(tag);
  }
}
function page() {
  const doc = new Node('document');
  for (const id of ['view-controls', 'additional-views', 'list-view', 'feedback', 'task-fields']) {
    const node = new Node('div');
    node.id = id;
    doc.append(node);
  }
  const views = createViews(doc);
  const calendar = mountCalendar(doc, views, now);
  const statistics = mountStatistics(doc, views, () => now);
  const change = tasks => doc.emit('study:tasks-changed', structuredClone(tasks));
  const cell = date => calendar.grid.children.find(node => node.dataset.date === date);
  return { doc, views, calendar, statistics, change, cell };
}

// 事务双缓冲：只在 complete 前提交；按请求顺序执行，允许首条 add 后中止。
function database(initial) {
  const state = {
    rows: structuredClone(initial), writes: 0, aborts: 0, operations: [], failRead: false, failAfterFirst: false,
    async list() {
      if (state.failRead) throw new Error('读取失败');
      return structuredClone(state.rows);
    },
    transaction(name, mode) {
      assert.equal(name, 'tasks');
      assert.equal(mode, 'readwrite');
      state.writes++;
      let draft = structuredClone(state.rows);
      let aborted = false;
      let added = 0;
      const queue = [];
      const store = {
        getAll() {
          const request = {};
          queue.push(() => {
            state.operations.push('read');
            request.result = structuredClone(draft);
            request.onsuccess();
          });
          return request;
        },
        clear() { queue.push(() => { state.operations.push('clear'); draft = []; }); },
        add(row) {
          queue.push(() => {
            state.operations.push(`add:${row.id}`);
            draft.push(structuredClone(row));
            if (++added === 1 && state.failAfterFirst) tx.abort();
          });
        }
      };
      const tx = {
        objectStore(key) { assert.equal(key, 'tasks'); return store; },
        abort() { aborted = true; }
      };
      queueMicrotask(() => {
        while (!aborted && queue.length) queue.shift()();
        if (aborted) {
          state.aborts++;
          tx.onabort();
        } else {
          state.rows = draft;
          tx.oncomplete();
        }
      });
      return tx;
    }
  };
  return state;
}
function exchange(initial) {
  const db = database(initial);
  const ui = page();
  const downloads = [];
  const replace = (baseline, tasks) => replaceAtomically(db, baseline, tasks);
  const controls = mountTransfer(ui.doc, { repository: db, refresh: async () => ui.change(await db.list()) }, {
    replace, download: (_, text) => downloads.push(text)
  });
  async function choose(text) {
    controls.input.files = [{ text: async () => text }];
    await controls.input.emit('change');
  }
  const confirm = () => ui.doc.getElementById('confirm-import');
  return { ...ui, ...controls, db, downloads, choose, confirm, replace };
}
function assertSnapshot(actual, expected) {
  const sorted = rows => [...rows].sort((a, b) => a.id.localeCompare(b.id));
  assert.equal(actual.length, expected.length);
  assert.deepEqual(sorted(actual).map(row => row.id), sorted(expected).map(row => row.id));
  assert.deepEqual(sorted(actual), sorted(expected));
}
function assertWeek(output, expected) {
  assert.deepEqual(output.week.map(day => day.date), [16, 17, 18, 19, 20, 21, 22].map(day => `2026-12-${day}`));
  assert.deepEqual(output.week.map(day => day.count), expected);
}

test('AC-03：月历点击 24、25、26 日，列表切换不修改 A/B；跨 UTC 日按本地归组', async () => {
  const ui = page();
  const rows = structuredClone([A, B]);
  await ui.change(rows);
  await ui.doc.getElementById('show-calendar').click();
  assert.equal(ui.calendar.panel.hidden, false);
  assert.equal(ui.doc.getElementById('list-view').hidden, true);
  for (const [day, titles] of [[24, ['A']], [25, ['B']], [26, []]]) {
    const cell = ui.cell(`2026-12-${day}`);
    assert.equal(cell.dataset.count, String(titles.length));
    await cell.click();
    assert.deepEqual(ui.calendar.agenda.all().filter(n => n.tag === 'h4').map(n => n.textContent), titles);
    if (!titles.length) assert.match(ui.calendar.agenda.textContent, /暂无任务/);
  }
  await ui.doc.getElementById('show-list').click();
  assert.equal(ui.calendar.panel.hidden, true);
  assert.equal(ui.doc.getElementById('list-view').hidden, false);
  assertSnapshot(rows, [A, B]);
  const early = { ...A, dueAt: iso('2026-12-24T00:30') };
  assert.equal(early.dueAt, '2026-12-23T16:30:00.000Z');
  await ui.change([early, B]);
  await ui.doc.getElementById('show-calendar').click();
  await ui.cell('2026-12-23').click();
  assert.match(ui.calendar.agenda.textContent, /暂无任务/);
  await ui.cell('2026-12-24').click();
  assert.equal(ui.calendar.agenda.all().find(n => n.tag === 'h4').textContent, 'A');
  assert.deepEqual(tasksForDay([early, B], '2026-12-24'), [early]);
});

test('AC-03：闰年、月末截断、跨年及星期位置', () => {
  assert.equal(monthDays('2024-02-01T12:00', []).length, 29);
  assert.equal(monthDays('2026-02-01T12:00', []).length, 28);
  assert.equal(monthDays(now, [A, B])[0].weekday, 2);
  assert.equal(localDay(shiftMonth('2024-01-31T12:00', 1)), '2024-02-29');
  assert.equal(localDay(shiftMonth('2026-12-31T12:00', 1)), '2027-01-31');
  assert.equal(localDay(shiftMonth('2026-01-01T12:00', -1)), '2025-12-01');
});

test('AC-04：实际导入 M1/M2/E1 后生成三项图形，完成、撤销、改课及七日边界', async () => {
  const ui = exchange([]);
  const rows = [M1, M2, E1];
  assert.equal(aggregateStatistics([], now).rate, null);
  assert.match(ui.statistics.textContent, /暂无任务/);
  assert.doesNotMatch(ui.statistics.textContent, /NaN|Infinity/);
  await ui.choose(serializeTasks(rows));
  assertSnapshot(ui.db.rows, []);
  await ui.confirm().click();
  await ui.doc.getElementById('show-statistics').click();
  assert.equal(ui.statistics.hidden, false);
  const output = aggregateStatistics(ui.db.rows, now);
  assert.equal(output.rate, 2 / 3);
  assert.deepEqual(output.courses, [{ course: '数学', count: 2 }, { course: '英语', count: 1 }]);
  assertWeek(output, [1, 0, 0, 0, 0, 0, 1]);
  const progress = () => ui.statistics.all().filter(n => n.tag === 'progress').map(n => [n.value, n.max]);
  const heights = () => ui.statistics.all().filter(n => n.className === 'week-bar').map(n => n.style.height);
  assert.deepEqual(progress(), [[2, 3], [2, 3], [1, 3]]);
  assert.deepEqual(heights(), ['100%', '0%', '0%', '0%', '0%', '0%', '100%']);
  assert.match(ui.doc.getElementById('completion-chart').textContent, /2\/3/);
  const done = { ...M2, completedAt: now.toISOString(), updatedAt: now.toISOString() };
  await ui.change([M1, done, E1]);
  assert.deepEqual(progress(), [[3, 3], [2, 3], [1, 3]]);
  assert.equal(heights()[0], '50%');
  assertWeek(aggregateStatistics([M1, done, E1], now), [1, 0, 0, 0, 0, 0, 2]);
  await ui.change(rows);
  assert.deepEqual(progress(), [[2, 3], [2, 3], [1, 3]]);
  await ui.change([M1, { ...M2, course: '英语' }, E1]);
  assert.deepEqual(progress(), [[2, 3], [1, 3], [2, 3]]);
  const earlier = { ...E1, completedAt: iso('2026-12-15T09:00'), updatedAt: iso('2026-12-15T09:00') };
  await ui.choose(serializeTasks([M1, M2, earlier]));
  await ui.confirm().click();
  assertWeek(aggregateStatistics(ui.db.rows, now), [0, 0, 0, 0, 0, 0, 1]);
  assert.equal(heights()[0], '0%');
  const midnight = { ...M1, completedAt: '2026-12-21T16:30:00Z' };
  assertWeek(aggregateStatistics([midnight], now), [0, 0, 0, 0, 0, 0, 1]);
});

test('AC-04：独立断言拒绝被篡改的七日输出', () => {
  const output = aggregateStatistics([M1, M2, E1], now);
  const expected = [1, 0, 0, 0, 0, 0, 1];
  assertWeek(output, expected);
  output.week[0].count = 0;
  assert.throws(() => assertWeek(output, expected), { code: 'ERR_ASSERTION' });
});

test('AC-05：真实导出格式、预览前不写入、确认后完整还原及导出读取失败恢复', async () => {
  const source = exchange([T]);
  await source.exportButton.click();
  assert.match(source.status.textContent, /导出成功/);
  assert.equal(source.downloads.length, 1);
  const text = source.downloads[0];
  const data = JSON.parse(text);
  assert.ok(Number.isInteger(data.version));
  assertSnapshot(data.tasks, [T]);
  assertSnapshot(parseTasks(text), [T]);
  const target = exchange([]);
  await target.choose(text);
  assert.match(target.preview.textContent, /线性代数作业/);
  assert.equal(target.db.writes, 0);
  assertSnapshot(target.db.rows, []);
  await target.confirm().click();
  assert.match(target.status.textContent, /导入成功/);
  assertSnapshot(await target.db.list(), [T]);
  assert.equal(target.cell('2026-12-24').dataset.count, '1');
  assert.match(target.statistics.textContent, /数学 1/);
  source.db.failRead = true;
  await source.exportButton.click();
  assert.match(source.status.textContent, /导出失败/);
  assert.doesNotMatch(source.status.textContent, /成功/);
  assert.equal(source.downloads.length, 1);
  assertSnapshot(source.db.rows, [T]);
  source.db.failRead = false;
  await source.exportButton.click();
  assert.equal(source.downloads.length, 2);
  assertSnapshot(parseTasks(source.downloads[1]), [T]);
});

test('AC-06：无效 JSON、版本、字段、重复 ID 和时间均使旧预览失效且不写入', async () => {
  const ui = exchange([T]);
  const valid = serializeTasks([A, B]);
  const cases = [
    data => { data.version = 'unsupported'; },
    data => { delete data.tasks[0].title; },
    data => { data.tasks[0].title = ''; },
    data => { data.tasks[1].id = data.tasks[0].id; },
    data => { data.tasks[0].dueAt = 'not-a-date'; },
    data => { data.tasks[1].completedAt = 'not-a-date'; },
    data => { data.tasks[0].priority = 'urgent'; },
    data => { data.tasks[0].createdAt = '2026-02-30T00:00'; },
    data => { data.tasks[1].updatedAt = null; },
    data => { data.tasks[0].id = ' '; },
    data => { data.tasks[0].course = 42; },
    data => { data.tasks = {}; },
    ...Object.entries(FIELD_LIMITS).map(([key, limit]) => data => { data.tasks[0][key] = '甲'.repeat(limit + 1); })
  ];
  const invalid = ['{', ...cases.map(mutate => {
    const data = JSON.parse(valid);
    mutate(data);
    return JSON.stringify(data);
  })];
  for (const text of invalid) {
    await ui.choose(valid);
    assert.ok(ui.confirm());
    await ui.choose(text);
    assert.match(ui.status.textContent, /导入失败/);
    assert.doesNotMatch(ui.status.textContent, /成功/);
    assert.equal(ui.preview.hidden, true);
    assert.equal(ui.confirm(), undefined);
    assert.equal(ui.db.writes, 0);
    assertSnapshot(await ui.db.list(), [T]);
  }
  ui.input.files = [{ text: async () => { throw new Error('文件不可读'); } }];
  await ui.input.emit('change');
  assert.match(ui.status.textContent, /失败/);
  assert.equal(ui.confirm(), undefined);
  ui.db.failRead = true;
  await ui.choose(valid);
  assert.match(ui.status.textContent, /失败/);
  assert.equal(ui.confirm(), undefined);
  assertSnapshot(ui.db.rows, [T]);
});

test('AC-06：取消保留 T，单事务清除并写入 A 后中止，完整回滚且无成功提示', async () => {
  const ui = exchange([T]);
  await ui.change([T]);
  const text = serializeTasks([A, B]);
  await ui.choose(text);
  assert.match(ui.preview.textContent, /删除现有 1 项任务，替换为以下 2 项任务/);
  assert.deepEqual(ui.preview.all().filter(n => n.tag === 'h4').map(n => n.textContent), ['A', 'B']);
  await ui.doc.getElementById('cancel-import').click();
  assert.equal(ui.confirm(), undefined);
  assert.equal(ui.db.writes, 0);
  assertSnapshot(ui.db.rows, [T]);
  await ui.choose(text);
  ui.db.failAfterFirst = true;
  await ui.confirm().click();
  assert.equal(ui.db.writes, 1);
  assert.equal(ui.db.aborts, 1);
  assert.deepEqual(ui.db.operations, ['read', 'clear', 'add:A']);
  assertSnapshot(await ui.db.list(), [T]);
  assert.match(ui.status.textContent, /导入失败/);
  assert.doesNotMatch(ui.status.textContent, /成功/);
  assert.equal(ui.confirm(), undefined);
  assert.equal(ui.cell('2026-12-25').dataset.count, '0');
  const reloaded = page();
  await reloaded.change(await ui.db.list());
  await reloaded.cell('2026-12-24').click();
  assert.match(reloaded.calendar.agenda.textContent, /线性代数作业/);
});

for (const [operation, latest] of [['新增 B', [T, B]], ['编辑 T 为 T2', [T2]], ['删除 T', []]]) {
  test(`AC-06：并发${operation}，事务拒绝旧确认、同页失效、重新预览才能替换`, async () => {
    const ui = exchange([T]);
    const text = serializeTasks([A, B]);
    await ui.choose(text);
    const stale = ui.confirm();
    ui.db.rows = structuredClone(latest);
    const committed = await ui.db.list();
    assertSnapshot(committed, latest);
    await stale.click();
    assert.equal(ui.db.writes, 1);
    assert.equal(ui.db.aborts, 1);
    assert.deepEqual(ui.db.operations, ['read']);
    assert.match(ui.status.textContent, /数据已变化.*重新.*预览.*确认/);
    assert.doesNotMatch(ui.status.textContent, /成功/);
    assertSnapshot(await ui.db.list(), committed);
    assert.equal(ui.confirm(), undefined);
    assert.equal(stale.disabled, true);
    await stale.click();
    assert.equal(ui.db.writes, 1);
    assertSnapshot(await ui.db.list(), committed);
    assert.doesNotMatch(ui.status.textContent, /成功/);
    await ui.change(await ui.db.list());
    assertSnapshot(await ui.db.list(), latest);
    await ui.choose(text);
    assert.match(ui.preview.textContent, new RegExp(`现有 ${latest.length} 项`));
    assertSnapshot(await ui.db.list(), latest);
    await ui.confirm().click();
    assert.equal(ui.db.writes, 2);
    assert.deepEqual(ui.db.operations, ['read', 'read', 'clear', 'add:A', 'add:B']);
    assertSnapshot(await ui.db.list(), [A, B]);
    assert.match(ui.status.textContent, /导入成功/);
    assert.equal(ui.cell('2026-12-24').dataset.count, '1');
    assert.equal(ui.cell('2026-12-25').dataset.count, '1');
    assert.match(ui.statistics.textContent, /数学 1/);
    assert.match(ui.statistics.textContent, /英语 1/);
  });
}

test('AC-06：预览副本不可篡改待写内容，冲突令牌不能复用，迟到的读取不能恢复旧预览', async () => {
  const db = database([T]);
  const transfer = createTransfer(db, (baseline, rows) => replaceAtomically(db, baseline, rows));
  const text = serializeTasks([A, B]);
  const first = await transfer.preview(text);
  db.rows[0].description = '并发修改';
  await assert.rejects(transfer.confirm(first.token), PreviewConflict);
  await assert.rejects(transfer.confirm(first.token), /重新预览/);
  assert.equal(db.writes, 1);
  const second = await transfer.preview(text);
  second.tasks[0].title = '篡改';
  await transfer.confirm(second.token);
  assertSnapshot(db.rows, [A, B]);
  const ui = exchange([T]);
  let release;
  ui.input.files = [{ text: () => new Promise(resolve => { release = resolve; }) }];
  const waiting = ui.input.emit('change');
  await ui.choose('{');
  release(text);
  await waiting;
  assert.equal(ui.confirm(), undefined);
  assert.match(ui.status.textContent, /失败/);
  assertSnapshot(ui.db.rows, [T]);
});

test('AC-07：手填和合法导入的名称、课程、描述在预览、月历及统计中始终为原始纯文本', async () => {
  const unsafe = record('T', { title: X, course: X, description: X });
  function assertText(root, count) {
    assert.equal(root.all().filter(node => node.children.length === 0 && node.textContent === X).length, count);
    assert.equal(root.all().some(node => node.tag === 'img' || node.tag === 'script'), false);
    for (const node of root.all()) assert.equal(Object.keys(node.attributes).some(key => /^on/i.test(key)), false);
  }
  for (const manual of [true, false]) {
    const ui = exchange(manual ? [unsafe] : []);
    let text;
    if (manual) {
      await ui.change([unsafe]);
      await ui.cell('2026-12-24').click();
      assertText(ui.calendar.agenda, 3);
      assertText(ui.statistics, 1);
      await ui.exportButton.click();
      text = ui.downloads[0];
    } else {
      const data = JSON.parse(serializeTasks([T]));
      Object.assign(data.tasks[0], { title: X, course: X, description: X });
      text = JSON.stringify(data);
    }
    await ui.choose(text);
    assertText(ui.preview, 3);
    await ui.confirm().click();
    assertSnapshot(await ui.db.list(), [unsafe]);
    await ui.cell('2026-12-24').click();
    assertText(ui.calendar.agenda, 3);
    assertText(ui.statistics, 1);
    const reloaded = exchange(await ui.db.list());
    await reloaded.change(await reloaded.db.list());
    await reloaded.cell('2026-12-24').click();
    assertText(reloaded.calendar.agenda, 3);
    assertText(reloaded.statistics, 1);
    await reloaded.choose(text);
    assertText(reloaded.preview, 3);
    assertSnapshot(await reloaded.db.list(), [unsafe]);
  }
});
