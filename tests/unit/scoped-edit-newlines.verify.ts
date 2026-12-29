import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseFileEdits} from '../../src/main/bots/scoped-bot-edit.ts';

test('a correction selects a unique occurrence without replacing the remaining edits or expanding scope', () => {
  const sources = new Map([
    ['cart.ts', 'one\nprice\ntwo\nprice\n'],
    ['label.ts', 'old'],
  ]);
  const edit = (path: string, before: string, after: string) => ({
    path,
    replacements: [{before, after}],
  });
  const label = edit('label.ts', 'old', 'new');
  label.replacements.unshift({before: 'absent', after: 'absent'});
  const pending = parseFileEdits(
    JSON.stringify({
      edits: [label, edit('cart.ts', 'price', 'cost')],
    }),
    sources,
  );
  assert.ok('reason' in pending && pending.correction);
  const patch = pending.correction;
  assert.throws(() =>
    patch.complete(JSON.stringify({edits: [edit('label.ts', 'old', 'x')]})),
  );
  assert.throws(() =>
    patch.complete(
      JSON.stringify({edits: [{path: 'cart.ts', content: 'overwrite'}]}),
    ),
  );
  const repaired = patch.complete(
    JSON.stringify({edits: [edit('cart.ts', 'two\nprice', 'two\ncost')]}),
  );
  assert.deepEqual(parseFileEdits(repaired, sources), {
    edits: new Map([
      ['cart.ts', 'one\nprice\ntwo\ncost\n'],
      ['label.ts', 'new'],
    ]),
  });
  assert.ok(
    'reason' in
      parseFileEdits(repaired, new Map([...sources, ['cart.ts', 'moved']])),
  );
  assert.ok('reason' in parseFileEdits(repaired, sources, false, true));
  const unchanged = parseFileEdits(
    JSON.stringify({edits: [edit('cart.ts', 'price', 'price')]}),
    sources,
  );
  assert.ok('reason' in unchanged && !unchanged.correction);
  assert.ok(
    'reason' in
      parseFileEdits(
        '{"edits":[{"path":"cart.ts","replacements":[{"before":"price","cost"}]}]}',
        sources,
      ),
  );
});

test('a block edit requires unique ordered whole lines in an authorized live source', () => {
  const path = 'reader.py';
  const source =
    'title = 3\r\ndef old():\r\n    return 1\r\ndef keep():\r\n    return 1\r\n';
  const sources = new Map([[path, source]]);
  const edit = (
    from: string,
    until: string,
    after = 'def next():\n    return 4\n',
  ) =>
    JSON.stringify({
      edits: [{path, replacements: [{before: {from, until}, after}]}],
    });
  const change = edit('def old():', 'def keep():');
  assert.deepEqual(parseFileEdits(change, sources), {
    edits: new Map([
      [
        path,
        'title = 3\r\ndef next():\r\n    return 4\r\ndef keep():\r\n    return 1\r\n',
      ],
    ]),
  });
  for (const invalid of [
    edit('old():', 'def keep():'),
    edit('def keep():', 'def old():'),
    edit('def old():', '    return 1'),
    edit('def old():', 'def keep():', 'joined'),
    edit(
      'def old():',
      'def keep():',
      'other\ndef old():\n    return 1\ndef keep():',
    ),
  ])
    assert.ok('reason' in parseFileEdits(invalid, sources));
  assert.ok('reason' in parseFileEdits(change, sources, false, true));
  assert.ok(
    'reason' in parseFileEdits(change, new Map([['other.py', source]])),
  );
  const draft = 'docs/changes/calendar/tasks.md';
  const section = '## Plan\nOriginal\n## Check';
  const current = 'Title\n' + section + '\nTest\n';
  const insert = (after: string, text = current, frozen = false) =>
    parseFileEdits(
      JSON.stringify({
        edits: [
          {
            path: draft,
            replacements: [
              {before: {from: '## Plan', until: '## Check'}, after},
            ],
          },
        ],
      }),
      new Map([[draft, text]]),
      false,
      frozen,
    );
  const prefixed = '## Owners\nPM\n' + section;
  const result = 'Title\n' + prefixed + '\nTest\n';
  for (const suffix of ['', '\n'])
    assert.deepEqual(insert(prefixed + suffix), {
      edits: new Map([[draft, result]]),
    });
  assert.ok('reason' in insert(prefixed, current, true));
  assert.ok('reason' in insert(prefixed, current.replace('Original', 'New')));
  assert.ok('reason' in insert(prefixed, current + '## Check\n'));
  assert.ok('reason' in insert('## Owners\nPM\n## Check'));
  assert.ok('reason' in insert('## Owners\nPM\n## Check\n'));
  const update = '## Plan\nRevised\n## Check';
  for (const suffix of ['', '\n'])
    assert.deepEqual(insert(update + suffix), {
      edits: new Map([[draft, 'Title\n' + update + '\nTest\n']]),
    });
  assert.ok('reason' in insert(update + '\n## Check'));
  assert.ok('reason' in insert(update, current, true));
  const split = (before: string, after: string, path = draft) =>
    parseFileEdits(
      JSON.stringify({
        edits: [
          {path, replacements: [{before, after}]},
          {
            path,
            replacements: [
              {before: {from: '## Plan', until: '## Check'}, after: update},
            ],
          },
        ],
      }),
      new Map([[path, current]]),
    );
  assert.deepEqual(split('Title', 'Renamed'), {
    edits: new Map([[draft, 'Renamed\n' + update + '\nTest\n']]),
  });
  assert.ok('reason' in split('Original', 'Discarded by overlapping section'));
  assert.ok('reason' in split('Title', 'Renamed', 'source.js'));
  assert.ok('reason' in split('Title', '## Plan'));
});

