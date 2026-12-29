import {join} from 'node:path';
import {ForgeError} from '../../shared/errors.ts';
import type {
  ChiefReviewDecision,
  RequirementSpecWorkflow as Workflow,
} from '../../shared/spec-workflow.ts';
import {sha256Canonical} from '../core/canonical-json.ts';
import {
  acceptanceReviewDigest,
  currentSpecificationApproved,
  isSpecificationFile,
  requirementDigest,
  reviewDocuments,
} from './change-package-documents.ts';
import {
  currentReviewNotes,
  matchesReviewQuote,
  pendingAnnotations,
  requiresRepositoryRead,
  reviewBotByRole,
} from './doc-review-annotations.ts';
import {runConsistencyGate} from './doc-consistency-gate.ts';
import {
  reviewNeedsDiagnosis,
  reviewHold,
  newDraftRejection,
} from './draft-document-gate.ts';
import {findingFile} from './review-scope.ts';
import {verifiedSource} from './source-review.ts';

const technical = new Set(['technical', 'boundary', 'verification', 'test']);

export function lastRepairDecision(workflow: Workflow) {
  const last = workflow.reviewRounds.at(-1);
  if (!last || last.outcome !== 'changes_requested') return;
  for (let i = workflow.reviewRounds.length - 1; i >= 0; i--) {
    const round = workflow.reviewRounds[i]!;
    if (round.requirementDigest !== last.requirementDigest) return;
    if (round.reviewStage !== last.reviewStage) continue;
    if (round.outcome === 'approved') return;
    if (round.chiefDecision?.verdict === 'repair') {
      if (
        round !== last &&
        newDraftRejection(workflow.reviewRounds) &&
        round.chiefDecision.findings.every(d =>
          workflow.critiqueFindings.some(
            f => f.id === d.id && f.status === 'resolved',
          ),
        )
      )
        return;
      return round;
    }
  }
  return;
}

