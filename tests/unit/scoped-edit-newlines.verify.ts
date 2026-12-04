import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseFileEdits} from '../../src/main/bots/scoped-bot-edit.ts';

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
  for (const source of ['a\r\nb\r\na\r\nb', 'a\r\nb\nz', 'a\r\nx']) {
    assert.ok('reason' in parseFileEdits(proposal, new Map([[path, source]])));
  }
});
