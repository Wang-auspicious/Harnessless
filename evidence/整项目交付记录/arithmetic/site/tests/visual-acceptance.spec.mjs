import { test, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

test.use({ channel: 'msedge' });
test.use({ launchOptions: { args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--no-proxy-server'] } });

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const baselineFiles = [
  '.gitignore',
  'README.md',
  'index.html',
  'package.json',
  'src/app.mjs',
  'src/math.mjs',
  'src/storage.mjs',
  'src/style.css',
  'tests/history-concurrency.spec.mjs',
  'tests/math.test.mjs',
  'tests/storage.test.mjs',
];
const authorizedTextFiles = [
  'docs/changes/chinese-math-practice/verification.md',
  'tests/visual-acceptance.spec.mjs',
];
const authorizedScreenshotFiles = [
  'artifacts/visual-acceptance/answering-1280.png',
  'artifacts/visual-acceptance/answering-320.png',
  'artifacts/visual-acceptance/history-1280.png',
  'artifacts/visual-acceptance/history-320.png',
  'artifacts/visual-acceptance/results-1280.png',
  'artifacts/visual-acceptance/results-320.png',
  'artifacts/visual-acceptance/settings-1280.png',
  'artifacts/visual-acceptance/settings-320.png',
];
const excludedDirectoryNames = new Set([
  '.cache',
  'playwright-report',
  'test-results',
  'temp',
  'tmp',
  'tooling',
  'tools',
]);

async function listDeliverableFiles(directory = projectRoot, prefix = '') {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!prefix && (entry.name === '.git' || entry.name === 'node_modules' || (entry.isDirectory() && excludedDirectoryNames.has(entry.name)))) continue;
    if (!prefix && entry.name === 'package-lock.json' && entry.isFile()) continue;
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) throw new Error(`Symbolic link is not an authorized deliverable: ${path}`);
    if (entry.isDirectory()) {
      files.push(...await listDeliverableFiles(join(directory, entry.name), path));
    } else if (entry.isFile()) {
      files.push(path);
    } else {
      throw new Error(`Unsupported filesystem entry in delivery inventory: ${path}`);
    }
  }
  return files.sort();
}

function assertDeliveryInventory(actualFiles) {
  const uniqueFiles = [...new Set(actualFiles)];
  assert.equal(uniqueFiles.length, actualFiles.length, 'Delivery inventory must not contain duplicate paths');
  for (const path of actualFiles) {
    assert.equal(path.startsWith('/') || path.includes('\\'), false, `Delivery path must be a normalized project-relative path: ${path}`);
    assert.equal(path.split('/').includes('..'), false, `Delivery path must not traverse outside the project: ${path}`);
  }

  const screenshotFiles = actualFiles.filter((path) => authorizedScreenshotFiles.includes(path));
  assert(
    screenshotFiles.length === 0 || screenshotFiles.length === authorizedScreenshotFiles.length,
    'Delivery inventory must contain either none or all eight authorized screenshots'
  );
  const expectedFiles = [
    ...baselineFiles,
    ...authorizedTextFiles,
    ...(screenshotFiles.length === authorizedScreenshotFiles.length ? authorizedScreenshotFiles : []),
  ].sort();
  assert.deepEqual([...actualFiles].sort(), expectedFiles, 'Delivery inventory must match the exact authorized file set');
}

function relativeProjectPath(path) {
  return relative(projectRoot, resolve(path)).split(sep).join('/');
}

test('captures dated screenshots and independently inspects all required viewport pages', async ({ page, browser }, testInfo) => {
  let server;
  try {
    const { createAppServer } = await import(new URL('../src/app.mjs', import.meta.url).href);
    server = createAppServer();
    await new Promise((resolveListen, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolveListen);
    });
    const address = server.address();
    assert(address && typeof address === 'object', 'The app server must listen on a random local port');
    const baseURL = `http://127.0.0.1:${address.port}`;
    const math = await import(new URL('../src/math.mjs', import.meta.url).href);
    assert.throws(
      () => math.validateSettings({ questionCount: 0, operations: ['+'], min: 1, max: 12 }),
      /positive integer/,
      'Mutating the positive-question-count invariant must be rejected'
    );

    async function assertNoHorizontalOverflow(width) {
      const dimensions = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(dimensions.clientWidth).toBe(width);
      expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth);
    }

    async function assertControlUsable(locator) {
      await locator.scrollIntoViewIfNeeded();
      await expect(locator).toBeVisible();
      await expect(locator).toBeEnabled();
      const hit = await locator.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        if (x < 0 || x >= window.innerWidth || y < 0 || y >= window.innerHeight) return false;
        const top = document.elementFromPoint(x, y);
        return Boolean(top && (top === element || element.contains(top) || top.contains(element)));
      });
      expect(hit).toBe(true);
    }

    async function inspectViewport(width, mainSection, primaryControl) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.locator(mainSection)).toBeVisible();
      await assertNoHorizontalOverflow(width);
      await assertControlUsable(primaryControl);
    }

    async function addCaption(pageName, width) {
      const date = new Date().toISOString().slice(0, 10);
      const browserVersion = browser.version();
      await page.evaluate(({ date, browserVersion, pageName, width }) => {
        document.querySelector('[data-visual-acceptance-caption]')?.remove();
        const caption = document.createElement('aside');
        caption.dataset.visualAcceptanceCaption = 'true';
        caption.textContent = `${date} · Microsoft Edge ${browserVersion} · ${pageName} · ${width} CSS px`;
        Object.assign(caption.style, {
          boxSizing: 'border-box',
          width: '100%',
          padding: '7px 12px',
          background: '#eaf0ff',
          color: '#1d2d50',
          borderBottom: '1px solid #cbd6f2',
          font: '12px/1.5 system-ui, sans-serif',
          textAlign: 'center',
        });
        document.body.insertBefore(caption, document.body.firstChild);
      }, { date, browserVersion, pageName, width });
    }

    await page.setViewportSize({ width: 320, height: 900 });
    await page.goto(baseURL);
    await expect(page.locator('#设置')).toBeVisible();

    const operationSettings = [
      ['+', true],
      ['-', false],
      ['*', false],
      ['/', true],
    ];
    for (const [operation, checked] of operationSettings) {
      const checkbox = page.locator(`input[name="operation"][value="${operation}"]`);
      if (checked) await checkbox.check();
      else await checkbox.uncheck();
    }
    const addition = page.locator('input[name="operation"][value="+"]');
    const division = page.locator('input[name="operation"][value="/"]');
    await page.locator('#question-count').fill('3');
    await page.locator('#min').fill('1');
    await page.locator('#max').fill('12');
    await expect(addition).toBeChecked();
    await expect(division).toBeChecked();
    const startButton = page.locator('#settings-form button[type="submit"]');

    await inspectViewport(320, '#设置', startButton);
    await addCaption('设置', 320);
    await page.screenshot({ path: testInfo.outputPath('settings-320.png'), fullPage: true });
    await inspectViewport(1280, '#设置', startButton);
    await addCaption('设置', 1280);
    await page.screenshot({ path: testInfo.outputPath('settings-1280.png'), fullPage: true });
    await page.setViewportSize({ width: 320, height: 900 });
    await assertNoHorizontalOverflow(320);

    await startButton.click();
    await expect(page.locator('#答题')).toBeVisible();

    async function answerForVisibleQuestion() {
      const questionText = await page.locator('#question-text').textContent();
      const match = questionText?.match(/(-?\d+)\s*([+*/-])\s*(-?\d+)\s*=\s*\?/);
      assert(match, `Unexpected visible question: ${questionText}`);
      const a = Number(match[1]);
      const operation = match[2];
      const b = Number(match[3]);
      assert(['+', '/'].includes(operation), `Question used an unselected operation: ${operation}`);
      if (operation === '+') return a + b;
      assert.notEqual(b, 0, 'A division question must not have a zero divisor');
      assert.equal(a % b, 0, 'A division question must divide exactly');
      return a / b;
    }

    const answerInput = page.locator('#answer');
    const answerButton = page.locator('#answer-button');
    await inspectViewport(320, '#答题', answerButton);
    await assertControlUsable(answerInput);
    await addCaption('答题', 320);
    await page.screenshot({ path: testInfo.outputPath('answering-320.png'), fullPage: true });
    await inspectViewport(1280, '#答题', answerButton);
    await assertControlUsable(answerInput);
    await addCaption('答题', 1280);
    await page.screenshot({ path: testInfo.outputPath('answering-1280.png'), fullPage: true });
    await page.setViewportSize({ width: 320, height: 900 });
    await assertNoHorizontalOverflow(320);

    for (let index = 0; index < 3; index += 1) {
      const correctAnswer = await answerForVisibleQuestion();
      await answerInput.fill(String(index === 0 ? correctAnswer + 1 : correctAnswer));
      await answerButton.click();
      if (index === 0) {
        await expect(page.locator('#answer-feedback')).toHaveText(/再接再厉，正确答案是/);
      } else {
        await expect(page.locator('#answer-feedback')).toHaveText('答对了，真棒！');
      }
      await answerButton.click();
    }
    await expect(page.locator('#成绩')).toBeVisible();
    await expect(page.locator('#score')).toContainText('2 / 3');
    await expect(page.locator('#score')).toContainText('67%');
    await expect(page.locator('#wrong-list')).toContainText('再看看这些题');
    const retryButton = page.locator('#retry-button');
    await inspectViewport(320, '#成绩', retryButton);
    await addCaption('成绩', 320);
    await page.screenshot({ path: testInfo.outputPath('results-320.png'), fullPage: true });
    await inspectViewport(1280, '#成绩', retryButton);
    await addCaption('成绩', 1280);
    await page.screenshot({ path: testInfo.outputPath('results-1280.png'), fullPage: true });
    await page.setViewportSize({ width: 320, height: 900 });
    await assertNoHorizontalOverflow(320);
    await expect(page.locator('#save-message')).toHaveText('成绩已保存在此浏览器。');

    await retryButton.click();
    await expect(page.locator('#答题')).toBeVisible();
    await expect(page.locator('#exercise-type')).toHaveText('错题重练');
    await expect(page.locator('#progress-count')).toHaveText('1 / 1');
    const retryAnswer = await answerForVisibleQuestion();
    await answerInput.fill(String(retryAnswer));
    await answerButton.click();
    await expect(page.locator('#answer-feedback')).toHaveText('答对了，真棒！');
    await answerButton.click();
    await expect(page.locator('#成绩')).toBeVisible();
    await expect(page.locator('#result-type')).toHaveText('错题重练成绩');
    await expect(page.locator('#save-message')).toHaveText('成绩已保存在此浏览器。');

    await page.getByRole('link', { name: '查看历史' }).click();
    await expect(page.locator('#历史')).toBeVisible();
    await expect(page.locator('.history-card')).toHaveCount(2);
    await page.reload();
    await expect(page.locator('#历史')).toBeVisible();
    await expect(page.locator('.history-card')).toHaveCount(2);
    await expect(page.locator('#history-list')).toContainText('普通练习');
    await expect(page.locator('#history-list')).toContainText('错题重练');
    const historyCard = page.locator('#history-list .history-card').first();
    const newPracticeLink = page.locator('#历史').getByRole('link', { name: '开始新练习' });
    await inspectViewport(320, '#历史', newPracticeLink);
    await assertControlUsable(historyCard);
    await addCaption('历史', 320);
    await page.screenshot({ path: testInfo.outputPath('history-320.png'), fullPage: true });
    await inspectViewport(1280, '#历史', newPracticeLink);
    await assertControlUsable(historyCard);
    await addCaption('历史', 1280);
    await page.screenshot({ path: testInfo.outputPath('history-1280.png'), fullPage: true });
    await page.setViewportSize({ width: 320, height: 900 });
    await assertNoHorizontalOverflow(320);

    await newPracticeLink.click();
    for (const [operation, checked] of [['+', true], ['-', false], ['*', false], ['/', true]]) {
      const checkbox = page.locator(`input[name="operation"][value="${operation}"]`);
      if (checked) await checkbox.check();
      else await checkbox.uncheck();
    }
    await page.locator('#question-count').fill('2');
    await page.locator('#settings-form button[type="submit"]').click();
    await expect(page.locator('#答题')).toBeVisible();
    for (let index = 0; index < 2; index += 1) {
      const correctAnswer = await answerForVisibleQuestion();
      await answerInput.fill(String(correctAnswer));
      await answerButton.click();
      await expect(page.locator('#answer-feedback')).toHaveText('答对了，真棒！');
      await answerButton.click();
    }
    await expect(page.locator('#成绩')).toBeVisible();
    await expect(page.locator('#results-heading')).toHaveText('太棒了，全都答对！');
    await expect(page.locator('#wrong-list')).toContainText('本轮没有错题，继续保持！');
    await expect(retryButton).toBeHidden();
    await expect(page.locator('#save-message')).toHaveText('成绩已保存在此浏览器。');

    const storageFailurePage = await page.context().newPage();
    await storageFailurePage.addInitScript(() => {
      const originalSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (this === window.localStorage) {
          throw new DOMException('Blocked for acceptance test', 'QuotaExceededError');
        }
        return originalSetItem.call(this, key, value);
      };
    });
    await storageFailurePage.setViewportSize({ width: 320, height: 900 });
    await storageFailurePage.goto(baseURL);
    for (const [operation, checked] of [['+', true], ['-', false], ['*', false], ['/', false]]) {
      const checkbox = storageFailurePage.locator(`input[name="operation"][value="${operation}"]`);
      if (checked) await checkbox.check();
      else await checkbox.uncheck();
    }
    await storageFailurePage.locator('#question-count').fill('1');
    await storageFailurePage.locator('#min').fill('1');
    await storageFailurePage.locator('#max').fill('12');
    await storageFailurePage.locator('#settings-form button[type="submit"]').click();
    const storageQuestionText = await storageFailurePage.locator('#question-text').textContent();
    const storageMatch = storageQuestionText?.match(/(-?\d+)\s*([+*/-])\s*(-?\d+)\s*=\s*\?/);
    assert(storageMatch, `Unexpected visible question: ${storageQuestionText}`);
    assert.equal(storageMatch[2], '+', 'Storage-failure exercise uses the explicitly selected addition setting');
    const storageAnswer = Number(storageMatch[1]) + Number(storageMatch[3]);
    await storageFailurePage.locator('#answer').fill(String(storageAnswer));
    await storageFailurePage.locator('#answer-button').click();
    await expect(storageFailurePage.locator('#answer-feedback')).toHaveText('答对了，真棒！');
    await storageFailurePage.locator('#answer-button').click();
    await expect(storageFailurePage.locator('#成绩')).toBeVisible();
    await expect(storageFailurePage.locator('#score')).toContainText('1 / 1');
    await expect(storageFailurePage.locator('#save-message')).toHaveText('本次结果未能保存到此浏览器；你仍可查看当前成绩。');
    await storageFailurePage.close();
  } finally {
    if (server?.listening) {
      server.closeAllConnections();
      await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
    }
  }
});

