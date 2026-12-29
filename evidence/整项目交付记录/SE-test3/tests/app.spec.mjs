import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';

const desktop = { width: 1280, height: 800 };
const narrow = { width: 375, height: 812 };
const now = '2026-12-22T02:00:00.000Z';
const iso = local => new Date(`${local}+08:00`).toISOString();
const T = { title: '线性代数作业', course: '数学', dueAt: '2026-12-24T10:00', priority: 'high', description: '完成习题' };
const T2 = { ...T, title: '线代作业修订', dueAt: '2026-12-25T10:00', priority: 'medium', description: '完成第2章' };
const A = { ...T, title: 'A', priority: 'medium', description: '安排A' };
const B = { ...T2, title: 'B', course: '英语', description: '安排B' };
const X = '<img src=x onerror=alert(1)>';
const dbName = 'smart-study-task-manager';
let server, entry;
const contexts = new Set();
const failures = new Map();

test.describe.configure({ mode: 'default', timeout: 120000 });
test.use({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } } : process.platform === 'win32' ? { channel: 'msedge' } : {}) });

test.beforeAll(async () => {
  server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    if (req.method !== 'GET' || !/^\/(index\.html|src\/(app|calendar|db|statistics|tasks|transfer)\.js|src\/styles\.css)$/.test(path)) {
      res.writeHead(404).end(); return;
    }
    try {
      const bytes = await readFile(path.slice(1));
      const type = path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html';
      res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' });
      res.end(bytes);
    } catch { res.writeHead(404).end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  entry = `http://127.0.0.1:${server.address().port}/index.html`;
});
test.afterEach(async () => {
  const errors = [...failures.values()].flat();
  await Promise.all([...contexts].map(context => context.close()));
  contexts.clear(); failures.clear();
  expect(errors).toEqual([]);
});
test.afterAll(async () => {
  if (server?.listening) await new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
});

async function open(context) {
  const page = await context.newPage();
  await page.goto(entry);
  await expect(page.locator('#save-task')).toBeEnabled();
  return page;
}
async function fresh(browser, viewport = desktop, init) {
  const context = await browser.newContext({ viewport, timezoneId: 'Asia/Shanghai', colorScheme: 'light', serviceWorkers: 'block', acceptDownloads: true });
  contexts.add(context);
  const errors = [];
  failures.set(context, errors);
  context.on('page', page => {
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', async dialog => { errors.push(dialog.message()); await dialog.dismiss(); });
  });
  await context.exposeFunction('reportStudyError', message => errors.push(message));
  await context.addInitScript(() => {
    window.addEventListener('unhandledrejection', event => window.reportStudyError(String(event.reason)));
  });
  await context.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === new URL(entry).origin && req.method() === 'GET' && ['document', 'script', 'stylesheet'].includes(req.resourceType())) return route.continue();
    if (url.protocol === 'blob:' || url.protocol === 'data:') return route.continue();
    errors.push(`${req.method()} ${req.url()}`);
    return route.abort();
  });
  if (init) await context.addInitScript(init);
  await context.clock.setFixedTime(new Date(now));
  const page = await open(context);
  await expect(page.locator('#import-file')).toBeAttached();
  return page;
}
async function reload(p) {
  await p.reload();
  await expect(p.locator('#import-file')).toBeAttached();
  await expect(p.locator('#save-task')).toBeEnabled();
}
const ordered = records => [...records].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
async function snapshot(p) {
  return p.evaluate(name => new Promise((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('tasks', 'readonly');
      const read = tx.objectStore('tasks').getAll();
      tx.oncomplete = () => { db.close(); resolve(read.result); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }), dbName);
}
async function unchanged(p, records) {
  const actual = await snapshot(p);
  expect(actual).toHaveLength(records.length);
  expect(actual.map(row => row.id)).toEqual(ordered(records).map(row => row.id));
  expect(actual).toEqual(ordered(records));
}
function record(task, id) {
  return { ...task, id, dueAt: iso(task.dueAt), completedAt: null, createdAt: now, updatedAt: now };
}
const card = (p, title, area = '#list-view') => p.locator(`${area} .task-card`).filter({ has: p.getByRole('heading', { name: title, exact: true }) });
async function fields(p, task) {
  for (const [key, value] of Object.entries(task)) {
    if (key === 'priority') await p.locator('#priority').selectOption(value);
    else await p.locator(`#${key}`).fill(value);
  }
}
async function save(p, task) {
  await fields(p, task);
  await p.locator('#save-task').click();
  await expect(p.locator('#feedback')).toHaveText('保存成功');
  await expect(card(p, task.title)).toBeVisible();
  await expect(p.locator('#title')).toHaveValue('');
}
async function edit(p, original, task) {
  await card(p, original.title).getByRole('button', { name: '编辑' }).click();
  await expect(p.locator('#form-heading')).toHaveText('编辑任务');
  await save(p, task);
}
async function details(p, task, id) {
  const item = card(p, task.title);
  await expect(item).toBeVisible();
  await expect(item.locator('.task-title')).toHaveText(task.title);
  if (id) await expect(item).toHaveAttribute('data-id', id);
  const values = { course: task.course, dueAt: task.dueAt.replace('T', ' '), priority: { high: '高', medium: '中', low: '低' }[task.priority], description: task.description };
  for (const [key, value] of Object.entries(values)) {
    const field = item.locator(`[data-field=${key}]`);
    await expect(field).toBeVisible(); await expect(field).toHaveText(value);
  }
}
async function single(p, task, saved) {
  await expect(p.locator('#list-view .task-card')).toHaveCount(1);
  const rows = await snapshot(p);
  expect(rows).toHaveLength(1);
  expect(rows[0].id).toMatch(/\S/);
  expect(rows[0]).toEqual(record(task, saved?.id ?? rows[0].id));
  await details(p, task, rows[0].id);
  return rows[0];
}
async function toggle(p, title, complete = true) {
  await card(p, title).getByRole('button', { name: complete ? '完成' : '撤销完成', exact: true }).click();
  await expect(card(p, title, complete ? '#completed' : '#pending')).toBeVisible();
  await expect(card(p, title, complete ? '#pending' : '#completed')).toHaveCount(0);
}
async function deletion(p, title) {
  await card(p, title).getByRole('button', { name: '删除', exact: true }).click();
  await expect(p.locator('#delete-dialog')).toBeVisible();
  await expect(p.locator('#delete-message')).toContainText(title);
  await expect(card(p, title)).toBeVisible();
}
async function show(p, name) {
  await p.locator(`#show-${name}`).click();
  await expect(p.locator(`#${name}-view`)).toBeVisible();
  await expect(p.locator(`#show-${name}`)).toHaveAttribute('aria-pressed', 'true');
}
const day = (p, n) => p.locator(`button.calendar-day[data-date='2026-12-${n}']`);
async function agenda(p, n, titles) {
  await day(p, n).click();
  const panel = p.locator(`#day-agenda[data-date='2026-12-${n}']`);
  await expect(panel).toBeVisible();
  await expect(panel.locator('.task-title')).toHaveText(titles);
  for (const title of titles) await expect(panel.getByText(title, { exact: true }).first()).toBeVisible();
  if (!titles.length) await expect(panel.locator('.empty')).toHaveText('当天暂无任务');
}
async function progress(bar, value, max) {
  await expect(bar).toBeVisible();
  await expect(bar).toHaveJSProperty('value', value);
  await expect(bar).toHaveJSProperty('max', max);
  const geometry = await bar.evaluate(el => ({ width: el.offsetWidth, height: el.offsetHeight, ratio: el.position, appearance: getComputedStyle(el).appearance }));
  expect(geometry.width).toBeGreaterThan(0); expect(geometry.height).toBeGreaterThan(0);
  expect(geometry.appearance).not.toBe('none');
  expect(geometry.ratio).toBeCloseTo(value / max, 5);
}
async function stats(p, done, courses, week) {
  await show(p, 'statistics');
  const total = Object.values(courses).reduce((sum, n) => sum + n, 0);
  await expect(p.locator('#completion-chart p')).toHaveText(`${done}/${total}`);
  await progress(p.locator('#completion-chart progress'), done, total);
  await expect(p.locator('.course-row')).toHaveCount(Object.keys(courses).length);
  for (const [course, count] of Object.entries(courses)) {
    const row = p.locator('.course-row').filter({ has: p.getByText(course, { exact: true }) });
    await expect(row.locator('.course-label')).toBeVisible();
    await expect(row.locator('span').last()).toHaveText(String(count));
    await progress(row.locator('progress'), count, total);
  }
  if (week) {
    const columns = p.locator('#week-chart .week-column');
    await expect(columns).toHaveCount(7);
    let lastX = -1;
    for (const [i, count] of week.entries()) {
      const column = columns.nth(i);
      await expect(column).toHaveAttribute('data-date', `2026-12-${16 + i}`);
      await expect(column.locator('small')).toHaveText(`12/${16 + i}`);
      await expect(column.locator('span')).toHaveText(String(count));
      const track = column.locator('.week-track');
      await expect(track).toBeVisible();
      const box = await track.boundingBox();
      expect(box.x).toBeGreaterThan(lastX); lastX = box.x;
      expect(box.height).toBeGreaterThan(0);
      const bar = column.locator('.week-bar');
      const shape = await bar.evaluate(el => ({ height: el.getBoundingClientRect().height, width: el.offsetWidth, fill: getComputedStyle(el).backgroundColor, track: getComputedStyle(el.parentElement).backgroundColor }));
      expect(shape.width).toBeGreaterThan(0);
      expect(shape.height / box.height).toBeCloseTo(count / Math.max(1, ...week), 2);
      if (count) { await expect(bar).toBeVisible(); expect(shape.fill).not.toBe(shape.track); expect(shape.fill).not.toBe('rgba(0, 0, 0, 0)'); }
    }
  }
  await show(p, 'list');
}
async function download(p) {
  const pending = p.waitForEvent('download');
  await p.locator('#export-json').click();
  const file = await pending;
  await expect(p.locator('#transfer-status')).toHaveText('导出成功');
  expect(await file.failure()).toBeNull();
  const stream = await file.createReadStream();
  const chunks = [];
  for await (const part of stream) chunks.push(part);
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  expect(data.version).toEqual(expect.any(Number));
  expect(data.version).toBeGreaterThan(0);
  expect(Array.isArray(data.tasks)).toBe(true);
  await unchanged(p, data.tasks);
  return data;
}
async function choose(p, data) {
  await p.locator('#import-file').setInputFiles({ name: 'tasks.json', mimeType: 'application/json', buffer: Buffer.from(typeof data === 'string' ? data : JSON.stringify(data)) });
}
async function preview(p, data, before) {
  await choose(p, data);
  const panel = p.locator('#import-preview');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.task-title')).toHaveText(data.tasks.map(row => row.title));
  await expect(panel.locator(':scope > p')).toContainText(`删除现有 ${before.length} 项任务，替换为以下 ${data.tasks.length} 项任务`);
  await expect(p.locator('#confirm-import')).toBeEnabled();
  await unchanged(p, before);
}
async function confirm(p, data) {
  await p.locator('#confirm-import').click();
  await expect(p.locator('#transfer-status')).toContainText('导入成功');
  await expect(p.locator('#import-preview')).toBeHidden();
  await unchanged(p, data.tasks);
}
async function rejected(p, key) {
  const input = p.locator(`#${key}`);
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(input).toHaveAttribute('aria-describedby', `${key}-error`);
  const message = p.locator(`#${key}-error`);
  await expect(message).toHaveAttribute('role', 'alert');
  await expect(message).toBeVisible(); await expect(message).toHaveText(/\S/);
  await expect(input).toHaveAccessibleDescription(await message.innerText());
  await expect(p.locator('#feedback')).toBeEmpty();
}

test('AC-01 课程作业全流程与字段校验', async ({ browser }) => {
  const p = await fresh(browser);
  await unchanged(p, []);
  await save(p, T);
  const first = await single(p, T);
  await stats(p, 0, { 数学: 1 });
  await edit(p, T, T2);
  const revised = await single(p, T2, first);
  await expect(p.locator('#list-view')).not.toContainText(T.title);
  await expect(p.locator('#list-view')).not.toContainText(T.description);
  await reload(p); await single(p, T2, first);
  await toggle(p, T2.title);
  await expect(p.locator('#completed [data-field=completedAt]')).toHaveAttribute('data-iso', now);
  await unchanged(p, [{ ...revised, completedAt: now }]);
  await stats(p, 1, { 数学: 1 });
  await toggle(p, T2.title, false);
  await expect(p.locator('[data-field=completedAt]')).toHaveCount(0);
  await unchanged(p, [revised]); await stats(p, 0, { 数学: 1 });
  await deletion(p, T2.title); await unchanged(p, [revised]);
  await p.locator('#cancel-delete').click();
  await expect(p.locator('#delete-dialog')).toBeHidden(); await single(p, T2, first);
  await deletion(p, T2.title); await p.locator('#confirm-delete').click();
  await expect(p.locator('#feedback')).toHaveText('删除成功');
  await expect(p.locator('.task-card')).toHaveCount(0); await unchanged(p, []);
  await reload(p); await expect(p.locator('.task-card')).toHaveCount(0); await unchanged(p, []);
  const invalid = [['title', ''], ['dueAt', 'not-a-date'], ['priority', 'urgent']];
  for (const [key, limit] of [['title', 100], ['course', 60], ['description', 2000]]) {
    await expect(p.locator(`#${key}`)).toHaveJSProperty('maxLength', limit);
    invalid.push([key, '甲'.repeat(limit + 1)]);
  }
  for (const editing of [false, true]) {
    if (editing) { await save(p, T); await card(p, T.title).getByText('编辑', { exact: true }).click(); }
    const original = await snapshot(p);
    for (const [key, value] of invalid) {
      await fields(p, T);
      if (value === '') await p.locator('#title').fill('');
      else await p.locator('#task-form').evaluate((form, [key, value]) => {
        form.addEventListener('formdata', event => event.formData.set(key, value), { once: true });
      }, [key, value]);
      await p.locator('#save-task').click(); await rejected(p, key);
      await unchanged(p, original);
      await expect(p.locator('.task-card')).toHaveCount(original.length);
      if (editing) await details(p, T, original[0].id);
    }
    if (editing) { await save(p, T2); await single(p, T2, original[0]); }
  }
});

test('AC-02 自动排序与期限颜色', async ({ browser }) => {
  const p = await fresh(browser);
  const tasks = [['H72', 'high', '25T10:00'], ['L12', 'low', '22T22:00'], ['M-1', 'medium', '22T09:00'], ['H24', 'high', '23T10:00'], ['H48', 'high', '24T10:00'], ['H48plus', 'high', '24T10:01']].map(([title, priority, due]) => ({ ...T, title, priority, dueAt: `2026-12-${due}` }));
  for (const task of tasks.slice(0, 4)) await save(p, task);
  const titles = p.locator('#pending .task-title');
  await expect(titles).toHaveText(['H24', 'H72', 'M-1', 'L12']);
  for (const item of await titles.all()) await expect(item).toBeVisible();
  const colors = async item => item.evaluate(el => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor]);
  const normal = await colors(card(p, 'H72'));
  await expect(card(p, 'H72').locator('.deadline')).toHaveCount(0);
  const mark = async (title, text) => {
    const badge = card(p, title).locator('.deadline');
    await expect(badge).toBeVisible(); await expect(badge).toHaveText(text);
    const result = await colors(badge); expect(result).not.toEqual(normal); return result;
  };
  const soon = await mark('H24', '即将截止');
  expect(await mark('L12', '即将截止')).toEqual(soon);
  expect(await mark('M-1', '已逾期')).not.toEqual(soon);
  await save(p, tasks[4]); await save(p, tasks[5]);
  expect(await mark('H48', '即将截止')).toEqual(soon);
  await expect(card(p, 'H48plus').locator('.deadline')).toHaveCount(0);
  await edit(p, tasks[0], { ...tasks[0], dueAt: '2026-12-22T11:00' });
  await expect(titles.first()).toHaveText('H72');
  await toggle(p, 'H72');
  await expect(titles).toHaveText(['H24', 'H48', 'H48plus', 'M-1', 'L12']);
  const data = await download(p);
  const base = data.tasks.find(row => row.title === 'H24');
  data.tasks = ['b', 'a', 'c'].map(id => ({ ...base, id, title: id, createdAt: iso(`2026-12-20T0${id === 'c' ? 8 : 9}:00`) }));
  await preview(p, data, await snapshot(p)); await confirm(p, data);
  await expect(titles).toHaveText(['c', 'a', 'b']); await reload(p);
  await expect(titles).toHaveText(['c', 'a', 'b']);
});

