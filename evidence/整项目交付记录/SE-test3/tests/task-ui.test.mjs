import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

const entry = pathToFileURL('index.html').href;
const now = '2026-12-22T02:00:00.000Z';
const T = { title: '线性代数作业', course: '数学', dueAt: '2026-12-24T10:00', priority: 'high', description: '完成习题' };
const T2 = { title: '线代作业修订', course: '数学', dueAt: '2026-12-25T10:00', priority: 'medium', description: '完成第2章' };
const desktop = { width: 1280, height: 800 };
const narrow = { width: 375, height: 812 };

function validateRecord(rows, input, id, completedAt = null) {
  assert.equal(rows.length, 1);
  assert.equal(typeof rows[0].id, 'string');
  assert.ok(rows[0].id.trim());
  assert.deepEqual(rows[0], {
    id, ...input, dueAt: new Date(`${input.dueAt}:00+08:00`).toISOString(),
    completedAt, createdAt: now, updatedAt: now
  });
}

async function database(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('smart-study-task-manager');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('tasks', 'readonly');
      const query = tx.objectStore('tasks').getAll();
      tx.oncomplete = () => { db.close(); resolve(query.result); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }));
}

async function ready(page) {
  await page.locator('#task-fields:not([disabled])').waitFor();
}

async function openPage(context) {
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  await page.clock.setFixedTime(new Date(now));
  await page.goto(entry);
  await ready(page);
  return page;
}

async function fill(page, input) {
  for (const [name, value] of Object.entries(input)) {
    const field = page.locator(`#${name}`);
    if (name === 'priority') await field.selectOption(value);
    else await field.fill(value);
  }
}

async function save(page, input) {
  await fill(page, input);
  await page.locator('#save-task').click();
  await page.locator('#feedback').filter({ hasText: '保存成功' }).waitFor();
  assert.equal(await page.locator('#storage-error').textContent(), '');
}

async function checkCard(page, task, id, completed = false) {
  const group = completed ? '#completed' : '#pending';
  const card = page.locator(`${group} article`);
  await card.waitFor();
  assert.equal(await page.locator('.task-card').count(), 1);
  assert.equal(await card.getAttribute('data-id'), id);
  assert.equal(await card.locator('h3').innerText(), task.title);
  for (const [name, value] of Object.entries({
    course: task.course, description: task.description, dueAt: task.dueAt.replace('T', ' '),
    priority: { high: '高', medium: '中', low: '低' }[task.priority]
  })) {
    const field = card.locator(`[data-field="${name}"]`);
    assert.ok(await field.isVisible());
    assert.equal(await field.innerText(), value);
  }
  const completion = card.locator('[data-field="completedAt"]');
  assert.equal(await completion.count(), completed ? 1 : 0);
  if (completed) {
    assert.equal(await completion.getAttribute('data-iso'), now);
    assert.equal(await completion.innerText(), '2026-12-22 10:00');
  }
}

async function clickTask(page, name) {
  await page.locator('.task-card').getByRole('button', { name, exact: true }).click();
}

async function checkFailure(page) {
  await page.locator('#storage-error').filter({ hasText: /不可用|失败/ }).waitFor();
  assert.ok(await page.locator('#storage-error').isVisible());
  assert.equal(await page.locator('#feedback').textContent(), '');
}

