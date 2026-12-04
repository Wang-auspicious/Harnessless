import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempDisposableSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {sha256Canonical} from '../../src/main/core/canonical-json.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {
  ApprovedRequirementsBaseline,
  MissionDecisionRecord,
  PrdDocument,
} from '../../src/shared/v3-types.ts';
import type {DesignBody} from '../../src/main/spec-workflow/software-design/design-schema.ts';
import type {DesignInputDraft} from '../../src/main/spec-workflow/software-design/contracts.ts';
import type {DesignGeneration} from '../../src/main/spec-workflow/software-design/generator.ts';
import type {DesignHandoffReceipt} from '../../src/main/spec-workflow/software-design/handoff.ts';
import type {DesignRevision} from '../../src/main/spec-workflow/software-design/reviews.ts';

test('published HAMA PRD reaches the native Harnessless PM plan through software design', async () => {
  using temporary = mkdtempDisposableSync(
    join(tmpdir(), 'harnessless-design-'),
  );
  const root = join(temporary.path, 'counter');
  mkdirSync(root);
  writeFileSync(join(root, 'README.md'), 'Line counter\n');
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      env: {...process.env, GIT_CONFIG_COUNT: '0'},
    }).trim();
  git('init', '-b', 'main');
  git('add', 'README.md');
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    'Initial repository',
  );

  const runtime = new ForgeRuntime({
    dataDir: join(temporary.path, 'runtime'),
    seedDemoOnEmpty: false,
  });
  try {
    const {store} = runtime;
    const hub = store.createHub({
      name: 'Software design test',
      rootPath: root,
      description: '',
      permissionTier: 'strict',
    });
    const repository = store.registerRepository({
      hubId: hub.id,
      name: 'Line counter',
      localPath: root,
      tier: 'service',
      verifyCommand: 'node --test',
      contractSummary: '',
      boundedContext: '',
    });
    const mission = store.missions.createMission({
      hubId: hub.id,
      projectId: 'counter',
      title: 'Line counter',
      rawIntent: 'Count nonblank lines in a UTF-8 file',
      status: 'baseline_frozen',
      stage: 'converge_spec',
      triageTrack: 'full_hama',
      triageRationale: '',
      preset: 'guided',
      executionMode: 'live',
      budgetUsdLimit: 1,
      maxOvernightHours: 1,
      configOverrides: {targetRepoIds: [repository.id]},
    });
    store.hama.initRun({
      missionId: mission.id,
      projectId: mission.projectId,
      mode: 'live',
      inputPayload: {},
      stage: 'baselined',
    });
    const at = new Date().toISOString();
    const proposal = {
      id: 'proposal-counter',
      kind: 'proposal' as const,
      revision: 1,
      hash: sha256Canonical('scope'),
    };
    const decision = (
      id: string,
      action: MissionDecisionRecord['action'],
      targetId: string,
      targetHash: string,
    ): MissionDecisionRecord => ({
      id,
      gateId: id,
      missionId: mission.id,
      idempotencyKey: id,
      payloadSha256: sha256Canonical(id),
      targetId,
      targetHash,
      action,
      actor: 'Test reviewer',
      feedback: '',
      scope: 'local',
      issueIds: [],
      decidedAt: at,
    });
    const approval = decision(
      'approval-counter',
      'approve',
      proposal.id,
      proposal.hash,
    );
    const prd: PrdDocument = {
      title: 'Line counter',
      revision: 1,
      proposal,
      approvalId: approval.id,
      background: 'Text processing',
      scenarios: ['Run a CLI with a text file'],
      goals: ['Print the number of nonblank lines'],
      summary: 'One CLI command',
      approach: [],
      outOfScope: ['Remote files'],
      constraints: ['Use UTF-8'],
      businessRules: ['Whitespace-only lines are ignored'],
      externalDependencies: [],
      tradeoffs: [],
      risks: [],
      unresolved: [],
      changes: [],
      requirements: [
        {
          id: 'FR-counter',
          scopeKey: 'count',
          kind: 'functional',
          title: 'Count lines',
          description: 'Count nonblank lines',
          value: 'Fast counting',
          priority: 'must',
          dependencies: [],
          constraints: [],
          state: 'baselined',
          acceptance: [
            {
              id: 'AC-count',
              key: 'lines',
              given: 'Two text lines and one blank line',
              when: 'Run the CLI',
              then: 'Print 2',
            },
          ],
        },
      ],
      trace: [
        {
          ideaAndDocumentIds: ['idea-counter'],
          issueIds: ['issue-counter'],
          proposal,
          scopeKey: 'count',
          approvalId: approval.id,
          requirementId: 'FR-counter',
          acceptanceIds: ['AC-count'],
        },
      ],
    };
    const approvedPrd = {
      id: 'prd-sealed',
      kind: 'prd' as const,
      revision: 2,
      hash: sha256Canonical(prd),
    };
    const confirmation = decision(
      'confirm-counter',
      'confirm',
      'prd-review',
      sha256Canonical({
        ...prd,
        requirements: prd.requirements.map(r => ({
          ...r,
          state: 'under_review',
        })),
      }),
    );
    const unsigned = {
      id: 'baseline-counter',
      schemaVersion: 1 as const,
      projectId: mission.projectId,
      missionId: mission.id,
      mode: 'live' as const,
      revision: 1,
      parentId: null,
      approvedPrd,
      approval,
      confirmation,
      prd,
      createdAt: at,
    };
    const baseline: ApprovedRequirementsBaseline = {
      ...unsigned,
      sha256: sha256Canonical(unsigned),
    };
    store.hama.publishBaselineAtomic(baseline);

    const body: DesignBody = {
      schemaVersion: 1,
      title: 'Line counter',
      goal: 'Print the number of nonblank lines',
      inputs: ['A UTF-8 file'],
      outputs: ['The count'],
      dataRules: [],
      constraints: [],
      quality: [],
      assumptions: [],
      unresolved: [],
      modules: [
        {
          id: 'counter',
          name: 'Counter',
          layer: 'backend',
          responsibility: 'Count nonblank lines',
          inputs: ['Path'],
          outputs: ['Count'],
          requirementIds: ['FR-counter'],
          dependsOn: [],
          files: [
            {path: 'src/count.ts', action: 'create'},
            {path: 'README.md', action: 'reuse'},
          ],
        },
        {
          id: 'cli',
          name: 'CLI',
          layer: 'integration',
          responsibility: 'Print count or report failure',
          inputs: ['File path'],
          outputs: ['Stdout'],
          requirementIds: ['FR-counter'],
          dependsOn: ['counter'],
          files: [
            {path: 'src/cli.ts', action: 'create'},
            {path: 'README.md', action: 'reuse'},
          ],
        },
      ],
      interfaces: [
        {
          id: 'count',
          provider: 'counter',
          consumers: ['cli'],
          kind: 'function',
          input: 'A file path',
          result: 'Integer',
          failure: 'A read error',
          sideEffects: 'Reads the supplied file',
        },
      ],
      decisions: [
        {
          id: 'stream',
          decision: 'Read one line at a time',
          rationale: 'Bound memory',
          alternatives: [],
          requirementIds: ['FR-counter'],
          evidence: ['FR-counter'],
        },
      ],
      trace: [
        {
          requirementId: 'FR-counter',
          moduleIds: ['counter', 'cli'],
          acceptance: [
            {
              acceptanceId: 'AC-count',
              method: 'Run with a three-line file',
              expectedEvidence: 'Stdout is 2',
            },
          ],
        },
      ],
    };
    runtime.vault.setApiKey('openai', 'local-software-design-test');
    runtime.adapters.invoke = async request => {
      assert.equal(request.textOnly, true);
      assert.equal(
        JSON.parse(request.userPrompt).baseline.sha256,
        baseline.sha256,
      );
      return {
        outcome: 'completed',
        finalText: JSON.stringify(body),
        mcpSubmission: null,
        inputTokens: 0,
        cachedTokens: 0,
        firstTurnCachedTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        durationSec: 0,
        diagnostic: '',
      };
    };
    await runtime.httpServer.start();
    const api = async <T>(
      path: string,
      expectedStatus: number,
      payload?: object,
    ): Promise<T> => {
      const res = await fetch(runtime.httpServer.apiBaseUrl + path, {
        method: payload ? 'POST' : 'GET',
        headers: {
          Authorization: 'Bearer ' + runtime.httpServer.sessionToken,
          'Content-Type': 'application/json',
        },
        body: payload ? JSON.stringify(payload) : undefined,
      });
      const data = await res.json();
      assert.equal(res.status, expectedStatus, JSON.stringify(data));
      return data as T;
    };

    const draft = await api<DesignInputDraft>('/api/designs', 201, {
      baselineId: baseline.id,
      workspaceId: repository.id,
      sourceCommit: git('rev-parse', 'HEAD'),
    });
    const path = '/api/designs/' + draft.designId;
    const generation = await api<DesignGeneration>(path + '/generate', 201, {
      expectedHash: draft.contentSha256,
      providerId: 'openai',
      model: 'gpt-4o',
      feedback: '',
    });
    const revision = await api<DesignRevision>(path + '/revisions', 201, {
      generationId: generation.generationId,
      actor: 'Test',
      reason: 'Verify migration',
    });
    const revisionPath = path + '/revisions/' + revision.revision;
    const action = {
      expectedHash: revision.contentSha256,
      actor: 'Test',
      findings: [],
      scope: 'technical',
    };
    await api(revisionPath + '/handoff', 409, action);
    await api(revisionPath + '/review', 200, {...action, action: 'submit'});
    await api(revisionPath + '/review', 200, {...action, action: 'confirm'});
    const preview = await api<DesignHandoffReceipt['specIR']>(
      revisionPath + '/pm-input?expectedHash=' + revision.contentSha256,
      200,
    );
    assert.deepEqual(
      preview.modules.map(module => module.allowedPaths),
      [['src/count.ts'], ['src/cli.ts']],
    );
    const receipt = await api<DesignHandoffReceipt>(
      revisionPath + '/handoff',
      201,
      action,
    );
    assert.deepEqual(
      await api(revisionPath + '/handoff', 200, action),
      receipt,
    );
    assert.equal(receipt.baselineId, baseline.id);
    assert.equal(receipt.sourceCommit, git('rev-parse', 'HEAD'));
    assert.equal(
      store.v4.getSessionOrThrow(receipt.sessionId).activePlanId,
      receipt.plan.id,
    );
    const coders = receipt.plan.tasks.filter(task => task.role === 'coder');
    assert.deepEqual(
      coders.map(task => task.fileScope),
      [['src/count.ts'], ['src/cli.ts']],
    );
    assert.ok(coders[1]?.dependsOn.includes(coders[0]!.id));
    assert.ok(
      coders.every(task =>
        task.acceptanceChecks.some(check => check.includes('AC-count')),
      ),
    );
    assert.ok(
      receipt.specIR.modules.every(module =>
        module.boundaryPseudocode.includes('README.md'),
      ),
    );
  } finally {
    await runtime.httpServer.stop();
    await runtime.stop();
  }
});