test('AC-03 月历切换与本地日期安排', async ({ browser }) => {
  const p = await fresh(browser); await save(p, A); await save(p, B);
  const before = await snapshot(p);
  await show(p, 'calendar');
  await expect(p.locator('#calendar-view h2')).toHaveText('2026年12月');
  for (const n of [24, 25]) { await expect(day(p, n).locator('.day-count')).toBeVisible(); await expect(day(p, n).locator('.day-count')).toHaveText('1项'); }
  await agenda(p, 24, ['A']); await agenda(p, 25, ['B']); await agenda(p, 26, []);
  await show(p, 'list'); await expect(p.locator('#pending .task-title')).toHaveText(['A', 'B']);
  await unchanged(p, before);
  await edit(p, A, { ...A, dueAt: '2026-12-24T00:30' });
  expect((await snapshot(p)).find(row => row.title === 'A').dueAt).toBe('2026-12-23T16:30:00.000Z');
  await show(p, 'calendar'); await agenda(p, 23, []); await agenda(p, 24, ['A']);
});

test('AC-04 三项可见图表与完成进度更新', async ({ browser }) => {
  const p = await fresh(browser); await show(p, 'statistics');
  await expect(p.locator('#completion-chart .empty')).toBeVisible();
  await expect(p.locator('#completion-chart')).toContainText('暂无任务');
  await expect(p.locator('#completion-chart')).not.toContainText(/NaN|Infinity/);
  await expect(p.locator('#completion-chart progress')).toHaveCount(0);
  await show(p, 'list'); await save(p, T);
  const file = await download(p);
  const createdAt = iso('2026-12-15T08:00');
  file.tasks = [['M1', '数学', 24, 22], ['M2', '数学', 25, null], ['E1', '英语', 23, 16]].map(([title, course, due, day]) => {
    const completedAt = day ? iso(`2026-12-${day}T09:00`) : null;
    return { ...file.tasks[0], id: title, title, course, dueAt: iso(`2026-12-${due}T10:00`), createdAt, completedAt, updatedAt: completedAt ?? createdAt };
  });
  await preview(p, file, await snapshot(p)); await confirm(p, file);
  const courses = { 数学: 2, 英语: 1 };
  const week = [1, 0, 0, 0, 0, 0, 1];
  await stats(p, 2, courses, week);
  await toggle(p, 'M2'); await stats(p, 3, courses, [1, 0, 0, 0, 0, 0, 2]);
  await toggle(p, 'M2', false); await stats(p, 2, courses, week);
  await edit(p, { title: 'M2' }, { ...T, title: 'M2', course: '英语', dueAt: T2.dueAt });
  await stats(p, 2, { 数学: 1, 英语: 2 }, week);
  const variant = await download(p);
  const e = variant.tasks.find(t => t.title === 'E1');
  e.completedAt = e.updatedAt = iso('2026-12-15T09:00');
  await preview(p, variant, await snapshot(p)); await confirm(p, variant);
  await stats(p, 2, { 数学: 1, 英语: 2 }, [0, 0, 0, 0, 0, 0, 1]);
});

