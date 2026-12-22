import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform === 'win32') test.use({ channel: 'msedge' });
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const mime = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
let server;
let baseURL;
test.beforeAll(async () => {
  server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    const relative = path === '/' ? 'index.html' : path.slice(1);
    try { const data = await readFile(resolve(root, relative)); res.writeHead(200, { 'content-type': mime[extname(relative)] ?? 'application/octet-stream' }); res.end(data); }
    catch { res.writeHead(404).end(); }
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  baseURL = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(async () => { if (server) await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose())); });

test('两页从同一旧历史交错保存后保留全部唯一记录', async ({ browser }) => {
  const context = await browser.newContext();
  try {
    const seed = await context.newPage();
    await seed.goto(baseURL);
    await seed.evaluate(() => localStorage.setItem('math-practice:record:old', JSON.stringify({ id: 'old', completedAt: '2026-12-01T00:00:00.000Z', type: 'normal', questions: [], summary: { correctCount: 1, totalCount: 1, percentage: 100, wrongAnswers: [] } })));
    await seed.close();
    const [pageA, pageB] = await Promise.all([context.newPage(), context.newPage()]);
    await Promise.all([pageA.goto(baseURL), pageB.goto(baseURL)]);
    const initial = await Promise.all([pageA.evaluate(() => Object.keys(localStorage).length), pageB.evaluate(() => Object.keys(localStorage).length)]);
    expect(initial).toEqual([1, 1]);

    // Both pages hold the same stale snapshot; a two-party barrier makes the writes contend.
    await Promise.all([pageA.evaluate(() => { window.snapshot = JSON.parse(localStorage.getItem('math-practice:record:old')); }), pageB.evaluate(() => { window.snapshot = JSON.parse(localStorage.getItem('math-practice:record:old')); })]);
    // Install each page's ready flag and write barrier before either save starts.
    await Promise.all([pageA.evaluate(() => { window.writeGate = new Promise((resolve) => { window.releaseGate = resolve; }); window.readyWrite = true; window.writeStarted = false; }), pageB.evaluate(() => { window.writeGate = new Promise((resolve) => { window.releaseGate = resolve; }); window.readyWrite = true; window.writeStarted = false; })]);
    const writeA = pageA.evaluate(async () => { if (!window.readyWrite) throw new Error('write barrier was not initialized'); window.writeStarted = true; await window.writeGate; return import('/src/storage.mjs').then(({ saveRecord }) => saveRecord({ id: 'new-a', completedAt: '2026-12-02T00:00:00.000Z', type: 'normal', questions: [], summary: { correctCount: 1, totalCount: 1, percentage: 100, wrongAnswers: [] } })); });
    const writeB = pageB.evaluate(async () => { if (!window.readyWrite) throw new Error('write barrier was not initialized'); window.writeStarted = true; await window.writeGate; return import('/src/storage.mjs').then(({ saveRecord }) => saveRecord({ id: 'new-b', completedAt: '2026-12-03T00:00:00.000Z', type: 'retry', questions: [], summary: { correctCount: 0, totalCount: 1, percentage: 0, wrongAnswers: [] } })); });
    const pendingA = writeA;
    const pendingB = writeB;
    await Promise.all([pageA.waitForFunction(() => window.writeStarted), pageB.waitForFunction(() => window.writeStarted)]);
    await Promise.all([pageA.evaluate(() => window.releaseGate()), pageB.evaluate(() => window.releaseGate())]);
    await Promise.all([pendingA, pendingB]);
    await Promise.all([pageA.reload(), pageB.reload()]);
    const observed = await pageA.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('math-practice:record:')).map((key) => JSON.parse(localStorage.getItem(key)).id).sort());
    expect(observed).toEqual(['new-a', 'new-b', 'old']);
    const duplicate = await pageA.evaluate(async () => (await import('/src/storage.mjs')).saveRecord({ id: 'new-a', completedAt: '2026-12-02T00:00:00.000Z', type: 'normal', questions: [], summary: { correctCount: 1, totalCount: 1, percentage: 100, wrongAnswers: [] } }));
    expect(duplicate.ok).toBe(true);
    expect(duplicate.records.filter((record) => record.id === 'new-a')).toHaveLength(1);
    const finalIds = await pageB.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('math-practice:record:')).map((key) => JSON.parse(localStorage.getItem(key)).id));
    expect(finalIds).toHaveLength(3);
  } finally { await context.close(); }
});

