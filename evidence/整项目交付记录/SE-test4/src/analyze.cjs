'use strict';

const path = require('node:path');
const { extractChronicle } = require('./extract.cjs');

const document = 'raw_data/黄賓虹年譜黄賓虹年譜1.doc';
const life = '人生轨迹', social = '交游网络', art = '艺术创作';
const travel = '游历山水', theory = '画学思想';
const dimensions = [life, social, art, travel, theory];

// Reviewed predicates for the chronicle's terse, often subjectless entries.
// Each anchor selects a sentence, not an entire year or a neighbouring gloss.
// [anchor, dimension, relation, literal target, optional entity category]
const readings = [
  ['生於浙江金華縣城西之鐵嶺頭', life, '出生地', '浙江金華縣城西之鐵嶺頭', '地点'],
  ['二弟賡（1866—1919）生', life, '二弟出生', '賡', '人物'],
  ['始習畫，有悟性', life, '启蒙', '始習畫'],
  ['家塾聘邵賦清', life, '家塾授业', '邵賦清', '人物'],
  ['隨父避亂至金華山', life, '避乱', '金華山', '地点'],
  ['從蕭山畫師倪逸甫處得聞', theory, '画训', '當如作字法，筆筆宜分明', '画学'],
  ['三弟貢（', life, '三弟出生', '貢', '人物'],
  ['四弟贊（', life, '四弟出生', '贊', '人物'],
  ['從歙程健行四子書', life, '学习', '四子書及五經'],
  ['長妹生，早殤', life, '家庭变故', '長妹'],
  ['春返金華', life, '返回', '金華', '地点'],
  ['居金華。', life, '居住', '金華', '地点'],
  ['隨父返原籍歙縣應童子試', life, '应试', '歙縣', '地点'],
  ['偕二弟仲方返歙', life, '同行', '仲方', '人物'],
  ['在歙縣住二伯父家', life, '居住', '歙縣', '地点'],
  ['考入金華麗正書院', life, '入学', '金華麗正書院', '机构'],
  ['返歙應院試', life, '应试', '院試'],
  ['在金華書院修業', life, '修业', '金華書院', '机构'],
  ['返歙應歲試', life, '应试', '歲試'],
  ['至南京、揚州讀書', life, '求学', '揚州', '地点'],
  ['改名質，再次應歲試', life, '改名', '質', '人物'],
  ['復赴南京、揚州', life, '前往', '南京', '地点'],
  ['偕程石洲孫出新安江', life, '前往', '揚州', '地点'],
  ['浙江七府洪災肆虐', life, '迁居背景', '浙江七府洪災', '时代背景'],
  ['從汪仲伊問學', social, '问学', '汪仲伊', '人物'],
  ['到南京教書', life, '教学', '南京', '地点'],
  ['坐館揚州', life, '坐馆', '揚州', '地点'],
  ['赴揚州坐館', life, '坐馆', '揚州', '地点'],
  ['讀禮家居', life, '起居', '讀禮家居'],
  ['應業師汪仲伊之命', art, '创作', '《韜廬圖》', '作品'],
  ['道經齊雲山', travel, '登临', '齊雲山', '地点'],
  ['在歙縣許宅授課', life, '授课', '歙縣', '地点'],
  ['道經黄山，遂登臨', travel, '登临', '黄山', '地点'],
  ['與鄭書賃居潭川', life, '租住', '潭川', '地点'],
  ['乃獨力董理堨田', life, '主持', '堨田'],
  ['游岑山，寫其實景', travel, '游览', '岑山', '地点'],
  ['游岑山，寫其實景', art, '写景', '岑山', '地点'],
  ['應邀襄理興學', life, '协助兴学', '安徽公學', '机构'],
  ['協辦安徽公學校務', life, '协办校务', '安徽公學', '机构'],
  ['在蕪湖晤遭端方通緝的陳去病', social, '会晤', '陳去病', '人物'],
  ['星夜逃亡上海', life, '投奔', '國學保存會', '社团'],
  ['覆信催《叙造墨》續稿', social, '回信催稿', '鄧實', '人物'],
  ['《濱虹論畫》連載', theory, '连载', '《濱虹論畫》', '作品'],
  ['挽留襄辦神州國光社', life, '襄办', '神州國光社', '机构'],
  ['取道蕪湖返里', life, '途经', '蕪湖', '地点'],
  ['賃居承吉里', life, '租住', '承吉里', '地点'],
  ['孫中山在南京宣誓就職', null, '时代背景', '孫中山在南京宣誓就職中華民國臨時大總統', '时代背景'],
  ['任《神州日報》“神州月旦”欄主筆', life, '主笔', '神州月旦'],
  ['陳去病介紹吳蓉從游習畫', social, '介绍学画', '陳去病', '人物'],
  ['撰書評介紹翁同龢詩文集', life, '撰写', '書評'],
  ['仍主《神州日報》筆政', life, '主持笔政', '《神州日報》'],
  ['春月以一百圓遺贈劉氏', social, '赠款被辞', '劉三', '人物'],
  ['作《泰嶽圖》祝', art, '创作', '《泰嶽圖》', '作品'],
  ['姚光以松江王氏', social, '通信', '姚光', '人物'],
  ['傅熊湘來訪', social, '来访', '傅熊湘', '人物'],
  ['仍任《時報·美術週報》主編', life, '主编', '《時報·美術週報》'],
  ['蔡哲夫以廣州城牆磚拓片寄示', social, '寄示拓片', '蔡哲夫', '人物'],
  ['遊金華山洞', travel, '游览', '金華山洞', '地点'],
  ['胡韞玉來信介紹', social, '来信', '胡韞玉', '人物'],
  ['聘為中國畫部審查員', life, '受聘', '中國畫部審查員'],
  ['重游九華山', travel, '重游', '九華山', '地点'],
  ['重入有正書局', life, '重入', '有正書局', '机构'],
  ['爲何實齋重訂書例', social, '重订书例', '何實齋', '人物'],
  ['為陸丹林作《篝鐙紡讀圖》', art, '创作', '《篝鐙紡讀圖》', '作品'],
  ['作畫寄黄節', social, '寄画', '黄節', '人物'],
  ['參加中國學會成立大會', social, '参加成立大会', '中國學會', '社团'],
  ['乃正式創辦中國文藝學院', life, '创办', '中國文藝學院', '机构'],
  ['啟程作雁蕩山之游', travel, '游览', '雁蕩山', '地点'],
  ['日軍進攻上海，製造', null, '时代背景', '一·二八', '时代背景'],
  ['復邀入任國畫理論教授', life, '受邀', '國畫理論教授'],
  ['與馮子潛同飲', social, '同饮', '馮子潛', '人物'],
  ['林思進冒雨來訪', social, '来访', '林思進', '人物'],
  ['作設色花卉《歲朝圖》', art, '创作', '《歲朝圖》', '作品'],
  ['道路兵沮未通，蜷伏成都', life, '滞留', '成都', '地点'],
  ['逕赴林思進午集', social, '赴午集', '林思進', '人物'],
  ['為陸丹林作蜀游畫卷', art, '创作', '蜀游畫卷', '作品'],
  ['為陶冷月《疏影寒香》巨幅署籤', social, '署签', '陶冷月', '人物'],
  ['筆法、墨法、章法，三者為要', theory, '三要', '筆法、墨法、章法', '画学'],
  ['中國畫會第三次美術講座', null, '举办讲座', '中國畫會', '社团'],
  ['開始入庫鑒定故宫書畫', life, '鉴定', '故宫書畫'],
  ['隨之暫居南京繼續鑒定', life, '暂居', '南京', '地点'],
  ['任教北平美術專科學校', life, '任教', '北平美術專科學校', '机构'],
  ['深究墨法，頗有新得', theory, '研究', '墨法', '画学'],
  ['《畫談》開始分二次刊', theory, '刊载', '《畫談》', '作品'],
  ['陳隽甫畫展揭幕', social, '题画鼓励', '陳隽甫', '人物'],
  ['參加華北居士林佛畫研究會', social, '参加展览', '華北居士林佛畫研究會', '社团'],
  ['“醜中有美”觀點引伸到畫學中', theory, '引入画学', '醜中有美', '画学'],
  ['作《黄山松圖》祝', art, '创作', '《黄山松圖》', '作品'],
  ['物價陡漲，生計窘迫', life, '生计背景', '物價陡漲', '时代背景'],
  ['為老友許承堯作水墨山水圖', art, '创作', '水墨山水圖', '作品'],
  ['百貨物價飛漲，作畫仍擇人而與', art, '赠画原则', '作畫仍擇人而與'],
  ['畫當以華滋渾厚為宗', theory, '画论', '華滋渾厚', '画学'],
  ['第一次全省美術展覽會揭幕', life, '参展', '第一次全省美術展覽會'],
  ['黄獨峰由謝海燕介紹徵集作品', social, '征集作品', '黄獨峰', '人物'],
  ['白蕉以商器玉圭', social, '请辨识', '白蕉', '人物'],
  ['思欲改變畫風', theory, '意向', '改變畫風', '画学'],
  ['得冒鶴亭詩', social, '回赠', '冒鶴亭', '人物'],
  ['逆筆有力，專為逆筆太剛', theory, '用笔主张', '順逆並用', '画学'],
  ['張文俊來訪，熱情接待', social, '来访', '張文俊', '人物'],
  ['醫藥罔效，長辭人間', life, '逝世', '長辭人間'],
  ['安葬於市郊協山公墓', life, '安葬地', '協山公墓', '地点'],
];

