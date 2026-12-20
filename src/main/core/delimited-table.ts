function* tableRecords(text: string, delimiter: '\t' | ',') {
  let cursor = 0;
  let line = 1;
  while (cursor < text.length) {
    const firstLine = line;
    if (text[cursor] === '\n' || text[cursor] === '\r') throw Error();
    const cells: string[] = [];
    for (;;) {
      if (cells.length === 256) throw Error();
      if (text[cursor] === '"') {
        const start = ++cursor;
        for (;;) {
          if (cursor >= text.length) throw Error();
          if (text[cursor] === '"') {
            if (text[cursor + 1] !== '"') break;
            cursor++;
          } else if (text[cursor] === '\n') line++;
          cursor++;
        }
        cells.push(text.slice(start, cursor).replaceAll('""', '"'));
        cursor++;
      } else {
        const start = cursor;
        while (
          cursor < text.length &&
          text[cursor] !== delimiter &&
          text[cursor] !== '\r' &&
          text[cursor] !== '\n'
        ) {
          if (text[cursor] === '"') throw Error();
          cursor++;
        }
        cells.push(text.slice(start, cursor));
      }
      if (text[cursor] !== delimiter) break;
      cursor++;
    }
    if (cursor < text.length) {
      if (text[cursor] === '\r') cursor++;
      if (text[cursor] !== '\n') throw Error();
      cursor++;
      line++;
    }
    yield {cells, firstLine};
  }
}

export function delimitedTable(text: string, delimiter: '\t' | ',') {
  if (!text || text.includes('\0') || /\r(?!\n)/.test(text)) throw Error();
  const records = tableRecords(text, delimiter);
  const header = records.next();
  if (header.done) throw Error();
  const columns = header.value.cells;
  if (
    columns.join(delimiter).length > 8192 ||
    columns.some(s => !s.trim() || s.length > 128 || /[\r\n\t]/.test(s)) ||
    new Set(columns).size !== columns.length
  )
    throw Error();

  function* rows() {
    let count = 0;
    for (const record of records) {
      if (++count > 250_000 || record.cells.length !== columns.length)
        throw Error();
      yield record;
    }
  }
  return {columns, records: rows()};
}