// Observe the actual IndexedDB requests; abort only after the specified request succeeds.
async function observeTransactions(p, fault = '') {
  await p.evaluate(fault => {
    window.studyTransactions = [];
    window.studyFault = fault;
    const watched = new WeakMap();
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      const tx = transaction.apply(this, args);
      if (this.name !== 'smart-study-task-manager') return tx;
      const info = { mode: tx.mode, requests: [], outcome: 'pending' };
      watched.set(tx, info); window.studyTransactions.push(info);
      for (const event of ['complete', 'abort']) tx.addEventListener(event, () => { info.outcome = event; });
      return tx;
    };
    for (const method of ['getAll', 'clear', 'add', 'put', 'delete']) {
      const original = IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method] = function (...args) {
        const request = original.apply(this, args);
        const tx = this.transaction;
        const info = watched.get(tx);
        if (info) request.addEventListener('success', () => {
          info.requests.push(method);
          if (window.studyFault === method) { window.studyFault = ''; tx.abort(); }
        });
        return request;
      };
    }
  }, fault);
}
const writes = p => p.evaluate(() => window.studyTransactions.filter(tx => tx.mode === 'readwrite'));
async function storageFailure(p, original) {
  await expect(p.locator('#storage-error')).toBeVisible();
  await expect(p.locator('#storage-error')).toContainText('数据库操作失败');
  await expect(p.locator('#feedback')).toBeEmpty();
  await single(p, T, original);
}

