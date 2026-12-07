export type PrTriageRoute =
  | 'close_out_of_scope'
  | 'A_direct_merge'
  | 'B_merge_plus_followup'
  | 'C_reimplement_with_coauthor';

export interface ExternalPrTriageInput {
  readonly prNumber: number;
  readonly title: string;
  readonly authorName: string;
  readonly authorEmail?: string;
  readonly problemSummary: string;
  readonly fitsProjectConstraints: boolean;
  readonly hasReproducibleValue: boolean;
  readonly independentDerivationSummary: string;
  readonly designAlignedWithDerivation: boolean;
  readonly hasMinorEdgeOrTestGaps: boolean;
  readonly introducesExcessiveCouplingOrScope: boolean;
}

export interface ExternalPrTriageDecision {
  readonly prNumber: number;
  readonly route: PrTriageRoute;
  readonly rationale: string;
  readonly executionChecklist: readonly string[];
  readonly coAuthorTrailer: string | null;
  readonly requiresBeforeAfterProof: boolean;
}

export function evaluateExternalPrTriage(
  input: ExternalPrTriageInput,
): ExternalPrTriageDecision {
  const email =
    input.authorEmail?.trim() ||
    `${input.authorName.replace(/\s+/g, '')}@users.noreply.github.com`;
  const coAuthorTrailer = `Co-authored-by: ${input.authorName.trim()} <${email}>`;

  if (!input.fitsProjectConstraints || !input.hasReproducibleValue) {
    return {
      prNumber: input.prNumber,
      route: 'close_out_of_scope',
      rationale:
        '问题偏离项目 CONSTRAINTS 边界或缺乏可复现价值，不引入额外维护债。',
      executionChecklist: [
        '起草清晰礼貌的关闭说明，指出约束冲突或边界原因',
        '经人类负责人确认后关闭原 PR / Issue',
      ],
      coAuthorTrailer: null,
      requiresBeforeAfterProof: false,
    };
  }

  if (
    !input.designAlignedWithDerivation ||
    input.introducesExcessiveCouplingOrScope
  ) {
    return {
      prNumber: input.prNumber,
      route: 'C_reimplement_with_coauthor',
      rationale:
        '问题真实有效，但原 PR 设计方向与第一性原理独立推演分叉较大或引入过度耦合，采用路线 C 重新实现并保留原作者署名。',
      executionChecklist: [
        '关闭原 PR 并附清晰技术取舍说明',
        `在隔离 worktree 按独立推演方案实现：${input.independentDerivationSummary}`,
        '生成合并前 vs 合并后实机对比证据包',
        `提交记录附带 ${coAuthorTrailer}`,
      ],
      coAuthorTrailer,
      requiresBeforeAfterProof: true,
    };
  }

  if (input.hasMinorEdgeOrTestGaps) {
    return {
      prNumber: input.prNumber,
      route: 'B_merge_plus_followup',
      rationale:
        'PR 设计方向与独立推演一致，仅局部边界或测试覆盖有小瑕疵，采用路线 B 先合入再补 1 个干净 Followup Commit。',
      executionChecklist: [
        '在隔离 worktree 拉取并合入原 PR 分支',
        '追加 1 个最小 Followup Commit 补齐边界与回归单测',
        '运行确定性内环并产出 Before/After 实机对比证据',
        '全绿后合入 main',
      ],
      coAuthorTrailer: null,
      requiresBeforeAfterProof: true,
    };
  }

  return {
    prNumber: input.prNumber,
    route: 'A_direct_merge',
    rationale:
      'PR 思路清晰且质量不逊于独立推演方案，无架构硬伤，走路线 A 直接验证合入。',
    executionChecklist: [
      '在隔离 worktree 跑通 0-token 内环与实机验证',
      '产出合并前 vs 合并后实机对比证据',
      '合入 main',
    ],
    coAuthorTrailer: null,
    requiresBeforeAfterProof: true,
  };
}
