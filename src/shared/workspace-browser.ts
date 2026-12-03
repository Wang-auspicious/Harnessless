export interface WorkspaceTreeEntry {
  status?: 'M' | 'A' | 'U' | 'D' | 'C';
  line?: number;
  name: string;
  path: string;
  kind: 'file' | 'directory';
}
export type WorkspacePreview =
  | {kind: 'text'; path: string; content: string}
  | {kind: 'media'; path: string; mime: string; size: number}
  | {kind: 'binary' | 'large'; path: string};
