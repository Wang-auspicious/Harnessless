import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  classifyBlastRadius,
  runLayer1Grounding,
} from '../../src/main/spec-workflow/blast-radius-triage.ts';
import {evaluateTechSpikePoc} from '../../src/main/spec-workflow/poc-scorer.ts';
import {
  appendImmutableAdr,
  validateOpenSpecDocumentContent,
  writeSpecDocumentWithCas,
} from '../../src/main/spec-workflow/openspec-write-guard.ts';
import {compactAndArchiveSpecChange} from '../../src/main/spec-workflow/spec-compactor.ts';
import {buildUiMockPrototype} from '../../src/main/spec-workflow/ui-mock-prototype.ts';

test('Blast-radius triage routes T0/T1/T2/T3 accurately and Layer-1 grounding emits path:line citations', () => {
  assert.equal(
    classifyBlastRadius({
      requestText: 'Fix typo in label',
      touchedFilesEstimate: 1,
    }).tier,
    'T0',
  );
  assert.equal(
    classifyBlastRadius({
      requestText: 'Add CSV export helper',
      touchedFilesEstimate: 2,
    }).tier,
    'T1',
  );
  const t2 = classifyBlastRadius({
    requestText: 'Refactor SQLite concurrency schema and adopt new library',
    touchesInterfaceOrSchema: true,
    introducesNewDependency: true,
  });
  assert.equal(t2.tier, 'T2');
  assert.equal(t2.requiresPocScore, true);

  const t3 = classifyBlastRadius({
    requestText: 'Implement OAuth RBAC authentication and payment billing',
  });
  assert.equal(t3.tier, 'T3');
  assert.equal(t3.requiresHumanSignOff, true);

  const ws = mkdtempSync(join(tmpdir(), 'harnessless-ground-'));
  try {
    writeFileSync(
      join(ws, 'package.json'),
      JSON.stringify({scripts: {test: 'node --test'}}),
      'utf8',
    );
    const report = runLayer1Grounding(ws);
    assert.equal(report.isGitRepo, false);
    assert.ok(
      report.citations.some(c => c.citation.startsWith('package.json:')),
    );
  } finally {
    rmSync(ws, {recursive: true, force: true});
  }
});

test('Tech Spike PoC 6-dimension scorer computes recommendation and design.md table', () => {
  const adopt = evaluateTechSpikePoc({
    candidateName: 'node:sqlite',
    painPointTested: 'Single-process transactional outbox under Windows WAL',
    timeboxMinutes: 20,
    pocPassed: true,
    scores: {
      apiChoiceSurface: 5,
      typeSafety: 4,
      testability: 5,
      cyclomaticComplexity: 4,
      docQuality: 4,
      deploymentDelta: 5,
    },
    rejectedAlternatives: [
      {name: 'better-sqlite3', reason: 'Native ABI rebuild friction'},
    ],
  });
  assert.equal(adopt.recommendation, 'adopt');
  assert.equal(adopt.totalScore, 27);
  assert.ok(adopt.markdownSection.includes('better-sqlite3'));

  const reject = evaluateTechSpikePoc({
    candidateName: 'heavy-orm',
    painPointTested: 'Custom WAL locks',
    timeboxMinutes: 25,
    pocPassed: false,
    scores: {
      apiChoiceSurface: 2,
      typeSafety: 3,
      testability: 2,
      cyclomaticComplexity: 2,
      docQuality: 3,
      deploymentDelta: 2,
    },
    rejectedAlternatives: [],
  });
  assert.equal(reject.recommendation, 'reject');
});

test('OpenSpec write guard enforces 8-field frontmatter, EARS/anti-vague adjectives, CAS version conflict, and append-only ADR', () => {
  const badPrd = `---
id: demo-prd
project: Demo
description: Bad PRD
type: prd
version: 1.0.0
status: draft
depends_on:
  - proposal@1.0.0
updated_at: 2026-12-07T00:00:00Z
---

# PRD
让界面更快、更优雅。
`;
  const badRes = validateOpenSpecDocumentContent(badPrd, 'prd');
  assert.equal(badRes.ok, false);
  assert.ok(badRes.errors.some(e => e.includes('模糊形容词')));

  const goodPrd = `---
id: demo-prd
project: Demo
description: Quantified PRD
type: prd
version: 1.0.0
status: approved
depends_on:
  - proposal@1.0.0
updated_at: 2026-12-07T00:00:00Z
---

# PRD: Search

### REQ-01: Fast Search
WHEN user submits query, THE SYSTEM SHALL return results within 200ms.
- **GIVEN** an indexed catalog
- **WHEN** user searches "glass"
- **THEN** results render within 200ms
`;
  const ws = mkdtempSync(join(tmpdir(), 'harnessless-cas-'));
  try {
    const target = join(ws, 'docs', 'changes', 'chg-1', 'prd.md');
    writeSpecDocumentWithCas({
      filePath: target,
      content: goodPrd,
      expectedType: 'prd',
    });
    assert.throws(
      () =>
        writeSpecDocumentWithCas({
          filePath: target,
          content: goodPrd.replace('1.0.0', '1.1.0'),
          expectedVersion: '0.9.0',
          expectedType: 'prd',
        }),
      /CAS 版本冲突/,
    );
    const adrPath = appendImmutableAdr({
      workspacePath: ws,
      adrId: 'ADR-001',
      title: 'Use WAL mode',
      decidedBy: 'human',
      decision: 'Keep SQLite WAL',
      rationale: 'Zero external services',
    });
    assert.ok(readFileSync(adrPath, 'utf8').includes('ADR-001'));
  } finally {
    rmSync(ws, {recursive: true, force: true});
  }
});

test('Spec compactor atomically merges delta specs into canonical docs/specs, refreshes CONTEXT.md, and archives change', () => {
  const ws = mkdtempSync(join(tmpdir(), 'harnessless-compact-'));
  try {
    const capDir = join(
      ws,
      'docs',
      'changes',
      'chg-search',
      'specs',
      'search-engine',
    );
    mkdirSync(capDir, {recursive: true});
    writeFileSync(
      join(capDir, 'spec.md'),
      '# Delta: search-engine\n\n## ADDED Requirements\n\n### Requirement: Prefix Match\nThe engine SHALL match prefixes.\n',
      'utf8',
    );
    writeFileSync(
      join(ws, 'docs', 'changes', 'chg-search', 'prd.md'),
      '| REQ-01 | 栈感知检索 | WHEN queried, THE SYSTEM SHALL filter |\n',
      'utf8',
    );

    const proto = buildUiMockPrototype(ws, 'chg-search', 'forbidden_403');
    assert.ok(existsSync(join(ws, proto.prototypeRelPath)));
    assert.equal(proto.scenarios.length, 5);
    assert.ok(proto.html.includes('SET_MOCK_SCENARIO'));

    const compacted = compactAndArchiveSpecChange({
      workspacePath: ws,
      changeId: 'chg-search',
    });
    assert.deepEqual(compacted.compactedCapabilities, ['search-engine']);
    assert.ok(
      existsSync(join(ws, 'docs', 'specs', 'search-engine', 'spec.md')),
    );
    assert.ok(
      readFileSync(compacted.updatedContextPath, 'utf8').includes(
        'docs/specs/search-engine/spec.md',
      ),
    );
    assert.ok(existsSync(compacted.archivedChangePath));
    assert.equal(existsSync(join(ws, 'docs', 'changes', 'chg-search')), false);
  } finally {
    rmSync(ws, {recursive: true, force: true});
  }
});
