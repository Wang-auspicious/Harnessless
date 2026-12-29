'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const generator = require('../generator.js');

const defaults = { operations: ['+', '-'], min: 0, max: 20, count: 10 };
const all = ['+', '-', '*', '/'];
const symbols = { '+': '+', '-': '−', '*': '×', '/': '÷' };
const plain = value => JSON.parse(JSON.stringify(value));
const expressions = sheet => sheet.questions.map(q => q.expression);

function checkSheet(sheet, expected) {
  assert.equal(sheet.ok, true);
  assert.deepEqual(sheet.settings, expected);
  assert.ok(Array.isArray(sheet.questions));
  assert.equal(sheet.questions.length, expected.count);
  for (const [index, question] of sheet.questions.entries()) {
    const { number, operator, a, b, answer, expression } = question;
    assert.equal(number, index + 1);
    assert.ok(expected.operations.includes(operator));
    for (const operand of [a, b]) {
      assert.ok(Number.isInteger(operand));
      assert.ok(operand >= expected.min && operand <= expected.max);
    }
    assert.equal(expression, `${a} ${symbols[operator]} ${b} =`);
    assert.ok(Number.isInteger(answer));
    assert.ok(answer >= 0);
    switch (operator) {
      case '+':
        assert.ok(a + b <= expected.max);
        assert.equal(answer, a + b);
        break;
      case '-':
        assert.ok(a >= b);
        assert.equal(answer, a - b);
        break;
      case '*':
        assert.equal(answer, a * b);
        break;
      case '/':
        assert.notEqual(b, 0);
        assert.equal(a % b, 0);
        assert.equal(answer, a / b);
        break;
      default:
        assert.fail(`未知运算：${operator}`);
    }
  }
}

function generateChecked(settings) {
  const expected = structuredClone(settings);
  const sheet = generator.generate(settings);
  assert.deepEqual(settings, expected);
  checkSheet(sheet, expected);
  return sheet;
}

function checkDefault(sheet) {
  checkSheet(sheet, defaults);
  assert.equal(sheet.questions.filter(q => q.operator === '+').length, 5);
  assert.equal(new Set(expressions(sheet)).size, 10);
  for (const q of sheet.questions) assert.ok(q.answer >= 0 && q.answer <= 20);
}

function checkFailure(result, field) {
  assert.equal(result.ok, false);
  assert.equal(result.field, field);
  assert.match(result.error, /[\u4e00-\u9fff]/);
  assert.equal('questions' in result, false);
}

function rejectInput(input, field, original, pattern) {
  const inputBefore = structuredClone(input);
  const before = structuredClone(original);
  const result = generator.generate(input);
  checkFailure(result, field);
  if (pattern) assert.match(result.error, pattern);
  assert.deepEqual(input, inputBefore);
  assert.deepEqual(original, before);
}

function checkChange(sheet, expected) {
  const before = structuredClone(sheet);
  const next = generator.regenerate(sheet);
  assert.deepEqual(sheet, before);
  checkSheet(next, expected);
  assert.notDeepEqual(expressions(next), expressions(before));
  return next;
}

function checkUnique(sheet) {
  const before = structuredClone(sheet);
  assert.equal(new Set(expressions(sheet)).size, 1);
  assert.match(sheet.hint, /调整|扩大/);
  const result = generator.regenerate(sheet);
  checkFailure(result, 'settings');
  assert.match(result.error, /调整|扩大/);
  assert.deepEqual(sheet, before);
  return result;
}

function checkHundred(operator, count, answer) {
  const sheet = generateChecked({ operations: [operator], min: 100, max: 100, count });
  for (const q of sheet.questions) {
    assert.equal(q.a, 100);
    assert.equal(q.b, 100);
    assert.equal(q.answer, answer);
  }
  return sheet;
}

