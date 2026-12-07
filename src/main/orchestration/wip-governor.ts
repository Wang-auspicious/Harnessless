/**
 * Anti-Software-Factory-Trap Governor:
 * Prevents WIP pileups, cold context-less A/B interruptions, and
 * "Built but held / Pushed but not verified" ticket graveyards.
 */

import type {DecisionPacketRecord} from './types.ts';

export const DEFAULT_MAX_ACTIVE_WIP_PER_PROJECT = 3;
export const DEFAULT_QUESTION_STALE_MS = 24 * 60 * 60 * 1000;

export interface ActiveWipItem {
  readonly id: string;
  readonly projectKey: string;
  readonly title: string;
  readonly status: string;
  readonly updatedAt: string;
}

export interface WipEvaluationReport {
  readonly projectKey: string;
  readonly canAdmit: boolean;
  readonly activeCount: number;
  readonly maxActiveWip: number;
  readonly staleDecisionCount: number;
  readonly pressure: 'healthy' | 'at_cap' | 'congested';
  readonly blockedReasons: readonly string[];
  readonly recommendedActions: readonly string[];
}

export interface VerificationEvidenceCheckInput {
  readonly ok: boolean;
  readonly probeCount: number;
  readonly allProbesExitedZero: boolean;
  readonly writeIsolationPassed: boolean;
  readonly evidencePath?: string | null;
}

export interface VerificationGateDecision {
  readonly allowed: boolean;
  readonly reasons: readonly string[];
}

const ACTIVE_WIP_STATUSES = new Set([
  'drafting',
  'awaiting_human',
  'reviewing',
  'frozen',
  'running',
  'starting',
  'dispatched',
  'in_progress',
  'blocked',
]);

export function evaluateProjectWip(input: {
  readonly projectKey: string;
  readonly items: readonly ActiveWipItem[];
  readonly pendingDecisions?: readonly Pick<DecisionPacketRecord, 'stale'>[];
  readonly maxActiveWip?: number;
}): WipEvaluationReport {
  const maxActiveWip = Math.max(
    1,
    input.maxActiveWip ?? DEFAULT_MAX_ACTIVE_WIP_PER_PROJECT,
  );
  const active = input.items.filter(
    item =>
      item.projectKey === input.projectKey &&
      ACTIVE_WIP_STATUSES.has(item.status),
  );
  const staleDecisions = (input.pendingDecisions ?? []).filter(d => d.stale);
  const blockedReasons: string[] = [];
  const recommendedActions: string[] = [];

  if (active.length >= maxActiveWip) {
    blockedReasons.push(
      `Project WIP cap reached (${active.length}/${maxActiveWip} active items).`,
    );
    recommendedActions.push(
      'Finish, verify, or archive an active item before admitting a new change.',
    );
  }
  if (staleDecisions.length > 0) {
    blockedReasons.push(
      `${staleDecisions.length} pending human decision packet(s) exceeded SLA.`,
    );
    recommendedActions.push(
      'Resolve stale decision packets (or apply their recommended default) before starting new work.',
    );
  }

  const canAdmit = active.length < maxActiveWip && staleDecisions.length === 0;
  const pressure: WipEvaluationReport['pressure'] =
    staleDecisions.length > 0 || active.length > maxActiveWip
      ? 'congested'
      : active.length === maxActiveWip
        ? 'at_cap'
        : 'healthy';

  return {
    projectKey: input.projectKey,
    canAdmit,
    activeCount: active.length,
    maxActiveWip,
    staleDecisionCount: staleDecisions.length,
    pressure,
    blockedReasons,
    recommendedActions,
  };
}

/**
 * Enforces Zero "Built-but-Held / Pushed-but-Not-Verified" policy:
 * no task or change can be marked verified/ready_to_merge without executable proof.
 */
export function evaluateVerificationEvidenceForCompletion(
  evidence: VerificationEvidenceCheckInput | null | undefined,
): VerificationGateDecision {
  if (!evidence) {
    return {
      allowed: false,
      reasons: ['Missing executable verification evidence bundle.'],
    };
  }
  const reasons: string[] = [];
  if (!evidence.ok) {
    reasons.push('Verification report ok=false.');
  }
  if (evidence.probeCount < 1) {
    reasons.push(
      'At least one real runtime/black-box verification probe is required.',
    );
  }
  if (!evidence.allProbesExitedZero) {
    reasons.push('Not all runtime verification probes exited with code 0.');
  }
  if (!evidence.writeIsolationPassed) {
    reasons.push(
      'Write-isolation check failed (builder modified frozen verification files).',
    );
  }
  return {
    allowed: reasons.length === 0,
    reasons,
  };
}
