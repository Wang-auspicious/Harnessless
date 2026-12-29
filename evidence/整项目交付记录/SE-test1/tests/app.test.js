'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const generator = require('../generator.js');
const { createPractice, mountPractice } = require('../app.js');

const defaults = generator.DEFAULT_SETTINGS;
const expressions = rows => rows.map(row => row.expression);
const multiplication = { operations: ['*'], min: 1, max: 9, count: 8 };

// 使用真实入口的控件标识挂载事件；仅模拟 DOM 的基础操作，不模拟业务逻辑。
function page() {
  const html = fs.readFileSync(require.resolve('../index.html'), 'utf8');
  class Element {
    constructor() { this.children = []; this.listeners = {}; this.attributes = {}; }
    get valueAsNumber() { return this.value === '' || this.value === undefined ? NaN : Number(this.value); }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    addEventListener(type, handler) { this.listeners[type] = handler; }
    emit(type = 'click') { this.listeners[type]({ preventDefault() {} }); }
    setAttribute(key, value) { this.attributes[key] = value; }
    removeAttribute(key) { delete this.attributes[key]; }
    focus() { this.focused = true; }
    scrollIntoView() {}
  }
  const controls = Object.fromEntries(Array.from(html.matchAll(/\bid="([^"]+)"/g), match => [match[1], new Element()]));
  const checks = Array.from(html.matchAll(/name="operation" value="([^"]+)"([^>]*)/g), match =>
    Object.assign(new Element(), { value: match[1], checked: /\bchecked\b/.test(match[2]) }));
  for (const field of ['min', 'max', 'count']) {
    const input = html.match(new RegExp(`<input\\b[^>]*id="${field}"[^>]*>`));
    assert.ok(input);
    controls[field].value = input[0].match(/\bvalue="([^"]+)"/)[1];
  }
  controls.settings.querySelectorAll = () => checks;
  const view = new Element();
  const doc = { defaultView: view, createElement: () => new Element(), getElementById: id => controls[id] };
  const practice = mountPractice(doc, generator, () => view.emit('beforeprint'));
  function rows() {
    return controls.questions.children.map(li => {
      const [number, expression, blank] = li.children;
      const row = { number: number.textContent, expression: expression.textContent };
      if (blank.children.length) row.answer = blank.children[0].textContent;
      return row;
    });
  }
  function edit(operations, min, max, count) {
    checks.forEach(c => { c.checked = operations.includes(c.value); });
    Object.assign(controls.min, { value: min });
    Object.assign(controls.max, { value: max });
    Object.assign(controls.count, { value: count });
  }
  return { controls, checks, rows, view, practice, edit, submit: () => controls.settings.emit('submit') };
}

function verify(rows, settings, visible) {
  assert.equal(rows.length, settings.count);
  rows.forEach((row, i) => {
    assert.equal(Number(row.number), i + 1);
    const match = /^(\d+) ([+−×÷]) (\d+) =$/.exec(row.expression);
    assert.ok(match, row.expression);
    const [, left, symbol, right] = match;
    const a = Number(left), b = Number(right);
    const op = { '+': '+', '−': '-', '×': '*', '÷': '/' }[symbol];
    assert.ok(settings.operations.includes(op));
    for (const n of [a, b]) {
      assert.ok(Number.isInteger(n) && n >= settings.min && n <= settings.max);
    }
    if (op === '/') { assert.notEqual(b, 0); assert.equal(a % b, 0); }
    const answer = op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : a / b;
    assert.ok(Number.isInteger(answer) && answer >= 0);
    if (op === '+') assert.ok(answer <= settings.max);
    if (visible) assert.equal(String(row.answer), String(answer));
    else assert.equal(Object.hasOwn(row, 'answer'), false);
  });
}

test('AC-01 首次打开直接生成中文默认练习并隐藏答案', () => {
  const { controls, checks, rows, practice } = page();
  assert.deepEqual(checks.filter(c => c.checked).map(c => c.value), ['+', '-']);
  assert.deepEqual(practice.settings, { operations: ['+', '-'], min: 0, max: 20, count: 10 });
  assert.equal(controls.summary.textContent, '0–20 范围 · 共 10 题');
  assert.equal(controls.sheetTitle.textContent, '加减混合练习');
  assert.equal(controls.toggleText.textContent, '查看答案');
  for (const field of ['min', 'max', 'count']) assert.equal(controls[field].valueAsNumber, defaults[field]);
  verify(rows(), defaults, false);
  assert.ok(rows().every(row => { const m = /^(\d+) ([+−]) (\d+) =$/.exec(row.expression); return m && (m[2] === '+' ? Number(m[1]) + Number(m[3]) : Number(m[1]) - Number(m[3])) <= 20; }));
});

test('AC-02 换题沿用生效乘法设置并忽略未提交编辑', () => {
  const { controls, rows, practice, edit, submit } = page();
  edit(['*'], 1, 9, 8);
  submit();
  const first = rows();
  verify(first, multiplication, false);
  controls.refresh.emit();
  const second = rows();
  verify(second, multiplication, false);
  assert.deepEqual(practice.settings, multiplication);
  assert.notDeepEqual(expressions(second), expressions(first));
  edit(['-'], 0, 20, 10);
  controls.refresh.emit();
  const third = rows();
  verify(third, multiplication, false);
  assert.deepEqual(practice.settings, multiplication);
  assert.notDeepEqual(expressions(third), expressions(second));
  assert.equal(controls.count.valueAsNumber, 10);
  assert.equal(controls.min.valueAsNumber, 0);
  assert.equal(controls.max.valueAsNumber, 20);
});