function findBrowser() {
  const env = process.env;
  const candidates = [
    env.EDGE_PATH, env.MSEDGE_PATH, env.EDGE_BIN, env.CHROME_PATH,
    env.CHROME_BIN, env.CHROMIUM_PATH, env.CHROMIUM_BIN, env.BROWSER_PATH,
    '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable', '/snap/bin/chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium'
  ];
  for (const root of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean)) {
    candidates.push(
      path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(root, 'Chromium', 'Application', 'chrome.exe')
    );
  }
  for (const directory of (env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const name of ['msedge.exe', 'chrome.exe', 'chromium', 'chromium-browser', 'google-chrome']) {
      candidates.push(path.join(directory, name));
    }
  }
  const browser = candidates.find(file => file && fs.existsSync(file) && fs.statSync(file).isFile());
  assert.ok(browser, '未找到 Edge 或 Chromium，请设置 EDGE_PATH 或 CHROMIUM_PATH。');
  return browser;
}

async function waitFor(read, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(50);
  }
  throw new Error(`等待${label}超时`);
}

async function connectCDP(url) {
  const socket = new WebSocket(url);
  let sequence = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });
  socket.addEventListener('close', () => {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error('浏览器调试连接已关闭'));
    }
    pending.clear();
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('连接浏览器超时'));
    }, 10000);
    socket.addEventListener('open', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('无法连接浏览器调试端口'));
    }, { once: true });
  });

  function send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} 超时`));
      }, 10000);
      pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
  return { socket, send };
}

async function browserExercise(t) {
  assert.equal(typeof WebSocket, 'function', '需要 Node 22 内置 WebSocket');
  const browser = findBrowser();
  const moduleUrl = pathToFileURL(require.resolve('../generator.js')).href;
  const evidence = fs.mkdtempSync(path.join(os.tmpdir(), 'generator-evidence-'));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'generator-profile-'));
  const page = path.join(evidence, 'browser.html');
  const screenshot = path.join(evidence, 'browser.png');
  const resultFile = path.join(evidence, 'result.json');
  t.diagnostic(`浏览器：${browser}；截图：${screenshot}；结果：${resultFile}`);
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>默认练习</title>
<style>body{font:20px sans-serif;margin:24px}p{margin:8px 0}</style>
<script>
window.errors = [];
window.addEventListener('error', event => window.errors.push(event.message || '本地脚本加载失败'), true);
</script>
<script src="${moduleUrl}"></script></head>
<body><h1>默认练习</h1><main></main>
<script>
const api = window.WorksheetGenerator;
const sheet = api.generate();
for (const q of sheet.questions) {
  const line = document.createElement('p');
  line.textContent = q.number + '. ' + q.expression + ' ' + q.answer;
  document.querySelector('main').appendChild(line);
}
window.exercise = { defaults: api.DEFAULT_SETTINGS, sheet };
</script></body></html>`;
  let child;
  let cdp;
  let launchError;
  let exited;
  try {
    fs.writeFileSync(page, html, 'utf8');
    const args = ['--headless=new', '--remote-debugging-port=0',
      `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--disable-extensions', '--window-size=960,800', 'about:blank'];
    child = spawn(browser, args, { stdio: 'ignore', windowsHide: true });
    exited = new Promise(resolve => {
      child.once('exit', resolve);
      child.once('error', error => {
        launchError = error;
        resolve();
      });
    });
    const portFile = path.join(profile, 'DevToolsActivePort');
    const endpoint = await waitFor(() => {
      if (launchError) throw launchError;
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`浏览器提前退出：${child.exitCode ?? child.signalCode}`);
      }
      if (!fs.existsSync(portFile)) return null;
      const [port, route] = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
      if (!/^\d+$/.test(port) || !route?.startsWith('/devtools/browser/')) return null;
      return `ws://127.0.0.1:${port}${route}`;
    }, 'DevToolsActivePort');
    cdp = await connectCDP(endpoint);
    const version = await cdp.send('Browser.getVersion');
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const send = (method, params) => cdp.send(method, params, sessionId);
    await send('Page.enable');
    const url = pathToFileURL(page).href;
    const navigation = await send('Page.navigate', { url });
    assert.equal(navigation.errorText, undefined);
    const actual = await waitFor(async () => {
      const response = await send('Runtime.evaluate', {
        expression: `location.href === ${JSON.stringify(url)} && document.readyState === 'complete' ? ({
          errors: window.errors, exercise: window.exercise,
          lines: Array.from(document.querySelectorAll('main p'), p => p.textContent),
          url: location.href, viewport: [innerWidth, innerHeight]
        }) : null`,
        returnByValue: true
      });
      assert.equal(response.exceptionDetails, undefined);
      return response.result.value;
    }, '本地练习页面加载');
    const capture = await send('Page.captureScreenshot', { format: 'png' });
    const png = Buffer.from(capture.data, 'base64');
    fs.writeFileSync(screenshot, png);
    fs.writeFileSync(resultFile, JSON.stringify({ browser, version, moduleUrl, screenshot, actual }, null, 2));
    assert.deepEqual(png.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    assert.equal(actual.url, url);
    assert.deepEqual(actual.errors, []);
    assert.ok(actual.exercise);
    assert.deepEqual(actual.exercise.defaults, defaults);
    checkDefault(actual.exercise.sheet);
    assert.deepEqual(actual.lines, actual.exercise.sheet.questions.map(q =>
      `${q.number}. ${q.expression} ${q.answer}`));
  } finally {
    if (cdp) {
      try {
        await cdp.send('Browser.close');
      } catch {
        // 浏览器可能在回传关闭响应前断开连接。
      }
      cdp.socket.close();
    }
    if (child && child.pid && child.exitCode === null && child.signalCode === null) {
      await Promise.race([exited, delay(1500, undefined, { ref: false })]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await Promise.race([exited, delay(3000, undefined, { ref: false })]);
      }
    }
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

describe('Generator/Rules', () => {
  test('AC-01', () => {
    assert.deepEqual(generator.DEFAULT_SETTINGS, defaults);
    checkDefault(generator.generate());
    const context = {};
    const source = fs.readFileSync(require.resolve('../generator.js'), 'utf8');
    vm.runInNewContext(source, context);
    assert.deepEqual(plain(context.WorksheetGenerator.DEFAULT_SETTINGS), defaults);
    checkDefault(plain(context.WorksheetGenerator.generate()));
  });

  test('AC-02', () => {
    for (const operations of [all, ...all.map(op => [op])]) {
      for (const count of [1, 100]) {
        const sheet = generateChecked({ operations, min: 0, max: 100, count });
        assert.equal(new Set(expressions(sheet)).size, count);
        const frequencies = operations.map(op => sheet.questions.filter(q => q.operator === op).length);
        assert.ok(Math.max(...frequencies) - Math.min(...frequencies) <= 1);
      }
    }
    const small = generateChecked({ operations: all, min: 2, max: 4, count: 12 });
    assert.equal(new Set(expressions(small)).size, 12);
  });

  test('AC-03', () => {
    const original = generator.generate();
    checkDefault(original);
    const before = structuredClone(original);
    for (const input of [null, undefined, {}]) rejectInput(input, 'operations', original);
    for (const operations of [[], ['+', '?'], '+']) {
      rejectInput({ ...defaults, operations }, 'operations', original);
    }
    for (const field of ['min', 'max', 'count']) {
      const missing = structuredClone(defaults);
      delete missing[field];
      rejectInput(missing, field, original);
      for (const value of [undefined, null, '', '5', NaN, Infinity, 1.5, -1, 101]) {
        rejectInput({ ...defaults, [field]: value }, field, original);
      }
    }
    rejectInput({ ...defaults, count: 0 }, 'count', original);
    rejectInput({ ...defaults, min: 21 }, 'min', original);
    rejectInput({ ...defaults, operations: ['-', '+'], min: 11 }, 'operations', original, /加法/);
    rejectInput({ ...defaults, operations: ['*', '/'], max: 0 }, 'operations', original, /除法/);
    assert.deepEqual(original, before);
  });

  test('AC-06', () => {
    const context = vm.createContext({});
    vm.runInContext('Math.random = () => 0;', context);
    vm.runInContext(fs.readFileSync(require.resolve('../generator.js'), 'utf8'), context);
    const api = context.WorksheetGenerator;
    for (const count of [1, 2, 100]) {
      const input = { operations: ['-'], min: 0, max: 1, count };
      const expected = structuredClone(input);
      const original = api.generate(input);
      checkSheet(plain(original), expected);
      const before = plain(original);
      input.max = 0;
      input.operations.push('/');
      assert.deepEqual(plain(original), before);
      const next = plain(api.regenerate(original));
      checkSheet(next, expected);
      assert.notDeepEqual(expressions(next), expressions(before));
      assert.deepEqual(plain(original), before);
    }
  });

  test('AC-07', () => {
    const original = generator.generate();
    checkDefault(original);
    for (const operations of [['+'], all]) {
      rejectInput({ operations, min: 100, max: 100, count: 100 }, 'operations', original, /加法/);
    }
    for (const [operator, answer] of [['-', 0], ['*', 10000], ['/', 1]]) {
      checkUnique(checkHundred(operator, 100, answer));
    }
    const settings = { operations: ['-', '*', '/'], min: 100, max: 100, count: 100 };
    checkChange(generateChecked(settings), settings);
    const zero = generateChecked({ operations: ['+'], min: 0, max: 0, count: 1 });
    assert.equal(zero.questions[0].answer, 0);
    checkUnique(zero);
  });

  test('AC-02 仅乘法1至9的8道题沿用设置换题', () => {
    const settings = { operations: ['*'], min: 1, max: 9, count: 8 };
    const original = generateChecked(settings);
    const next = checkChange(original, settings);
    for (const sheet of [original, next]) {
      for (const q of sheet.questions) {
        assert.equal(q.operator, '*');
        assert.equal(q.expression, `${q.a} × ${q.b} =`);
        assert.equal(q.answer, q.a * q.b);
      }
    }
    assert.ok(next.questions.some((q, i) => q.expression !== original.questions[i].expression));
  });

  test('AC-03 减法非负且除法非零整除并逐题复算', () => {
    for (const operator of ['-', '/']) {
      const settings = { operations: [operator], min: 0, max: 20, count: 10 };
      const sheet = generateChecked(settings);
      for (const [i, q] of sheet.questions.entries()) {
        assert.equal(q.number, i + 1);
        assert.equal(q.operator, operator);
        if (operator === '-') {
          assert.ok(q.a >= q.b);
          assert.ok(q.answer >= 0);
          assert.equal(q.answer, q.a - q.b);
        } else {
          assert.notEqual(q.b, 0);
          assert.equal(q.a % q.b, 0);
          assert.equal(q.answer, q.a / q.b);
          assert.equal(q.answer * q.b, q.a);
        }
      }
      const defective = structuredClone(sheet);
      defective.questions[9].answer += 1;
      assert.throws(() => checkSheet(defective, settings), { code: 'ERR_ASSERTION' });
    }
  });

  test('AC-07 题量两端允许重复且唯一算式换题提示调整', () => {
    for (const count of [1, 100]) {
      const settings = { operations: ['*'], min: 1, max: 1, count };
      const sheet = generateChecked(settings);
      assert.equal(sheet.questions.length, count);
      for (const [i, q] of sheet.questions.entries()) {
        assert.equal(q.number, i + 1);
        assert.equal(q.expression, '1 × 1 =');
        assert.equal(q.answer, 1);
      }
      assert.equal(new Set(expressions(sheet)).size, 1);
      const before = structuredClone(sheet);
      const result = checkUnique(sheet);
      assert.equal(result.field, 'settings');
      assert.match(result.error, /只有一道|唯一/);
      assert.match(result.error, /调整|扩大数字范围|增加运算种类/);
      assert.deepEqual(sheet, before);
      checkSheet(sheet, settings);
    }
  });

  test('AC-06 无效输入拒绝且保留原题', () => {
    const original = generator.generate();
    checkDefault(original);
    const before = structuredClone(original);
    function reject(input, field, pattern) {
      rejectInput(input, field, original, pattern);
      assert.deepEqual(original, before);
      checkChange(original, defaults);
    }
    reject({ ...defaults, operations: [] }, 'operations');
    const addition = { ...defaults, operations: ['+'] };
    for (const field of ['min', 'max', 'count']) {
      const input = structuredClone(addition);
      delete input[field];
      reject(input, field);
    }
    for (const min of [-1, 0.5, 1.5]) reject({ ...addition, min }, 'min');
    for (const max of [101, 19.5]) reject({ ...addition, max }, 'max');
    reject({ ...addition, min: 10, max: 9 }, 'min');
    for (const count of [0, 101, 1.5, 2.5]) reject({ ...addition, count }, 'count');
    for (const operations of [['/'], ['+', '/']]) {
      reject({ operations, min: 0, max: 0, count: 10 }, 'operations', /除法/);
    }
    for (const operations of [['+'], ['+', '/'], all]) {
      reject({ operations, min: 100, max: 100, count: 10 }, 'operations', /加法/);
    }
    for (const [operator, answer] of [['-', 0], ['*', 10000], ['/', 1]]) {
      checkHundred(operator, 10, answer);
    }
    generateChecked({ operations: ['-', '*', '/'], min: 100, max: 100, count: 10 });
    checkHundred('*', 1, 10000);
    checkHundred('-', 1, 0);
    const division = checkHundred('/', 1, 1);
    const divisionBefore = structuredClone(division);
    rejectInput({ operations: ['+'], min: 100, max: 100, count: 1 }, 'operations', division, /加法/);
    assert.deepEqual(division, divisionBefore);
    assert.equal(division.questions[0].expression, '100 ÷ 100 =');
    assert.equal(division.questions[0].answer, 1);
    assert.deepEqual(original, before);
  });

  test('AC-01 真实浏览器离线加载 generator.js 并逐题复算默认练习',
    { timeout: 90000 }, browserExercise);
});

test('AC-06 默认加减混选拒绝题量2.5及无效数值并保留原练习', () => {
  const cases = [
    [{ ...defaults, count: 2.5 }, 'count'],
    [{ ...defaults, max: 19.5 }, 'max'],
    [{ ...defaults, min: 10, max: 9 }, 'min'],
    [{ ...defaults, min: -1 }, 'min'],
    [{ ...defaults, max: 101 }, 'max'],
    [{ ...defaults, min: 1.5 }, 'min'],
    [{ ...defaults, count: 0 }, 'count'],
    [{ ...defaults, count: 101 }, 'count']
  ];
  for (const [input, field] of cases) {
    const original = generator.generate();
    checkDefault(original);
    const before = structuredClone(original);
    const inputBefore = structuredClone(input);
    assert.deepEqual(input.operations, ['+', '-']);
    const result = generator.generate(input);
    assert.equal(result.ok, false);
    assert.equal(typeof result.error, 'string');
    assert.ok(result.error.trim().length > 0, '无效设置必须返回非空错误信息');
    assert.match(result.error, /[\u4e00-\u9fff]/);
    assert.equal(result.field, field);
    assert.equal('questions' in result, false);
    assert.deepEqual(input, inputBefore);
    assert.deepEqual(original, before);
    rejectInput(input, field, original);
    assert.deepEqual(original.settings, defaults);
    assert.deepEqual(original.questions, before.questions);
    checkDefault(original);
    checkChange(original, defaults);
    assert.deepEqual(original, before);
  }
});

test('AC-03 仅提供无效运算时优先报告operations且保留默认练习', () => {
  for (const input of [{ operations: [] }, { operations: ['+', '?'] }, { operations: '+' }]) {
    const original = generator.generate();
    checkDefault(original);
    const before = structuredClone(original);
    const inputBefore = structuredClone(input);
    const result = generator.generate(input);
    assert.equal(result.ok, false);
    assert.equal(typeof result.error, 'string');
    assert.ok(result.error.trim().length > 0, '无效运算必须返回非空错误信息');
    assert.match(result.error, /[\u4e00-\u9fff]/);
    assert.equal(result.field, 'operations');
    assert.equal('questions' in result, false);
    assert.deepEqual(input, inputBefore);
    assert.deepEqual(original, before);
    rejectInput(input, 'operations', original);
    assert.deepEqual(original.settings, defaults);
    assert.deepEqual(original.questions, before.questions);
    checkDefault(original);
    checkChange(original, defaults);
    assert.deepEqual(original, before);
  }
});
