import type {CliPermissionMode} from './cli-permission-mode.ts';

export type CodexApprovalsReviewer = 'user' | 'auto_review';

export type CodexStructuredPermissionPolicy =
  | {
      readonly approvalPolicy: 'never';
      readonly sandbox: 'danger-full-access';
    }
  | {
      readonly approvalPolicy: 'on-request';
      readonly sandbox: 'workspace-write';
      readonly approvalsReviewer: CodexApprovalsReviewer;
    }
  | {
      readonly approvalPolicy: 'on-request';
      readonly sandbox: 'read-only';
      readonly approvalsReviewer: CodexApprovalsReviewer;
    };

const FULL_ACCESS_POLICY = {
  approvalPolicy: 'never',
  sandbox: 'danger-full-access',
} as const satisfies CodexStructuredPermissionPolicy;

const ASK_POLICY = {
  approvalPolicy: 'on-request',
  sandbox: 'read-only',
  approvalsReviewer: 'user',
} as const satisfies CodexStructuredPermissionPolicy;

const AUTO_POLICY = {
  approvalPolicy: 'on-request',
  sandbox: 'workspace-write',
  approvalsReviewer: 'auto_review',
} as const satisfies CodexStructuredPermissionPolicy;

/**
 * Maps a `CliPermissionMode` onto Codex app-server structured thread policy.
 * Codex has no edits-only mode; unsupported or invalid values fail safe to Ask.
 */
export function codexStructuredPermissionPolicy(
  mode: CliPermissionMode | unknown,
): CodexStructuredPermissionPolicy {
  if (mode === 'full-access') {
    return FULL_ACCESS_POLICY;
  }
  if (mode === 'auto') {
    return AUTO_POLICY;
  }
  return ASK_POLICY;
}

export const CODEX_TERMINAL_ASK_ARGS: readonly string[] = [
  '-a',
  'on-request',
  '-s',
  'read-only',
  '-c',
  'approvals_reviewer="user"',
];
