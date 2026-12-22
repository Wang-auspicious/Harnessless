/**
 * Shared SSE & Electron preload bridge wire contracts between Host and Renderer.
 */

import type {ExecutionMode} from './runtime-domain-types.ts';
import type {
  AttentionItem,
  AuditLedgerEntry,
  RoomMessage,
  TranscriptMessage,
} from './types.ts';

export type ForgeSseEvent =
  | {
      readonly type: 'state.changed';
      readonly scope: string;
      readonly at: string;
    }
  | {
      readonly type: 'change.progress';
      readonly changeId: string;
      readonly nodeId: string;
      readonly status: string;
      readonly summary: string;
      readonly at: string;
    }
  | {
      readonly type: 'transcript.chunk';
      readonly sessionId: string;
      readonly changeId: string | null;
      readonly message: TranscriptMessage;
    }
  | {
      readonly type: 'room.message';
      readonly roomId: string;
      readonly message: RoomMessage;
    }
  | {
      readonly type: 'attention.raised';
      readonly item: AttentionItem;
    }
  | {
      readonly type: 'audit.logged';
      readonly entry: AuditLedgerEntry;
    }
  | {
      readonly type: 'memory.consolidated';
      readonly hubId: string;
      readonly executionMode: ExecutionMode;
      readonly at: string;
    };

export interface ForgePreloadBridge {
  readonly apiBaseUrl: string;
  readonly sessionToken: string;
  readonly chatDraftScope?: string;
  readonly storageNamespace?: string;
  readonly hasNativeTitlebarOverlay?: boolean;
  readonly platform?: string;
  projectPermission?(
    sessionId: string,
    action: 'view' | 'grant' | 'revoke',
    identityKey?: string,
  ): Promise<{identityKey: string; root: string; expiresAt: number | null}>;
  answerNativeProviderPrompt?(
    id: string,
    answer: import('./native-provider-prompt.ts').NativeProviderAnswer,
  ): Promise<void>;
  readClaudeTerminal?(
    id: string,
    offset: number,
  ): Promise<import('./native-provider-prompt.ts').NativeTerminalSnapshot>;
  resizeClaudeTerminal?(id: string, cols: number, rows: number): Promise<void>;
  writeClaudeTerminal?(
    id: string,
    text: string,
    fromKeyboard: boolean,
  ): Promise<void>;
  resolveCommandApproval?(
    input: import('./command-types.ts').ApprovalReplyInput,
  ): Promise<{
    readonly approval: import('./command-types.ts').PendingApprovalRecord;
  }>;
  coordinatorApprovalSetting?(enabled?: boolean): Promise<boolean>;
  inheritExternalMcpSetting?(enabled?: boolean): Promise<boolean>;
  grantRecovery?(
    input: Pick<
      import('./quality-acceptance.ts').RecoveryRequest,
      | 'sessionId'
      | 'repoId'
      | 'taskId'
      | 'workflowId'
      | 'threadId'
      | 'dispatchId'
      | 'runId'
      | 'replay'
      | 'extension'
      | 'reviewRecovery'
      | 'reportRevision'
      | 'regression'
    > & {limit?: string; note?: string},
  ): Promise<{notified: boolean}>;
  resolveQualityAcceptance?(input: {
    readonly sessionId: string;
    readonly taskId: string;
    readonly evidenceId: string;
    readonly action: 'approve' | 'return';
    readonly note: string;
    readonly observations?: readonly import('./quality-acceptance.ts').ReturnObservation[];
    readonly allowance?: import('./quality-acceptance.ts').ReturnAllowance & {
      readonly note: string;
    };
  }): Promise<import('./quality-acceptance.ts').QualityHumanDecision>;
  copyQualityEvidenceImage?(input: {
    readonly sessionId: string;
    readonly evidenceId: string;
    readonly index: number;
  }): Promise<void>;
  copyMessage?(text: string, html?: string): Promise<boolean>;
  pickDirectory(): Promise<string | null>;
  openExternal?(url: string): Promise<boolean>;
  openPath?(targetPath: string): Promise<boolean>;
  openInEditor?(
    targetPath: string,
  ): Promise<{readonly ok: boolean; readonly editor: string}>;
  setWindowTheme?(theme: 'light' | 'dark'): Promise<boolean>;
}
