// Only a unique inline declaration can prove that another copy is stale.
export function declarations(text: string) {
  const result = new Map<string, string | null>();
  for (const m of text.matchAll(
    /`(([a-zA-Z_$][\w.$]{0,100})[ \t]*\((?![ \t]*[\d'"])[^()`\r\n]{0,200}\)(?:[ \t]*(?:->|=>|:)[ \t]*[^`\r\n]{1,160})?)`/g,
  )) {
    const prefix = text.slice(Math.max(0, m.index - 64), m.index);
    if (
      /(?:反例|旧(?:版|签名|接口|写法)|弃用|不得(?:调用|使用)?|\b(?:deprecated(?: example)?|legacy|counterexample|do not (?:call|use)))[:： \t]*$/i.test(
        prefix,
      )
    )
      continue;
    const name = m[2]!;
    const value = m[1]!
      .replace(/[ \t]*([(){},:=])[ \t]*/g, '$1')
      .replace(/[ \t]*->\s*/g, '->');
    if (result.has(name) && result.get(name) !== value) result.set(name, null);
    else result.set(name, value);
  }
  return result;
}

export function taskContractLines(
  documents: readonly {name: string; content: string}[],
  card: string,
  files: readonly string[],
  dependencies: ReadonlySet<string>,
) {
  type SourceLine = {file: string; line: string};
  const index = new Map<string, SourceLine[]>();
  const upstream = new Map<string, SourceLine[]>();
  const selected = new Map<string, Set<string>>();
  const used = new Map<string, number>();
  const references = new Set<string>();
  const follow = (line: string) => {
    for (const token of line.match(/[A-Za-z_$][\w$]*/g) ?? [])
      references.add(token);
  };
  const include = (file: string, line: string) => {
    const lines = selected.get(file) ?? new Set();
    if (lines.has(line)) return;
    const bytes = (used.get(file) ?? 0) + Buffer.byteLength(line) + 1;
    if (bytes > 4_500) return;
    used.set(file, bytes);
    lines.add(line);
    selected.set(file, lines);
    follow(line);
  };
  follow(card);
  const paths = new Set(files);
  for (const {name, content} of documents) {
    if (!/^(?:design\.md|(?:specs\/[\w-]+\/)?spec\.md)$/.test(name)) continue;
    let fence = '';
    let skip = 0;
    for (const line of content.split(/\r?\n/)) {
      const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence)) fence = '';
        continue;
      }
      if (fence) continue;
      const depth = /^(#{1,6})\s/.exec(line)?.[1]?.length;
      if (depth && (!skip || depth <= skip)) skip = 0;
      if (skip || !line.trim()) continue;
      if (
        /反例|旧(?:版|签名|接口|写法)|弃用|\b(?:deprecated|legacy|counterexamples?|examples?)\b/i.test(
          line,
        )
      ) {
        if (depth) skip = depth;
        continue;
      }
      if (!line.includes('`')) continue;
      const owner = /^\s*\|\s*`(?:\.\/)?([^`]+\.\w+)`\s*\|/.exec(line)?.[1];
      if (owner) {
        if (paths.has(owner)) include(name, line);
        else if (dependencies.has(owner)) {
          const entries = upstream.get(owner) ?? [];
          entries.push({file: name, line});
          upstream.set(owner, entries);
        }
        continue;
      }
      const symbols = new Set(declarations(line).keys());
      for (const match of line.matchAll(
        /`(?:type\s+)?([a-zA-Z_$][\w$]*)\s*=(?![=>])[^`]+`/g,
      ))
        symbols.add(match[1]!);
      for (const symbol of symbols) {
        const entries = index.get(symbol) ?? [];
        entries.push({file: name, line});
        index.set(symbol, entries);
      }
    }
  }
  // Resolve the card's own declarations before spending space on upstream APIs.
  const resolve = () => {
    for (const symbol of references) {
      for (const {file, line} of index.get(symbol) ?? []) include(file, line);
      index.delete(symbol);
    }
    references.clear();
  };
  resolve();
  for (const path of dependencies) {
    for (const {file, line} of upstream.get(path) ?? []) include(file, line);
  }
  resolve();
  return selected;
}