test('AC-04 答案显隐与当前题号同步且换题和重新生成后重置', () => {
  const { controls, rows, practice, edit, submit } = page();
  const first = rows();
  controls.toggle.emit();
  const shown = rows();
  verify(shown, defaults, true);
  assert.deepEqual(expressions(shown), expressions(first));
  assert.equal(controls.toggle.attributes['aria-pressed'], 'true');
  controls.toggle.emit();
  assert.deepEqual(rows(), first);
  verify(rows(), defaults, false);
  controls.toggle.emit();
  assert.deepEqual(rows(), shown);
  controls.refresh.emit();
  const next = rows();
  verify(next, defaults, false);
  assert.notDeepEqual(expressions(next), expressions(first));
  assert.equal(controls.toggle.attributes['aria-pressed'], 'false');
  controls.toggle.emit();
  verify(rows(), defaults, true);
  assert.deepEqual(expressions(rows()), expressions(next));
  edit(['*'], 1, 9, 8);
  submit();
  const regenerated = rows();
  verify(regenerated, multiplication, false);
  assert.deepEqual(practice.settings, multiplication);
  controls.toggle.emit();
  verify(rows(), multiplication, true);
  assert.deepEqual(expressions(rows()), expressions(regenerated));
});

test('无效输入保留原题、生效设置及可见答案', () => {
  const { controls, rows, practice, edit, submit } = page();
  controls.toggle.emit();
  const before = rows();
  const summary = controls.summary.textContent;
  const cases = [
    [['+', '-'], '', 20, 10, 'min'], [['+'], 0, '', 10, 'max'], [['+'], 0, 20, '', 'count'],
    [['+'], 0.5, 20, 10, 'min'], [['+'], 0, 19.5, 10, 'max'], [['+'], 0, 20, 1.5, 'count'],
    [[], 0, 20, 10, 'operations'], [['+'], 10, 9, 10, 'min'],
    [['+'], -1, 20, 10, 'min'], [['+'], 0, 101, 10, 'max'],
    [['+'], 0, 20, 0, 'count'], [['+'], 0, 20, 101, 'count'],
    [['/'], 0, 0, 10, 'operations'], [['+', '/'], 0, 0, 10, 'operations']
  ];
  for (const [ops, min, max, count, field] of cases) {
    edit(ops, min, max, count);
    submit();
    assert.ok(controls.notice.textContent);
    assert.deepEqual(rows(), before);
    assert.deepEqual(practice.settings, defaults);
    assert.equal(controls.summary.textContent, summary);
    assert.equal(controls.toggle.attributes['aria-pressed'], 'true');
    if (field !== 'operations') {
      assert.equal(controls[field].attributes['aria-invalid'], 'true');
      assert.equal(controls[field].value, { min, max, count }[field]);
    }
  }
  controls.refresh.emit();
  verify(rows(), defaults, false);
  assert.notDeepEqual(expressions(rows()), expressions(before));
});