export function chiefReviewRequest(workflow: Workflow) {
  const round = workflow.reviewRounds.at(-1);
  if (
    workflow.status !== 'changes_requested' ||
    workflow.freezeManifest ||
    workflow.pendingReview ||
    workflow.pendingAnnotationFreeze ||
    workflow.handedOffTaskIds.length ||
    workflow.openQuestions.some(q => q.status === 'open' && q.requiresHuman) ||
    round?.outcome !== 'changes_requested' ||
    !round.panelComplete ||
    !round.annotationMessageId ||
    !round.documentDigest ||
    !round.diagnostics ||
    round.diagnostics.repairTarget ||
    round.diagnostics.missing.length ||
    round.diagnostics.invalid.length ||
    round.diagnostics.upstream.length ||
    !round.participants.length ||
    !round.participants.every(p =>
      round.replies.some(r => r.botId === p.botId && r.status === 'completed'),
    ) ||
    (round.reviewStage !== 'spec' && round.reviewStage !== 'tasks_and_test') ||
    lastRepairDecision(workflow) ||
    ['explicit_limit', 'recovery_window'].includes(
      reviewHold(workflow) ?? '',
    ) ||
    (!reviewNeedsDiagnosis(workflow.reviewRounds) &&
      !Object.values(round.authorEdits ?? {}).some(edit => edit.count >= 2))
  )
    return;

  const prefix = 'docs/changes/' + workflow.changeId + '/';
  const inStage = (file: string) =>
    isSpecificationFile(file, prefix) === (round.reviewStage === 'spec');
  const findings = workflow.critiqueFindings.filter(
    f =>
      f.severity === 'blocking' &&
      f.status === 'open' &&
      inStage(findingFile(workflow.changeId, f)),
  );
  const pending = pendingAnnotations(
    workflow.workspacePath,
    workflow.changeId,
  ).filter(a => a.severity !== 'advisory');
  if (
    pending.some(
      item => item.severity === 'veto' || item.requiredRoles.includes('human'),
    )
  )
    return;
  const annotations = pending.filter(a => inStage(a.filePath));
  if (
    !findings.length ||
    annotations.length !== findings.length ||
    new Set(findings.map(f => f.annotationId)).size !== findings.length ||
    findings.some(f => {
      const item = annotations.find(a => a.id === f.annotationId);
      return (
        !item ||
        item.severity !== 'blocking' ||
        !f.contract ||
        !technical.has(f.contract.category) ||
        item.claim !== f.summary.trim() ||
        /\bVETO\b/i.test(item.claim) ||
        item.filePath !== findingFile(workflow.changeId, f) ||
        item.raisedById !== f.authorBotId ||
        requiresRepositoryRead(item) ||
        !item.requiredRoles.length ||
        item.requiredRoles.some(
          role => !Object.hasOwn(reviewBotByRole, role),
        ) ||
        item.votes.some(v => v.role === 'human' || v.role === 'chief')
      );
    }) ||
    requirementDigest(workflow) !== round.requirementDigest
  )
    return;

  const documents = reviewDocuments(workflow);
  const documentDigest = sha256Canonical(documents);
  const canAccept =
    documentDigest === round.documentDigest &&
    annotations.every(a =>
      currentReviewNotes(workflow, a).some(v => v.stance === 'agree'),
    ) &&
    round.acceptanceDigest ===
      (workflow.acceptancePlan === undefined
        ? undefined
        : acceptanceReviewDigest(workflow)) &&
    (!workflow.userInput || verifiedSource(round)) &&
    workflow.consistencyReport?.ok === true &&
    (round.reviewStage === 'spec' ||
      currentSpecificationApproved(workflow, documents)) &&
    runConsistencyGate(join(workflow.workspacePath, prefix)).ok;
  const reviewDigest = sha256Canonical([
    workflow.id,
    round.round,
    round.annotationMessageId,
    round.requirementDigest,
    documentDigest,
    workflow.acceptancePlan,
    annotations,
    findings,
    canAccept,
  ]);
  const dispatch = {
    tool: 'spec_workflow_run',
    action: 'adjudicate',
    workflowId: workflow.id,
    reviewDigest,
    verdicts: canAccept ? ['accept', 'repair'] : ['repair'],
    instructions:
      'Chief only. Decide now. For each listed id provide a literal single-line quote (8-240 characters) from its current file and a reason addressing the counterexample. Give duplicate objections one consistent answer. Accept only if every objection is disproved. Otherwise direct one targeted repair on this snapshot, then register and independently recheck. Do not add scope, documents or more discussion.',
    findings: findings.map(f => ({
      id: f.id,
      annotationId: f.annotationId,
      file: findingFile(workflow.changeId, f),
      counterexample: f.contract!.counterexample,
      closure: f.contract!.closure,
      votes: currentReviewNotes(
        workflow,
        annotations.find(a => a.id === f.annotationId),
      ),
    })),
  };
  return {dispatch, annotations, documents};
}

export function readChiefDecision(
  workflow: Workflow,
  args: Record<string, unknown>,
) {
  const request = chiefReviewRequest(workflow);
  const {verdict, findings} = args;
  if (
    !request ||
    args.workflowId !== workflow.id ||
    args.reviewDigest !== request.dispatch.reviewDigest ||
    (verdict !== 'accept' && verdict !== 'repair') ||
    !request.dispatch.verdicts.includes(verdict) ||
    !Array.isArray(findings) ||
    findings.length !== request.dispatch.findings.length
  )
    throw new ForgeError(
      'CONFLICT',
      'No matching current technical review decision. Read workflow status.',
      409,
    );

  const decisions = request.dispatch.findings.map(
    ({id, file, annotationId}) => {
      const entry = findings.find(f => f?.id === id);
      const annotation = request.annotations.find(a => a.id === annotationId);
      const doc = request.documents.find(d => d.file === file);
      const quote = typeof entry?.quote === 'string' ? entry.quote.trim() : '';
      const reason =
        typeof entry?.reason === 'string' ? entry.reason.trim() : '';
      if (
        !doc ||
        !annotation ||
        reason.length < 8 ||
        reason.length > 1200 ||
        /[\r\n\0]/.test(quote + reason) ||
        !matchesReviewQuote(annotation, doc.content, quote)
      )
        throw new ForgeError(
          'VALIDATION_ERROR',
          'Missing exact current quote or rationale for ' + id,
          400,
        );
      return {id, quote, reason};
    },
  );
  const decision: ChiefReviewDecision = {
    actor: 'chief-supervisor',
    verdict,
    reviewDigest: request.dispatch.reviewDigest,
    originalBlockers: workflow.reviewRounds.at(-1)!.blockingCount,
    decidedAt: new Date().toISOString(),
    findings: decisions,
  };
  return {decision, annotations: request.annotations};
}