test('localStorage 正常和异常时页面均可启动', async ({ browser }) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(baseURL);
    await expect(page.getByRole('heading', { name: '准备好挑战了吗？' })).toBeVisible();
    await page.evaluate(() => { Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new Error('blocked'); } }); });
    const result = await page.evaluate(async () => (await import('/src/storage.mjs')).readHistory());
    expect(result.ok).toBe(false);
    expect(result.records).toEqual([]);
  } finally { await context.close(); }
});

test('preserves concurrent history writes from two contexts', async ({ browser }, testInfo) => {
  const context = await browser.newContext();
  try {
    const seed = await context.newPage();
    await seed.goto(baseURL);
    await seed.evaluate(() => localStorage.setItem('math-practice:record:ui-old', JSON.stringify({ id: 'ui-old', completedAt: '2026-12-01T00:00:00.000Z', type: 'normal', questions: [], summary: { correctCount: 1, totalCount: 1, percentage: 100, wrongAnswers: [] } })));
    await seed.close();
    const [a, b] = await Promise.all([context.newPage(), context.newPage()]);
    await Promise.all([a.goto(baseURL), b.goto(baseURL)]);
    const initial = await Promise.all([a.evaluate(() => Object.keys(localStorage).length), b.evaluate(() => Object.keys(localStorage).length)]);
    expect(initial).toEqual([1, 1]);
    await Promise.all([a.evaluate(() => { window.initialHistory = JSON.parse(localStorage.getItem('math-practice:record:ui-old')); }), b.evaluate(() => { window.initialHistory = JSON.parse(localStorage.getItem('math-practice:record:ui-old')); })]);
    await Promise.all([a.evaluate(() => { window.gate = new Promise((resolve) => { window.release = resolve; }); }), b.evaluate(() => { window.gate = new Promise((resolve) => { window.release = resolve; }); })]);
    const saveA = a.evaluate(async () => { await window.gate; return (await import('/src/storage.mjs')).saveRecord({ id: 'ui-a', completedAt: '2026-12-02T00:00:00.000Z', type: 'normal', questions: [], summary: { correctCount: 1, totalCount: 1, percentage: 100, wrongAnswers: [] } }); });
    const saveB = b.evaluate(async () => { await window.gate; return (await import('/src/storage.mjs')).saveRecord({ id: 'ui-b', completedAt: '2026-12-03T00:00:00.000Z', type: 'retry', questions: [], summary: { correctCount: 0, totalCount: 1, percentage: 0, wrongAnswers: [] } }); });
    await Promise.all([a.evaluate(() => window.release()), b.evaluate(() => window.release())]);
    await Promise.all([saveA, saveB]);
    await Promise.all([a.reload(), b.reload()]);
    const ids = await a.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('math-practice:record:')).map((key) => JSON.parse(localStorage.getItem(key)).id).sort());
    expect(ids).toEqual(['ui-a', 'ui-b', 'ui-old']);
    const repeated = await a.evaluate(async () => (await import('/src/storage.mjs')).saveRecord({ id: 'ui-a', completedAt: '2026-12-02T00:00:00.000Z', type: 'normal', questions: [], summary: { correctCount: 1, totalCount: 1, percentage: 100, wrongAnswers: [] } }));
    expect(repeated.records.filter((record) => record.id === 'ui-a')).toHaveLength(1);

    await a.goto(baseURL);
    await a.getByLabel('练习题数').fill('2');
    await a.getByLabel('最小数').fill('1');
    await a.getByLabel('最大数').fill('3');
    await a.getByRole('button', { name: /开始练习/ }).click();
    await expect(a.locator('#答题')).toBeVisible();
    for (let i = 0; i < 2; i += 1) {
      const questionText = await a.locator('#question-text').textContent();
      const match = questionText.match(/(-?\d+)\s*([+\-*/])\s*(-?\d+)/);
      const [, left, operator, right] = match;
      const answer = operator === '+' ? Number(left) + Number(right) : operator === '-' ? Number(left) - Number(right) : operator === '*' ? Number(left) * Number(right) : Number(left) / Number(right);
      await a.getByLabel('你的答案').fill(String(i === 0 ? answer : answer + 1));
      await a.getByRole('button', { name: /提交答案|下一题|查看成绩/ }).click();
      await expect(a.locator('#answer-feedback')).toContainText(i === 0 ? '答对了' : '正确答案是');
      if (i === 0) await a.getByRole('button', { name: /下一题/ }).click();
    }
    await a.getByRole('button', { name: '查看成绩' }).click();
    await expect(a.locator('#成绩')).toBeVisible();
    await expect(a.locator('#score')).toContainText('1');
    await expect(a.getByRole('button', { name: '重练错题' })).toBeVisible();
    await a.getByRole('button', { name: '重练错题' }).click();
    await expect(a.locator('#答题')).toBeVisible();
    const retryQuestion = await a.locator('#question-text').textContent();
    const retryMatch = retryQuestion.match(/(-?\d+)\s*([+\-*/])\s*(-?\d+)/);
    const retryAnswer = retryMatch[2] === '+' ? Number(retryMatch[1]) + Number(retryMatch[3]) : retryMatch[2] === '-' ? Number(retryMatch[1]) - Number(retryMatch[3]) : retryMatch[2] === '*' ? Number(retryMatch[1]) * Number(retryMatch[3]) : Number(retryMatch[1]) / Number(retryMatch[3]);
    await a.getByLabel('你的答案').fill(String(retryAnswer));
    await a.getByRole('button', { name: /提交答案|查看成绩/ }).click();
    await a.getByRole('button', { name: /查看成绩/ }).click();
    await expect(a.locator('#成绩')).toBeVisible();
    await a.getByRole('link', { name: '查看历史' }).click();
    await expect(a.getByRole('heading', { name: '练习历史' })).toBeVisible();
    await expect(a.locator('#history-list')).toContainText('错题重练');

    await a.evaluate(() => Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new Error('blocked'); } }));
    await a.getByRole('link', { name: '开始练习' }).click();
    await a.getByLabel('练习题数').fill('1');
    await a.getByRole('button', { name: /开始练习/ }).click();
    const finalQuestion = await a.locator('#question-text').textContent();
    const finalMatch = finalQuestion.match(/(-?\d+)\s*([+\-*/])\s*(-?\d+)/);
    const finalAnswer = finalMatch[2] === '+' ? Number(finalMatch[1]) + Number(finalMatch[3]) : finalMatch[2] === '-' ? Number(finalMatch[1]) - Number(finalMatch[3]) : finalMatch[2] === '*' ? Number(finalMatch[1]) * Number(finalMatch[3]) : Number(finalMatch[1]) / Number(finalMatch[3]);
    await a.getByLabel('你的答案').fill(String(finalAnswer));
    await a.getByRole('button', { name: /提交答案|查看成绩/ }).click();
    await a.getByRole('button', { name: /查看成绩/ }).click();
    await expect(a.locator('#成绩')).toBeVisible();
    await expect(a.locator('#score')).toBeVisible();
    await expect(a.locator('#save-message')).toContainText('本次结果未能保存到此浏览器');
    await a.screenshot({path:testInfo.outputPath('storage-failure-result.png')});
  } finally { await context.close(); }
});

