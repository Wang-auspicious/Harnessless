'use strict';

const { readFileSync } = require('node:fs');

function check(ok, detail) {
  if (!ok) throw new Error(detail);
}

// The chronicle uses CFB v3, header-resident DIFAT and regular streams.
function openCompound(file) {
  check(file.length >= 512 && file.toString('hex', 0, 8) === 'd0cf11e0a1b11ae1', '无效的 OLE 文件头');
  check(file.readUInt16LE(26) === 3 && file.readUInt16LE(28) === 0xfffe &&
    file.readUInt16LE(30) === 9 && file.length % 512 === 0, '不支持的 CFB 扇区格式');
  const count = file.readUInt32LE(44);
  check(count > 0 && count <= 109 && file.readUInt32LE(72) === 0, '无效或不支持的 DIFAT');

  function sector(id) {
    const start = (id + 1) * 512;
    check(start + 512 <= file.length, 'CFB 扇区越界');
    return file.subarray(start, start + 512);
  }
  const fat = Buffer.concat(Array.from({ length: count }, (_, i) =>
    sector(file.readUInt32LE(76 + 4 * i))));

  function chain(id) {
    const seen = new Set();
    const parts = [];
    while (id !== 0xfffffffe) {
      check(!seen.has(id) && id * 4 < fat.length, '无效的 FAT 链');
      seen.add(id);
      parts.push(sector(id));
      id = fat.readUInt32LE(id * 4);
    }
    return Buffer.concat(parts);
  }

  const directory = chain(file.readUInt32LE(48));
  return function stream(name) {
    for (let i = 0; i < directory.length; i += 128) {
      if (directory[i + 66] !== 2) continue;
      const size = directory.readUInt16LE(i + 64);
      check(size >= 2 && size <= 64 && size % 2 === 0, '无效的目录项');
      if (directory.toString('utf16le', i, i + size - 2) !== name) continue;
      const length = directory.readUInt32LE(i + 120);
      const data = chain(directory.readUInt32LE(i + 116));
      check(length >= 4096 && length <= data.length, name + ' 流长度异常');
      return data.subarray(0, length);
    }
    throw new Error('缺少文档流 ' + name);
  };
}

function mainStory(file) {
  const stream = openCompound(file);
  const word = stream('WordDocument');
  const flags = word.readUInt16LE(10);
  check(word.readUInt16LE(0) === 0xa5ec && word.readUInt16LE(2) >= 0xc1 &&
    word.readUInt16LE(32) === 14 && word.readUInt16LE(62) === 22 &&
    word.readUInt16LE(152) > 33, '无效的 Word FIB');
  check(!(flags & 0x8100), '不支持加密文档');
  const table = stream(flags & 0x200 ? '1Table' : '0Table');
  const ccpText = word.readUInt32LE(76);
  // FibRgFcLcb97 entry 33: fcClx, lcbClx. Skip optional Prc records.
  let pos = word.readUInt32LE(418);
  const end = pos + word.readUInt32LE(422);
  check(end <= table.length && ccpText > 0 && ccpText <= word.length, '无效的 CLX 或正文长度');
  while (pos < end && table[pos] === 1) pos += 3 + table.readUInt16LE(pos + 1);
  check(pos + 5 <= end && table[pos] === 2, '缺少 CLX 分段表');
  const bytes = table.readUInt32LE(pos + 1);
  pos += 5;
  // PlcPcd stores N+1 character positions followed by N eight-byte descriptors.
  const pieces = (bytes - 4) / 12;
  check(pos + bytes === end && Number.isInteger(pieces) && pieces > 0 &&
    table.readUInt32LE(pos) === 0, '无效的 PlcPcd');
  const descriptors = pos + 4 * (pieces + 1);
  const parts = [];
  let cp = 0;
  for (let i = 0; i < pieces && cp < ccpText; i++) {
    const next = Math.min(ccpText, table.readUInt32LE(pos + 4 * (i + 1)));
    const fc = table.readUInt32LE(descriptors + 8 * i + 2);
    const compressed = Boolean(fc & 0x40000000);
    const start = (fc & 0x3fffffff) / (compressed ? 2 : 1);
    const stop = start + (next - cp) * (compressed ? 1 : 2);
    check(next > cp && Number.isInteger(start) && stop <= word.length, '正文分段越界');
    // The compressed piece in this document contains ASCII bibliography text.
    parts.push(word.toString(compressed ? 'latin1' : 'utf16le', start, stop));
    cp = next;
  }
  check(cp === ccpText, '正文分段不完整');
  return parts.join('');
}

/**
 * Synchronous; propagates filesystem errors and wraps parsing errors with the path.
 * @returns {{text: string, paragraphs: Array<{number: number, text: string}>}}
 */
function extractChronicle(filePath) {
  const file = readFileSync(filePath);
  try {
    // Keep field results, not instructions. Only CR ends a Word paragraph.
    const lines = mainStory(file).replace(/\x13[^\x13-\x15]*\x14|\x15/g, '')
      .replace(/\v/g, '\n').split('\r').map(s => s.trim()).filter(Boolean);
    check(lines.length, '正文为空');
    return {
      text: lines.join('\n'),
      paragraphs: lines.map((text, index) => ({ number: index + 1, text })),
    };
  } catch (cause) {
    throw new Error('Word 文档解析失败：' + filePath + '：' + cause.message, { cause });
  }
}

module.exports = { extractChronicle };