function cite(number, quote) {
  return { document, number, quote };
}

function uncertainty(text) {
  if (/不[詳详]|未[詳详]|不明/.test(text)) return 'unknown';
  if (/候[选選]|或|是否/.test(text)) return 'candidate';
  if (/待考|待查|存疑|未[证證]|未[确確][认認]/.test(text)) return 'unverified';
  return null;
}

function interpret({ number, text }, heading) {
  const event = {
    year: heading.year, heading: heading.source, text, source: cite(number, text),
    dimensions: [], entities: [], relations: [], conclusions: [], unresolved: [],
  };
  function record(quote, dimension, type, target, category) {
    if (!quote.includes(target)) return;
    const source = cite(number, quote);
    const evidence = { status: 'confirmed', source };
    if (dimension && !event.dimensions.some(d => d.name === dimension)) {
      event.dimensions.push({ name: dimension, ...evidence });
    }
    if (category && !event.entities.some(e => e.category === category && e.name === target)) {
      event.entities.push({ category, name: target, ...evidence });
    }
    event.relations.push({ dimension, type, target, ...evidence });
    event.conclusions.push({ dimension, text: type + '：' + target, ...evidence });
  }

  // Editorial doubts are evidence of uncertainty, not of the proposed link.
  const first = text.match(/^[^。]*。?/)[0];
  if (/^按[：；]/.test(text)) {
    if (/交往情况不詳|是否與此有關，待考/.test(first)) {
      event.unresolved.push({ status: uncertainty(first), source: cite(number, first) });
      if (first.includes('黄賓虹本年住承吉里')) {
        record('黄賓虹本年住承吉里', life, '居住', '承吉里', '地点');
      }
      return event;
    }
    return null;
  }
  if (/^(存考|王譜|公元|報導|自題)|^[^。]*：[\s]*“/.test(text) &&
      !text.startsWith('《畫法要恉》：') && !text.includes('談畫理有云')) return null;

  const sentences = text.match(/[^。]+。?”?/g)?.slice(0, 2) || [];
  for (const quote of sentences) {
    for (const [anchor, ...fields] of readings) {
      if (quote.includes(anchor)) record(quote, ...fields);
    }
  }
  const visit = first.match(/^\d+月(?:\d+日)?，([一-龥]{2,3})來(函|訪|書|信)[，。]/);
  if (visit) record(first, social, visit[2] === '訪' ? '来访' : '来信', visit[1], '人物');

  // The recipient is not the author. A landscape title implies no journey.
  const painting = first.match(/^(?:\d+月(?:\d+日)?，)?[為爲]([一-龥]{2,3})作(《[^》]+圖》)/);
  if (painting) {
    record(first, art, '创作', painting[2], '作品');
    record(first, social, '为其作画', painting[1], '人物');
  }
  return event.relations.length ? event : null;
}