test('AC-05 IndexedDB恢复、JSON往返与存储异常', async ({ browser }) => {
  const refreshPage = await fresh(browser); await save(refreshPage, T);
  const saved = await single(refreshPage, T); await reload(refreshPage); await single(refreshPage, T, saved);
  const first = await fresh(browser); await save(first, T);
  const original = await single(first, T); const context = first.context(); const origin = new URL(first.url()).origin;
  await first.close();
  const reopened = await open(context);
  expect(new URL(reopened.url()).origin).toBe(origin);
  await single(reopened, T, original);
  const file = await download(reopened); expect(file.tasks).toEqual([original]);
  const p = await fresh(browser); await preview(p, file, []); await confirm(p, file);
  for (const restored of [false, true]) {
    if (restored) await reload(p);
    await single(p, T, original); await show(p, 'calendar'); await agenda(p, 24, [T.title]);
    await show(p, 'list'); await stats(p, 0, { 数学: 1 });
  }
  await p.addInitScript(() => {
    if (sessionStorage.getItem('denyOpen') === 'yes') indexedDB.open = () => { throw new DOMException('unavailable', 'SecurityError'); };
  });
  await p.evaluate(() => sessionStorage.setItem('denyOpen', 'yes'));
  await p.reload(); await expect(p.locator('#storage-error')).toContainText('本地存储不可用');
  await fields(p, T2); await p.locator('#save-task').click();
  await expect(p.locator('#storage-error')).toContainText('无法保存任务');
  await expect(p.locator('#feedback')).toBeEmpty();
  await p.evaluate(() => sessionStorage.removeItem('denyOpen')); await reload(p); await single(p, T, original);
  await observeTransactions(p, 'put');
  await card(p, T.title).getByText('编辑', { exact: true }).click(); await fields(p, T2); await p.locator('#save-task').click();
  await storageFailure(p, original);
  expect(await writes(p)).toEqual([{ mode: 'readwrite', requests: ['put'], outcome: 'abort' }]);
  await p.locator('#cancel-edit').click();
  await p.evaluate(() => { window.studyFault = 'delete'; });
  await deletion(p, T.title); await p.locator('#confirm-delete').click();
  await storageFailure(p, original);
  expect((await writes(p)).at(-1)).toEqual({ mode: 'readwrite', requests: ['delete'], outcome: 'abort' });
  const downloads = [];
  p.on('download', download => downloads.push(download.suggestedFilename()));
  await p.evaluate(() => { window.studyFault = 'getAll'; });
  await p.locator('#export-json').click();
  await expect(p.locator('#transfer-status')).toContainText('导出失败');
  await expect(p.locator('#transfer-status')).not.toContainText('成功');
  await unchanged(p, [original]); expect(downloads).toEqual([]);
  expect((await download(p)).tasks).toEqual([original]); expect(downloads).toHaveLength(1);
  await edit(p, T, T2); await single(p, T2, original);
});

