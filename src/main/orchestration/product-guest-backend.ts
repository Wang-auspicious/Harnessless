export interface ProductGuestCandidate {
  commit: string;
  tree: string;
  parent: string | null;
  packSha256: string;
  packBytes: number;
}
export interface ProductGuestProfile {
  identity: string;
  extensionFile: string;
  controllerCwd: string;
  remainingMs: () => number;
  observeModel: (line: string) => void;
}
export interface ProductGuestBackend {
  arm: 'A1' | 'A2';
  accepts: (repoId: string) => boolean;
  bindThread: (threadId: string) => void;
  profile: ProductGuestProfile;
  invokeChief: typeof import('../providers/local-cli-discovery.ts').invokeLocalCli;
  probe: () => Promise<unknown>;
  exportCandidate: (
    label: string,
    hostWorktree: string,
  ) => Promise<ProductGuestCandidate>;
  current: () => ProductGuestCandidate;
  verify: (
    threadId: string,
    worktree: string,
  ) => Promise<{
    passed: boolean;
    exitCode: number | null;
    commitSha: string;
    treeSha: string;
    command: string;
    stdout: string;
    stderr: string;
    timedOut: boolean;
    inputsChanged: boolean;
    durationMs: number;
  }>;
}
