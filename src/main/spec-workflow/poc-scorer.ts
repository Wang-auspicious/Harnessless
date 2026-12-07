import {ForgeError} from '../../shared/errors.ts';

export interface PocScoreDimensions {
  readonly apiChoiceSurface: number;
  readonly typeSafety: number;
  readonly testability: number;
  readonly cyclomaticComplexity: number;
  readonly docQuality: number;
  readonly deploymentDelta: number;
}

export interface PocEvaluationInput {
  readonly candidateName: string;
  readonly painPointTested: string;
  readonly timeboxMinutes: number;
  readonly pocPassed: boolean;
  readonly scores: PocScoreDimensions;
  readonly rejectedAlternatives: readonly {
    readonly name: string;
    readonly reason: string;
  }[];
  readonly notes?: string;
}

export interface PocEvaluationResult {
  readonly candidateName: string;
  readonly totalScore: number;
  readonly maxScore: 30;
  readonly averageScore: number;
  readonly recommendation: 'adopt' | 'conditional' | 'reject';
  readonly weakDimensions: readonly string[];
  readonly markdownSection: string;
}

const DIMENSIONS: readonly {
  readonly key: keyof PocScoreDimensions;
  readonly label: string;
}[] = [
  {key: 'apiChoiceSurface', label: 'API choice surface（接口收敛度）'},
  {key: 'typeSafety', label: 'Type safety（编译期类型兜底）'},
  {key: 'testability', label: 'Testability（无外部依赖黑盒可测性）'},
  {
    key: 'cyclomaticComplexity',
    label: 'Cyclomatic complexity（复杂度增量可控）',
  },
  {key: 'docQuality', label: 'Doc quality（文档清晰度与无过时陷阱）'},
  {key: 'deploymentDelta', label: 'Deployment delta（构建与运维负担增量）'},
];

export function evaluateTechSpikePoc(
  input: PocEvaluationInput,
): PocEvaluationResult {
  if (!input.candidateName.trim() || !input.painPointTested.trim()) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'PoC evaluation requires candidateName and painPointTested.',
    );
  }
  const weakDimensions: string[] = [];
  let totalScore = 0;
  for (const dim of DIMENSIONS) {
    const val = input.scores[dim.key];
    if (!Number.isFinite(val) || val < 1 || val > 5) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `PoC dimension ${dim.key} must be between 1 and 5.`,
      );
    }
    totalScore += val;
    if (val <= 2) weakDimensions.push(dim.label);
  }

  const averageScore = Number((totalScore / 6).toFixed(2));
  const recommendation: PocEvaluationResult['recommendation'] =
    !input.pocPassed || totalScore < 18 || weakDimensions.length >= 2
      ? 'reject'
      : totalScore >= 24 && weakDimensions.length === 0
        ? 'adopt'
        : 'conditional';

  const rows = DIMENSIONS.map(
    dim => `| ${dim.label} | ${input.scores[dim.key]} / 5 |`,
  );
  const altRows =
    input.rejectedAlternatives.length > 0
      ? input.rejectedAlternatives.map(a => `- **否决 ${a.name}**：${a.reason}`)
      : ['- （无备选记录）'];

  const markdownSection = [
    `## Tech Spike PoC 6 维评分：${input.candidateName}`,
    '',
    `- **实测痛点**：${input.painPointTested}`,
    `- **限时实验**：${input.timeboxMinutes} 分钟 · **PoC 结果**：\`${input.pocPassed ? 'PASS' : 'FAIL'}\``,
    `- **总分**：\`${totalScore} / 30\`（均分 \`${averageScore}\`）· **结论**：\`${recommendation.toUpperCase()}\``,
    '',
    '| 评估维度 | 得分 |',
    '| --- | --- |',
    ...rows,
    '',
    '### 被否决备选方案',
    ...altRows,
    input.notes?.trim() ? `\n> 备注：${input.notes.trim()}` : '',
    '',
  ].join('\n');

  return {
    candidateName: input.candidateName.trim(),
    totalScore,
    maxScore: 30,
    averageScore,
    recommendation,
    weakDimensions,
    markdownSection,
  };
}
