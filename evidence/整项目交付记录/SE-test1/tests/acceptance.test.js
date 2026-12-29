'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const generator = require('../generator.js');
const { createPractice, mountPractice } = require('../app.js');

const defaults = { operations: ['+', '-'], min: 0, max: 20, count: 10 };
const multiplication = { operations: ['*'], min: 1, max: 9, count: 8 };
const operators = { '+': '+', '−': '-', '×': '*', '÷': '/' };

// 从屏幕算式独立复算，不把生成器返回的答案当作预期值。
function solve(expression, settings) {
  const match = /^(\d+) ([+−×÷]) (\d+) =$/.exec(expression);
  assert.ok(match, expression);
  const a = Number(match[1]);
  const b = Number(match[3]);
  const op = operators[match[2]];
  assert.ok(settings.operations.includes(op), expression);
  for (const value of [a, b]) {
    assert.ok(value >= settings.min && value <= settings.max, expression);
  }
  switch (op) {
    case '+':
      assert.ok(a + b <= settings.max, expression);
      return a + b;
    case '-':
      assert.ok(a >= b, expression);
      return a - b;
    case '*': return a * b;
    case '/':
      assert.notEqual(b, 0, expression);
      assert.equal(a % b, 0, expression);
      return a / b;
    default: assert.fail(expression);
  }
}

function verify(practice, settings, visible) {
  assert.deepEqual(practice.settings, settings);
  assert.equal(practice.visible, visible);
  const rows = practice.rows();
  assert.equal(rows.length, settings.count);
  const student = rows.map(({ number, expression }, index) => {
    assert.equal(number, index + 1);
    const answer = solve(expression, settings);
    const expected = { number, expression };
    if (visible) expected.answer = answer;
    assert.deepEqual(rows[index], expected);
    return { number, expression };
  });
  assert.deepEqual(practice.rows(true), student);
  assert.deepEqual(practice.rows(), rows);
  assert.equal(practice.visible, visible);
  return rows;
}

function generate(practice, settings) {
  const result = practice.generate({ ...settings, operations: [...settings.operations] });
  assert.equal(result.ok, true, result.error);
  const rows = verify(practice, settings, false);
  assert.deepEqual(rows, result.questions.map(({ number, expression }) => ({ number, expression })));
  return result;
}

function refresh(practice, settings) {
  const before = practice.rows(true);
  const result = practice.refresh();
  assert.equal(result.ok, true, result.error);
  const after = verify(practice, settings, false);
  assert.notDeepEqual(after.map(r => r.expression), before.map(r => r.expression));
  practice.toggle();
  const answers = verify(practice, settings, true);
  assert.deepEqual(answers, result.questions.map(({ number, expression, answer }) => ({ number, expression, answer })));
  return answers;
}

test('AC-01 默认生成10道20以内加减题且答案隐藏', () => {
  const practice = createPractice(generator);
  const rows = verify(practice, defaults, false);
  assert.ok(rows.some(row => row.expression.includes('+')));
  assert.ok(rows.some(row => row.expression.includes('−')));
  assert.equal(new Set(rows.map(row => row.expression)).size, 10);
});

test('AC-02 乘法换题至少改变一道算式且未提交编辑不改变生效设置', () => {
  const practice = createPractice(generator);
  const draft = { ...multiplication, operations: ['*'] };
  assert.equal(practice.generate(draft).ok, true);
  verify(practice, multiplication, false);
  refresh(practice, multiplication);
  draft.operations[0] = '/';
  draft.min = 10;
  draft.max = 20;
  draft.count = 1;
  verify(practice, multiplication, true);
  refresh(practice, multiplication);
});

test('AC-03 逐题复算0至20的减法和整除练习', () => {
  const practice = createPractice(generator);
  for (const op of ['-', '/']) {
    const settings = { ...defaults, operations: [op] };
    generate(practice, settings);
    practice.toggle();
    verify(practice, settings, true);
  }
});