test('a draft may quote its entire exact range but cannot consume the retained boundary', () => {
  const draft = 'docs/changes/calendar/design.md';
  const quote = '5. UI integration\n6. Independent tests\n\n';
  const through = '## Commands';
  const source = '## Owners\n' + quote + through + '\nRun.\n';
  const patch = (
    from: string,
    text = source,
    file = draft,
    after = '5. UI\n6. QA\n\n',
    frozen = false,
  ) =>
    parseFileEdits(
      JSON.stringify({
        edits: [
          {path: file, replacements: [{before: {from, until: through}, after}]},
        ],
      }),
      new Map([[file, text]]),
      false,
      frozen,
    );
  for (const nl of ['\n', '\r\n']) {
    const current = source.replaceAll('\n', nl);
    assert.deepEqual(patch(quote, current), {
      edits: new Map([
        [
          draft,
          ['## Owners', '5. UI', '6. QA', '', through, 'Run.', ''].join(nl),
        ],
      ]),
    });
  }
  const ambiguous = patch(quote + through);
  assert.ok('reason' in ambiguous && ambiguous.correction);
  assert.match(ambiguous.correction.location, /before.from/);
  assert.equal(ambiguous.correction.literalOnly, true);
  assert.throws(() =>
    ambiguous.correction!.complete(
      JSON.stringify({
        edits: [
          {
            path: draft,
            replacements: [
              {before: {from: quote, until: through}, after: '5. UI\n'},
            ],
          },
        ],
      }),
    ),
  );
  const singleLine = ambiguous.correction.complete(
    JSON.stringify({
      edits: [
        {
          path: draft,
          replacements: [{before: '5. UI integration', after: '5. UI'}],
        },
      ],
    }),
  );
  assert.deepEqual(parseFileEdits(singleLine, new Map([[draft, source]])), {
    edits: new Map([[draft, source.replace('5. UI integration', '5. UI')]]),
  });
  for (const r of [
    patch(quote.replace('tests', 'test')),
    patch(quote.trimEnd()),
    patch(quote + through),
    patch(quote, source.replace('tests', 'test')),
    patch(quote, source + through + '\n'),
    patch(quote, quote + source),
    patch(quote, source, 'src/logic.js'),
    patch(quote, source, draft, '5. UI\n', true),
    patch(quote, source, draft, '5. UI\n' + through + '\n'),
    patch(quote, source, draft, '5. UI'),
  ])
    assert.ok('reason' in r);
});

