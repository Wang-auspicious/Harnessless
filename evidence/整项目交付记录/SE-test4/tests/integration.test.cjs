'use strict';

const { describe, test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { extractChronicle } = require('../src/extract.cjs');
const { analyzeChronicle } = require('../src/analyze.cjs');

const root = path.resolve(__dirname, '..');
const documentName = 'raw_data/黄賓虹年譜黄賓虹年譜1.doc';
const original = extractChronicle(path.join(root, documentName));
const paragraph = n => original.paragraphs[n - 1].text;
const bytes = fs.readFileSync(path.join(root, 'data/huang-binhong.json'));
const data = JSON.parse(bytes.toString('utf8'));
const themes = ['人生轨迹','交游网络','艺术创作','游历山水','画学思想'];
const periods = [[1865,1899],[1900,1929],[1930,1955]];
const anchors = [
  [264,1865,'人生轨迹','生於浙江金華縣城西之鐵嶺頭'],
  [499,1890,'交游网络','從汪仲伊問學。'],
  [1725,1925,'艺术创作','為易孺作《嘉陵山水圖》'],
  [668,1902,'游历山水','游岑山，寫其實景。'],
  [5311,1955,'画学思想','逆筆有力，專為逆筆太剛，要順逆並用。'],
  [5345,1955,'人生轨迹','安葬於市郊協山公墓（今南山公墓）。']
];
const record = number => data.events.find(e => e.source.number === number);

function verifySource(source, number) {
  assert.equal(source.document, documentName);
  assert.equal(source.number, number);
  assert.ok(Number.isInteger(number) && number >= 1 && number <= original.paragraphs.length);
  assert.ok(source.quote.trim() && paragraph(number).includes(source.quote));
}

function validate(event) {
  const n = event.source.number;
  verifySource(event.source, n);
  assert.equal(event.text, paragraph(n));
  assert.equal(event.source.quote, event.text);
  verifySource(event.heading, event.heading.number);
  assert.ok(event.heading.number < n && event.heading.quote.startsWith('公元' + event.year + '年'));
  assert.ok(event.year >= 1865 && event.year <= 1955);
  for (const item of event.unresolved) {
    verifySource(item.source, n);
    assert.ok(['unknown','unverified','candidate','unsupported'].includes(item.status));
  }
  for (const item of [...event.entities,...event.dimensions,...event.relations,...event.conclusions]) {
    verifySource(item.source, n);
    assert.equal(item.status, 'confirmed');
    const related = event.relations.filter(r => r.source.quote === item.source.quote);
    if (item.category) assert.ok(related.some(r => r.target === item.name));
    else if (item.name) assert.ok(related.some(r => r.dimension === item.name));
    else if (item.target) assert.ok(item.source.quote.includes(item.target));
    else assert.ok(related.some(r => r.dimension === item.dimension && item.text === r.type + '：' + r.target));
  }
}

function browserDriver() {
  // Some hosts provide only the Playwright browser library to node:test.
  for (const name of ['@playwright/test', 'playwright', 'playwright-core']) {
    try {
      require.resolve(name);
    } catch (error) {
      if (error.code === 'MODULE_NOT_FOUND') continue;
      throw error;
    }
    return require(name).chromium;
  }
  throw new Error('无法加载 Playwright，请提供 @playwright/test');
}

let launch;
async function scenario(viewport, run) {
  if (!launch) {
    const chromium = browserDriver();
    assert.ok(process.env.CHROMIUM_PATH, '需要 CHROMIUM_PATH');
    launch = chromium.launch({
      headless: true, executablePath: process.env.CHROMIUM_PATH,
      args: ['--allow-file-access-from-files']
    });
  }
  const context = await (await launch).newContext({ viewport });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(pathToFileURL(path.join(root, 'index.html')).href);
    await page.locator('main').waitFor();
    await run(page);
  } finally {
    await context.close();
  }
}

