import {randomUUID} from 'node:crypto';
import {
  decomposeSpecToTasks,
  validateTaskGraph,
} from '../../core/task-decomposer.ts';
import {ForgeError} from '../../../shared/errors.ts';
import type {
  SpecIRContract,
  TaskDecompositionPlan,
} from '../../../shared/v4-types.ts';
import type {ForgeStore} from '../../persistence/database.ts';
import {validateBaseline} from './baseline.ts';
import {revisionHash, type DesignRevision} from './reviews.ts';
import type {DesignService} from './service.ts';

export interface DesignHandoffReceipt {
  readonly designId: string;
  readonly revision: number;
  readonly contentSha256: string;
  readonly baselineId: string;
  readonly sourceCommit: string;
  readonly sessionId: string;
  readonly specIR: SpecIRContract;
  readonly plan: TaskDecompositionPlan;
}

export function projectConfirmedDesign(
  snapshot: DesignRevision,
  expectedHash: string,
): SpecIRContract {
  if (
    snapshot.state !== 'confirmed' ||
    snapshot.contentSha256 !== expectedHash
  ) {
    throw new ForgeError('CONFLICT', '请选择摘要一致的已确认设计修订', 409);
  }
  const {body, input} = snapshot;
  validateBaseline(input.baseline, input.baselineRef.id);
  if (
    input.baseline.mode !== 'live' ||
    !input.workspace.sourceCommit ||
    revisionHash(input, body) !== expectedHash
  ) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      '交接需要正式需求基线和完整的确认快照',
      422,
    );
  }
  const {prd} = input.baseline;
  return {
    specId: snapshot.designId,
    term: 1,
    revision: snapshot.revision,
    status: 'committed',
    goals: [body.goal],
    nonGoals: prd.outOfScope,
    ubiquitousTerms: body.modules.map(m => m.name),
    kanoSummary: [],
    settledDecisions: [],
    openPins: [],
    boundaryErrorMatrix: body.interfaces.map(c => ({
      id: c.id,
      trigger: c.input,
      expectedStatusOrError: c.failure,
      invariant: c.sideEffects,
    })),
    nonFunctionalBudget: {
      notes: [
        ...body.constraints,
        ...body.dataRules,
        ...body.quality.map(q => q.requirementId + ': ' + q.passCondition),
      ],
    },
    modules: body.modules.map(module => {
      const interfaces = body.interfaces.filter(
        c => c.provider === module.id || c.consumers.includes(module.id),
      );
      const verificationChecks = prd.requirements
        .filter(r => module.requirementIds.includes(r.id))
        .flatMap(r => {
          const design = body.trace.find(t => t.requirementId === r.id);
          return r.acceptance.map(ac => {
            const check = design?.acceptance.find(
              a => a.acceptanceId === ac.id,
            );
            return (
              '[' +
              r.id +
              ' / ' +
              ac.id +
              '] Given ' +
              ac.given +
              ' When ' +
              ac.when +
              ' Then ' +
              ac.then +
              (check
                ? ' | ' + check.method + ' | ' + check.expectedEvidence
                : '')
            );
          });
        });
      verificationChecks.push(
        ...(body.designChecks ?? [])
          .filter(c => c.moduleIds.includes(module.id))
          .map(c => '[' + c.id + '] ' + c.method + ' | ' + c.expectedEvidence),
      );
      return {
        moduleId: module.id,
        boardNodeId: module.id,
        title: module.name,
        ownerPrincipalIds: ['owner-local'],
        allowedPaths: module.files
          .filter(f => f.action !== 'reuse')
          .map(f => f.path),
        boundaryPseudocode: JSON.stringify(
          {
            responsibility: module.responsibility,
            inputs: module.inputs,
            outputs: module.outputs,
            requirementIds: module.requirementIds,
            dependsOn: module.dependsOn,
            files: module.files,
            interfaces,
            dataRules: body.dataRules,
            constraints: body.constraints,
          },
          null,
          2,
        ),
        verificationChecks,
      };
    }),
  };
}

export class DesignHandoffService {
  private readonly store: ForgeStore;
  private readonly designs: DesignService;

  constructor(store: ForgeStore, designs: DesignService) {
    this.store = store;
    this.designs = designs;
  }

  handoff(snapshot: DesignRevision, expectedHash: string) {
    const spec = projectConfirmedDesign(snapshot, expectedHash);
    const {designId, revision, contentSha256, input} = snapshot;
    const {workspaceId, sourceCommit} = input.workspace;
    return this.store.atomic(() => {
      const previous = this.store.db
        .prepare(
          'SELECT receipt_json FROM design_handoffs WHERE design_id=? AND revision=? AND workspace_id=?',
        )
        .get(designId, revision, workspaceId);
      if (previous)
        return {
          created: false,
          receipt: JSON.parse(
            String(previous['receipt_json']),
          ) as DesignHandoffReceipt,
        };
      const repo = this.store.getRepository(workspaceId);
      if (!repo) throw new ForgeError('NOT_FOUND', '目标仓库不存在', 404);
      this.designs.inspectWorkspace(repo.id, sourceCommit);
      const session = this.store.v4.createSession({
        title: snapshot.body.title,
        mode: 'team',
        executionMode: 'auto',
        hubId: repo.hubId,
        repoId: repo.id,
        workspacePath: repo.localPath,
        stage: 'spec',
      });
      const specIR = this.store.v4.saveWorkspaceDoc(
        session.id,
        'spec_ir',
        spec,
      ).data;
      const planId = 'v4plan-' + randomUUID();
      const tasks = decomposeSpecToTasks({
        planId,
        specIR,
        confirmedDesign: {
          moduleDependencies: new Map(
            snapshot.body.modules.map(m => [m.id, m.dependsOn]),
          ),
          reservedPaths: snapshot.body.modules.flatMap(m =>
            m.files.map(f => f.path),
          ),
        },
      });
      const validation = validateTaskGraph(tasks);
      if (!validation.valid)
        throw new ForgeError('VALIDATION_ERROR', 'PM 任务拆分校验失败', 422, {
          errors: validation.errors,
        });
      const plan = this.store.v4.saveTaskPlan({
        id: planId,
        sessionId: session.id,
        specRevision: specIR.revision,
        status: 'approved',
        tasks,
      });
      this.store.v4.updateSession(session.id, {
        stage: 'tasks',
        activePlanId: plan.id,
      });
      this.designs.inspectWorkspace(repo.id, sourceCommit);
      const receipt: DesignHandoffReceipt = {
        designId,
        revision,
        contentSha256,
        baselineId: input.baselineRef.id,
        sourceCommit: sourceCommit!,
        sessionId: session.id,
        specIR,
        plan,
      };
      this.store.db
        .prepare('INSERT INTO design_handoffs VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(
          designId,
          revision,
          workspaceId,
          session.id,
          plan.id,
          JSON.stringify(receipt),
          new Date().toISOString(),
        );
      return {created: true, receipt};
    });
  }
}
