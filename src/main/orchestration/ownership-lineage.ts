import {execFile} from 'node:child_process';
import {existsSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import type {OwnershipLineageEntry} from '../../shared/foundation-signals.ts';
import type {SignalIntakeService} from '../core/signal-intake.ts';
import type {SelfContainedDecisionPacketStore} from './decision-packet-store.ts';
import {resolveCustomSpecRoot} from '../spec-workflow/brownfield-onboarder.ts';

const execFileAsync = promisify(execFile);

async function recentCommits(
  workspacePath: string,
  limit = 8,
): Promise<
  readonly {
    readonly sha: string;
    readonly subject: string;
    readonly authoredAt: string;
  }[]
> {
  try {
    const {stdout} = await execFileAsync(
      'git',
      [
        '-C',
        workspacePath,
        'log',
        `--max-count=${limit}`,
        '--format=%h\t%s\t%aI',
      ],
      {timeout: 5_000, windowsHide: true},
    );
    return stdout
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map(line => {
        const [sha = '', subject = '', authoredAt = ''] = line.split('\t');
        return {sha, subject, authoredAt};
      });
  } catch {
    return [];
  }
}

export async function buildOwnershipLineage(input: {
  readonly workspacePath: string;
  readonly signals: SignalIntakeService;
  readonly decisions: SelfContainedDecisionPacketStore;
  readonly evidenceIds?: readonly string[];
  readonly riskLevel?: OwnershipLineageEntry['riskLevel'];
}): Promise<OwnershipLineageEntry> {
  const specRoot = resolveCustomSpecRoot(input.workspacePath);
  const changesDir = join(input.workspacePath, specRoot, 'changes');
  let activeChangeId = 'workspace-main';
  if (existsSync(changesDir)) {
    try {
      const dirs = readdirSync(changesDir, {withFileTypes: true}).filter(d =>
        d.isDirectory(),
      );
      if (dirs[0]) activeChangeId = dirs[0].name;
    } catch {
      // ignore
    }
  }

  const signals = input.signals.list({
    projectPath: input.workspacePath,
    limit: 25,
  });
  const decisions = input.decisions.list(input.workspacePath);
  const commits = await recentCommits(input.workspacePath, 8);

  return {
    changeId: activeChangeId,
    signals,
    decisions,
    commits,
    evidenceIds: input.evidenceIds ?? [],
    riskLevel: input.riskLevel ?? 'Unknown',
  };
}