test('answer flow requires explicit submission and preserves later wrong-answer feedback', async ({ browser }, testInfo) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(baseURL);
    await page.getByLabel('练习题数').fill('3');
    await page.getByLabel('最小数').fill('1');
    await page.getByLabel('最大数').fill('3');
    await page.getByRole('button', { name: /开始练习/ }).click();
    await page.screenshot({ path: testInfo.outputPath('answer-pending.png') });
    for (let i = 0; i < 3; i += 1) {
      const text = await page.locator('#question-text').textContent();
      const match = text.match(/(-?\d+)\s*([+\-*/])\s*(-?\d+)/);
      const [, left, operator, right] = match;
      const correct = operator === '+' ? Number(left) + Number(right) : operator === '-' ? Number(left) - Number(right) : operator === '*' ? Number(left) * Number(right) : Number(left) / Number(right);
      await page.getByLabel('你的答案').fill(String(correct + (i === 0 ? 0 : 1)));
      await page.getByRole('button', { name: /提交答案/ }).click();
      await expect(page.locator('#answer-feedback')).toContainText(i === 0 ? '答对了' : `正确答案是 ${correct}`);
      await expect(page.locator('#answer-button')).toHaveText(i === 2 ? '查看成绩' : '下一题 →');
      await page.getByLabel('你的答案').fill(String(correct));
      await page.getByRole('button', { name: /查看成绩|下一题/ }).click();
      if (i < 2) {
        await expect(page.locator('#progress-label')).toHaveText(`第 ${i + 2} 题`);
        await expect(page.locator('#answer-feedback')).toBeEmpty();
      }
    }
    await expect(page.locator('#成绩')).toBeVisible();
    await expect(page.locator('#score')).toContainText('1');
  } finally { await context.close(); }
});