test('AC-04 答案显隐保持题号和算式，换题及重新生成清除旧答案', () => {
  const practice = createPractice(generator);
  generate(practice, multiplication);
  const hidden = verify(practice, multiplication, false);
  practice.toggle();
  const shown = verify(practice, multiplication, true);
  assert.deepEqual(practice.rows(true), hidden);
  practice.toggle();
  assert.deepEqual(verify(practice, multiplication, false), hidden);
  practice.toggle();
  assert.deepEqual(verify(practice, multiplication, true), shown);
  refresh(practice, multiplication);
  generate(practice, defaults);
  practice.toggle();
  verify(practice, defaults, true);
});

// 仅模拟页面事件和节点容器；真实打印预览、取消和完成由独立实机验收覆盖。
function mountedPage() {
  class Element {
    constructor() {
      this.children = [];
      this.attributes = {};
      this.listeners = {};
      this.textContent = '';
    }
    get valueAsNumber() { return this.value === '' ? NaN : Number(this.value); }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
    setAttribute(key, value) { this.attributes[key] = value; }
    removeAttribute(key) { delete this.attributes[key]; }
    addEventListener(type, handler) { this.listeners[type] = handler; }
    emit(type = 'click') { this.listeners[type]({ preventDefault() {} }); }
    focus() {}
    scrollIntoView() {}
  }
  const html = fs.readFileSync(require.resolve('../index.html'), 'utf8');
  const controls = Object.fromEntries(Array.from(html.matchAll(/\bid="([^"]+)"/g), m => [m[1], new Element()]));
  const checks = Array.from(html.matchAll(/name="operation" value="([^"]+)"/g), m => Object.assign(new Element(), { value: m[1] }));
  controls.settings.querySelectorAll = selector => {
    assert.equal(selector, '[name=operation]');
    return checks;
  };
  const view = new Element();
  const doc = { defaultView: view, getElementById: id => controls[id], createElement: () => new Element() };
  let printCalls = 0;
  mountPractice(doc, generator, () => {
    printCalls++;
    view.emit('beforeprint');
  });
  function edit(settings) {
    for (const check of checks) check.checked = settings.operations.includes(check.value);
    for (const field of ['min', 'max', 'count']) controls[field].value = settings[field];
    controls.settings.emit('input');
  }
  function rows() {
    return controls.questions.children.map(li => {
      assert.deepEqual(li.children.map(child => child.className), ['number', 'expression', 'blank']);
      const [number, expression, blank] = li.children;
      assert.equal(blank.textContent, '');
      const row = { number: number.textContent, expression: expression.textContent };
      if (blank.children.length) {
        assert.equal(blank.children.length, 1);
        assert.equal(blank.children[0].className, 'answer');
        row.answer = blank.children[0].textContent;
      }
      return row;
    });
  }
  return { controls, view, edit, rows, get printCalls() { return printCalls; } };
}

test('AC-05 学生打印隔离屏幕答案并在取消或结束后保持原状态', () => {
  const page = mountedPage();
  const { controls, view, edit, rows } = page;
  edit(multiplication);
  controls.settings.emit('submit');
  const original = rows();
  assert.equal(original.length, 8);
  controls.toggle.emit();
  const answered = original.map(({ number, expression }, index) => {
    assert.equal(number, index + 1);
    return { number, expression, answer: solve(expression, multiplication) };
  });
  assert.deepEqual(rows(), answered);
  edit({ ...multiplication, count: 0 });
  controls.settings.emit('submit');
  assert.match(controls.notice.textContent, /题量/);
  assert.deepEqual(rows(), answered);
  edit({ operations: ['/'], min: 10, max: 20, count: 1 });
  controls.refresh.emit();
  const student = rows();
  assert.equal(student.length, 8);
  assert.notDeepEqual(student.map(r => r.expression), original.map(r => r.expression));
  const expected = student.map((row, index) => {
    assert.equal(row.number, index + 1);
    assert.equal('answer' in row, false);
    return { ...row, answer: solve(row.expression, multiplication) };
  });
  assert.equal(controls.sheetTitle.textContent, '乘法练习');
  assert.equal(controls.summary.textContent, '1–9 范围 · 共 8 题');
  assert.equal(controls.count.valueAsNumber, 1);

  // 浏览器取消和完成打印都通过 afterprint 返回屏幕。
  for (const [visible, path] of [[true, '取消'], [false, '结束']]) {
    controls.toggle.emit();
    const screen = rows();
    assert.deepEqual(screen, visible ? expected : student, path);
    const calls = page.printCalls;
    controls.print.emit();
    assert.equal(page.printCalls, calls + 1, path);
    assert.deepEqual(rows(), student, path);
    for (const li of controls.questions.children) {
      assert.equal(li.children[2].children.length, 0, path);
    }
    view.emit('afterprint');
    assert.deepEqual(rows(), screen, path);
    assert.equal(controls.toggle.attributes['aria-pressed'], String(visible), path);
    assert.equal(controls.toggleText.textContent, visible ? '隐藏答案' : '查看答案', path);
    assert.equal(controls.sheetTitle.textContent, '乘法练习', path);
    assert.equal(controls.summary.textContent, '1–9 范围 · 共 8 题', path);
  }
  controls.toggle.emit();
  assert.deepEqual(rows(), expected);
  const css = fs.readFileSync(require.resolve('../style.css'), 'utf8');
  const print = css.split(/@media\s+print\s*\{/)[1];
  assert.ok(print);
  const hidden = Array.from(print.matchAll(/([^{}]+)\{[^{}]*display\s*:\s*none\s*!important[^{}]*\}/g), m => m[1].split(',').map(s => s.trim())).flat();
  for (const selector of ['form', '.toolbar', '.answer']) assert.ok(hidden.includes(selector), selector);
  assert.match(print, /\.blank\s*\{[^{}]*border-bottom\s*:[^;}]*solid/);
});

test('AC-06 无效提交保留练习和生效设置并验证100至100范围例外', () => {
  const practice = createPractice(generator);
  generate(practice, multiplication);
  practice.toggle();
  const before = verify(practice, multiplication, true);
  const invalid = [
    [{ min: NaN }, 'min', /下限.*整数/],
    [{ max: NaN }, 'max', /上限.*整数/],
    [{ count: NaN }, 'count', /题量.*整数/],
    [{ min: 1.5 }, 'min', /下限.*整数/],
    [{ max: 8.5 }, 'max', /上限.*整数/],
    [{ count: 2.5 }, 'count', /题量.*整数/],
    [{ operations: [] }, 'operations', /至少选择/],
    [{ min: 10 }, 'min', /下限不能大于上限/],
    [{ max: 101 }, 'max', /上限.*100/],
    [{ count: 0 }, 'count', /题量.*1.*100/],
    [{ count: 101 }, 'count', /题量.*1.*100/],
    [{ operations: ['/'], min: 0, max: 0 }, 'operations', /无法生成除法/],
    [{ operations: ['+', '/'], min: 0, max: 0 }, 'operations', /无法生成除法/]
  ];
  for (const [patch, field, message] of invalid) {
    const result = practice.generate({ ...multiplication, ...patch });
    assert.equal(result.ok, false);
    assert.equal(result.field, field);
    assert.match(result.error, message);
    assert.equal('questions' in result, false);
    assert.deepEqual(verify(practice, multiplication, true), before);
  }
  refresh(practice, multiplication);

  const boundary = { min: 100, max: 100, count: 1 };
  for (const [op, symbol, answer] of [['*', '×', 10000], ['-', '−', 0], ['/', '÷', 1]]) {
    const settings = { ...boundary, operations: [op] };
    generate(practice, settings);
    practice.toggle();
    assert.deepEqual(verify(practice, settings, true), [
      { number: 1, expression: `100 ${symbol} 100 =`, answer }
    ]);
  }
  const division = { ...boundary, operations: ['/'] };
  const saved = verify(practice, division, true);
  const rejected = practice.generate({ ...boundary, operations: ['+'] });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.field, 'operations');
  assert.match(rejected.error, /无法生成加法/);
  assert.deepEqual(verify(practice, division, true), saved);
  practice.toggle();
  assert.deepEqual(verify(practice, division, false), [{ number: 1, expression: '100 ÷ 100 =' }]);
  practice.toggle();
  assert.deepEqual(verify(practice, division, true), saved);
});

test('AC-07 唯一乘法算式支持1题和100题，换题提示调整并保留原练习', () => {
  const practice = createPractice(generator);
  for (const count of [1, 100]) {
    const settings = { operations: ['*'], min: 1, max: 1, count };
    const sheet = generate(practice, settings);
    assert.match(sheet.hint, /扩大|调整/);
    practice.toggle();
    const before = verify(practice, settings, true);
    assert.deepEqual(before, Array.from({ length: count }, (_, index) => ({
      number: index + 1, expression: '1 × 1 =', answer: 1
    })));
    const result = practice.refresh();
    assert.equal(result.ok, false);
    assert.match(result.error, /扩大|调整/);
    assert.doesNotMatch(result.error, /已换|已更新|换题成功/);
    assert.equal('questions' in result, false);
    assert.deepEqual(verify(practice, settings, true), before);
  }
});

test('AC-06 每次无效提交保留草稿和已显示的答案，随后按原乘法设置换题', () => {
  const cases = [
    [{ min: '' }, /下限.*整数/], [{ max: '' }, /上限.*整数/], [{ count: '' }, /题量.*整数/],
    [{ min: 0.5 }, /下限.*整数/], [{ max: 19.5 }, /上限.*整数/], [{ count: 1.5 }, /题量.*整数/],
    [{ operations: [] }, /至少选择/], [{ min: 10, max: 9 }, /下限不能大于上限/],
    [{ min: -1 }, /下限.*0/], [{ max: 101 }, /上限.*100/],
    [{ count: 0 }, /题量.*1.*100/], [{ count: 101 }, /题量.*1.*100/],
    [{ operations: ['/'], min: 0, max: 0 }, /无法生成除法/],
    [{ operations: ['+', '/'], min: 0, max: 0 }, /无法生成除法/]
  ];
  for (const [patch, message] of cases) {
    const { controls, edit, rows } = mountedPage();
    const draft = { ...defaults, ...patch };
    const readDraft = () => ({
      operations: controls.settings.querySelectorAll('[name=operation]').filter(c => c.checked).map(c => c.value),
      min: controls.min.value, max: controls.max.value, count: controls.count.value
    });
    edit(multiplication);
    controls.settings.emit('submit');
    controls.toggle.emit();
    const original = rows();
    assert.equal(original.length, 8);
    original.forEach((row, i) => {
      assert.equal(row.number, i + 1);
      assert.equal(row.answer, solve(row.expression, multiplication));
    });
    edit(draft);
    controls.settings.emit('submit');
    assert.match(controls.notice.textContent, message);
    assert.deepEqual(readDraft(), draft);
    assert.deepEqual(rows(), original);
    assert.equal(controls.summary.textContent, '1–9 范围 · 共 8 题');
    controls.refresh.emit();
    const fresh = rows();
    assert.equal(controls.notice.textContent, '');
    assert.deepEqual(readDraft(), draft);
    assert.equal(controls.summary.textContent, '1–9 范围 · 共 8 题');
    assert.equal(fresh.length, 8);
    assert.notDeepEqual(fresh.map(r => r.expression), original.map(r => r.expression));
    const answers = fresh.map((row, i) => {
      assert.equal(row.number, i + 1);
      assert.equal('answer' in row, false);
      return { ...row, answer: solve(row.expression, multiplication) };
    });
    controls.toggle.emit();
    assert.deepEqual(rows(), answers);
  }
});
