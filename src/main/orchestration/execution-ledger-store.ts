import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {ChangeExecutionLedger} from '../../shared/execution-ledger.ts';

export function resolveExecutionLedgerRelPath(
  workspacePath: string,
  preferredChangeId?: string | null,
): string | null {
  const changesDir = join(workspacePath, 'docs', 'changes');
  if (!existsSync(changesDir)) return null;
  const candidates: string[] = [];
  if (preferredChangeId?.trim()) {
    candidates.push(preferredChangeId.trim());
  }
  try {
    for (const ent of readdirSync(changesDir, {withFileTypes: true})) {
      if (ent.isDirectory() && !candidates.includes(ent.name)) {
        candidates.push(ent.name);
      }
    }
  } catch {
    // ignore fs errors
  }
  for (const cid of candidates) {
    const rel = `docs/changes/${cid}/execution-ledger.json`;
    if (existsSync(join(workspacePath, rel))) return rel;
  }
  return null;
}

export function loadWorkspaceExecutionLedger(
  workspacePath: string,
  preferredChangeId?: string | null,
): {
  readonly relPath: string;
  readonly ledger: ChangeExecutionLedger;
} | null {
  const relPath = resolveExecutionLedgerRelPath(
    workspacePath,
    preferredChangeId,
  );
  if (!relPath) return null;
  try {
    const parsed = JSON.parse(
      readFileSync(join(workspacePath, relPath), 'utf8'),
    ) as Partial<ChangeExecutionLedger>;
    if (
      parsed &&
      parsed.version === 1 &&
      typeof parsed.changeId === 'string' &&
      parsed.tasks &&
      typeof parsed.tasks === 'object'
    ) {
      return {
        relPath,
        ledger: parsed as ChangeExecutionLedger,
      };
    }
  } catch {
    // ignore malformed ledger
  }
  return null;
}