async function transferError(p, message) {
  const status = p.locator('#transfer-status');
  await expect(status).toBeVisible(); await expect(status).toHaveAttribute('role', 'alert');
  await expect(status).toContainText(message); await expect(status).not.toContainText('成功');
  await expect(p.locator('#feedback')).not.toContainText('成功');
}
async function listSnapshot(p, latest) {
  await expect(p.locator('#list-view .task-card')).toHaveCount(latest.length);
  for (const row of latest) {
    const task = [T, T2, A, B].find(task => task.title === row.title);
    await details(p, task, row.id);
  }
  await unchanged(p, latest);
}

test('AC-06 无效导入、原子回滚与并发确认失效', async ({ browser }) => {
  const source = await fresh(browser); await save(source, A); await save(source, B);
  const file = await download(source);
  file.tasks.sort((a, b) => a.title.localeCompare(b.title));
  expect(file.tasks.map(row => row.title)).toEqual(['A', 'B']);
  const p = await fresh(browser); await save(p, T); const old = [await single(p, T)];
  const variants = [
    ['{', 'JSON 格式错误'],
    [data => { data.version = 'unsupported'; }, '格式版本'],
    [data => { delete data.tasks[0].title; }, '字段不完整'],
    [data => { data.tasks[0].title = ''; }, '任务名称'],
    [data => { data.tasks[1].id = data.tasks[0].id; }, 'ID 重复'],
    [data => { data.tasks[0].dueAt = 'not-a-date'; }, '截止时间'],
    [data => { data.tasks[1].completedAt = 'not-a-date'; }, 'completedAt'],
    [data => { data.tasks[0].priority = 'urgent'; }, '优先级']
  ];
  for (const [mutate, error] of variants) {
    const data = structuredClone(file);
    if (typeof mutate === 'function') mutate(data);
    await choose(p, typeof mutate === 'string' ? mutate : data);
    await transferError(p, error);
    await expect(p.locator('#confirm-import')).toHaveCount(0);
    await expect(p.locator('#import-preview')).toBeHidden();
    await listSnapshot(p, old); await reload(p); await listSnapshot(p, old);
  }
  await preview(p, file, old); await p.locator('#cancel-import').click();
  await expect(p.locator('#import-preview')).toBeHidden(); await listSnapshot(p, old);
  await preview(p, file, old); await observeTransactions(p, 'add');
  await p.locator('#confirm-import').click(); await transferError(p, '导入失败');
  expect(await writes(p)).toEqual([{ mode: 'readwrite', requests: ['getAll', 'clear', 'add'], outcome: 'abort' }]);
  await listSnapshot(p, old); await reload(p); await listSnapshot(p, old);
  for (const operation of ['add', 'edit', 'delete']) {
    const alpha = await fresh(browser); await save(alpha, T);
    const initial = await single(alpha, T);
    await preview(alpha, file, [initial]);
    const beta = await open(alpha.context()); await single(beta, T, initial);
    if (operation === 'add') await save(beta, B);
    if (operation === 'edit') await edit(beta, T, T2);
    if (operation === 'delete') {
      await deletion(beta, T.title); await beta.locator('#confirm-delete').click();
      await expect(beta.locator('#feedback')).toHaveText('删除成功');
    }
    const latest = await snapshot(beta);
    if (operation === 'add') {
      const added = latest.find(row => row.title === B.title);
      expect(added?.id).toMatch(/\S/); expect(added.id).not.toBe(initial.id);
      expect(latest).toEqual(ordered([initial, record(B, added.id)]));
    } else expect(latest).toEqual(operation === 'edit' ? [record(T2, initial.id)] : []);
    await listSnapshot(beta, latest);
    await observeTransactions(alpha);
    const oldConfirm = alpha.locator('#confirm-import');
    await oldConfirm.click();
    await transferError(alpha, /数据已变化.*重新.*预览.*确认/);
    expect(await writes(alpha)).toEqual([{ mode: 'readwrite', requests: ['getAll'], outcome: 'abort' }]);
    await unchanged(alpha, latest);
    if (await oldConfirm.count() === 0) await expect(oldConfirm).toHaveCount(0);
    else if (await oldConfirm.isDisabled()) await expect(oldConfirm).toBeDisabled();
    else {
      await oldConfirm.click();
      await expect(alpha.locator('#import-file')).toBeEnabled();
      await transferError(alpha, /失效|重新.*预览/);
    }
    await expect(alpha.locator('#transfer-status')).not.toContainText('成功');
    await unchanged(alpha, latest);
    for (const tx of await writes(alpha)) { expect(tx.outcome).toBe('abort'); expect(tx.requests).not.toContain('clear'); }
    await reload(alpha); await listSnapshot(alpha, latest);
    await preview(alpha, file, latest); await confirm(alpha, file);
    await listSnapshot(alpha, file.tasks);
    await show(alpha, 'calendar'); await agenda(alpha, 24, ['A']); await agenda(alpha, 25, ['B']);
    await show(alpha, 'list'); await stats(alpha, 0, { 数学: 1, 英语: 1 });
  }
});

