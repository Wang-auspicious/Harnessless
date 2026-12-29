(function (root, factory) {
  'use strict';

  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.WorksheetGenerator = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_SETTINGS = Object.freeze({
    operations: Object.freeze(['+', '-']),
    min: 0,
    max: 20,
    count: 10
  });
  const LIMITS = Object.freeze({ min: 0, max: 100, minCount: 1, maxCount: 100 });
  const symbols = Object.freeze({ '+': '+', '-': '−', '*': '×', '/': '÷' });
  const names = { '+': '加法', '-': '减法', '*': '乘法', '/': '除法' };
  const uniqueHint = '当前设置只有一道不同的算式，请扩大数字范围或增加运算种类。';

  function failure(field, error) {
    return { ok: false, field, error };
  }

  function checkSettings(input) {
    if (!input || !Array.isArray(input.operations) || !input.operations.length) {
      return failure('operations', '请至少选择一种运算。');
    }

    const operations = Array.from(new Set(input.operations));
    if (operations.some(op => typeof op !== 'string' ||
        !Object.prototype.hasOwnProperty.call(symbols, op))) {
      return failure('operations', '请选择加、减、乘、除中的运算。');
    }

    const { min, max, count } = input;
    for (const [field, value, label] of [['min', min, '下限'], ['max', max, '上限']]) {
      if (!Number.isInteger(value) || value < LIMITS.min || value > LIMITS.max) {
        return failure(field, `数字${label}须为 ${LIMITS.min} 至 ${LIMITS.max} 的整数。`);
      }
    }
    if (min > max) return failure('min', '数字下限不能大于上限。');
    if (!Number.isInteger(count) || count < LIMITS.minCount || count > LIMITS.maxCount) {
      return failure('count', `题量须为 ${LIMITS.minCount} 至 ${LIMITS.maxCount} 的整数。`);
    }

    const impossible = operations.filter(op =>
      (op === '+' && min + min > max) || (op === '/' && max === 0)
    );
    if (impossible.length) {
      return failure('operations', `当前范围无法生成${impossible.map(op => names[op]).join('、')}题，请调整数字范围或取消对应运算。`);
    }
    return { ok: true, settings: { operations, min, max, count } };
  }

  function buildPool(operator, min, max) {
    const pool = [];
    for (let a = min; a <= max; a++) {
      for (let b = min; b <= max; b++) {
        let answer;
        switch (operator) {
          case '+':
            if (a + b > max) continue;
            answer = a + b;
            break;
          case '-':
            if (a < b) continue;
            answer = a - b;
            break;
          case '*':
            answer = a * b;
            break;
          case '/':
            if (b === 0 || a % b !== 0) continue;
            answer = a / b;
            break;
        }
        pool.push({ a, b, operator, answer });
      }
    }
    return pool;
  }

  function shuffle(items) {
    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [items[i], items[j]] = [items[j], items[i]];
    }
    return items;
  }

  function sameExpression(left, right) {
    return !!right && left.a === right.a && left.b === right.b &&
      left.operator === right.operator;
  }

  function create(input, previous) {
    const checked = checkSettings(input);
    if (!checked.ok) return checked;

    const { settings } = checked;
    const { operations, min, max, count } = settings;
    const pools = operations.map(op => buildPool(op, min, max));
    const total = pools.reduce((sum, pool) => sum + pool.length, 0);
    if (previous && total === 1) return failure('settings', uniqueHint);

    // 每轮交替取各运算的题目，所有合法算式用尽后才开始重复。
    const selected = [];
    while (selected.length < count) {
      pools.forEach(shuffle);
      let depth = 0;
      let active = pools.slice();
      while (active.length && selected.length < count) {
        for (const pool of shuffle(active)) {
          selected.push(pool[depth]);
          if (selected.length === count) break;
        }
        depth++;
        active = active.filter(pool => pool.length > depth);
      }
    }

    // 随机结果完全相同时，确定性地更换至少一个题号的算式。
    if (previous && selected.every((item, i) => sameExpression(item, previous[i]))) {
      if (selected.length > 1) {
        [selected[0], selected[1]] = [selected[1], selected[0]];
      } else {
        for (const pool of pools) {
          const other = pool.find(item => !sameExpression(item, selected[0]));
          if (other) {
            selected[0] = other;
            break;
          }
        }
      }
    }

    const questions = selected.map((item, index) => ({
      number: index + 1,
      ...item,
      expression: `${item.a} ${symbols[item.operator]} ${item.b} =`
    }));
    return { ok: true, settings, questions, hint: total === 1 ? uniqueHint : '' };
  }

  function generate(settings) {
    return create(arguments.length === 0 ? DEFAULT_SETTINGS : settings, null);
  }

  function regenerate(worksheet) {
    if (!worksheet || !worksheet.ok || !Array.isArray(worksheet.questions) ||
        !worksheet.questions.length) {
      return failure('worksheet', '请先生成练习单。');
    }
    return create(worksheet.settings, worksheet.questions);
  }

  return Object.freeze({ DEFAULT_SETTINGS, LIMITS, validate: checkSettings, generate, regenerate });
});
