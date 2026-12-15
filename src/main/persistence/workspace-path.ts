import {realpathSync} from 'node:fs';
import {resolve} from 'node:path';

export const DEMO_WORKSPACES_DIR = 'demo-workspaces';

export function canonicalWorkspacePath(path: string): string {
  if (!path) return '';
  try {
    return realpathSync.native(path);
  } catch {
    // Disconnected drives and removed workspaces still have session history.
    return resolve(path);
  }
}

export function workspacePathKey(path: string): string {
  const canonical = canonicalWorkspacePath(path);
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}

export function sameWorkspacePath(left: string, right: string): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return workspacePathKey(left) === workspacePathKey(right);
}

export function isDemoWorkspacePath(path: string): boolean {
  const demo = /demo-workspaces|sdlc-v4-demo-/i;
  return demo.test(path) || demo.test(canonicalWorkspacePath(path));
}

export function uniqueWorkspacePaths<T>(
  records: readonly T[],
  getPath: (record: T) => string,
  excluded: ReadonlySet<string> = new Set(),
): T[] {
  const seen = new Set(excluded);
  return records.filter(record => {
    const path = getPath(record);
    if (!path || isDemoWorkspacePath(path)) return false;
    const key = workspacePathKey(path);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