async function scenario(browser, viewport, run, init) {
  const context = await browser.newContext({ viewport, timezoneId: 'Asia/Shanghai', offline: true });
  const errors = [];
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
  try {
    if (init) await context.addInitScript(init);
    await run(await openPage(context), context);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

test('Study/TaskUI', async t => {
  const browser = await chromium.launch({ headless: true, args: ['--allow-file-access-from-files'] });
  try {
    await t.test('AC-01：五字段、稳定 ID、完成时间、撤销及应用内删除确认', async () => {
      await scenario(browser, desktop, async page => {
        assert.deepEqual(await database(page), []);
        await save(page, T);
        const original = await database(page);
        const id = original[0].id;
        validateRecord(original, T, id);
        await checkCard(page, T, id);
        const broken = structuredClone(original);
        broken[0].dueAt = '2026-12-24T10:00:00.000Z';
        assert.throws(() => validateRecord(broken, T, id), { code: 'ERR_ASSERTION' });
        await clickTask(page, '编辑');
        for (const [key, value] of Object.entries(T)) assert.equal(await page.locator(`#${key}`).inputValue(), value);
        await save(page, T2);
        validateRecord(await database(page), T2, id);
        await checkCard(page, T2, id);
        assert.doesNotMatch(await page.locator('#list-view').innerText(), /线性代数作业|完成习题/);
        await page.reload();
        await ready(page);
        await checkCard(page, T2, id);
        await clickTask(page, '完成');
        await checkCard(page, T2, id, true);
        validateRecord(await database(page), T2, id, now);
        await clickTask(page, '撤销完成');
        await checkCard(page, T2, id);
        validateRecord(await database(page), T2, id);
        await clickTask(page, '删除');
        const dialog = page.getByRole('dialog');
        assert.ok(await dialog.isVisible());
        assert.match(await dialog.innerText(), /线代作业修订/);
        validateRecord(await database(page), T2, id);
        await page.locator('#cancel-delete').click();
        assert.equal(await dialog.isVisible(), false);
        await checkCard(page, T2, id);
        validateRecord(await database(page), T2, id);
        await clickTask(page, '删除');
        await page.locator('#confirm-delete').click();
        await page.locator('#feedback').filter({ hasText: '删除成功' }).waitFor();
        assert.equal(await page.locator('.task-card').count(), 0);
        assert.deepEqual(await database(page), []);
        await page.reload();
        await ready(page);
        assert.equal(await page.locator('.task-card').count(), 0);
        assert.deepEqual(await database(page), []);
      });
    });

    await t.test('AC-01：新增及编辑拒绝空名称、非法日期、非法优先级及超长文本', async () => {
      await scenario(browser, desktop, async page => {
        const invalid = [['title', ''], ['dueAt', 'not-a-date'], ['priority', 'urgent']];
        for (const [name, limit] of Object.entries({ title: 100, course: 60, description: 2000 })) {
          assert.equal(await page.locator(`#${name}`).evaluate(field => field.maxLength), limit);
          invalid.push([name, '甲'.repeat(limit + 1)]);
        }
        for (const editing of [false, true]) {
          if (editing) {
            await save(page, T);
            await clickTask(page, '编辑');
          }
          const before = await database(page);
          for (const [name, value] of invalid) {
            await fill(page, T);
            const field = page.locator(`#${name}`);
            await field.evaluate((control, value) => {
              if (control.type === 'datetime-local') control.type = 'text';
              if (control.tagName === 'SELECT') control.add(new Option(value, value));
              control.value = value;
              control.dispatchEvent(new Event('input', { bubbles: true }));
            }, value);
            assert.equal(await field.inputValue(), value);
            await page.locator('#save-task').click();
            const error = page.locator(`#${name}-error`);
            await error.filter({ hasText: /请输入|请选择|不能超过/ }).waitFor();
            assert.ok(await error.isVisible());
            assert.equal(await field.getAttribute('aria-invalid'), 'true');
            assert.equal(await field.getAttribute('aria-describedby'), `${name}-error`);
            assert.equal(await page.locator('#feedback').textContent(), '');
            assert.deepEqual(await database(page), before);
            if (editing) await checkCard(page, T, before[0].id);
            else assert.equal(await page.locator('.task-card').count(), 0);
          }
          if (editing) {
            await save(page, T2);
            validateRecord(await database(page), T2, before[0].id);
            await checkCard(page, T2, before[0].id);
            assert.equal(await page.locator('[aria-invalid="true"]').count(), 0);
          }
        }
      });
    });

    for (const reopen of [false, true]) {
      await t.test(`AC-05：${reopen ? '关闭后在同一上下文新建页面' : '刷新同一页面'}恢复完整 T`, async () => {
        await scenario(browser, desktop, async (page, context) => {
          await save(page, T);
          const before = await database(page);
          validateRecord(before, T, before[0].id);
          const origin = await page.evaluate(() => location.origin);
          if (reopen) {
            await page.close();
            page = await openPage(context);
          } else {
            await page.reload();
            await ready(page);
          }
          assert.equal(await page.evaluate(() => location.origin), origin);
          await checkCard(page, T, before[0].id);
          assert.deepEqual(await database(page), before);
        });
      });
    }

    await t.test('AC-05：已有 T 时拒绝打开数据库，尝试保存不报告成功，恢复后原记录仍在', async () => {
      await scenario(browser, desktop, async page => {
        await save(page, T);
        const before = await database(page);
        await page.addInitScript(() => {
          if (sessionStorage.getItem('deny-open') === 'yes') {
            IDBFactory.prototype.open = () => { throw new DOMException('拒绝访问', 'SecurityError'); };
          }
        });
        await page.evaluate(() => sessionStorage.setItem('deny-open', 'yes'));
        await page.reload();
        await ready(page);
        await checkFailure(page);
        await fill(page, T2);
        await page.locator('#save-task').click();
        await checkFailure(page);
        assert.equal(await page.locator('.task-card').count(), 0);
        await page.evaluate(() => sessionStorage.removeItem('deny-open'));
        await page.reload();
        await ready(page);
        await checkCard(page, T, before[0].id);
        assert.deepEqual(await database(page), before);
      });
    });

    for (const operation of ['编辑', '删除']) {
      await t.test(`AC-05：${operation}写请求成功后事务中止，不提前更新或报告成功`, async () => {
        await scenario(browser, desktop, async page => {
          await save(page, T);
          const before = await database(page);
          await clickTask(page, operation);
          if (operation === '编辑') await fill(page, T2);
          await page.evaluate(() => {
            window.premature = [];
            const observer = new MutationObserver(() => {
              const text = document.querySelector('#feedback').textContent;
              if (text || document.querySelector('.task-title')?.textContent !== '线性代数作业') window.premature.push(text);
            });
            observer.observe(document.querySelector('main'), { subtree: true, childList: true, characterData: true });
            window.stopObserving = () => observer.disconnect();
            for (const method of ['put', 'delete']) {
              const original = IDBObjectStore.prototype[method];
              IDBObjectStore.prototype[method] = function (...args) {
                const request = original.apply(this, args);
                if (window.failWrite) request.addEventListener('success', () => this.transaction.abort());
                return request;
              };
            }
            window.failWrite = true;
          });
          await page.locator(operation === '编辑' ? '#save-task' : '#confirm-delete').click();
          await checkFailure(page);
          await checkCard(page, T, before[0].id);
          assert.deepEqual(await database(page), before);
          assert.deepEqual(await page.evaluate(() => {
            window.stopObserving();
            window.failWrite = false;
            return window.premature;
          }), []);
          if (operation === '删除') await clickTask(page, '编辑');
          await save(page, T2);
          validateRecord(await database(page), T2, before[0].id);
          await checkCard(page, T2, before[0].id);
        });
      });
    }

    for (const viewport of [desktop, narrow]) {
      await t.test(`AC-08：${viewport.width}×${viewport.height} 离线保存及主题切换、写入、刷新恢复`, async () => {
        await scenario(browser, viewport, async page => {
          const root = page.locator('html');
          const toggle = page.locator('#theme-toggle');
          assert.equal(await root.getAttribute('data-theme'), 'light');
          await toggle.click();
          assert.equal(await root.getAttribute('data-theme'), 'dark');
          assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
          assert.equal(await page.evaluate(() => localStorage.getItem('smart-study-task-manager.theme')), 'dark');
          await page.reload();
          await ready(page);
          assert.equal(await root.getAttribute('data-theme'), 'dark');
          await toggle.click();
          assert.equal(await root.getAttribute('data-theme'), 'light');
          assert.equal(await page.evaluate(() => localStorage.getItem('smart-study-task-manager.theme')), 'light');
          await save(page, T);
          const rows = await database(page);
          validateRecord(rows, T, rows[0].id);
          await checkCard(page, T, rows[0].id);
        });
      });
    }

    for (const fault of ['读取', '写入']) {
      await t.test(`AC-08：主题存储${fault}被拒绝时仍可在当前页面切换`, async () => {
        await scenario(browser, narrow, async page => {
          const root = page.locator('html');
          const toggle = page.locator('#theme-toggle');
          if (fault === '读取') assert.ok(await page.locator('#theme-notice').isVisible());
          await toggle.click();
          assert.equal(await root.getAttribute('data-theme'), 'dark');
          assert.match(await page.locator('#theme-notice').innerText(), /存储不可用/);
          await toggle.click();
          assert.equal(await root.getAttribute('data-theme'), 'light');
          await save(page, T);
          assert.equal((await database(page)).length, 1);
        }, fault === '读取' ? () => {
          Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('不可用', 'SecurityError'); } });
        } : () => {
          Storage.prototype.setItem = () => { throw new DOMException('不可用', 'QuotaExceededError'); };
        });
      });
    }
  } finally {
    await browser.close();
  }
});
