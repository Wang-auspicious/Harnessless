import assert from 'node:assert/strict';
import test from 'node:test';
import {
  draftDocumentWorkflow,
  checkDraftDocument,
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
  for (const path of [
    'src/main.ts',
    'docs/changes/demo/../other/prd.md',
    'docs/changes/demo/tasks/T..bad.md',
    'docs/changes/other/prd.md',
    'docs/changes/demo/evidence.md',
  ]) {
    assert.equal(draftDocumentWorkflow([draft], [...paths, path]), undefined);
  }
  assert.equal(
    draftDocumentWorkflow([{...draft, status: 'frozen'}], paths),
    undefined,
  );
  assert.ok(checkDraftDocument(paths[0]!, '# prose').length);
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
