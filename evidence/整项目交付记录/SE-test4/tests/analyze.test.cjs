'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { extractChronicle } = require('../src/extract.cjs');
const { analyzeChronicle } = require('../src/analyze.cjs');

const document = 'raw_data/黄賓虹年譜黄賓虹年譜1.doc';
const original = extractChronicle(path.resolve(__dirname, '..', document));
const paragraph = n => original.paragraphs[n - 1];

// Transcribed anchors: paragraph, heading paragraph, year, dimension,
// relation, literal object, category, minimum supporting passage.
const samples = [
  [264, 263, 1865, '人生轨迹', '出生地', '浙江金華縣城西之鐵嶺頭', '地点',
    '1月27日，陰曆甲子、乙丑之交正月元旦子時，生於浙江金華縣城西之鐵嶺頭'],
  [499, 498, 1890, '交游网络', '问学', '汪仲伊', '人物', '從汪仲伊問學。'],
  [668, 660, 1902, '游历山水', '游览', '岑山', '地点', '游岑山，寫其實景。'],
  [668, 660, 1902, '艺术创作', '写景', '岑山', '地点', '游岑山，寫其實景。'],
  [948, 947, 1912, null, '时代背景', '孫中山在南京宣誓就職中華民國臨時大總統', '时代背景',
    '1月1日，孫中山在南京宣誓就職中華民國臨時大總統。'],
  [1725, 1722, 1925, '艺术创作', '创作', '《嘉陵山水圖》', '作品', '1月，為易孺作《嘉陵山水圖》'],
  [1725, 1722, 1925, '交游网络', '为其作画', '易孺', '人物', '1月，為易孺作《嘉陵山水圖》'],
  [2123, 2122, 1929, '交游网络', '参加成立大会', '中國學會', '社团', '元旦，參加中國學會成立大會。'],
  [2355, 2354, 1930, '人生轨迹', '创办', '中國文藝學院', '机构', '乃正式創辦中國文藝學院'],
  [2536, 2503, 1931, '游历山水', '游览', '雁蕩山', '地点', '5月14日啟程作雁蕩山之游。'],
  [2773, 2622, 1932, '交游网络', '同饮', '馮子潛', '人物', '約此際，與馮子潛同飲於劉既明寓齋'],
  [2804, 2784, 1933, '交游网络', '赴午集', '林思進', '人物', '東城訪友未值，逕赴林思進午集'],
  [3272, 3271, 1935, '交游网络', '来信', '余紹宋', '人物', '1月9日，余紹宋來函'],
  [3336, 3271, 1935, null, '举办讲座', '中國畫會', '社团', '3月29日晚，中國畫會第三次美術講座在八仙橋青年會舉行。'],
  [4428, 4427, 1946, '艺术创作', '创作', '水墨山水圖', '作品', '新春，為老友許承堯作水墨山水圖。'],
  [5311, 5310, 1955, '画学思想', '用笔主张', '順逆並用', '画学', '逆筆有力，專為逆筆太剛，要順逆並用。'],
  [5342, 5310, 1955, '人生轨迹', '逝世', '長辭人間', null, '3月25日，凌晨三時三十分，醫藥罔效，長辭人間'],
  [5345, 5310, 1955, '人生轨迹', '安葬地', '協山公墓', '地点', '午時，安葬於市郊協山公墓（今南山公墓）。'],
];

function checkSource(source, number, support) {
  assert.equal(source.document, document);
  assert.equal(source.number, number);
  assert.ok(paragraph(number).text.includes(source.quote));
  assert.ok(source.quote.includes(support), '缺少支持片段：' + support);
}

function validate(event, [n, title, year, dimension, type, target, category, support]) {
  assert.ok(event, '缺少第' + n + '段');
  assert.equal(event.year, year);
  checkSource(event.heading, title, '公元' + year + '年');
  assert.equal(event.text, paragraph(n).text);
  checkSource(event.source, n, support);
  const claims = [
    event.relations.find(r => r.dimension === dimension && r.type === type && r.target === target),
    event.conclusions.find(c => c.dimension === dimension && c.text === type + '：' + target),
  ];
  if (dimension) claims.push(event.dimensions.find(d => d.name === dimension));
  if (category) claims.push(event.entities.find(e => e.category === category && e.name === target));
  for (const claim of claims) {
    assert.ok(claim, n + '：' + type);
    assert.equal(claim.status, 'confirmed');
    checkSource(claim.source, n, support);
  }
}