function monitorText() {
  const payload = '<img src=x onerror=alert(1)>';
  const found = message => { window.reportStudyError(message); };
  const inspect = value => { if (String(value).includes(payload)) found('payload passed to HTML parser'); };
  for (const [proto, key, index] of [[Element.prototype, 'insertAdjacentHTML', 1], [DOMParser.prototype, 'parseFromString', 0], [Range.prototype, 'createContextualFragment', 0], [Document.prototype, 'write', 0], [Document.prototype, 'writeln', 0]]) {
    const fn = proto[key];
    proto[key] = function (...args) { inspect(args[index]); return fn.apply(this, args); };
  }
  for (const [proto, key] of [[Element.prototype, 'innerHTML'], [Element.prototype, 'outerHTML'], [ShadowRoot.prototype, 'innerHTML']]) {
    const descriptor = Object.getOwnPropertyDescriptor(proto, key);
    Object.defineProperty(proto, key, { ...descriptor, set(value) { inspect(value); descriptor.set.call(this, value); } });
  }
  const check = node => {
    if (node.nodeType !== 1) return;
    for (const el of [node, ...node.querySelectorAll('*')]) {
      if (el.matches('img[src=x]') || el.getAttributeNames().some(name => /^on/i.test(name))) found('active node or event attribute');
    }
  };
  new MutationObserver(records => {
    for (const mutation of records) {
      if (mutation.type === 'attributes') check(mutation.target);
      for (const node of mutation.addedNodes) check(node);
    }
  }).observe(document, { subtree: true, childList: true, attributes: true });
  window.addEventListener('error', event => { if (event.target?.matches?.('img[src=x]')) found('injected image error'); }, true);
}
async function textSummary(p, selector) {
  for (const name of ['task-title', 'task-course', 'task-description']) {
    const el = p.locator(`${selector} .${name}`); await expect(el).toBeVisible(); await expect(el).toHaveText(X);
  }
}
async function safe(p) {
  await expect(p.locator('img[src=x], [onerror], [onload]')).toHaveCount(0);
  expect(failures.get(p.context())).toEqual([]);
}

