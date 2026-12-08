import assert from 'node:assert/strict';
import test from 'node:test';
import {
  draftDocumentWorkflow,
  checkDraftDocument,
  normalizeDraftHeader,
} from '../../src/main/spec-workflow/draft-document-gate.ts';
test('only exact documents of the mutable change can use the Phase 1 gate', () => {
  const draft = {
    id: 'one',
    changeId: 'demo',
    status: 'drafting',
    freezeManifest: null,
  } as const;
  const paths = [
    'prd.md',
    'design.md',
    'test.md',
    'specs/core/spec.md',
    'tasks/Task-1.1.1.md',
  ].map(file => 'docs/changes/demo/' + file);
  assert.equal(draftDocumentWorkflow([draft], paths)?.id, 'one');
  assert.equal(
    draftDocumentWorkflow([draft], ['docs/changes/demo/tasks/T-api.2.md'])?.id,
    'one',
  );
  for (const path of [
    'src/main.ts',
    'docs/changes/demo/../other/prd.md',
    'docs/changes/demo/tasks/T..bad.md',
    'docs/changes/other/prd.md',
    'docs/changes/demo/evidence.md',
    'docs/changes/demo/tasks/Task-1..2.md',
  ]) {
    assert.equal(draftDocumentWorkflow([draft], [...paths, path]), undefined);
  }
  assert.equal(
    draftDocumentWorkflow([{...draft, status: 'frozen'}], paths),
    undefined,
  );
  assert.ok(checkDraftDocument(paths[0]!, '# prose').length);
  const frozenHeader =
    '---\nid: one\nproject: demo\ndescription: Sum\ntype: design\nversion: 1.0.0\nstatus: frozen\ndepends_on: []\nupdated_at: 2026-12-08\n---\n# Sum\n';
  assert.ok(
    checkDraftDocument(paths[1]!, frozenHeader).some(e =>
      e.includes('status: draft'),
    ),
  );
});

test('draft transport normalizes only flat header keys and preserves dependency items and Markdown bytes', () => {
  const doc =
    '---\r\nid: one\r\n type: spec\r\ndepends_on:\r\n  - prd@1.0.0\r\n---\r\n  type: literal example\r\n';
  assert.equal(
    normalizeDraftHeader(doc),
    doc.replace(' type: spec', 'type: spec'),
  );
  const nested = doc.replace('id: one', 'description: |');
  assert.equal(normalizeDraftHeader(nested), nested);
});

import {
  plannedInitialTest,
  initialPackageMatches,
} from '../../src/main/spec-workflow/initial-verification.ts';
import {isConfiguredVerifyCommand} from '../../src/shared/repository-verification.ts';
test('initial verification is restricted to the exact frozen scaffold scope and its concrete Node test', () => {
  const scope = ['package.json', 'smoke.test.mjs'];
  const command = 'node --test smoke.test.mjs';
  const markdown =
    '- [ ] **T1** Scaffold <!-- id:T1 deps:- scope:package.json,smoke.test.mjs req:REQ-01 verify:node --test smoke.test.mjs -->';
  assert.equal(plannedInitialTest(markdown, scope), command);
  assert.equal(
    plannedInitialTest(markdown, [...scope, 'src/app.ts']),
    undefined,
  );
  assert.equal(
    plannedInitialTest(markdown.replace(command, 'echo OK'), scope),
    undefined,
  );
  assert.ok(
    initialPackageMatches(JSON.stringify({scripts: {test: command}}), command),
  );
  assert.equal(
    initialPackageMatches(
      JSON.stringify({scripts: {test: command, pretest: 'echo hi'}}),
      command,
    ),
    false,
  );
  for (const noop of [
    'git status',
    'git status --short',
    'echo OK',
    'exit 0',
    'node x && git status',
  ])
    assert.equal(isConfiguredVerifyCommand(noop), false);
});