test('draft replacement errors identify independent source differences without applying near matches', () => {
  const path = 'docs/changes/calendar/specs/reports/spec.md';
  const first = '- **REQ-02**：Keep all daily totals.';
  const second = '- **REQ-03**：Reopen the selected date.';
  const lines = ['Original', first, second, '## End'];
  const proposal = (selected: string, body: string[], frozen = false) =>
    parseFileEdits(
      JSON.stringify({
        edits: [
          {
            path: selected,
            replacements: [
              {before: 'Original', after: 'New\nTitle'},
              {before: first.replace('：', ' '), after: 'Revised'},
              {
                before: {from: second.replace('：', ' '), until: '## End'},
                after: 'More\n',
              },
            ],
          },
        ],
      }),
      new Map([[selected, body.join('\r\n')]]),
      false,
      frozen,
    );
  const result = proposal(path, lines);
  assert.ok('reason' in result);
  assert.match(
    result.reason,
    /replacements\[1\]\.before.*"line":3.*"column":13.*"actual":"：".*replacements\[2\]\.before\.from.*"line":4/,
  );
  assert.ok(!result.reason.includes('daily totals'));
  for (const denied of [
    proposal(path, [...lines, first]),
    proposal(path, [
      'Original',
      first.replace('daily', 'weekly'),
      second,
      '## End',
    ]),
    proposal('src/calendar.ts', lines),
    proposal(path, lines, true),
  ]) {
    assert.ok('reason' in denied);
    assert.doesNotMatch(denied.reason, /replacements\[1\]\.before/);
  }
});

test('draft correction retains exact siblings and revalidates every replacement against one source', () => {
  const path = 'docs/changes/calendar/specs/reports/spec.md';
  const source =
    '## Plan\r\nWrite all selected records before exiting.\r\n## Verify\r\nCheck receipt.\r\n## Next\r\n';
  const files = new Map([[path, source]]);
  const proposal = (replacements: unknown[], file = path) =>
    JSON.stringify({edits: [{path: file, replacements}]});
  const range = {from: 'Check receipt.', until: '## Next'};
  const draft = proposal([
    {before: 'Write all selected records before exit.', after: 'Await writes.'},
    {before: '## Verify', after: '## Confirm'},
    {before: range, after: 'Verify durable receipt.\n## Next\n'},
  ]);
  const outcome = parseFileEdits(draft, files);
  assert.ok('reason' in outcome && outcome.correction);
  const correction = outcome.correction;
  assert.match(
    correction.location,
    /Write all selected records before exiting\./,
  );
  assert.match(correction.location, /replacements\[2\]/);
  const edits = [
    {
      before: 'Write all selected records before exiting.',
      after: 'Await writes.',
    },
    {before: range, after: 'Verify durable receipt.\n'},
  ];
  assert.throws(() => correction.complete(proposal(edits.slice(1))));
  assert.throws(() => correction.complete(proposal(edits, 'other.md')));
  const fixed = correction.complete(proposal(edits));
  assert.deepEqual(parseFileEdits(fixed, files), {
    edits: new Map([
      [
        path,
        '## Plan\r\nAwait writes.\r\n## Confirm\r\nVerify durable receipt.\r\n## Next\r\n',
      ],
    ]),
  });
  assert.ok(
    'reason' in
      parseFileEdits(
        fixed,
        new Map([[path, source.replace('Verify', 'Changed')]]),
      ),
  );
  assert.ok('reason' in parseFileEdits(fixed, files, false, true));
  const separate = JSON.stringify({
    edits: [
      {path, replacements: [{before: '## Plan', after: '## Write'}]},
      {
        path,
        replacements: [
          {
            before: 'Write all selected records before exit.',
            after: 'Await writes.',
          },
        ],
      },
      {path, replacements: [{before: '## Verify', after: '## Confirm'}]},
    ],
  });
  const split = parseFileEdits(separate, files);
  assert.ok('reason' in split && split.correction);
  const repair = (before: string) =>
    parseFileEdits(
      split.correction!.complete(proposal([{before, after: 'Await writes.'}])),
      files,
    );
  assert.deepEqual(repair('Write all selected records before exiting.'), {
    edits: new Map([
      [
        path,
        '## Write\r\nAwait writes.\r\n## Confirm\r\nCheck receipt.\r\n## Next\r\n',
      ],
    ]),
  });
  assert.ok('reason' in repair('## Write'));
  assert.ok('reason' in repair('## Verify'));
  assert.ok('reason' in repair('Check receipt.'));
  const repeatedEnd = parseFileEdits(
    JSON.stringify({
      edits: [
        {path, replacements: [{before: '## Plan', after: '## Write'}]},
        {
          path,
          replacements: [
            {before: range, after: 'Verify durable receipt.\n## Next\n'},
          ],
        },
      ],
    }),
    files,
  );
  assert.ok('reason' in repeatedEnd && repeatedEnd.correction);
  const overlap = repeatedEnd.correction.complete(
    proposal([{before: '## Write', after: '## Lost'}]),
  );
  assert.ok('reason' in parseFileEdits(overlap, files));
});