test('AC-07 手填与导入字符串的纯文本呈现', async ({ browser }) => {
  const task = { ...T, title: X, course: X, description: X };
  for (const imported of [false, true]) {
    const p = await fresh(browser, desktop, monitorText);
    let file;
    if (imported) {
      await save(p, T); file = await download(p);
      Object.assign(file.tasks[0], { title: X, course: X, description: X });
      await preview(p, file, await snapshot(p)); await textSummary(p, '#import-preview'); await safe(p);
      await confirm(p, file);
    } else await save(p, task);
    const original = await single(p, task);
    for (const second of [false, true]) {
      if (second) await reload(p);
      await single(p, task, original); await safe(p);
      await card(p, X).getByText('编辑', { exact: true }).click();
      for (const key of ['title', 'course', 'description']) await expect(p.locator(`#${key}`)).toHaveValue(X);
      await p.locator('#cancel-edit').click(); await safe(p);
      await show(p, 'calendar'); await agenda(p, 24, [X]); await textSummary(p, '#day-agenda'); await safe(p);
      await show(p, 'statistics'); await expect(p.locator('.course-label')).toBeVisible(); await expect(p.locator('.course-label')).toHaveText(X); await safe(p);
      await show(p, 'list');
      if (!file) file = await download(p);
      expect(file.tasks).toEqual([original]);
      await preview(p, file, [original]); await textSummary(p, '#import-preview'); await safe(p);
      await p.locator('#cancel-import').click(); await unchanged(p, [original]); await safe(p);
    }
  }
});

