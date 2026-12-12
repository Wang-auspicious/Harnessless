import {readdirSync} from 'node:fs';
import {basename, extname, isAbsolute, join, relative} from 'node:path';
import {ForgeError} from '../../shared/errors.ts';
import {extractIntentKeywords} from '../core/codebase-probe.ts';
import type {ForgeStore} from '../persistence/database.ts';
import {isBotInboxConversation} from '../../shared/bot-chat.ts';
import {validFileScope} from '../bots/scoped-bot-edit.ts';

export type TaskInput = Parameters<ForgeStore['suite']['createTask']>[0] & {
  readonly workspacePath?: string;
  readonly proposedPaths?: readonly string[];
};
const skipped = new Set([
  'node_modules',
  'dist',
  'build',
  'target',
  'vendor',
  'coverage',
  'out',
  '__pycache__',
]);

/** A bounded filename probe. Its results are suggestions until a human dispatches or saves a scope. */
export function inferTaskPaths(repoPath: string, goal: string): string[] {
  const words = extractIntentKeywords(goal).map(word => word.toLowerCase());
  const goalText = goal.replace(/\\/g, '/').toLowerCase();
  const matches: {path: string; score: number}[] = [];
  const queue = [''];
  for (let i = 0; i < queue.length && i < 64; i++) {
    const dir = queue[i]!;
    let entries;
    try {
      entries = readdirSync(join(repoPath, dir), {withFileTypes: true});
    } catch {
      continue;
    }
    for (const entry of entries.slice(0, 512)) {
      if (entry.name.startsWith('.') || skipped.has(entry.name)) continue;
      const path = dir ? dir + '/' + entry.name : entry.name;
      if (entry.isDirectory() && queue.length < 64) queue.push(path);
      if (!entry.isFile() || !validFileScope([path])) continue;
      const name = entry.name.toLowerCase();
      const stem = basename(name, extname(name));
      const score = goalText.includes(path.toLowerCase())
        ? 4
        : goalText.includes(name)
          ? 3
          : words.includes(stem)
            ? 2
            : 0;
      if (score) matches.push({path, score});
    }
  }
  return matches
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, 4)
    .map(hit => hit.path);
}

export function registeredTaskProject(
  store: ForgeStore,
  sessionId: string,
  benchmarkRepoIds?: ReadonlySet<string>,
) {
  const session = store.v4.getSession(sessionId);
  const repo = session && store.getRepository(session.repoId);
  if (
    !session ||
    (session.sessionKind !== 'workspace' &&
      !(
        session.sessionKind === 'benchmark' &&
        benchmarkRepoIds?.has(session.repoId)
      )) ||
    !repo ||
    repo.hubId !== session.hubId ||
    !isAbsolute(repo.localPath) ||
    !isAbsolute(session.workspacePath) ||
    relative(repo.localPath, session.workspacePath) ||
    isBotInboxConversation(session.id)
  )
    return null;
  return {session, repo};
}

export function createWorkspaceTask(
  store: ForgeStore,
  input: TaskInput,
  suggestedPaths: readonly string[] = [],
  benchmarkRepoIds?: ReadonlySet<string>,
  refreshSpecTaskId?: string,
) {
  let linkedId = input.linkedEntityId;
  let linkedType: string | null | undefined = input.linkedEntityType;
  let linkedSession: string | null | undefined;
  let scope = input.proposedPaths ?? suggestedPaths;
  if (linkedId && linkedType === 'inbox') {
    const item = store.suite.getInboxItem(linkedId);
    linkedSession = item?.sessionId;
    linkedType = item?.entityType;
    linkedId = item?.entityId;
  }
  if (linkedId) {
    switch (linkedType) {
      case 'meeting':
        linkedSession =
          store.suite.getMeetingDetail(linkedId)?.meeting.sessionId ??
          linkedSession;
        break;
      case 'whiteboard':
        linkedSession =
          store.suite.getWhiteboard(linkedId)?.sessionId ?? linkedSession;
        break;
      case 'task':
        linkedSession =
          store.suite.getTask(linkedId)?.sessionId ?? linkedSession;
        break;
      case 'repo':
        linkedSession = store.v4
          .listWorkspaceSessions()
          .find(session => session.repoId === linkedId)?.id;
        break;
      case 'checkpoint': {
        const rows = store.db
          .prepare(
            `SELECT g.session_id, n.value AS node FROM v4_twin_graphs g,
          json_each(g.graph_json, '$.nodes') n WHERE json_extract(n.value, '$.id') = ?`,
          )
          .all(linkedId);
        const match =
          rows.find(row => row['session_id'] === input.sessionId) ??
          (rows.length === 1 ? rows[0] : undefined);
        if (match) {
          linkedSession = String(match['session_id']);
          scope = (JSON.parse(String(match['node'])) as {fileScope: string[]})
            .fileScope;
        }
        break;
      }
    }
  }
  const goal = [input.title, input.description].filter(Boolean).join(' ');
  let sessionId = linkedSession || input.sessionId;
  if (!sessionId || isBotInboxConversation(sessionId)) {
    const projects = store.v4
      .listWorkspaceSessions()
      .filter(
        s =>
          !input.workspacePath ||
          !relative(input.workspacePath, s.workspacePath),
      );
    sessionId = projects.length === 1 ? projects[0]!.id : null;
    if (projects.length > 1) {
      const matches = projects.flatMap(session => {
        const project = registeredTaskProject(store, session.id);
        if (!project) return [];
        const paths = inferTaskPaths(project.repo.localPath, goal);
        return paths.length ? [{sessionId: session.id, paths}] : [];
      });
      if (matches.length === 1) {
        sessionId = matches[0]!.sessionId;
        scope = matches[0]!.paths;
      }
    }
  }
  const project = sessionId
    ? registeredTaskProject(store, sessionId, benchmarkRepoIds)
    : null;
  const repo = project?.repo;
  if (
    input.workspacePath &&
    repo &&
    relative(input.workspacePath, repo.localPath)
  ) {
    throw new ForgeError(
      'CONFLICT',
      'Task project differs from the frozen specification workspace.',
      409,
    );
  }
  const proposedPaths = repo
    ? scope.length
      ? [...new Set(scope.filter(path => validFileScope([path])))].slice(0, 4)
      : inferTaskPaths(repo.localPath, goal)
    : [];
  const record = {
    ...input,
    sessionId: project?.session.id ?? null,
    repoLabel: repo ? basename(repo.localPath) : '',
    context: {
      repoPath: repo?.localPath ?? input.workspacePath ?? null,
      verifyCommand: repo?.verifyCommand || null,
      proposedPaths,
      authorizedPaths: [],
    },
  };
  return refreshSpecTaskId
    ? store.suite.refreshSpecTask(refreshSpecTaskId, record)
    : store.suite.createTask(record);
}
