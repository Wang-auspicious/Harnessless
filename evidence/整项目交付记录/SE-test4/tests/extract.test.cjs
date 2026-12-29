'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { extractChronicle } = require('../src/extract.cjs');

const source = path.join(__dirname, '..', 'raw_data', '黄賓虹年譜黄賓虹年譜1.doc');

// Main story anchors: one-based paragraph, zero-based UTF-16 offset in LF-joined text.
const anchors = [
  [1, 0, '葛又華1923年9月24日民国日报艺术评论《游泉唐》《溪水》《他俩结婚的第一步》'],
  [2774, 491627, '贈馮子潛：“鼓角城頭未解嚴，主人好客味能兼。澆愁愁起語驚座，詩酒豪多馮子潛。'],
  [5547, 936373, '（手稿注：《友聲》月刊，此篇遊記已寄去）'],
];

function validate({ text, paragraphs }) {
  assert.equal(typeof text, 'string');
  assert.ok(Array.isArray(paragraphs));
  assert.equal(paragraphs.length, 5547);
  for (const [number, offset, quote] of anchors) {
    assert.deepEqual(paragraphs[number - 1], { number, text: quote });
    assert.equal(text.indexOf(quote), offset);
    assert.equal(text.lastIndexOf(quote), offset);
  }
  assert.equal(text.length, 936393);
  let cursor = 0;
  for (const [index, paragraph] of paragraphs.entries()) {
    assert.equal(paragraph.number, index + 1);
    assert.ok(paragraph.text.trim().length > 0);
    if (index) assert.equal(text[cursor++], '\n');
    assert.ok(text.startsWith(paragraph.text, cursor));
    cursor += paragraph.text.length;
  }
  assert.equal(cursor, text.length);
}

test('真实旧式年谱提取后保留首中末段原文', () => {
  const bytes = fs.readFileSync(source);
  assert.equal(bytes.length, 2522624);
  assert.equal(bytes.toString('hex', 0, 8), 'd0cf11e0a1b11ae1');
  const result = extractChronicle(source);
  validate(result);
  const { paragraphs, text } = result;
  assert.ok(paragraphs[1].text.includes('应雁迅先生\n属。'));
  assert.ok(paragraphs[1238].text.includes('後改讋皆，入同盟會後署名鐵崖。'));
  assert.doesNotMatch(text, /[\x13-\x15]|HYPERLINK "/);
  assert.ok(text.includes('Roma: Istituto italiano per il Medio ed Estremo Oriente, 1958, p. 417.'));

  // Use the enclosing year heading, not a date incidentally quoted in a note.
  for (const [heading, year, number, quote] of [
    [263, 1865, 264, '1月27日，陰曆甲子、乙丑之交正月元旦子時，生於浙江金華縣城西之鐵嶺頭'],
    [855, 1910, 856, '臘月，取道蕪湖返里，聞交卸於仲方弟之堨務已歸邑東自治公所接辦，深為不安。'],
    [2622, 1932, 2773, '約此際，與馮子潛同飲於劉既明寓齋，席中馮子潛賦長句以贈，作詩答之。'],
    [5310, 1955, 5311, '1月14日，中國海外新聞處記者來訪，談畫理有云：“雷是逆筆，雲是順筆，逆筆有力，專為逆筆太剛，要順逆並用。”'],
    [5310, 1955, 5321, '2月，為林志鈞作設色山水圖。'],
    [5310, 1955, 5342, '3月25日，凌晨三時三十分，醫藥罔效，長辭人間，享年九十二歲。'],
    [5310, 1955, 5345, '3月27日上午九時，杭州各界舉行公祭'],
  ]) {
    const context = paragraphs.slice(0, number - 1).findLast(p => /^公元\d{4}年/.test(p.text));
    assert.equal(context.number, heading);
    assert.ok(context.text.startsWith('公元' + year + '年'));
    assert.ok(paragraphs[number - 1].text.startsWith(quote), '第' + number + '段');
  }

  // A consistently truncated text and paragraph must still fail the fixed baseline.
  paragraphs.at(-1).text = paragraphs.at(-1).text.slice(0, -1);
  result.text = text.slice(0, -1);
  assert.throws(() => validate(result), { code: 'ERR_ASSERTION' });
});

test('缺失文件和无效文档返回可诊断错误', t => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'chronicle-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const missing = path.join(dir, '不存在.doc');
  const invalid = path.join(dir, '无效.doc');
  fs.writeFileSync(invalid, '非年谱文档', 'utf8');
  assert.throws(() => extractChronicle(missing), { code: 'ENOENT', path: missing });
  assert.throws(() => extractChronicle(invalid), /Word 文档解析失败.*无效\.doc.*无效的 OLE 文件头/);
});
