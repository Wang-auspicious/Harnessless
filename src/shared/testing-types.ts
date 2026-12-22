export type TestFramework =
  'node' | 'pytest' | 'vitest' | 'jest' | 'playwright';
export type TestLevel =
  'unit' | 'integration' | 'system' | 'acceptance' | 'regression';

export interface TestPlan {
  readonly framework: TestFramework;
  readonly level: TestLevel;
  readonly files: readonly string[];
  readonly timeoutMs: number;
  readonly afterCoding: boolean;
  readonly scenario?: string;
  readonly expectedBehavior?: string;
  readonly minLineCoverage?: number;
  readonly minBranchCoverage?: number;
  readonly acceptanceCases: Readonly<Record<string, string>>;
  readonly double?: TestDouble;
}

export interface TestDouble {
  readonly kind: 'driver' | 'stub' | 'mock';
  readonly simulates: string;
  readonly contractVersion: string;
  readonly scope: string;
}

export interface IntegrationGroupSpec {
  readonly id: string;
  readonly tasks: readonly string[];
  readonly dependsOn: readonly string[];
  readonly earlyCoding: readonly string[];
  readonly suite: TestPlan;
  readonly maxAttempts: number;
}

export interface IntegrationGroupPlan extends IntegrationGroupSpec {
  readonly phase: string;
  readonly level: number;
  readonly strategy: 'bottom_up';
}

export interface TestingNodePlan {
  readonly role: 'generation' | 'gate' | 'regression' | 'integration';
  readonly developerCode: string;
  readonly suite: TestPlan;
  readonly integration?: IntegrationGroupPlan;
  readonly module?: {
    readonly key: string;
    readonly dependencies: readonly string[];
  };
}

export interface TestCaseResult {
  readonly name: string;
  readonly file: string;
  readonly status: 'passed' | 'failed' | 'skipped';
}

export interface TestDefect {
  readonly observedCaseFailure?: boolean;
  readonly category:
    | 'TEST_BUG'
    | 'SOURCE_BUG'
    | 'COVERAGE_GAP'
    | 'ENVIRONMENT_ERROR'
    | 'INTEGRATION_CONFLICT'
    | 'UNKNOWN';
  readonly route: 'testing' | 'coding' | 'review';
  readonly summary: string;
}

export interface TestRunReport {
  readonly browserUserAgent?: string;
  readonly framework: TestFramework;
  readonly level: TestLevel;
  readonly command: readonly string[];
  readonly exitCode: number | null;
  readonly durationMs: number;
  readonly timedOut: boolean;
  readonly cases: readonly TestCaseResult[];
  readonly coverage: {
    readonly lines: number | null;
    readonly branches: number | null;
  };
  readonly acceptance: Readonly<
    Record<string, TestCaseResult['status'] | 'not_run'>
  >;
  readonly passed: boolean;
  readonly decision:
    'PASS' | 'FAIL' | 'NOT_RUN' | 'SKIPPED' | 'BLOCKED' | 'REVIEW_REQUIRED';
  readonly defect: TestDefect | null;
  readonly log: string;
  readonly artifacts?: readonly TestArtifact[];
  readonly target?: TestEnvironmentTarget;
  readonly browserDiagnostics?: BrowserDiagnostics;
  readonly double?: TestDouble;
}

export interface BrowserDiagnostics {
  readonly consoleErrors: readonly string[];
  readonly networkErrors: readonly string[];
}

export interface TestEnvironmentTarget {
  readonly id: string;
  readonly baseUrl: string;
  readonly revision: string;
}

export interface IntegrationTestEvidence {
  readonly groupId: string;
  readonly phase: string;
  readonly strategy: 'bottom_up';
  readonly level: number;
  readonly sources: readonly {
    readonly key: string;
    readonly tree: string;
    readonly reportId: string;
  }[];
  readonly scope: readonly string[];
  readonly regressions: readonly {
    readonly key: string;
    readonly suiteDigest: string | null;
    readonly report: Omit<TestRunReport, 'artifacts'>;
  }[];
  readonly failedSuite?: string;
  readonly stagingTree?: string;
  readonly durationMs: number;
  readonly snapshotRef?: string;
}

export interface TestArtifact {
  readonly name: string;
  readonly mediaType: 'image/png' | 'application/zip';
  readonly size: number;
  readonly sha256: string;
  readonly base64: string;
}

export interface TestExecutionEvidence extends TestRunReport {
  readonly id: string;
  readonly missionId: string | null;
  readonly repoId: string;
  readonly changeId: string;
  readonly nodeId: string;
  readonly attempt: number;
  readonly executionEpoch: number;
  readonly changeVersion: number;
  readonly executionMode: 'live';
  readonly baseline: {
    readonly id: string;
    readonly revision: number;
    readonly sha256: string;
  } | null;
  readonly specDigest: string;
  readonly policyDigest: string;
  readonly environment: {
    readonly platform: string;
    readonly architecture: string;
    readonly node: string;
  };
  readonly baseCommit: string | null;
  readonly sourceBaselineCommit?: string;
  readonly tree: string | null;
  readonly suiteDigest: string | null;
  readonly createdAt: string;
  readonly integration?: IntegrationTestEvidence;
}