// Only standalone year-and-age headings count. In particular, do not carry
// 1902 over the 癸卯 material: the document lacks a separate 1903 heading.
function chronology(paragraphs) {
  const years = Array.from({ length: 91 }, (_, i) => ({ year: 1865 + i, source: null }));
  const contexts = new Map();
  let heading;
  for (const { number, text } of paragraphs) {
    if (text === '初版後記') break;
    const title = /^公元(\d{4})年[^。；：\n]{1,30}[歲岁]$/.exec(text);
    if (title) {
      heading = years[Number(title[1]) - 1865];
      if (heading) heading.source = cite(number, text);
    } else if (heading) {
      contexts.set(number, heading);
    }
  }
  return { years, contexts };
}

/**
 * analyzeChronicle(extractChronicle(file)) or {paragraphs: [{number?, text, document?, status?}]}.
 * years is the source calendar (null source = missing heading); event.year
 * is the chronicle section, not a date inferred for every quoted assertion.
 * Only verbatim, located paragraphs can produce events. Other fragments
 * stay in unresolved without a date, entity or verified relationship.
 */
function analyzeChronicle(input) {
  if (!Array.isArray(input?.paragraphs) || !input.paragraphs.length) {
    throw new TypeError('需要非空年谱段落数组 paragraphs');
  }
  const original = extractChronicle(path.resolve(__dirname, '..', document)).paragraphs;
  const { years, contexts } = chronology(original);
  const events = [], unresolved = [];
  for (const entry of input.paragraphs) {
    if (typeof entry?.text !== 'string' || !entry.text.trim()) throw new TypeError('段落 text 不能为空');
    const { number, text } = entry;
    if (entry.status != null && entry.status !== 'confirmed') {
      const status = ['candidate', 'unknown', 'unverified'].includes(entry.status)
        ? entry.status : 'unsupported';
      unresolved.push({ text, status });
      continue;
    }
    if ((input.document != null && input.document !== document) ||
        (entry.document != null && entry.document !== document) ||
        !Number.isInteger(number) || original[number - 1]?.text !== text) {
      unresolved.push({ text, status: uncertainty(text) || 'unsupported' });
      continue;
    }
    const heading = contexts.get(number);
    if (!heading) continue;
    const event = interpret(entry, heading);
    if (event) events.push(event);
  }
  return { document, years, dimensions: [...dimensions], events, unresolved };
}

module.exports = { analyzeChronicle };