test('reviews delivery scope and confirms no unauthorized Git operation or out-of-scope material access is recorded', async ({}, testInfo) => {
  const actualFiles = await listDeliverableFiles();
  const currentTextPaths = [...authorizedTextFiles];
  const testPath = relativeProjectPath(testInfo.file);
  expect(currentTextPaths.filter((path) => path === testPath)).toHaveLength(1);
  expect(currentTextPaths).toHaveLength(authorizedTextFiles.length);
  expect(currentTextPaths).toEqual([...authorizedTextFiles].sort());
  for (const path of baselineFiles) expect(actualFiles).toContain(path);
  for (const path of authorizedTextFiles) expect(actualFiles).toContain(path);
  expect(actualFiles).not.toContain('TESTPILOT_DELIVERY_AUDIT_JSON');
  assertDeliveryInventory(actualFiles);

  const preScreenshotFiles = [...baselineFiles, ...authorizedTextFiles].sort();
  const finalFiles = [...baselineFiles, ...authorizedTextFiles, ...authorizedScreenshotFiles].sort();
  assert.doesNotThrow(() => assertDeliveryInventory(preScreenshotFiles));
  assert.doesNotThrow(() => assertDeliveryInventory(finalFiles));
  assert.throws(() => assertDeliveryInventory([...preScreenshotFiles, authorizedScreenshotFiles[0]]));
  assert.throws(() => assertDeliveryInventory([...finalFiles, authorizedScreenshotFiles[0]]));
  assert.throws(() => assertDeliveryInventory([...preScreenshotFiles, 'Tests/visual-acceptance.spec.mjs']));
  assert.throws(() => assertDeliveryInventory([...preScreenshotFiles, '../unauthorized.txt']));
  assert.throws(() => assertDeliveryInventory(preScreenshotFiles.filter((path) => path !== baselineFiles[0])));
  assert.throws(() => assertDeliveryInventory([...preScreenshotFiles, 'unauthorized.txt']));

  // The supplied host material has no complete Git-operation or file-access log. Inventory checks do not establish
  // whether unreported external operations or accesses occurred, so the audit conclusion remains limited to available records.
});