async function reachable(locator) {
  await locator.scrollIntoViewIfNeeded();
  assert.ok(await locator.isVisible());
  assert.ok(await locator.evaluate(el => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width/2, r.top + r.height/2);
    return r.left >= 0 && r.right <= innerWidth && el.contains(hit) &&
      el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1;
  }));
}

async function press(page, name) {
  const button = page.getByRole('button', { name, exact:true });
  await reachable(button);
  await button.click();
  assert.equal(await button.getAttribute('aria-pressed'), 'true');
}

const matches = (event, theme) => !theme || event.dimensions.some(d => d.name === theme);
async function checkList(page, [from,to], theme) {
  const expected = data.events.filter(e => e.year >= from && e.year <= to && matches(e,theme));
  const rows = await page.locator('article:visible').evaluateAll(cards => cards.map(card => [
    Number(card.dataset.number), Number(card.querySelector('time').textContent),
    card.querySelector('strong').textContent, card.querySelector('.story').textContent
  ]));
  assert.deepEqual(rows, expected.map(e => {
    const links = e.relations.filter(r => !theme || r.dimension === theme);
    return [e.source.number, e.year, links.map(r => r.type + '：' + r.target).join('　'),
      [...new Set([...links,...e.unresolved].map(r => r.source.quote))].join(' … ')];
  }));
  assert.equal(await page.locator('#empty').isVisible(), !expected.length);
  assert.equal(await page.locator('details[open]').count(), 0);
}

async function openSource(page, event) {
  const n = event.source.number;
  const card = page.locator('article[data-number="' + n + '"]');
  const summary = card.locator('summary');
  await reachable(summary);
  await summary.click();
  const aside = card.locator('aside');
  assert.ok(await aside.isVisible());
  assert.equal(await page.locator('aside:visible').count(), 1);
  assert.equal(await aside.locator('b').textContent(), '《黄宾虹年谱》 · 第' + n + '段');
  assert.equal(await aside.locator('p').textContent(), event.heading.quote);
  assert.equal(await aside.locator('blockquote').textContent(), event.source.quote);
  assert.equal(event.source.quote, paragraph(n));
  return card;
}