test('a redundant closing pair cannot extend an edit or bypass frozen scope', () => {
  const files = new Map([['module.ts', null]]);
  const edits = JSON.stringify([
    {path: 'module.ts', content: 'export const value = 1;'},
  ]);
  const repeated = edits + '}]';
  assert.deepEqual(parseFileEdits(repeated, files), {
    edits: new Map([['module.ts', 'export const value = 1;']]),
  });
  assert.ok('reason' in parseFileEdits(repeated, files, false, true));
  for (const invalid of [
    edits.slice(0, -1),
    repeated + edits,
    repeated.replace('module.ts', 'secret.ts'),
  ])
    assert.ok('reason' in parseFileEdits(invalid, files));
});

test('explicit append preserves the frozen prefix and cannot target production code', () => {
  const parse = (path: string, extra = {}) =>
    parseFileEdits(
      JSON.stringify([{path, append: 'second();\n', ...extra}]),
      new Map([[path, 'first();\r\n']]),
      false,
      true,
    );
  const path = 'tests/app.test.mjs';
  const result = parse(path);
  assert.ok('edits' in result);
  assert.equal(result.edits.get(path), 'first();\r\nsecond();\r\n');
  assert.ok('reason' in parse('src/app.mjs'));
  assert.ok('reason' in parse(path, {content: 'overwrite'}));
});

test('a new frozen test accepts the exact submitted bytes and still requires every new target', () => {
  const files = new Map<string, string | null>([
    ['src/page.mjs', null],
    ['tests/page.test.mjs', null],
  ]);
  const source = {path: 'src/page.mjs', content: 'export const value = 1;'};
  const suite = {
    path: 'tests/page.test.mjs',
    append: 'import test from "node:test";\n',
  };
  const parse = (entries: unknown[]) =>
    parseFileEdits(JSON.stringify(entries), files, false, true);
  assert.deepEqual(parse([source, suite]), {
    edits: new Map([
      [source.path, source.content],
      [suite.path, suite.append],
    ]),
  });
  assert.deepEqual(parse([suite]), {
    reason: 'MISSING_SOURCE_FILE: src/page.mjs',
  });
  assert.ok('reason' in parse([{path: source.path, append: 'wrong'}, suite]));
  assert.ok('reason' in parse([source, {...suite, append: ' '}]));
  assert.ok('reason' in parse([source, {...suite, content: 'duplicate'}]));
});

test('only a frozen append can resolve a repeated test suffix at EOF', () => {
  const path = 'tests/history.spec.mjs';
  const source = 'first();\r\n});\r\nsecond();\r\n});\r\n';
  const parse = (after: string, frozen = true, original = source) =>
    parseFileEdits(
      JSON.stringify([{path, replacements: [{before: '});', after}]}]),
      new Map([[path, original]]),
      false,
      frozen,
    );
  const addition = '});\nthird();';
  const result = parse(addition);
  assert.ok('edits' in result);
  assert.equal(result.edits.get(path), source + 'third();\r\n');
  assert.ok('reason' in parse(addition, false));
  assert.ok('reason' in parse('changed();'));
  assert.ok('reason' in parse(addition, true, source + 'other();'));
});

test('multiline edits preserve checkout line endings and require one match', () => {
  const path = 'notes.txt';
  const proposal = JSON.stringify([
    {path, replacements: [{before: 'a\nb', after: 'b\nc'}]},
  ]);
  for (const eol of ['\n', '\r\n']) {
    const parsed = parseFileEdits(
      proposal,
      new Map([[path, ['a', 'b', 'z'].join(eol)]]),
    );
    assert.ok('edits' in parsed);
    assert.equal(parsed.edits.get(path), ['b', 'c', 'z'].join(eol));
  }
  const mixed = parseFileEdits(proposal, new Map([[path, 'a\r\nb\nz']]));
  assert.ok('edits' in mixed);
  assert.equal(mixed.edits.get(path), 'b\r\nc\nz');
  for (const source of ['a\r\nb\r\na\r\nb', 'a\r\nb\na\nb', 'a\r\nx']) {
    assert.ok('reason' in parseFileEdits(proposal, new Map([[path, source]])));
  }
});