test('学生打印隔离答案，打印完成或取消后恢复屏幕状态', () => {
  for (const visible of [false, true]) {
    const { controls, rows, view, practice } = page();
    if (visible) controls.toggle.emit();
    const screen = rows();
    const student = practice.printRows();
    verify(student, defaults, false);
    assert.deepEqual(expressions(student), expressions(screen));
    controls.print.emit();
    assert.deepEqual(rows(), student);
    assert.ok(controls.questions.children.every(li => li.children[2].children.length === 0));
    view.emit('afterprint');
    assert.deepEqual(rows(), screen);
    assert.equal(controls.toggle.attributes['aria-pressed'], String(visible));
    assert.deepEqual(practice.settings, defaults);
  }
  const css = fs.readFileSync(require.resolve('../style.css'), 'utf8').split('@media print')[1];
  assert.match(css, /form[^{}]*\.toolbar[^{}]*\.answer[^{}]*\{\s*display:\s*none\s*!important/);
  assert.match(css, /\.blank\s*\{[^}]*border-bottom/);
});

test('唯一算式提示调整，换题失败不改变答案', () => {
  const practice = createPractice(generator);
  const result = practice.generate({ operations: ['*'], min: 1, max: 1, count: 100 });
  assert.match(result.hint, /扩大/);
  practice.toggle();
  const before = practice.rows();
  verify(before, { operations: ['*'], min: 1, max: 1, count: 100 }, true);
  const failure = practice.refresh();
  assert.equal(failure.ok, false);
  assert.match(failure.error, /扩大/);
  assert.deepEqual(practice.rows(), before);
  assert.deepEqual(practice.settings, result.settings);
});

test('真实入口的 ID 唯一且图标引用有效', () => {
  const html = fs.readFileSync(require.resolve('../index.html'), 'utf8');
  const ids = Array.from(html.matchAll(/\sid\s*=\s*["']([^"']+)["']/gi), match => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  const refresh = html.match(/<button\b[^>]*\sid=["']refresh["'][^>]*>([\s\S]*?)<\/button>/i);
  assert.ok(refresh);
  assert.match(refresh[1], /换一组/);
  assert.match(refresh[1], /<use\b[^>]*\shref=["']#icon-refresh["']/i);
  const symbols = new Set(Array.from(html.matchAll(/<symbol\b[^>]*\sid=["']([^"']+)["']/gi), match => match[1]));
  for (const [tag] of html.matchAll(/<use\b[^>]*>/gi)) {
    const reference = tag.match(/\shref=["']#([^"']+)["']/i);
    assert.ok(reference && symbols.has(reference[1]), `图标引用无效：${tag}`);
  }
  assert.match(html, /lang="zh-CN"/);
  for (const file of ['generator.js', 'app.js', 'style.css']) assert.ok(html.includes(`./${file}`));
});

test('独立复算校验拒绝被篡改的答案', () => {
  const practice = createPractice(generator);
  practice.generate(multiplication);
  practice.toggle();
  const output = practice.rows();
  verify(output, multiplication, true);
  output[0].answer += 1;
  assert.throws(() => verify(output, multiplication, true), error => error.code === 'ERR_ASSERTION');
  verify(practice.rows(), multiplication, true);
});

// App/State · node / integration — 旧用例补充回归，使用真实入口及事件绑定。
{
  test('App/State 多选乘除与题量加一至上限后提交', () => {
    const { controls, checks, rows, submit, practice } = page();
    const html = fs.readFileSync(require.resolve('../index.html'), 'utf8');
    const more = html.match(/<button\b[^>]*\bid="more"[^>]*>([\s\S]*?)<\/button>/i);
    assert.ok(more, '题量加一必须是真实按钮');
    assert.match(more[0], /type="button"/);
    checks.forEach(c => { c.checked = ['*', '/'].includes(c.value); });
    controls.min.value = 2;
    controls.max.value = 8;
    controls.count.value = 99;
    controls.count.emit('input');
    assert.equal(controls.more.disabled, false);
    controls.more.emit();
    assert.equal(controls.count.valueAsNumber, 100);
    assert.equal(controls.more.disabled, true);
    controls.more.emit();
    assert.equal(controls.count.valueAsNumber, 100);
    submit();
    assert.equal(rows().length, 100);
    assert.equal(controls.more.disabled, true);
    assert.deepEqual(practice.settings, { operations: ['*', '/'], min: 2, max: 8, count: 100 });
    rows().forEach((row, i) => {
      assert.equal(row.number, i + 1);
      assert.match(row.expression, /^[2-8] [×÷] [2-8] =$/);
      assert.equal(Object.hasOwn(row, 'answer'), false);
    });
    controls.toggle.emit();
    verify(rows(), { operations: ['*', '/'], min: 2, max: 8, count: 100 }, true);
  });

  test('App/State 手动编辑题量同步加一按钮且不提交练习', () => {
    const { controls, rows, practice } = page();
    const before = rows();
    for (const [value, disabled] of [[100, true], [99, false], [101, true], [10, false], ['', false]]) {
      controls.count.value = value;
      controls.count.emit('input');
      assert.equal(controls.more.disabled, disabled);
      assert.deepEqual(rows(), before);
      assert.deepEqual(practice.settings, defaults);
    }
    controls.count.value = 100;
    controls.count.emit('change');
    assert.equal(controls.more.disabled, true);
    controls.count.value = 1;
    controls.count.emit('change');
    assert.equal(controls.more.disabled, false);
    controls.more.emit();
    assert.equal(controls.count.valueAsNumber, 2);
    assert.equal(controls.more.disabled, false);
    assert.deepEqual(rows(), before);
    assert.deepEqual(practice.settings, defaults);
  });
}

{
  test('App/State 非法题量提交不得被加一控件静默修正或覆盖练习', () => {
    for (const value of ['', '0', '101', '1.5', '-1']) {
      const { controls, rows, practice, submit } = page();
      controls.toggle.emit();
      const before = rows();
      const settings = practice.settings;
      const summary = controls.summary.textContent;
      controls.count.value = value;
      controls.count.emit('input');
      assert.equal(controls.count.value, value);
      submit();
      assert.match(controls.notice.textContent, /题量/);
      assert.equal(controls.count.attributes['aria-invalid'], 'true');
      assert.equal(controls.count.value, value);
      assert.deepEqual(rows(), before);
      assert.deepEqual(practice.settings, settings);
      assert.equal(controls.summary.textContent, summary);
      assert.equal(controls.toggle.attributes['aria-pressed'], 'true');
    }
  });

  test('App/State 不可行的混选运算拒绝整次提交并保留答案', () => {
    const { controls, rows, practice, edit, submit } = page();
    controls.toggle.emit();
    const before = rows();
    const settings = practice.settings;
    const summary = controls.summary.textContent;
    edit(['+', '/'], 0, 0, 10);
    submit();
    assert.match(controls.notice.textContent, /除法/);
    assert.equal(controls.count.valueAsNumber, 10);
    assert.deepEqual(rows(), before);
    assert.deepEqual(practice.settings, settings);
    assert.equal(controls.summary.textContent, summary);
    assert.equal(controls.toggle.attributes['aria-pressed'], 'true');
    assert.ok(rows().every(row => Object.hasOwn(row, 'answer')));
    controls.refresh.emit();
    verify(rows(), settings, false);
    assert.notDeepEqual(expressions(rows()), expressions(before));
    assert.deepEqual(practice.settings, settings);
    assert.equal(controls.notice.textContent, '');
  });

  test('App/State 题量越界后手动恢复至合法边界可生成且不保留错误', () => {
    const { controls, rows, practice, submit } = page();
    const before = rows();
    controls.count.value = '101';
    controls.count.emit('input');
    assert.equal(controls.more.disabled, true);
    submit();
    assert.match(controls.notice.textContent, /题量/);
    assert.deepEqual(rows(), before);
    controls.count.value = '1';
    controls.count.emit('input');
    assert.equal(controls.more.disabled, false);
    submit();
    assert.equal(controls.notice.textContent, '');
    assert.equal(controls.count.attributes['aria-invalid'], undefined);
    assert.equal(practice.settings.count, 1);
    verify(rows(), { ...defaults, count: 1 }, false);
  });
}

;require('node:test').describe("App/State", () => {
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const generator = require('../generator.js');
const { createPractice, mountPractice } = require('../app.js');

const defaults = generator.DEFAULT_SETTINGS;
const expressions = rows => rows.map(row => row.expression);

// 用入口中的真实控件标识挂载页面事件，不依赖浏览器或第三方 DOM 包。
function page() {
  const html = fs.readFileSync(require.resolve('../index.html'), 'utf8');
  class Element {
    constructor() { this.children = []; this.listeners = {}; this.attributes = {}; }
    get valueAsNumber() { return this.value === '' ? NaN : Number(this.value); }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    addEventListener(type, handler) { this.listeners[type] = handler; }
    emit(type = 'click') { this.listeners[type]({ preventDefault() {} }); }
    setAttribute(key, value) { this.attributes[key] = value; }
    removeAttribute(key) { delete this.attributes[key]; }
    focus() { this.focused = true; }
    scrollIntoView() {}
  }
  const controls = Object.fromEntries(Array.from(html.matchAll(/\bid="([^"]+)"/g), match => [match[1], new Element()]));
  const checks = Array.from(html.matchAll(/name="operation" value="([^"]+)"/g), match => Object.assign(new Element(), { value: match[1] }));
  controls.settings.querySelectorAll = () => checks;
  const view = new Element();
  const doc = { defaultView: view, createElement: () => new Element(), getElementById: id => controls[id] };
  mountPractice(doc, generator, () => view.emit('beforeprint'));
  function rows() {
    return controls.questions.children.map(li => {
      const [number, expression, blank] = li.children;
      const row = { number: number.textContent, expression: expression.textContent };
      if (blank.children.length) row.answer = blank.children[0].textContent;
      return row;
    });
  }
  return { controls, checks, rows, view, submit: () => controls.settings.emit('submit') };
}

test('AC-01 首次打开直接展示默认练习，答案隐藏', () => {
  const { controls, checks, rows } = page();
  assert.deepEqual(checks.filter(c => c.checked).map(c => c.value), defaults.operations);
  for (const field of ['min', 'max', 'count']) assert.equal(controls[field].valueAsNumber, defaults[field]);
  assert.equal(rows().length, 10);
  rows().forEach((row, i) => {
    assert.equal(row.number, i + 1);
    assert.match(row.expression, /^\d+ [−+] \d+ =$/);
    assert.ok(!('answer' in row));
  });
  assert.equal(controls.toggleText.textContent, '查看答案');
});

test('AC-02 提交多选和参数后更新练习及题号', () => {
  const { controls, checks, rows, submit } = page();
  checks.forEach(c => { c.checked = ['*', '/'].includes(c.value); });
  controls.min.value = 2;
  controls.max.value = 8;
  controls.count.value = 99;
  controls.more.emit();
  submit();
  assert.equal(rows().length, 100);
  assert.equal(controls.more.disabled, true);
  rows().forEach((row, i) => {
    assert.equal(row.number, i + 1);
    assert.match(row.expression, /^[2-8] [×÷] [2-8] =$/);
  });
});

test('AC-03 无效输入保留原题、生效设置及可见答案', () => {
  const { controls, checks, rows, submit } = page();
  controls.toggle.emit();
  const before = rows();
  const summary = controls.summary.textContent;
  for (const [field, value] of [['min', ''], ['max', 101], ['count', 0], ['count', 2.5], ['min', 21]]) {
    controls[field].value = value;
    submit();
    assert.ok(controls.notice.textContent);
    assert.equal(controls[field].attributes['aria-invalid'], 'true');
    assert.deepEqual(rows(), before);
    assert.equal(controls.summary.textContent, summary);
    controls[field].value = defaults[field];
  }
  checks.forEach(c => { c.checked = false; });
  submit();
  assert.match(controls.notice.textContent, /运算/);
  assert.deepEqual(rows(), before);
  controls.refresh.emit();
  assert.equal(controls.summary.textContent, summary);
  assert.notDeepEqual(expressions(rows()), expressions(before));
});

test('AC-04 答案按题号同步，收起与重新生成均清除旧答案', () => {
  const { controls, checks, rows, submit } = page();
  controls.toggle.emit();
  assert.ok(rows().every(row => Number.isInteger(row.answer)));
  controls.toggle.emit();
  assert.ok(rows().every(row => !('answer' in row)));
  controls.toggle.emit();
  checks.forEach(c => { c.checked = c.value === '*'; });
  controls.min.value = controls.max.value = 100;
  controls.count.value = 2;
  submit();
  assert.deepEqual(rows(), [1, 2].map(number => ({ number, expression: '100 × 100 =' })));
  controls.toggle.emit();
  assert.deepEqual(rows().map(row => row.answer), [10000, 10000]);
  assert.equal(controls.toggleText.textContent, '隐藏答案');
});

test('AC-05 学生打印隔离答案，打印完成或取消后恢复屏幕状态', () => {
  const { controls, view, rows } = page();
  const student = rows();
  for (const visible of [false, true]) {
    if (visible) controls.toggle.emit();
    const screen = rows();
    controls.print.emit();
    assert.deepEqual(rows(), student);
    assert.ok(controls.questions.children.every(li => li.children[2].children.length === 0));
    view.emit('afterprint');
    assert.deepEqual(rows(), screen);
    assert.equal(controls.toggle.attributes['aria-pressed'], String(visible));
  }
  const css = fs.readFileSync(require.resolve('../style.css'), 'utf8').split('@media print')[1];
  assert.match(css, /form,\.toolbar,\.answer[^{}]*\{display:none!important/);
});

test('AC-06 未提交编辑后换一组沿用生效设置并隐藏答案', () => {
  const { controls, checks, rows } = page();
  const original = rows();
  controls.toggle.emit();
  controls.count.value = 1;
  controls.min.value = 99;
  checks.forEach(c => { c.checked = c.value === '/'; });
  controls.refresh.emit();
  assert.equal(rows().length, 10);
  assert.notDeepEqual(rows(), original);
  assert.ok(rows().every(row => /[+−]/.test(row.expression) && !('answer' in row)));
  assert.equal(controls.count.valueAsNumber, 1);
  assert.equal(controls.min.valueAsNumber, 99);
});

test('AC-07 唯一算式提示调整，换题失败不改变答案', () => {
  const practice = createPractice(generator);
  const result = practice.generate({ operations: ['+'], min: 0, max: 0, count: 1 });
  assert.match(result.hint, /扩大/);
  practice.toggle();
  const before = practice.rows();
  assert.equal(before[0].answer, 0);
  const failure = practice.refresh();
  assert.equal(failure.ok, false);
  assert.match(failure.error, /扩大/);
  assert.deepEqual(practice.rows(), before);
  assert.deepEqual(practice.settings, result.settings);
});

test('AC-06 真实入口的 ID 唯一，换一组按钮引用有效图标并换题隐藏答案', () => {
  const html = fs.readFileSync(require.resolve('../index.html'), 'utf8');
  const ids = Array.from(html.matchAll(/\sid\s*=\s*["']([^"']+)["']/gi), match => match[1]);
  assert.equal(new Set(ids).size, ids.length, '入口中的 id 不得重复');
  const refresh = html.match(/<button\b[^>]*\sid=["']refresh["'][^>]*>([\s\S]*?)<\/button>/i);
  assert.ok(refresh, 'refresh 必须对应按钮');
  assert.match(refresh[1], /换一组/);
  assert.match(refresh[1], /<use\b[^>]*\shref=["']#icon-refresh["']/i);
  const symbols = new Set(Array.from(html.matchAll(/<symbol\b[^>]*\sid=["']([^"']+)["']/gi), match => match[1]));
  for (const [tag] of html.matchAll(/<use\b[^>]*>/gi)) {
    const reference = tag.match(/\shref=["']#([^"']+)["']/i);
    assert.ok(reference && symbols.has(reference[1]), `图标引用无效：${tag}`);
  }

  const { controls, rows } = page();
  controls.toggle.emit();
  const before = rows();
  assert.equal(before.length, defaults.count);
  assert.ok(before.every(row => Number.isInteger(row.answer)));
  controls.refresh.emit();
  const after = rows();
  assert.equal(after.length, before.length);
  assert.notDeepEqual(expressions(after), expressions(before));
  assert.ok(after.every(row => !('answer' in row)));
  assert.equal(controls.toggle.attributes['aria-pressed'], 'false');
  assert.equal(controls.toggleText.textContent, '查看答案');
});

// 以下回归只连接本次 Edge 独立配置目录公布的调试端口。
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const { once } = require('node:events');

function findEdge() {
  const candidates = [
    process.env.EDGE_PATH,
    String.raw`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`,
    ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
      .filter(Boolean).map(root => path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
    '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
  ].filter(Boolean);
  const executable = candidates.find(file => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
  assert.ok(executable, `未找到本机 Edge，请设置 EDGE_PATH。已检查：${candidates.join('；')}`);
  return executable;
}

async function edgePage(profile, failure) {
  const portFile = path.join(profile, 'DevToolsActivePort');
  const deadline = Date.now() + 20000;
  let reason = '尚无 DevToolsActivePort';
  while (Date.now() < deadline) {
    if (failure()) throw failure();
    try {
      if (fs.existsSync(portFile)) {
        const port = Number(fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0]);
        if (Number.isInteger(port) && port > 0 && port <= 65535) {
          const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
            signal: AbortSignal.timeout(2000), redirect: 'error'
          });
          const tabs = await response.json();
          const tab = tabs.find(item => item.type === 'page' && item.url === 'about:blank');
          if (tab) {
            const endpoint = new URL(tab.webSocketDebuggerUrl);
            assert.equal(endpoint.origin, `ws://127.0.0.1:${port}`);
            return new WebSocket(endpoint.href);
          }
          reason = '未找到新建的空白标签页';
        }
      }
    } catch (error) { reason = error.message; }
    await delay(100);
  }
  throw new Error(`连接本次启动的 Edge 超时：${reason}`);
}

function edgeCommand(socket, id, method, params = {}) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`${method} 超时`)), 15000);
    function finish(error, result) {
      clearTimeout(timer);
      socket.removeEventListener('message', receive);
      socket.removeEventListener('close', closed);
      if (error) reject(error);
      else resolve(result);
    }
    function closed() { finish(new Error(`${method} 执行时 Edge 连接关闭`)); }
    function receive(event) {
      const reply = JSON.parse(event.data);
      if (reply.id === id) finish(reply.error && new Error(`${method}: ${reply.error.message}`), reply.result);
    }
    socket.addEventListener('message', receive);
    socket.addEventListener('close', closed);
    try { socket.send(JSON.stringify({ id, method, params })); }
    catch (error) { finish(error); }
  });
}

async function withEdge(t, run) {
  const executable = findEdge();
  assert.equal(typeof WebSocket, 'function', '需要内置 WebSocket 的 Node.js 22 或更高版本');
  const url = pathToFileURL(require.resolve('../index.html')).href;
  const evidence = fs.mkdtempSync(path.join(os.tmpdir(), `worksheet-app-${t.name.slice(0, 5)}-`));
  const profile = path.join(evidence, 'profile');
  t.diagnostic(`Edge：${executable}；入口：${url}；截图目录：${evidence}`);
  const browser = spawn(executable, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-networking', '--disable-background-mode', '--window-size=1366,1000',
    `--user-data-dir=${profile}`, '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0', 'about:blank'
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let failure;
  let stderr = '';
  browser.stderr.on('data', data => { stderr = (stderr + data).slice(-4096); });
  const exited = new Promise(resolve => {
    browser.once('error', error => { failure = error; resolve(); });
    browser.once('exit', (code, signal) => {
      failure = new Error(`Edge 已退出：${code ?? signal} ${stderr}`);
      resolve();
    });
  });
  let socket;
  let id = 0;
  const command = (method, params) => edgeCommand(socket, ++id, method, params);
  async function evaluate(fn, ...args) {
    const expression = `(${fn.toString()})(...${JSON.stringify(args)})`;
    const reply = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
    return reply.result.value;
  }
  async function resize(width, height = 1000) {
    await command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate(() => innerWidth), width);
  }
  async function screenshot(name) {
    const { cssContentSize } = await command('Page.getLayoutMetrics');
    const { data } = await command('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: Math.ceil(cssContentSize.width), height: Math.ceil(cssContentSize.height), scale: 1 }
    });
    const png = Buffer.from(data, 'base64');
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    const file = path.join(evidence, `${name}.png`);
    fs.writeFileSync(file, png);
    t.diagnostic(`截图：${file}`);
  }
  async function click(selector) {
    const point = await evaluate(selector => {
      const el = document.querySelector(selector);
      el.scrollIntoView({ block: 'center' });
      const rect = el.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      if (!el.contains(document.elementFromPoint(x, y)) || el.disabled) throw new Error(`控件不可点击：${selector}`);
      return { x, y };
    }, selector);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await command('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    }
  }
  async function edit(operations, min, max, count) {
    const checked = await evaluate(() => Array.from(document.querySelectorAll('[name=operation]:checked'), el => el.value));
    for (const op of ['+', '-', '*', '/']) {
      if (checked.includes(op) !== operations.includes(op)) await click(`[name=operation][value="${op}"]`);
    }
    for (const [field, value] of Object.entries({ min, max, count })) {
      await evaluate(field => {
        const input = document.getElementById(field);
        input.focus();
        input.select();
      }, field);
      await command('Input.insertText', { text: String(value) });
    }
    assert.deepEqual((await read()).draft, { operations, min, max, count });
  }
  const read = () => evaluate(readEdgeSheet);
  try {
    socket = await edgePage(profile, () => failure);
    await once(socket, 'open', { signal: AbortSignal.timeout(10000) });
    const version = await command('Browser.getVersion');
    assert.match(`${version.product} ${version.userAgent}`, /(?:Edg|Edge|MicrosoftEdge)\//i, '必须使用本机 Edge');
    await resize(1366);
    const navigation = await command('Page.navigate', { url });
    assert.ok(!navigation.errorText, navigation.errorText);
    const deadline = Date.now() + 10000;
    while (!await evaluate(url => location.href === url && document.readyState === 'complete', url)) {
      assert.ok(Date.now() < deadline, `加载超时：${url}`);
      await delay(100);
    }
    await evaluate(async () => { await document.fonts.ready; });
    await run({ command, evaluate, read, resize, screenshot, click, edit });
  } catch (error) {
    if (socket?.readyState === WebSocket.OPEN) await screenshot('failure').catch(() => {});
    throw error;
  } finally {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ id: ++id, method: 'Browser.close' }));
      socket.close();
    }
    await Promise.race([exited, delay(3000, undefined, { ref: false })]);
    if (!failure) {
      browser.kill();
      await exited;
    }
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

// 在入口页面执行，只读取控件、当前题行和实际布局，不访问应用内部状态。
function readEdgeSheet() {
  const get = selector => document.querySelector(selector);
  const all = selector => Array.from(document.querySelectorAll(selector));
  const shown = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
  const rows = all('#questions > li').map(li => {
    const number = li.querySelector('.number');
    const expression = li.querySelector('.expression');
    const blank = li.querySelector('.blank');
    const answer = blank.querySelector('.answer');
    const box = li.getBoundingClientRect();
    const parts = [number, expression, blank].map(el => el.getBoundingClientRect());
    const fits = parts.every((part, i) => part.width > 0 && part.height > 0 &&
      part.left >= (i ? parts[i - 1].right : box.left) - 1 && part.right <= box.right + 1 &&
      part.top >= box.top - 1 && part.bottom <= box.bottom + 1);
    const row = {
      number: number.textContent, expression: expression.textContent, blank: blank.textContent,
      visible: [number, expression, blank].every(shown), fits,
      underline: parseFloat(getComputedStyle(blank).borderBottomWidth) > 0
    };
    if (answer) {
      const rect = answer.getBoundingClientRect();
      row.answer = answer.textContent;
      row.answerFits = shown(answer) && rect.width > 0 && rect.left >= parts[2].left - 1 &&
        rect.right <= parts[2].right + 1 && rect.top >= parts[2].top - 1 && rect.bottom <= parts[2].bottom + 1;
    }
    return row;
  });
  return {
    lang: document.documentElement.lang, title: document.title, heading: get('h1').textContent,
    draft: {
      operations: all('[name=operation]:checked').map(el => el.value),
      min: get('#min').valueAsNumber, max: get('#max').valueAsNumber, count: get('#count').valueAsNumber
    },
    sheetTitle: get('#sheetTitle').textContent, summary: get('#summary').textContent,
    toggle: get('#toggleText').textContent, pressed: get('#toggle').getAttribute('aria-pressed'),
    notice: get('#notice').textContent, invalid: all('[aria-invalid=true]').map(el => el.id),
    answerCount: all('.answer').length, rows,
    overflow: document.documentElement.scrollWidth > innerWidth || get('.workspace').scrollWidth > get('.workspace').clientWidth + 1,
    print: matchMedia('print').matches, controls: all('form,.toolbar,button,input').filter(shown).length,
    text: document.body.innerText
  };
}

function checkEdgeRows(sheet, count, visible, multiplication = false) {
  assert.equal(sheet.rows.length, count);
  assert.equal(sheet.answerCount, visible ? count : 0);
  assert.equal(sheet.toggle, visible ? '隐藏答案' : '查看答案');
  assert.equal(sheet.pressed, String(visible));
  sheet.rows.forEach((row, i) => {
    assert.equal(row.number, String(i + 1));
    assert.ok(row.visible && row.underline && row.fits, `第 ${i + 1} 题应完整可见并保留作答线`);
    const match = /^(\d+) ([+−×]) (\d+) =$/.exec(row.expression);
    assert.ok(match, row.expression);
    const [, left, op, right] = match;
    const a = Number(left);
    const b = Number(right);
    if (multiplication) {
      assert.equal(op, '×');
      assert.ok(a >= 1 && a <= 9 && b >= 1 && b <= 9);
    } else {
      assert.ok(['+', '−'].includes(op));
      assert.ok(a <= 20 && b <= 20 && (op === '+' ? a + b <= 20 : a >= b));
    }
    if (visible) {
      const answer = op === '+' ? a + b : op === '−' ? a - b : a * b;
      assert.equal(row.answer, String(answer), `第 ${i + 1} 题答案`);
      assert.equal(row.blank, row.answer);
      assert.ok(row.answerFits, `第 ${i + 1} 题答案应完整可见`);
    } else {
      assert.equal('answer' in row, false);
      assert.equal(row.blank, '');
    }
  });
}

test('AC-01 首次打开直接生成中文默认练习并隐藏答案', async t => {
  await withEdge(t, async ({ read, screenshot }) => {
    const first = await read();
    await screenshot('desktop-default');
    assert.equal(first.lang, 'zh-CN');
    assert.equal(first.title, '口算练习单');
    assert.equal(first.heading, first.title);
    for (const label of ['练习设置', '加法', '减法', '乘法', '除法', '下限', '上限', '题量', '生成练习单', '换一组', '查看答案', '打印', '姓名', '日期']) {
      assert.ok(first.text.includes(label), `页面应显示${label}`);
    }
    assert.deepEqual(first.draft, { operations: ['+', '-'], min: 0, max: 20, count: 10 });
    assert.equal(first.summary, '0–20 范围 · 共 10 题');
    assert.equal(first.sheetTitle, '加减混合练习');
    assert.equal(first.notice, '');
    assert.equal(first.overflow, false);
    checkEdgeRows(first, 10, false);
    assert.equal(first.rows.filter(row => row.expression.includes('+')).length, 5);
    assert.equal(new Set(expressions(first.rows)).size, 10);
  });
});

test('AC-02 换题沿用生效乘法设置并忽略未提交编辑', async t => {
  await withEdge(t, async ({ edit, click, read, screenshot }) => {
    await edit(['*'], 1, 9, 8);
    await click('#settings [type=submit]');
    const first = await read();
    assert.equal(first.sheetTitle, '乘法练习');
    assert.equal(first.summary, '1–9 范围 · 共 8 题');
    checkEdgeRows(first, 8, false, true);
    await screenshot('multiplication-1-9');
    await click('#toggle');
    const shown = await read();
    checkEdgeRows(shown, 8, true, true);
    assert.deepEqual(expressions(shown.rows), expressions(first.rows));
    await edit(['-'], 30, 40, 3);
    const draft = await read();
    assert.deepEqual(draft.rows, shown.rows);
    assert.equal(draft.summary, first.summary);
    await click('#refresh');
    const next = await read();
    await screenshot('refresh-with-draft');
    assert.deepEqual(next.draft, draft.draft);
    assert.equal(next.summary, first.summary);
    assert.equal(next.sheetTitle, first.sheetTitle);
    assert.equal(next.notice, '');
    checkEdgeRows(next, 8, false, true);
    assert.notDeepEqual(expressions(next.rows), expressions(first.rows));
    await click('#toggle');
    const current = await read();
    assert.deepEqual(expressions(current.rows), expressions(next.rows));
    checkEdgeRows(current, 8, true, true);
    await edit(['-'], 41, 40, 3);
    await click('#settings [type=submit]');
    const error = await read();
    await screenshot('invalid-range');
    assert.match(error.notice, /下限.*上限/);
    assert.ok(error.text.includes(error.notice));
    assert.deepEqual(error.invalid, ['min']);
    assert.deepEqual(error.rows, current.rows);
    assert.equal(error.summary, current.summary);
    assert.equal(error.sheetTitle, current.sheetTitle);
    checkEdgeRows(error, 8, true, true);
    await click('#refresh');
    const recovered = await read();
    assert.equal(recovered.notice, '');
    assert.deepEqual(recovered.invalid, []);
    assert.equal(recovered.summary, first.summary);
    assert.notDeepEqual(expressions(recovered.rows), expressions(current.rows));
    checkEdgeRows(recovered, 8, false, true);
  });
});

test('AC-04 答案显隐与当前题号同步且换题和重新生成后重置', async t => {
  await withEdge(t, async ({ click, edit, read, resize, screenshot, evaluate, command }) => {
    const first = await read();
    checkEdgeRows(first, 10, false);
    await click('#toggle');
    const shown = await read();
    checkEdgeRows(shown, 10, true);
    assert.deepEqual(expressions(shown.rows), expressions(first.rows));
    await screenshot('answers');
    await click('#toggle');
    const hidden = await read();
    checkEdgeRows(hidden, 10, false);
    assert.deepEqual(hidden.rows, first.rows);
    await click('#toggle');
    assert.deepEqual((await read()).rows, shown.rows);
    await click('#refresh');
    const next = await read();
    checkEdgeRows(next, 10, false);
    assert.notDeepEqual(expressions(next.rows), expressions(first.rows));
    await click('#toggle');
    const refreshed = await read();
    checkEdgeRows(refreshed, 10, true);
    assert.deepEqual(expressions(refreshed.rows), expressions(next.rows));
    await edit(['*'], 100, 100, 2);
    await click('#settings [type=submit]');
    const reset = await read();
    assert.equal(reset.toggle, '查看答案');
    assert.equal(reset.pressed, 'false');
    assert.equal(reset.answerCount, 0);
    assert.equal(reset.rows.length, 2);
    reset.rows.forEach((row, i) => {
      assert.equal(row.number, String(i + 1));
      assert.equal(row.expression, '100 × 100 =');
      assert.equal(row.blank, '');
      assert.equal('answer' in row, false);
    });
    await click('#toggle');
    for (const width of [390, 621]) {
      await resize(width, 900);
      const narrow = await read();
      await screenshot(`long-answer-${width}`);
      assert.equal(narrow.overflow, false);
      assert.equal(narrow.answerCount, 2);
      assert.equal(narrow.pressed, 'true');
      assert.equal(narrow.toggle, '隐藏答案');
      assert.equal(narrow.rows.length, 2);
      narrow.rows.forEach((row, i) => {
        assert.equal(row.number, String(i + 1));
        assert.equal(row.expression, '100 × 100 =');
        assert.equal(row.answer, '10000');
        assert.equal(row.blank, row.answer);
        assert.ok(row.visible && row.fits && row.answerFits, `${width}px 第 ${i + 1} 题长答案不得被裁切或重叠`);
      });
    }
    await resize(1366);
    const screen = await read();
    await click('#refresh');
    const unique = await read();
    assert.match(unique.notice, /只有一道.*扩大/);
    assert.deepEqual(unique.rows, screen.rows);
    assert.equal(unique.pressed, 'true');
    await screenshot('unique-expression');

    // 先独立验证打印媒体的 CSS 隔离，再进入页面自身的打印事件周期。
    await command('Emulation.setEmulatedMedia', { media: 'print' });
    const printCss = await read();
    assert.equal(printCss.print, true);
    assert.equal(printCss.controls, 0);
    assert.doesNotMatch(printCss.text, /10000|答案|练习设置|换一组|打印/);
    await evaluate(() => { window.dispatchEvent(new Event('beforeprint')); });
    const student = await read();
    await screenshot('student-print');
    assert.equal(student.answerCount, 0);
    assert.equal(student.controls, 0);
    assert.equal(student.rows.length, reset.rows.length);
    assert.match(student.text, /姓名/);
    assert.match(student.text, /日期/);
    assert.doesNotMatch(student.text, /10000|答案|练习设置|换一组|打印/);
    student.rows.forEach((row, i) => {
      assert.equal(row.number, reset.rows[i].number);
      assert.equal(row.expression, reset.rows[i].expression);
      assert.ok(row.visible && row.fits && row.underline);
      assert.equal(row.blank, '');
      assert.equal('answer' in row, false);
    });
    await command('Emulation.setEmulatedMedia', { media: 'screen' });
    await evaluate(() => { window.dispatchEvent(new Event('afterprint')); });
    assert.deepEqual(await read(), unique);
    await screenshot('screen-return');

    // 由 Edge 真正执行打印，监听产品处理器执行后的 DOM，不替换 window.print。
    await evaluate(() => {
      window.printSnapshots = [];
      for (const type of ['beforeprint', 'afterprint']) {
        window.addEventListener(type, () => {
          window.printSnapshots.push({ type, blanks: Array.from(document.querySelectorAll('#questions .blank'), el => el.textContent) });
        }, { once: true });
      }
    });
    const pdf = await command('Page.printToPDF', { preferCSSPageSize: true });
    assert.equal(Buffer.from(pdf.data, 'base64').subarray(0, 5).toString(), '%PDF-');
    assert.deepEqual(await evaluate(() => window.printSnapshots), [
      { type: 'beforeprint', blanks: ['', ''] },
      { type: 'afterprint', blanks: ['10000', '10000'] }
    ]);
    assert.deepEqual(await read(), unique);
  });
});

test('AC-02 换题沿用生效乘法设置并忽略未提交编辑（直接换题与仅减法 0 至 20 共 10 题草稿）', async t => {
  for (const draftOnly of [false, true]) {
    await withEdge(t, async ({ edit, click, read, screenshot }) => {
      await edit(['*'], 1, 9, 8);
      await click('#settings [type=submit]');
      const first = await read();
      assert.equal(first.sheetTitle, '乘法练习');
      assert.equal(first.summary, '1–9 范围 · 共 8 题');
      checkEdgeRows(first, 8, false, true);
      await click('#toggle');
      const shown = await read();
      checkEdgeRows(shown, 8, true, true);
      assert.deepEqual(expressions(shown.rows), expressions(first.rows));
      if (draftOnly) await edit(['-'], 0, 20, 10);
      const pending = await read();
      assert.deepEqual(pending.rows, shown.rows);
      assert.equal(pending.summary, first.summary);
      assert.equal(pending.sheetTitle, first.sheetTitle);
      assert.deepEqual(pending.draft, draftOnly
        ? { operations: ['-'], min: 0, max: 20, count: 10 }
        : { operations: ['*'], min: 1, max: 9, count: 8 });
      await click('#refresh');
      const next = await read();
      assert.deepEqual(next.draft, pending.draft);
      assert.equal(next.sheetTitle, first.sheetTitle);
      assert.equal(next.summary, first.summary);
      assert.equal(next.notice, '');
      checkEdgeRows(next, 8, false, true);
      assert.notDeepEqual(expressions(next.rows), expressions(first.rows));
      await click('#toggle');
      const answers = await read();
      assert.deepEqual(expressions(answers.rows), expressions(next.rows));
      checkEdgeRows(answers, 8, true, true);
      if (draftOnly) {
        await screenshot('draft-zero-twenty');
        await edit(['-'], 20, 0, 10);
        await click('#settings [type=submit]');
        const rejected = await read();
        assert.match(rejected.notice, /下限.*上限/);
        assert.deepEqual(rejected.invalid, ['min']);
        assert.deepEqual(rejected.draft, { operations: ['-'], min: 20, max: 0, count: 10 });
        assert.deepEqual(rejected.rows, answers.rows);
        assert.equal(rejected.summary, first.summary);
        assert.equal(rejected.sheetTitle, first.sheetTitle);
        checkEdgeRows(rejected, 8, true, true);
        await click('#refresh');
        const recovered = await read();
        assert.equal(recovered.notice, '');
        assert.deepEqual(recovered.invalid, []);
        assert.deepEqual(recovered.draft, rejected.draft);
        assert.equal(recovered.sheetTitle, first.sheetTitle);
        assert.equal(recovered.summary, first.summary);
        assert.notDeepEqual(expressions(recovered.rows), expressions(answers.rows));
        checkEdgeRows(recovered, 8, false, true);
      }
    });
  }
});

test('AC-04 答案显隐与当前题号同步且换题和重新生成后重置（从默认答案重新生成 1 至 9 乘法 8 题）', async t => {
  await withEdge(t, async ({ click, edit, read }) => {
    const initial = await read();
    checkEdgeRows(initial, 10, false);
    await click('#toggle');
    const shown = await read();
    checkEdgeRows(shown, 10, true);
    assert.deepEqual(expressions(shown.rows), expressions(initial.rows));
    await edit(['*'], 1, 9, 8);
    assert.deepEqual((await read()).rows, shown.rows);
    await click('#settings [type=submit]');
    const reset = await read();
    assert.equal(reset.sheetTitle, '乘法练习');
    assert.equal(reset.summary, '1–9 范围 · 共 8 题');
    assert.equal(reset.notice, '');
    checkEdgeRows(reset, 8, false, true);
    await click('#toggle');
    const current = await read();
    assert.deepEqual(expressions(current.rows), expressions(reset.rows));
    checkEdgeRows(current, 8, true, true);
  });
});

});
