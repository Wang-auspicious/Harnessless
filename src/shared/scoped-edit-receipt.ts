export interface ScopedEditReceipt {
  readonly version: 1;
  readonly threadId: string;
  readonly sessionId: string;
  readonly repoId: string;
  readonly repositoryRoot: string;
  readonly gitCommonDirectory: string;
  readonly baseCommit: string;
  readonly verifyCommand: string;
  readonly verifyCommandRevision?: number;
  readonly retryWithOfflineNpm?: boolean;
  readonly authorizedPaths: readonly string[];
  readonly previousThreadId: string | null;
  readonly edits: readonly {
    readonly path: string;
    readonly content: string;
    readonly sha256: string;
  }[];
}
