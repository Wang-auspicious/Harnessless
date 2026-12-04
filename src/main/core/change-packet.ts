import type {
  ChangeStage,
  ChangeTier,
  TierClassificationResult,
  TierClassificationSignals,
} from '../../shared/command-types.ts';
import {ForgeError} from '../../shared/errors.ts';

/**
 * Authoritative legal stage sequences per blast-radius tier.
 * T0 skips framing and PRD review; T1 combines framing into PRD review;
 * T2 and T3 require the complete four-stage pipeline before handoff.
 */
export const ALLOWED_STAGES_BY_TIER: Readonly<
  Record<ChangeTier, readonly ChangeStage[]>
> = {
  T0: ['intake', 'spec_frozen', 'handoff'],
  T1: ['intake', 'prd_review', 'spec_frozen', 'handoff'],
  T2: ['intake', 'framed', 'prd_review', 'spec_frozen', 'handoff'],
  T3: ['intake', 'framed', 'prd_review', 'spec_frozen', 'handoff'],
};

/**
 * Deterministically classify a new idea or brownfield change into T0..T3.
 */
export function classifyChangeTier(
  signals: TierClassificationSignals,
): TierClassificationResult {
  const reasons: string[] = [];
  const modules = Math.max(0, Math.trunc(signals.estimatedModulesTouched));

  if (signals.originMode === 'greenfield') {
    if (
      signals.isNewProductBet ||
      modules >= 4 ||
      signals.touchesSchema ||
      signals.touchesAuthOrPermissions ||
      signals.touchesBilling
    ) {
      if (signals.isNewProductBet) reasons.push('new_product_bet');
      if (modules >= 4) reasons.push(`modules_touched=${modules}`);
      if (signals.touchesSchema) reasons.push('touches_schema');
      if (signals.touchesAuthOrPermissions) reasons.push('touches_auth');
      if (signals.touchesBilling) reasons.push('touches_billing');
      return {
        tier: 'T3',
        reasons,
        allowedStages: ALLOWED_STAGES_BY_TIER.T3,
      };
    }
    reasons.push('greenfield_scoped_feature');
    return {
      tier: 'T2',
      reasons,
      allowedStages: ALLOWED_STAGES_BY_TIER.T2,
    };
  }

  if (
    signals.touchesSchema ||
    signals.touchesPublicApi ||
    signals.touchesAuthOrPermissions ||
    signals.touchesBilling ||
    modules >= 4
  ) {
    if (signals.touchesSchema) reasons.push('touches_schema');
    if (signals.touchesPublicApi) reasons.push('touches_public_api');
    if (signals.touchesAuthOrPermissions) reasons.push('touches_auth');
    if (signals.touchesBilling) reasons.push('touches_billing');
    if (modules >= 4) reasons.push(`modules_touched=${modules}`);
    return {
      tier: 'T2',
      reasons,
      allowedStages: ALLOWED_STAGES_BY_TIER.T2,
    };
  }

  if (signals.isCopyOrFlagOrLocalFix && modules <= 1) {
    reasons.push('reversible_local_fix_or_flag');
    return {
      tier: 'T0',
      reasons,
      allowedStages: ALLOWED_STAGES_BY_TIER.T0,
    };
  }

  reasons.push(`brownfield_incremental(modules=${modules})`);
  return {
    tier: 'T1',
    reasons,
    allowedStages: ALLOWED_STAGES_BY_TIER.T1,
  };
}

/**
 * Validate whether a stage transition is legal for the given tier.
 * Forward progression is strictly step-by-step; backward rewinds within
 * the tier's allowed stage list remain legal so teams can reopen work.
 */
export function canTransitionStage(
  tier: ChangeTier,
  from: ChangeStage,
  to: ChangeStage,
): boolean {
  if (from === to) {
    return false;
  }
  const sequence = ALLOWED_STAGES_BY_TIER[tier];
  const fromIdx = sequence.indexOf(from);
  const toIdx = sequence.indexOf(to);
  if (fromIdx < 0 || toIdx < 0) {
    return false;
  }
  if (toIdx < fromIdx) {
    return true;
  }
  return toIdx === fromIdx + 1;
}

/**
 * Enforce legal stage transitions at domain boundaries.
 */
export function assertLegalStageTransition(
  tier: ChangeTier,
  from: ChangeStage,
  to: ChangeStage,
): void {
  if (!canTransitionStage(tier, from, to)) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `Illegal stage transition ${from} -> ${to} for tier ${tier} (allowed: ${ALLOWED_STAGES_BY_TIER[tier].join(' -> ')})`,
      400,
    );
  }
}

/**
 * Return the next forward stage for a tier, or null if already at handoff.
 */
export function nextStageForTier(
  tier: ChangeTier,
  current: ChangeStage,
): ChangeStage | null {
  const sequence = ALLOWED_STAGES_BY_TIER[tier];
  const idx = sequence.indexOf(current);
  if (idx < 0 || idx + 1 >= sequence.length) {
    return null;
  }
  return sequence[idx + 1] ?? null;
}