async function palette(p) {
  return p.evaluate(() => {
    const style = selector => getComputedStyle(document.querySelector(selector));
    return { page: style('body').backgroundColor, ink: style('body').color, card: style('main > .card').backgroundColor, control: style('#title').backgroundColor, controlInk: style('#title').color };
  });
}
function luminance(color) {
  const channels = color.match(/[\d.]+/g).slice(0, 3).map(Number).map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4);
  return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
}
function contrast(a, b) {
  const values = [luminance(a), luminance(b)];
  return (Math.max(...values) + .05) / (Math.min(...values) + .05);
}
async function theme(p, dark) {
  const button = p.locator('#theme-toggle'); await button.click();
  await expect(button).toHaveAttribute('aria-pressed', String(dark));
  await expect(p.locator('html')).toHaveAttribute('data-theme', dark ? 'dark' : 'light');
  return palette(p);
}
function darkened(light, dark) {
  for (const key of ['page', 'card', 'control']) expect(luminance(dark[key])).toBeLessThan(luminance(light[key]));
  for (const colors of [light, dark]) {
    expect(contrast(colors.ink, colors.page)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colors.ink, colors.card)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colors.controlInk, colors.control)).toBeGreaterThanOrEqual(4.5);
  }
}
async function fits(p) {
  expect(await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
}
async function unobstructed(locator) {
  await expect(locator).toBeVisible(); await locator.scrollIntoViewIfNeeded();
  expect(await locator.evaluate(el => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return r.left >= 0 && r.right <= innerWidth + .5 && el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1 && el.contains(hit);
  })).toBe(true);
}
async function tabTo(p, selector) {
  const target = p.locator(selector);
  for (let i = 0; i < 30; i++) {
    await p.keyboard.press('Tab');
    if (await target.evaluate(el => document.activeElement === el)) break;
  }
  await expect(target).toBeFocused();
  expect(await target.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none' && parseFloat(getComputedStyle(el).outlineWidth) >= 2)).toBe(true);
}

test('AC-08 纯前端、主题、响应式与操作稳定性', async ({ browser }, testInfo) => {
  for (const viewport of [desktop, narrow]) {
    const p = await fresh(browser, viewport);
    await expect(p).toHaveURL(entry);
    await expect(p.locator('h1')).toHaveText('学习任务管理');
    expect(await p.evaluate(() => [...document.styleSheets].some(sheet => sheet.href === new URL('./src/styles.css', location.href).href && sheet.cssRules.length > 0))).toBe(true);
    expect(await p.evaluate(() => performance.getEntriesByType('resource').filter(e => e.name.startsWith('http')).every(e => new URL(e.name).origin === location.origin))).toBe(true);
    await expect(p.locator('html')).toHaveAttribute('data-theme', 'light');
    const light = await palette(p); expect(luminance(light.page)).toBeGreaterThan(.7);
    const dark = await theme(p, true); darkened(light, dark);
    await reload(p); await expect(p.locator('#theme-toggle')).toHaveAttribute('aria-pressed', 'true');
    expect(await palette(p)).toEqual(dark); expect(await theme(p, false)).toEqual(light);
    await p.context().setOffline(true);
    await fits(p); await unobstructed(p.locator('h1'));
    await tabTo(p, '#title'); await tabTo(p, '#save-task');
    await fields(p, { ...T, title: '' }); await p.locator('#save-task').click(); await rejected(p, 'title');
    await unchanged(p, []);
    await fields(p, T);
    const saveButton = p.locator('#save-task');
    await unobstructed(saveButton); await expect(saveButton).toBeInViewport(); await expect(saveButton).toBeEnabled();
    await saveButton.click();
    await expect(p.locator('#feedback')).toHaveText('保存成功');
    await expect(p.locator('#title-error')).toBeEmpty(); await expect(p.locator('#title')).not.toHaveAttribute('aria-invalid', 'true');
    const original = await single(p, T);
    await unobstructed(p.locator('#pending .task-title'));
    for (const button of await p.locator('#pending .actions button').all()) await unobstructed(button);
    if (viewport.width === 375) {
      const form = await p.locator('main > .card').boundingBox(); const controls = await p.locator('#view-controls').boundingBox();
      expect(controls.y).toBeGreaterThanOrEqual(form.y + form.height);
      await expect(p.locator('#view-controls')).toHaveCSS('flex-wrap', 'wrap');
      await expect(p.locator('#pending .actions')).toHaveCSS('flex-wrap', 'wrap');
    }
    await fits(p); await show(p, 'calendar');
    await expect(p.locator('#calendar-view h2')).toHaveText('2026年12月');
    const dateButton = p.locator("button.calendar-day[data-date='2026-12-24']");
    await unobstructed(dateButton); await expect(dateButton).toHaveAccessibleName('2026-12-24，1项任务');
    expect(await dateButton.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(14);
    await expect(p.locator('#day-agenda')).toHaveAttribute('data-date', '2026-12-22');
    await dateButton.click();
    const dailyAgenda = p.locator("#day-agenda[data-date='2026-12-24']");
    await expect(dailyAgenda).toBeVisible();
    await expect(dailyAgenda.getByText('线性代数作业', { exact: true })).toBeVisible();
    await expect(dailyAgenda.locator('.task-title')).toHaveCount(1);
    await fits(p);
    await testInfo.attach(`calendar-${viewport.width}.png`, { body: await p.screenshot({ fullPage: true }), contentType: 'image/png' });
    await show(p, 'list'); await fits(p);
    await stats(p, 0, { 数学: 1 }, [0, 0, 0, 0, 0, 0, 0]);
    for (let cycle = 0; cycle < 3; cycle++) {
      await show(p, 'calendar'); await agenda(p, 24, [T.title]); await show(p, 'list');
      expect(await theme(p, true)).toEqual(dark); expect(await theme(p, false)).toEqual(light);
      await single(p, T, original); await expect(saveButton).toBeEnabled();
      await expect(p.locator('#task-form')).not.toHaveAttribute('aria-busy', 'true');
      await expect(p.locator('#show-calendar')).toBeEnabled(); await fits(p);
      expect(failures.get(p.context())).toEqual([]);
    }
    const fallback = await fresh(browser, viewport, () => {
      Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('blocked', 'SecurityError'); } });
    });
    await expect(fallback.locator('#theme-notice')).toContainText('主题存储不可用');
    const baseline = await palette(fallback); darkened(baseline, await theme(fallback, true));
    await expect(fallback.locator('#theme-notice')).toBeVisible();
    expect(await theme(fallback, false)).toEqual(baseline);
    expect(failures.get(fallback.context())).toEqual([]);
  }
});