test('final answer feedback requires a separate result-view action', async ({ browser }, testInfo) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(baseURL);
    await page.getByLabel('练习题数').fill('1');
    await page.getByLabel('最小数').fill('1');
    await page.getByLabel('最大数').fill('3');
    await page.getByRole('button', { name: /开始练习/ }).click();
    const text = await page.locator('#question-text').textContent();
    const match = text.match(/(-?\d+)\s*([+\-*/])\s*(-?\d+)/);
    const answer = match[2] === '+' ? Number(match[1]) + Number(match[3]) : match[2] === '-' ? Number(match[1]) - Number(match[3]) : match[2] === '*' ? Number(match[1]) * Number(match[3]) : Number(match[1]) / Number(match[3]);
    await page.getByLabel('你的答案').fill(String(answer + 1));
    await page.getByRole('button', { name: /提交答案/ }).click();
    await expect(page.locator('#answer-feedback')).toContainText(`正确答案是 ${answer}`);
    await expect(page.locator('#答题')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('final-answer-feedback.png') });
    await page.getByRole('button', { name: /查看成绩/ }).click();
    await expect(page.locator('#成绩')).toBeVisible();
    await expect(page.locator('#score')).toContainText('0');
    await page.screenshot({ path: testInfo.outputPath('result-page.png') });
  } finally { await context.close(); }
});