test('真实编年样本生成可回链的结构化事件', () => {
  // Independently count explicitly month-led event paragraphs, excluding
  // preface, quotations with embedded dates, and postscript.
  const dated = original.paragraphs.slice(263, 5345).filter(p => /^\d+月/.test(p.text));
  assert.equal(dated.length, 777);
  assert.deepEqual([dated[0], dated[388], dated.at(-1)].map(p => p.number), [264, 3336, 5345]);
  const result = analyzeChronicle(original);
  assert.equal(result.document, document);
  assert.deepEqual(result.dimensions, ['人生轨迹', '交游网络', '艺术创作', '游历山水', '画学思想']);
  assert.deepEqual(result.years.map(y => y.year), Array.from({ length: 91 }, (_, i) => 1865 + i));
  assert.deepEqual(result.years.filter(y => !y.source).map(y => y.year), [1903]);
  const byNumber = new Map(result.events.map(e => [e.source.number, e]));
  assert.equal(byNumber.size, result.events.length);
  for (const { year, source } of result.years) {
    const matches = result.events.filter(e => e.year === year);
    assert.equal(matches.length > 0, year !== 1903);
    if (!source) continue;
    assert.match(source.quote, /^公元\d{4}年.*[歲岁]$/);
    checkSource(source, source.number, '公元' + year + '年');
    for (const e of matches) {
      const n = e.source.number;
      assert.ok(n > source.number && n <= 5345);
      assert.deepEqual(e.heading, source);
      checkSource(e.source, n, paragraph(n).text);
      for (const part of [...e.dimensions, ...e.relations, ...e.entities, ...e.conclusions, ...e.unresolved]) {
        assert.ok(part.source.quote.length);
        checkSource(part.source, n, part.target ?? (part.category ? part.name : part.source.quote));
      }
      for (const relation of e.relations) {
        assert.ok(e.conclusions.some(c => c.dimension === relation.dimension &&
          c.source.quote.includes(relation.target) && c.text.includes(relation.target)));
      }
    }
  }
  for (const sample of samples) validate(byNumber.get(sample[0]), sample);
  assert.ok(byNumber.get(2355).text.startsWith('自1928年'));
  assert.deepEqual(byNumber.get(3272).relations.map(r => r.type), ['来信']);
  assert.deepEqual(byNumber.get(1725).entities.map(e => e.category), ['作品', '人物']);
  assert.deepEqual(byNumber.get(948).dimensions, []);
  assert.deepEqual(result.events.filter(e => e.year === 1865 &&
    e.dimensions.some(d => d.name === '交游网络')), []);

  // A real quote in the correct paragraph but unrelated to birthplace.
  const damaged = structuredClone(byNumber.get(264));
  damaged.relations[0].source = { document, number: 264, quote: '距立春尚有十餘日' };
  assert.throws(() => validate(damaged, samples[0]), { code: 'ERR_ASSERTION' });
});

test('缺证关联与视觉素材不得升级为史实', () => {
  const claim = '某年在某地创作某画';
  const cases = [
    [{ text: '某年，某人致函友人，地点不详。' }, 'unknown'],
    [{ text: '地点甲或地点乙，尚待考。' }, 'candidate'],
    [{ text: '作品归属待考。' }, 'unverified'],
    [{ text: '二人曾会面。' }, 'unsupported'],
    [{ text: '候选关系：二人曾会面。' }, 'candidate'],
    [{ text: '交往情况不詳。' }, 'unknown'],
    [{ ...paragraph(3272), status: 'candidate' }, 'candidate'],
    [{ document: 'materials/作品图/待查作品图片(1)/待查作品图片/下载结果清单.csv', text: claim }, 'unsupported'],
    [{ document: 'materials/figures/test.jpg', text: claim }, 'unsupported'],
    [{ document: 'materials/figures/test.jpg', ...paragraph(1725) }, 'unsupported'],
    [{ document, number: 264, text: claim }, 'unsupported'],
    [{ document, number: 264, text: paragraph(1725).text }, 'unsupported'],
  ];
  const rejected = analyzeChronicle({ paragraphs: cases.map(([input]) => input) });
  assert.deepEqual(rejected.events, []);
  assert.deepEqual(rejected.unresolved, cases.map(([{ text }, status]) => ({ text, status })));

  const { events } = analyzeChronicle({ paragraphs: [paragraph(675), paragraph(945)] });
  assert.equal(events.length, 2);
  assert.deepEqual(events[0].relations, []);
  assert.deepEqual(events[0].conclusions, []);
  assert.equal(events[0].unresolved[0].status, 'candidate');
  checkSource(events[0].unresolved[0].source, 675, '黄賓虹金陵之行，是否與此有關，待考。');
  assert.equal(events[1].unresolved[0].status, 'unknown');
  checkSource(events[1].unresolved[0].source, 945, '譜主與諦部交往情况不詳');
  assert.deepEqual(events[1].relations.map(r => r.type), ['居住']);
  assert.deepEqual(events[1].entities.map(e => e.name), ['承吉里']);
  assert.deepEqual(events[1].conclusions.map(c => c.text), ['居住：承吉里']);
  assert.throws(() => analyzeChronicle({ paragraphs: [] }), TypeError);
  assert.throws(() => analyzeChronicle({ paragraphs: [{ number: 264 }] }), TypeError);
});
