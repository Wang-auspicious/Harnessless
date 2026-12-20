import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  checkBatchReview,
  reviewParts,
} from '../../src/main/verification/testing/review-batches.ts';

test('every diff batch needs its own approval for this revision', () => {
  const input = {
    revision: 'candidate',
    parts: ['first', 'second'],
    criteria: [],
    repairs: {},
    openFindings: [],
  } as unknown as Parameters<typeof checkBatchReview>[1];
  const text = JSON.stringify({
    revision: 'candidate',
    approved: true,
    findings: [],
  });
  const first = {sessionHash: 'a'.repeat(64), text};
  const second = {sessionHash: 'b'.repeat(64), text};
  const check = (...rows: (typeof first)[]) =>
    checkBatchReview('review', input, rows).approved;
  assert.equal(check(first, second), true);
  assert.equal(check(first), false);
  assert.equal(check(first, first), false);
  assert.equal(
    check(first, {...second, text: text.replace('candidate', 'old')}),
    false,
  );
  assert.equal(
    check(first, {...second, text: text.replace('true', 'false')}),
    false,
  );
});

test('large changes retain whole files and reject truncated evidence', async () => {
  const diff = (name: string) =>
    'diff --git a/' + name + ' b/' + name + '\n+' + name.repeat(16000);
  const files = [diff('a'), diff('b')] as const;
  const split = (last: string) =>
    reviewParts(
      async args => {
        if (args.includes('--name-only')) return 'a\0b\0';
        if (args.at(-1) === '--') return files.join('\n');
        return args.at(-1) === 'a' ? files[0] : last;
      },
      'base',
      'head',
    );
  assert.deepEqual(await split(files[1]), files);
  await assert.rejects(split(files[1] + ' output truncated'), /oversized/);
  await assert.rejects(split(files[1] + files[1]), /oversized/);
});