test('验收 320/1280 视口布局与键盘焦点', async ({ browser }, testInfo) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(baseURL);
      await expect(page.locator('#设置')).toBeVisible();
      const settingsOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && document.body.scrollWidth <= window.innerWidth);
      expect(settingsOverflow).toBe(true);

      // Tab from the document start until the question-count input receives keyboard focus.
      await page.evaluate(() => document.activeElement.blur());
      let focusedQuestionCount = false;
      for (let i = 0; i < 12; i += 1) {
        await page.keyboard.press('Tab');
        focusedQuestionCount = await page.locator('#question-count').evaluate((input) => document.activeElement === input);
        if (focusedQuestionCount) break;
      }
      expect(focusedQuestionCount).toBe(true);
      const visibleFocus = await page.locator('#question-count').evaluate((input) => {
        const style = getComputedStyle(input);
        return style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
      });
      expect(visibleFocus).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`settings-${width}.png`) });

      await page.locator('#question-count').fill('1');
      await page.getByRole('checkbox', { name: /加法/ }).check();
      for (const operation of ['-', '*', '/']) await page.locator(`input[name="operation"][value="${operation}"]`).uncheck();
      await page.getByRole('button', { name: /开始练习/ }).click();
      await expect(page.locator('#答题')).toBeVisible();
      const exerciseOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && document.body.scrollWidth <= window.innerWidth);
      expect(exerciseOverflow).toBe(true);

      const question = await page.locator('#question-text').textContent();
      const match = question.match(/(-?\d+)\s*\+\s*(-?\d+)/);
      expect(match).not.toBeNull();
      const correctAnswer = Number(match[1]) + Number(match[2]);
      await page.getByLabel('你的答案').fill(String(correctAnswer + 1));
      await page.getByRole('button', { name: /提交答案/ }).click();
      await expect(page.locator('#answer-feedback')).toContainText(`正确答案是 ${correctAnswer}`);
      await expect(page.locator('#答题')).toBeVisible();
      const feedbackOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && document.body.scrollWidth <= window.innerWidth);
      expect(feedbackOverflow).toBe(true);

      await page.getByRole('button', { name: /查看成绩/ }).click();
      await expect(page.locator('#成绩')).toBeVisible();
      const resultsOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && document.body.scrollWidth <= window.innerWidth);
      expect(resultsOverflow).toBe(true);

      await page.getByRole('link', { name: '查看历史' }).click();
      await expect(page.locator('#历史')).toBeVisible();
      await expect(page.locator('#history-list')).toContainText('普通练习');
      await expect(page.locator('#history-list')).toContainText('0 / 1 题');
      const historyOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && document.body.scrollWidth <= window.innerWidth);
      expect(historyOverflow).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`history-${width}.png`) });
    }
  } finally { await context.close(); }
});

test('两页先读同一旧记录，经可控屏障交错保存并幂等去重', async ({ browser }) => {
  const context = await browser.newContext();
  try {
    const seed = await context.newPage();
    await seed.goto(baseURL);
    const record = (id) => ({ id, completedAt: '2026-12-17T00:00:00.000Z', type: 'normal', questions: [], summary: { correctCount: 1, totalCount: 1, percentage: 100, wrongAnswers: [] } });
    await seed.evaluate(async (oldRecord) => (await import('/src/storage.mjs')).saveRecord(oldRecord), record('edge-old'));
    await seed.close();

    const [pageA, pageB] = await Promise.all([context.newPage(), context.newPage()]);
    await Promise.all([pageA.goto(baseURL), pageB.goto(baseURL)]);
    const initial = await Promise.all([pageA, pageB].map((page) => page.evaluate(async () => (await import('/src/storage.mjs')).readHistory().records.map((item) => item.id))));
    expect(initial).toEqual([['edge-old'], ['edge-old']]);

    // Setup is synchronous; each save waits at its own gate until the test releases it.
    for (const page of [pageA, pageB]) {
      await page.evaluate(() => {
        window.atWriteGate = false;
        window.writeGate = new Promise((resolve) => { window.releaseWriteGate = resolve; });
      });
    }
    const saveA = pageA.evaluate(async (entry) => {
      window.atWriteGate = true;
      await window.writeGate;
      return (await import('/src/storage.mjs')).saveRecord(entry);
    }, record('edge-a'));
    const saveB = pageB.evaluate(async (entry) => {
      window.atWriteGate = true;
      await window.writeGate;
      return (await import('/src/storage.mjs')).saveRecord(entry);
    }, record('edge-b'));
    await Promise.all([pageA.waitForFunction(() => window.atWriteGate), pageB.waitForFunction(() => window.atWriteGate)]);

    await pageA.evaluate(() => window.releaseWriteGate());
    expect((await saveA).ok).toBe(true);
    await pageB.evaluate(() => window.releaseWriteGate());
    expect((await saveB).ok).toBe(true);

    await Promise.all([pageA.reload(), pageB.reload()]);
    const expectedIds = ['edge-a', 'edge-b', 'edge-old'];
    for (const page of [pageA, pageB]) {
      const ids = await page.evaluate(async () => (await import('/src/storage.mjs')).readHistory().records.map((item) => item.id).sort());
      expect(ids).toEqual(expectedIds);
    }

    expect((await pageA.evaluate(async (entry) => (await import('/src/storage.mjs')).saveRecord(entry), record('edge-a'))).ok).toBe(true);
    await Promise.all([pageA.reload(), pageB.reload()]);
    for (const page of [pageA, pageB]) {
      const ids = await page.evaluate(async () => (await import('/src/storage.mjs')).readHistory().records.map((item) => item.id));
      expect(ids.filter((id) => id === 'edge-old')).toHaveLength(1);
      expect(ids.filter((id) => id === 'edge-a')).toHaveLength(1);
      expect(ids.filter((id) => id === 'edge-b')).toHaveLength(1);
    }
  } finally { await context.close(); }
});

