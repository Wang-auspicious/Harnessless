import assert from 'node:assert/strict';
import {test} from 'node:test';
import {FileToolReceipts} from '../../src/main/providers/file-tool-receipts.ts';
import {artifactUrl} from '../../src/shared/conversation-files.ts';

const uuid = '5c135f16-d860-4b92-9112-2b99fa699aa8';
const url = 'https://claude.ai/code/artifact/' + uuid;
function call(
  journal: FileToolReceipts,
  id: string,
  name: string,
  input: Record<string, unknown>,
  content: string,
  sidecar?: unknown,
  isError = false,
) {
  journal.observe({
    type: 'assistant',
    message: {content: [{type: 'tool_use', id, name, input}]},
  });
  journal.observe({
    type: 'user',
    tool_use_result: sidecar,
    message: {
      content: [
        {type: 'tool_result', tool_use_id: id, is_error: isError, content},
      ],
    },
  });
  return journal.traces.get(id);
}

test('Code artifact links are scoped to canonical hosts, artifact paths and 128-bit IDs', () => {
  for (const prefix of [
    'https://claude.ai/code/artifact/',
    'https://claude.com/artifact/',
    'https://preview.claude.ai/code/frame/',
  ]) {
    const parsed = artifactUrl(
      prefix + 'weekly-report-' + uuid.toUpperCase() + '?sk=1#section',
    );
    assert.equal(parsed?.id, uuid);
    assert.equal(
      parsed?.url,
      prefix.replace('preview.claude', 'claude') +
        'weekly-report-' +
        uuid.toUpperCase(),
    );
  }
  assert.equal(
    artifactUrl('https://claude.ai/artifact/' + '1'.repeat(22))?.id,
    '00000000-0000-0000-0000-000000000000',
  );
  for (const fake of [
    'https://example.org/code/artifact/' + uuid,
    'https://claude.ai.evil.test/artifact/' + uuid,
    'https://user@claude.ai/artifact/' + uuid,
    'http://claude.ai/artifact/' + uuid,
    'https://claude.ai:8080/artifact/' + uuid,
    'https://claude.ai/public/artifacts/' + uuid,
    'https://claude.ai/CODE/ARTIFACT/' + uuid,
    url + '/',
    url + '/edit',
    'https://claude.ai/artifact/report',
    'https://claude.ai/artifact/' + 'z'.repeat(22),
  ]) {
    assert.equal(artifactUrl(fake), undefined, fake);
  }
});

test('writing or editing an HTML or Markdown file only supplies actual edit evidence', () => {
  const journal = new FileToolReceipts();
  for (const path of ['report.html', 'report.md']) {
    const contents = 'Introduction\nFirst section\n';
    const write = call(
      journal,
      'write-' + path,
      'Write',
      {file_path: path, content: contents},
      url,
      {type: 'create', filePath: path, content: contents},
    );
    assert.equal(write?.publication, undefined);
    assert.equal(write?.artifactOpen, undefined);
    assert.equal(write?.fileChange?.added, 2);
    assert.equal(write?.fileChange?.removed, 0);
    assert.equal(write?.fileChange?.created, true);
    assert.equal(write?.fileChange?.fromSidecar, false);
    const input = {
      file_path: path,
      old_string: 'Introduction\nFirst section',
      new_string: 'Introduction\nRevised section',
    };
    const edit = call(
      journal,
      'edit-' + path,
      'Edit',
      input,
      'Updated ' + path,
      {
        filePath: path,
        oldString: input.old_string,
        newString: input.new_string,
        structuredPatch: [
          {
            oldStart: 1,
            oldLines: 2,
            newStart: 1,
            newLines: 2,
            lines: [' Introduction', '-First section', '+Revised section'],
          },
        ],
      },
    );
    assert.equal(edit?.fileChange?.fromSidecar, true);
    assert.equal(edit?.fileChange?.added, 1);
    assert.equal(edit?.fileChange?.removed, 1);
    assert.equal(edit?.publication, undefined);
    const wrong = call(journal, 'mismatch-' + path, 'Edit', input, 'Updated', {
      filePath: 'unrelated',
      oldString: input.old_string,
      newString: input.new_string,
      structuredPatch: [
        {
          oldStart: 1,
          oldLines: 0,
          newStart: 1,
          newLines: 3,
          lines: ['+x', '+y', '+z'],
        },
      ],
    });
    assert.equal(wrong?.fileChange?.fromSidecar, false);
    assert.equal(wrong?.fileChange?.added, 1);
    assert.equal(
      call(journal, 'failed-' + path, 'Edit', input, 'Denied', undefined, true)
        ?.fileChange,
      undefined,
    );
  }
});

test('each completed publication retains call identity, repeats deduplicate, open and reads stay distinct', () => {
  const journal = new FileToolReceipts(),
    input = {file_path: 'report.html', action: 'publish', title: 'Report'};
  const result = JSON.stringify({url, path: 'report.html'});
  const first = call(journal, 'publish-1', 'Artifact', input, result);
  const again = call(journal, 'publish-1', 'Artifact', input, result);
  const updated = call(
    journal,
    'update-2',
    'Artifact',
    {...input, action: 'edit'},
    'Updated the Artifact at ' + url,
  );
  assert.equal(journal.traces.size, 2);
  assert.deepEqual(first, again);
  assert.equal(first?.publication?.id, uuid);
  assert.equal(first?.publication?.toolCallId, 'publish-1');
  assert.equal(updated?.publication?.id, uuid);
  assert.equal(updated?.publication?.toolCallId, 'update-2');
  assert.equal(
    call(
      journal,
      'default',
      'Artifact',
      {file_path: 'report.md'},
      'Created a new Artifact at ' + url,
    )?.publication?.id,
    uuid,
  );
  for (const [id, action, output] of [
    ['open', 'open', result],
    ['opened', 'publish', JSON.stringify({url, opened: true})],
    ['opened-text', 'edit', 'Opened the Artifact at ' + url],
  ]) {
    const open = call(journal, id!, 'Artifact', {action}, output!);
    assert.equal(open?.artifactOpen?.id, uuid);
    assert.equal(open?.publication, undefined);
  }
  for (const [id, name, action, output] of [
    ['read', 'Read', 'read', result],
    ['list', 'Artifact', 'list', result],
    [
      'invalid',
      'Artifact',
      'publish',
      'Created a new Artifact at https://example.com/artifact/' + uuid,
    ],
    [
      'unvouched-mcp',
      'mcp__claude-artifacts__publish_files',
      'publish',
      result,
    ],
    ['unrelated-mcp', 'mcp__workspace__publish_artifact', 'publish', result],
  ]) {
    const entry = call(journal, id!, name!, {action}, output!);
    assert.equal(entry?.publication, undefined);
    assert.equal(entry?.artifactOpen, undefined);
  }
  const failed = call(
    journal,
    'failed',
    'Artifact',
    input,
    result,
    undefined,
    true,
  );
  assert.equal(failed?.ok, false);
  assert.equal(failed?.publication, undefined);
  journal.observe({
    type: 'assistant',
    message: {content: [{type: 'text', text: '[Report](' + url + ')'}]},
  });
  assert.equal(
    [...journal.traces.values()].filter(t => t.publication).length,
    3,
  );
});
