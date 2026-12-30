'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { extractChronicle } = require('../src/extract.cjs');
const { analyzeChronicle } = require('../src/analyze.cjs');

const root = path.resolve(__dirname, '..');
const input = path.resolve(root, 'raw_data/黄賓虹年譜黄賓虹年譜1.doc');
const chronicle = analyzeChronicle(extractChronicle(input));
if (!chronicle.events.length) throw new Error('未找到可追溯的年谱事件');
const json = JSON.stringify(chronicle);
if (Buffer.byteLength(json) > 512 * 1024) throw new Error('年谱数据超过 512 KiB');
const directory = path.join(root, 'data');
fs.mkdirSync(directory, { recursive: true });
fs.writeFileSync(path.join(directory, 'huang-binhong.json'), json, 'utf8');
