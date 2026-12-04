import type {
  CodebaseGroundingReport,
  RequirementSpecWorkflow,
} from '../../../shared/spec-workflow.ts';
import type {EngineeringTaskRecord} from '../../../shared/workspace-suite-types.ts';
import {v4Fetch} from './v4-client.ts';

export async function groundWorkspaceSpec(
  workspacePath: string,
): Promise<{readonly grounding: CodebaseGroundingReport}> {
  return v4Fetch('/api/v4/orchestration/req/ground', {
    method: 'POST',
    body: {workspacePath},
  });
}

export async function listSpecWorkflows(
  workspacePath?: string,
): Promise<{readonly workflows: readonly RequirementSpecWorkflow[]}> {
  const qs = workspacePath?.trim()
    ? `?workspacePath=${encodeURIComponent(workspacePath.trim())}`
    : '';
  return v4Fetch(`/api/v4/orchestration/req/workflows${qs}`);
}

export async function getSpecWorkflow(
  workflowId: string,
): Promise<{readonly workflow: RequirementSpecWorkflow}> {
  return v4Fetch(
    `/api/v4/orchestration/req/workflows/${encodeURIComponent(workflowId)}`,
  );
}

export async function startSpecWorkflow(input: {
  readonly workspacePath: string;
  readonly rawRequest: string;
  readonly changeId?: string;
  readonly modules?: readonly string[];
  readonly nonGoals?: readonly string[];
  readonly runtimeEnvSetup?: string;
  readonly humanDecisionsNeeded?: readonly {
    readonly topic: string;
    readonly question: string;
  }[];
}): Promise<{readonly workflow: RequirementSpecWorkflow}> {
  return v4Fetch('/api/v4/orchestration/req/workflows', {
    method: 'POST',
    body: input,
  });
}

export async function runSpecBotGroupReview(
  workflowId: string,
  input?: {
    readonly botIds?: readonly string[];
    readonly extraGuidance?: string;
  },
): Promise<{readonly workflow: RequirementSpecWorkflow}> {
  return v4Fetch(
    `/api/v4/orchestration/req/workflows/${encodeURIComponent(workflowId)}/review`,
    {
      method: 'POST',
      body: input ?? {},
    },
  );
}

export async function submitSpecDecision(
  workflowId: string,
  input: {
    readonly answers?: Readonly<Record<string, string>>;
    readonly resolveFindings?: Readonly<Record<string, string>>;
    readonly confirmSpec?: boolean;
    readonly runtimeEnvSetup?: string;
  },
): Promise<{readonly workflow: RequirementSpecWorkflow}> {
  return v4Fetch(
    `/api/v4/orchestration/req/workflows/${encodeURIComponent(workflowId)}/decide`,
    {
      method: 'POST',
      body: input,
    },
  );
}

export async function freezeSpecWorkflow(
  workflowId: string,
): Promise<{readonly workflow: RequirementSpecWorkflow}> {
  return v4Fetch(
    `/api/v4/orchestration/req/workflows/${encodeURIComponent(workflowId)}/freeze`,
    {
      method: 'POST',
      body: {},
    },
  );
}

export async function handoffSpecWorkflow(
  workflowId: string,
  sessionId?: string | null,
): Promise<{
  readonly workflow: RequirementSpecWorkflow;
  readonly tasks: readonly EngineeringTaskRecord[];
  readonly createdCount: number;
  readonly reusedCount: number;
}> {
  return v4Fetch(
    `/api/v4/orchestration/req/workflows/${encodeURIComponent(workflowId)}/handoff`,
    {
      method: 'POST',
      body: {sessionId: sessionId ?? undefined},
    },
  );
}
