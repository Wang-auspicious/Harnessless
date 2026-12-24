import type {
  AcceptanceDigestPayload,
  LiveAcceptanceProbeEntry,
} from '../../../shared/acceptance-digest.ts';

interface ProbeRun {
  readonly sessionId: string;
  readonly scope: string;
  readonly selection: string;
  readonly tab: 'overview' | 'text';
  readonly runningProbeId: string | null;
  readonly results: Readonly<Record<string, LiveAcceptanceProbeEntry>>;
}

const maxCompletedRuns = 24;
const listeners = new Set<() => void>();
let runs: readonly ProbeRun[] = [];

export function subscribeProbeRuns(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function getProbeRuns() {
  return runs;
}

export function probeScope(
  sessionId: string,
  digest: Pick<
    AcceptanceDigestPayload,
    'workspacePath' | 'changeId' | 'headSha' | 'runnableProbes'
  >,
  candidateCommit?: string,
) {
  return JSON.stringify([
    sessionId,
    digest.workspacePath,
    digest.changeId,
    digest.headSha,
    candidateCommit,
    digest.runnableProbes.map(p => [p.id, p.command]),
  ]);
}

function publish(run: ProbeRun) {
  let completed = 0;
  runs = [run, ...runs.filter(r => r.scope !== run.scope)].filter(
    r => r.runningProbeId !== null || ++completed <= maxCompletedRuns,
  );
  listeners.forEach(notify => notify());
}

export async function runAcceptanceProbes(
  context: Pick<ProbeRun, 'sessionId' | 'scope' | 'selection' | 'tab'>,
  ids: readonly string[],
  execute: (id: string) => Promise<LiveAcceptanceProbeEntry>,
) {
  if (
    !ids.length ||
    runs.some(r => r.sessionId === context.sessionId && r.runningProbeId)
  )
    return;
  const results = {...runs.find(r => r.scope === context.scope)?.results};
  for (const id of ids) {
    delete results[id];
    publish({...context, runningProbeId: id, results: {...results}});
    try {
      results[id] = await execute(id);
    } catch (err) {
      results[id] = {
        id,
        title: id,
        kind: 'cli_api',
        status: 'failed',
        exitCode: 1,
        outputExcerpt: err instanceof Error ? err.message : String(err),
        ranAt: new Date().toISOString(),
      };
    }
  }
  publish({...context, runningProbeId: null, results});
}