test('real app server supports the exercise, retry, independent history records, and malformed-history warning', async ({ browser }) => {
  const { pathToFileURL } = await import('node:url');
  const { createAppServer } = await import(pathToFileURL(resolve(root, 'src/app.mjs')).href);
  const appServer = createAppServer();
  await new Promise((resolveListen, reject) => {
    appServer.once('error', reject);
    appServer.listen(0, '127.0.0.1', resolveListen);
  });
  const appURL = `http://127.0.0.1:${appServer.address().port}`;
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(appURL);
    await expect(page.getByRole('heading', { name: '准备好挑战了吗？' })).toBeVisible();

    await page.getByLabel('练习题数').fill('1');
    await page.getByLabel('最小数').fill('1');
    await page.getByLabel('最大数').fill('3');
    await page.getByRole('checkbox', { name: /减法/ }).uncheck();
    await page.getByRole('checkbox', { name: /乘法/ }).uncheck();
    await page.getByRole('checkbox', { name: /除法/ }).uncheck();
    await page.getByRole('button', { name: /开始练习/ }).click();
    await expect(page.locator('#答题')).toBeVisible();

    const questionText = await page.locator('#question-text').textContent();
    const match = questionText.match(/(-?\d+)\s*\+\s*(-?\d+)/);
    expect(match).not.toBeNull();
    const correctAnswer = Number(match[1]) + Number(match[2]);
    await page.getByLabel('你的答案').fill(String(correctAnswer + 1));
    await page.getByRole('button', { name: /提交答案/ }).click();
    await expect(page.locator('#answer-feedback')).toContainText(`正确答案是 ${correctAnswer}`);
    await page.getByRole('button', { name: /查看成绩/ }).click();
    await expect(page.locator('#成绩')).toBeVisible();
    await expect(page.locator('#score')).toContainText('0');

    await page.getByRole('button', { name: '重练错题' }).click();
    await expect(page.locator('#答题')).toBeVisible();
    const retryText = await page.locator('#question-text').textContent();
    const retryMatch = retryText.match(/(-?\d+)\s*\+\s*(-?\d+)/);
    expect(retryMatch).not.toBeNull();
    const retryAnswer = Number(retryMatch[1]) + Number(retryMatch[2]);
    await page.getByLabel('你的答案').fill(String(retryAnswer));
    await page.getByRole('button', { name: /提交答案/ }).click();
    await expect(page.locator('#answer-feedback')).toContainText('答对了');
    await page.getByRole('button', { name: /查看成绩/ }).click();
    await expect(page.locator('#成绩')).toBeVisible();
    await expect(page.locator('#score')).toContainText('1');

    await page.evaluate(() => localStorage.setItem('math-practice:record:damaged', JSON.stringify({ id: 'damaged' })));
    await page.getByRole('link', { name: '查看历史' }).click();
    await expect(page.getByRole('heading', { name: '练习历史' })).toBeVisible();
    await expect(page.locator('#history-message')).toContainText('部分历史数据无法读取');
    await expect(page.locator('#history-list')).toContainText('普通练习');
    await expect(page.locator('#history-list')).toContainText('错题重练');
    const recordCount = await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('math-practice:record:') && key !== 'math-practice:record:damaged').length);
    expect(recordCount).toBe(2);
  } finally {
    await context.close();
    await new Promise((resolveClose, reject) => appServer.close((error) => error ? reject(error) : resolveClose()));
  }
});
