import {readdirSync, readFileSync, realpathSync, statSync} from 'node:fs';
import {basename, dirname, join, relative} from 'node:path';
import type {ChangeExecutionLedger} from '../../shared/execution-ledger.ts';

export function resolveExecutionLedgerRelPath(
  workspacePath: string,
  preferredChangeId?: string | null,
): string | null {
  try {
    const root = realpathSync(workspacePath);
    const changesDir = join(root, 'docs', 'changes');
    if (relative(changesDir, realpathSync(changesDir))) return null;
    const dirs = readdirSync(changesDir, {withFileTypes: true}).filter(d =>
      d.isDirectory(),
    );
    const matches = dirs
      .filter(d => !preferredChangeId || d.name === preferredChangeId)
      .map(d => 'docs/changes/' + d.name + '/execution-ledger.json')
      .filter(rel => {
        const file = join(root, rel);
        const info = statSync(file, {throwIfNoEntry: false});
        return info?.isFile() && !relative(file, realpathSync(file));
      });
    return matches.length === 1 ? matches[0]! : null;
  } catch {
    return null;
  }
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
      parsed.changeId === basename(dirname(relPath)) &&
      parsed.tasks &&
      typeof parsed.tasks === 'object' &&
      !Array.isArray(parsed.tasks) &&
      Object.entries(parsed.tasks).every(
        ([key, t]) =>
          t?.taskId === key &&
          Array.isArray(t.subEdges) &&
          Array.isArray(t.subNodes) &&
          t.subNodes.every(
            n =>
              n &&
              Array.isArray(n.inputRows) &&
              Array.isArray(n.outputRows) &&
              Array.isArray(n.runLogs),
          ),
      ) &&
      (!parsed.ciSummary || Array.isArray(parsed.ciSummary.jobs))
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
