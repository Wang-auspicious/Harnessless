import {documentFileTarget} from '../../src/renderer/src/components/v4/workspace-file-navigation.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {renderMarkdownToHtml} from '../../src/renderer/src/lib/mp-markdown/chatMarkdown.ts';

function references(markdown: string) {
  return [
    ...renderMarkdownToHtml(markdown).matchAll(/data-mp-file-ref="([^"]+)"/g),
  ].map(match => match[1]);
}

test('bare workspace files in Chinese prose can be opened without line numbers or backticks', () => {
  assert.deepEqual(
    references(
      '**改动文件**：packages/jsoncrack-react/src/utils/colorFormat.ts 与新增 packages/jsoncrack-react/src/__tests__/colorFormat.test.ts。',
    ),
    [
      'packages/jsoncrack-react/src/utils/colorFormat.ts',
      'packages/jsoncrack-react/src/__tests__/colorFormat.test.ts',
    ],
  );
  assert.deepEqual(references('见src/navigation.ts'), ['src/navigation.ts']);
  assert.deepEqual(references('阅读：设计/说明.md'), ['设计/说明.md']);
  assert.deepEqual(references('[验收](src/ui.ts#L4-L8)'), ['src/ui.ts#L4-L8']);
  assert.deepEqual(references('`My Reports/Result One.md`'), [
    'My Reports/Result One.md',
  ]);
  assert.deepEqual(references('https://example.test/README.md'), []);
  assert.deepEqual(references('```ts\nimport "./file.ts";\n```'), []);
});

test('document links resolve from the document folder and preserve line ranges', () => {
  assert.deepEqual(documentFileTarget('docs/guide.md', './a.md'), {
    path: 'docs/a.md',
  });
  assert.deepEqual(documentFileTarget('docs\\guide.md', '../src/a.ts#L2-L8'), {
    path: 'src/a.ts',
    line: 2,
    endLine: 8,
  });
  assert.equal(documentFileTarget('docs/guide.md', '../../outside.md'), null);
});
