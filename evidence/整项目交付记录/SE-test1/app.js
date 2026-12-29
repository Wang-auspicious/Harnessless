'use strict';

function createPractice(generator) {
  let sheet = generator.generate();
  let visible = false;
  let printing = false;
  let notice = sheet.hint || '';

  function apply(result) {
    notice = result.ok ? result.hint || '' : result.error;
    if (result.ok) {
      sheet = result;
      visible = false;
    }
    return result;
  }

  function rows(student = false) {
    return sheet.questions.map(({ number, expression, answer }) => {
      const row = { number, expression };
      if (visible && !printing && !student) row.answer = answer;
      return row;
    });
  }

  return {
    get settings() { return { ...sheet.settings, operations: [...sheet.settings.operations] }; },
    get visible() { return visible; },
    get notice() { return notice; },
    generate: draft => apply(generator.generate(draft)),
    refresh: () => apply(generator.regenerate(sheet)),
    toggle() { visible = !visible; },
    beforePrint() { printing = true; },
    afterPrint() { printing = false; },
    rows,
    printRows: () => rows(true)
  };
}

function mountPractice(doc, generator, printPage) {
  const practice = createPractice(generator);
  const byId = id => doc.getElementById(id);
  const form = byId('settings');
  const checks = Array.from(form.querySelectorAll('[name=operation]'));
  const fields = ['min', 'max', 'count'];
  const names = { '+': '加', '-': '减', '*': '乘', '/': '除' };
  const count = byId('count');
  const { minCount, maxCount } = generator.LIMITS;

  const defaults = practice.settings;
  for (const check of checks) check.checked = defaults.operations.includes(check.value);
  for (const field of fields) byId(field).value = defaults[field];

  function draft() {
    const settings = { operations: checks.filter(c => c.checked).map(c => c.value) };
    for (const field of fields) settings[field] = byId(field).valueAsNumber;
    return settings;
  }

  function syncStepper() {
    byId('less').disabled = count.valueAsNumber <= minCount;
    byId('more').disabled = count.valueAsNumber >= maxCount;
  }

  function clearNotice() {
    byId('notice').textContent = '';
    for (const field of [...fields, 'operations']) byId(field).removeAttribute('aria-invalid');
  }

  function span(className, text) {
    const element = doc.createElement('span');
    element.className = className;
    element.textContent = text;
    return element;
  }

  function renderRows() {
    const items = practice.rows().map(row => {
      const li = doc.createElement('li');
      li.className = 'question';
      const blank = span('blank', '');
      if ('answer' in row) blank.append(span('answer', row.answer));
      li.append(span('number', row.number), span('expression', row.expression), blank);
      return li;
    });
    byId('questions').replaceChildren(...items);
  }

  function render() {
    const { operations, min, max, count } = practice.settings;
    const title = operations.length === 4 ? '四则混合' : operations.map(op => names[op]).join('') + (operations.length === 1 ? '法' : '混合');
    byId('sheetTitle').textContent = title + '练习';
    byId('summary').textContent = `${min}–${max} 范围 · 共 ${count} 题`;
    byId('toggleText').textContent = practice.visible ? '隐藏答案' : '查看答案';
    byId('toggle').setAttribute('aria-pressed', String(practice.visible));
    renderRows();
  }

  function finish(result) {
    clearNotice();
    byId('notice').textContent = practice.notice;
    if (result.ok) {
      render();
    } else {
      if (result.field === 'operations' || fields.includes(result.field)) {
        byId(result.field).setAttribute('aria-invalid', 'true');
        (result.field === 'operations' ? checks[0] : byId(result.field)).focus();
      } else {
        byId('notice').scrollIntoView({ block: 'nearest' });
      }
    }
  }

  form.addEventListener('input', clearNotice);
  count.addEventListener('input', syncStepper);
  count.addEventListener('change', syncStepper);
  for (const [button, delta] of [['less', -1], ['more', 1]]) {
    byId(button).addEventListener('click', () => {
      const current = count.valueAsNumber;
      count.value = Number.isInteger(current) ? Math.max(minCount, Math.min(maxCount, current + delta)) : minCount;
      clearNotice();
      syncStepper();
    });
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    finish(practice.generate(draft()));
  });
  byId('refresh').addEventListener('click', () => finish(practice.refresh()));
  byId('toggle').addEventListener('click', () => { practice.toggle(); render(); });
  byId('print').addEventListener('click', printPage);
  doc.defaultView.addEventListener('beforeprint', () => { practice.beforePrint(); renderRows(); });
  doc.defaultView.addEventListener('afterprint', () => { practice.afterPrint(); renderRows(); });
  syncStepper();
  render();
  return practice;
}

if (typeof module === 'object' && module.exports) {
  module.exports = { createPractice, mountPractice };
} else {
  window.PracticeApp = { createPractice, mountPractice };
  mountPractice(document, window.WorksheetGenerator, () => window.print());
}