describe('Integration/Visualization', () => {
  after(async () => {
    const browser = await launch?.catch(() => null);
    await browser?.close();
  });

  test('生成数据覆盖固定年段和五维且逐项可追溯', () => {
    assert.ok(bytes.length > 0 && bytes.length <= 512 * 1024);
    assert.equal(data.document, documentName);
    assert.deepEqual(data.dimensions, themes);
    assert.deepEqual(data.years.map(y => y.year), Array.from({length:91}, (_,i) => 1865+i));
    for (const {source} of data.years) if (source) verifySource(source, source.number);
    data.events.forEach(validate);
    assert.deepEqual(data, analyzeChronicle(original));
    for (const [n,year,theme,quote] of anchors) {
      const e = record(n);
      assert.equal(e.year, year);
      assert.ok(e.dimensions.some(d => d.name === theme && d.source.quote.includes(quote)));
      assert.ok(e.relations.some(r => r.dimension === theme && r.source.quote.includes(quote)));
    }
    assert.equal(data.events[0].source.number, 264);
    assert.equal(data.events[Math.ceil(data.events.length/2)-1].source.number, 1725);
    assert.equal(data.events.at(-1).source.number, 5345);
    assert.equal(record(675).unresolved[0].status, 'candidate');
    assert.equal(record(945).unresolved[0].status, 'unknown');
    const altered = structuredClone(record(675));
    altered.unresolved[0].status = 'confirmed';
    assert.throws(() => validate(altered), {code:'ERR_ASSERTION'});
    const misplaced = structuredClone(record(264));
    misplaced.relations[0].source.number = 499;
    assert.throws(() => validate(misplaced), {code:'ERR_ASSERTION'});
  });

  test('实际页面切换年段和五维并打开对应年谱出处', () => scenario(undefined, async page => {
    for (const range of periods) {
      await press(page, range.join('–'));
      await press(page, '全部');
      await checkList(page, range);
      for (const theme of themes) {
        await press(page, theme);
        await checkList(page, range, theme);
      }
    }
    for (const [n,year,theme,quote] of anchors) {
      await page.locator('select').selectOption(String(year));
      await press(page, theme);
      await checkList(page, [year,year], theme);
      const card = await openSource(page, record(n));
      assert.ok((await card.locator('.story').innerText()).includes(quote));
    }
  }));

  test('实际筛选无匹配与记录缺证时不显示虚构事实', () => scenario(undefined, async page => {
    const [year, theme] = data.years.flatMap(({year}) => themes.map(t => [year,t]))
      .find(([y,t]) => !data.events.some(e => e.year === y && matches(e,t)));
    const select = page.locator('select');
    async function birth() {
      await select.selectOption('1865');
      await press(page, themes[0]);
      await checkList(page, [1865,1865], themes[0]);
      await openSource(page, record(264));
    }
    await birth();
    await select.selectOption(String(year));
    await press(page, theme);
    await checkList(page, [year,year], theme);
    assert.match(await page.locator('#empty').innerText(), /无匹配/);
    assert.equal(await page.locator('article,aside,strong').count(), 0);
    await birth();
    const pending = data.events.filter(e => e.unresolved.length)
      .sort((a,b) => a.year-b.year || a.source.number-b.source.number);
    assert.equal(pending[0].source.number, 675);
    for (const e of pending) {
      await select.selectOption(String(e.year));
      await press(page, e.dimensions[0]?.name || '全部');
      const card = await openSource(page, e);
      assert.ok(await card.locator('.status').isVisible());
      assert.match(await card.locator('.status').innerText(), e.source.number === 675 ? /候选.*待考/ : /不详/);
      assert.equal(await card.locator('strong').textContent(), e.source.number === 675 ? '' : '居住：承吉里');
      assert.ok((await card.locator('.story').textContent()).includes(e.unresolved[0].source.quote));
    }
  }));

  test('隔离浏览器宽窄视口均可操作并查看完整出处', async () => {
    for (const viewport of [{width:1440,height:900},{width:390,height:844}]) {
      await scenario(viewport, async page => {
        await press(page, '1865–1899');
        await checkList(page, periods[0]);
        await press(page, '1930–1955');
        for (const theme of themes) {
          await press(page, theme);
          await checkList(page, periods[2], theme);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        }
        const card = await openSource(page, record(5311));
        const story = card.locator('.story');
        const source = card.locator('aside');
        await reachable(story);
        await reachable(source);
        await reachable(source.locator('blockquote'));
        const a = await story.boundingBox(), b = await source.boundingBox();
        assert.ok(a.y + a.height <= b.y);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      });
    }
  });
});

// The host runs this suite in a clean directory outside its npm project.
// Extend only this module's lookup paths before node:test runs the scenarios.
// Keep local dependencies first and use the host's installed Playwright.
const hostModules = new Set();
if (process.env.npm_config_local_prefix) {
  hostModules.add(path.join(process.env.npm_config_local_prefix, 'node_modules'));
}
for (const bin of (process.env.PATH || '').split(path.delimiter)) {
  const modules = path.dirname(bin);
  if (path.isAbsolute(bin) && path.basename(bin) === '.bin' && path.basename(modules) === 'node_modules') {
    hostModules.add(modules);
  }
}
module.paths.push(...hostModules);

// Use the installed Edge when the Windows host omits its browser override.
if (!process.env.CHROMIUM_PATH && process.platform === 'win32') {
  for (const base of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]) {
    if (!base) continue;
    const edge = path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
    if (fs.existsSync(edge)) {
      process.env.CHROMIUM_PATH = edge;
      break;
    }
  }
}
