import {ForgeError} from '../../shared/errors.ts';

/**
 * Tool-layer write isolation guard:
 * coding workers have strictly read-only access to test.md, verify/, and .blind-cases/.
 */
export function isProtectedVerificationPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  if (/(?:^|\/)docs\/changes\/[^/]+\/test\.md$/.test(norm)) return true;
  if (
    norm === 'verify' ||
    norm.startsWith('verify/') ||
    norm.includes('/verify/')
  ) {
    return true;
  }
  if (norm.includes('.blind-cases/')) return true;
  return false;
}

export function assertBuilderWriteAllowed(
  actorRole: 'builder' | 'qa' | 'human',
  relPath: string,
): void {
  if (actorRole === 'builder' && isProtectedVerificationPath(relPath)) {
    throw new ForgeError(
      'POLICY_DENIED',
      `POLICY_DENIED: 编码 Worker 对验收契约路径 "${relPath}" 物理只读，禁止修改 test.md / verify/ / .blind-cases/。`,
      403,
    );
  }
}

export type ObjectiveRiskGrade = 'Low' | 'Medium' | 'High';

export interface RiskGradingInput {
  readonly touchedFiles: readonly string[];
  readonly hasSchemaOrMigration: boolean;
  readonly hasNewExternalDependency: boolean;
  readonly liveProbeCoverageRatio: number;
  readonly allProbesPassed: boolean;
}

export interface RiskGradingReport {
  readonly grade: ObjectiveRiskGrade;
  readonly score: number;
  readonly highSensitivityTriggers: readonly string[];
  readonly requiresTargetedP0P1Audit: boolean;
  readonly releaseRoute:
    'auto_merge_eligible' | 'human_30s_confirm' | 'mandatory_p0_p1_audit';
}

const HIGH_SENSITIVITY_PATTERNS: readonly {
  readonly label: string;
  readonly pattern: RegExp;
}[] = [
  {
    label: '鉴权与权限边界',
    pattern: /(?:auth|oauth|rbac|permission|token|session|security)/i,
  },
  {
    label: '资金与 Token 成本',
    pattern: /(?:billing|payment|invoice|pricing|budget|cost)/i,
  },
  {
    label: '数据迁移与删除',
    pattern: /(?:migration|schema|drop|delete|truncate|sqlite)/i,
  },
  {
    label: '并发锁与安全沙箱',
    pattern: /(?:lock|mutex|sandbox|policy|worktree-lock|fencing)/i,
  },
];

export function gradeObjectiveChangeRisk(
  input: RiskGradingInput,
): RiskGradingReport {
  const triggers = new Set<string>();
  for (const file of input.touchedFiles) {
    for (const rule of HIGH_SENSITIVITY_PATTERNS) {
      if (rule.pattern.test(file)) triggers.add(rule.label);
    }
  }
  if (input.hasSchemaOrMigration) triggers.add('数据迁移与删除');

  let score = 0;
  score += Math.min(30, input.touchedFiles.length * 3);
  if (input.hasSchemaOrMigration) score += 25;
  if (input.hasNewExternalDependency) score += 15;
  if (!input.allProbesPassed) score += 40;
  if (input.liveProbeCoverageRatio < 0.8) score += 20;
  score += triggers.size * 18;

  const highSensitivityTriggers = [...triggers];
  const requiresTargetedP0P1Audit = highSensitivityTriggers.length > 0;

  const grade: ObjectiveRiskGrade =
    !input.allProbesPassed || score >= 55 || highSensitivityTriggers.length >= 2
      ? 'High'
      : score >= 25 || requiresTargetedP0P1Audit
        ? 'Medium'
        : 'Low';

  const releaseRoute: RiskGradingReport['releaseRoute'] =
    requiresTargetedP0P1Audit || grade === 'High'
      ? 'mandatory_p0_p1_audit'
      : grade === 'Medium'
        ? 'human_30s_confirm'
        : 'auto_merge_eligible';

  return {
    grade,
    score: Math.min(100, score),
    highSensitivityTriggers,
    requiresTargetedP0P1Audit,
    releaseRoute,
  };
}
