import {statSync} from 'node:fs';
import {basename, dirname, isAbsolute, relative, resolve, sep} from 'node:path';
import type {
  MasterSession,
  MasterStage,
  PostAttachment,
  WorkspaceProjectReference,
} from '../../shared/v4-types.ts';
import type {MissionStage} from '../../shared/v3-types.ts';
import {isWorkspaceProjectQuery} from '../../shared/bot-chat.ts';
import type {ForgeStore} from '../persistence/database.ts';
import {listOpenFormalDecisions} from '../orchestration/formal-decisions.ts';

import {
  canonicalWorkspacePath,
  DEMO_WORKSPACES_DIR,
  isDemoWorkspacePath,
  workspacePathKey,
} from '../persistence/workspace-path.ts';
const DEMO_FEDERATION_DIR = 'federation-hub';
export const WORKSPACE_PROJECT_SUMMARY_SOURCE = 'Local Workspace Records';

const STAGES = {
  intent: {en: 'Requirements collaboration', 'zh-CN': '需求协同'},
  spec: {en: 'Spec locked', 'zh-CN': 'Spec 共识'},
  tasks: {en: 'Task planning', 'zh-CN': '任务拆解'},
  executing: {en: 'Executing', 'zh-CN': '并行开发中'},
  review: {en: 'Review gate', 'zh-CN': '交叉审校中'},
} satisfies Record<
  Exclude<MasterStage, 'delivered'>,
  Record<'en' | 'zh-CN', string>
>;

const MISSION_STAGES = {
  understand: {en: 'Intent and triage', 'zh-CN': '意图与分流'},
  converge_spec: {en: 'Requirements convergence', 'zh-CN': '需求收敛'},
  plan_validate: {en: 'Plan validation', 'zh-CN': '方案验证'},
  build_verify: {en: 'Build and verification', 'zh-CN': '构建与验证'},
  certify_deliver: {
    en: 'Certification and delivery',
    'zh-CN': '认证与交付审查',
  },
} satisfies Record<MissionStage, Record<'en' | 'zh-CN', string>>;

function isQueryOnlySession(
  store: ForgeStore,
  session: MasterSession,
): boolean {
  if (session.stage !== 'intent') return false;
  const isQuestionTitle = isWorkspaceProjectQuery(session.title);
  // Home uses the opening input as its title, truncated to 44 characters.
  if (!isQuestionTitle && session.title.length !== 44) return false;
  const humanInputs = store.db
    .prepare(
      `SELECT content, attachments_json FROM v4_collab_posts WHERE session_id = ? AND author_kind = 'human'
       UNION ALL
       SELECT content, '[]' AS attachments_json FROM v4_chat_messages WHERE session_id = ? AND role = 'human'`,
    )
    .all(session.id, session.id);
  return (
    humanInputs.every(
      input =>
        input['attachments_json'] === '[]' &&
        typeof input['content'] === 'string' &&
        isWorkspaceProjectQuery(input['content']),
    ) &&
    (isQuestionTitle ||
      humanInputs.some(
        input =>
          typeof input['content'] === 'string' &&
          input['content'].trim().slice(0, 44) === session.title,
      ))
  );
}

function isRegisteredDirectory(path: string): boolean {
  if (!isAbsolute(path)) return false;
  try {
    return statSync(path, {throwIfNoEntry: false})?.isDirectory() ?? false;
  } catch {
    return false;
  }
}

interface WorkspaceProjectSummary {
  readonly projectCount: number;
  readonly text: string;
  readonly conversations: readonly (Omit<
    WorkspaceProjectReference,
    'sourcePostId'
  > & {readonly title: string})[];
}

export function workspaceProjectSummary(
  store: ForgeStore,
  dataDir: string,
  language: 'en' | 'zh-CN',
  purpose: 'list' | 'conversation' | 'inventory' | 'delegation' = 'list',
  namedIn?: string,
): WorkspaceProjectSummary {
  const activeSessions: string[] = [];
  const repositories = new Map(
    store.listRepositories().map(repo => [repo.id, repo]),
  );
  const projects = new Map<
    string,
    {
      readonly path: string;
      readonly name: string;
      readonly registeredNames: Set<string>;
      readonly stages: Map<keyof typeof STAGES, number>;
      readonly missionStages: Map<MissionStage, number>;
      readonly conversations: WorkspaceProjectSummary['conversations'][number][];
    }
  >();
  const demoRoots = [DEMO_WORKSPACES_DIR, DEMO_FEDERATION_DIR].map(dir =>
    resolve(dataDir, dir),
  );
  const delegation = purpose === 'delegation';
  const sessions = store.v4.listSessions();
  const hiddenPaths = new Set<string>();
  const workspacePaths = new Set<string>();
  for (const session of sessions) {
    const path =
      repositories.get(session.repoId)?.localPath || session.workspacePath;
    if (path)
      (session.sessionKind === 'workspace' ? workspacePaths : hiddenPaths).add(
        workspacePathKey(path),
      );
  }
  function projectForPath(knownPath: string) {
    if (!isAbsolute(knownPath) || isDemoWorkspacePath(knownPath)) return;
    const path = canonicalWorkspacePath(knownPath);
    if (
      demoRoots.some(demoRoot => {
        const fromDemoRoot = relative(demoRoot, path);
        return (
          !fromDemoRoot ||
          (!isAbsolute(fromDemoRoot) &&
            fromDemoRoot !== '..' &&
            !fromDemoRoot.startsWith(`..${sep}`))
        );
      })
    )
      return;

    const key = process.platform === 'win32' ? path.toLowerCase() : path;
    if (hiddenPaths.has(key) && !workspacePaths.has(key)) return;
    if (delegation && !isRegisteredDirectory(path)) return;
    let project = projects.get(key);
    if (!project) {
      project = {
        path,
        name: basename(path) || path,
        registeredNames: new Set(),
        stages: new Map(),
        missionStages: new Map(),
        conversations: [],
      };
      projects.set(key, project);
    }
    return project;
  }
  for (const session of sessions) {
    if (session.sessionKind !== 'workspace') continue;
    if (session.stage === 'delivered' || isQueryOnlySession(store, session))
      continue;
    const repository = repositories.get(session.repoId);
    if (delegation && (!repository || repository.hubId !== session.hubId))
      continue;
    const project = projectForPath(
      repository?.localPath || session.workspacePath,
    );
    if (!project) continue;
    activeSessions.push(session.id);
    if (repository?.name) project.registeredNames.add(repository.name);
    if (
      repository?.hubId === session.hubId &&
      isRegisteredDirectory(repository.localPath) &&
      isAbsolute(session.workspacePath) &&
      !relative(repository.localPath, session.workspacePath)
    ) {
      project.conversations.push({
        sessionId: session.id,
        repositoryId: repository.id,
        workspacePath: session.workspacePath,
        title: session.title,
      });
    }
    project.stages.set(
      session.stage,
      (project.stages.get(session.stage) ?? 0) + 1,
    );
  }
  const missionPaths = new Set<string>();
  for (const mission of store.missions.listMissions(undefined, delegation)) {
    if (delegation) {
      for (const id of mission.configOverrides.targetRepoIds ?? []) {
        const repo = repositories.get(id);
        if (repo && repo.hubId === mission.hubId)
          missionPaths.add(workspacePathKey(repo.localPath));
      }
    }
    if (
      mission.archivedAt ||
      mission.status === 'delivered' ||
      mission.status === 'aborted'
    )
      continue;
    const seen = new Set<string>();
    for (const repoId of mission.configOverrides.targetRepoIds ?? []) {
      const repository = repositories.get(repoId);
      if (!repository || repository.hubId !== mission.hubId) continue;
      if (!isRegisteredDirectory(repository.localPath)) continue;
      const project = projectForPath(repository.localPath);
      if (!project || seen.has(project.path)) continue;
      seen.add(project.path);
      if (repository.name) project.registeredNames.add(repository.name);
      project.missionStages.set(
        mission.stage,
        (project.missionStages.get(mission.stage) ?? 0) + 1,
      );
    }
  }

  if (delegation) {
    for (const repo of repositories.values()) {
      const key = workspacePathKey(repo.localPath);
      if (
        workspacePaths.has(key) ||
        hiddenPaths.has(key) ||
        missionPaths.has(key)
      )
        continue;
      projectForPath(repo.localPath)?.registeredNames.add(repo.name);
    }
  }
  const isEn = language === 'en';
  const source = isEn
    ? 'Source: local repository registrations, session stages, and mission stages.'
    : '来源为本地工作区的仓库登记与会话阶段记录，以及任务流程阶段。';
  const visibleProjects = [...projects.values()].filter(project => {
    if (!namedIn) return true;
    return [project.name, ...project.registeredNames].some(name => {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return (
        name.length >= 3 &&
        (/^[\w.-]+$/.test(name)
          ? new RegExp(`(?<![\\w.-])${escaped}(?![\\w.-])`, 'i').test(namedIn)
          : namedIn.toLowerCase().includes(name.toLowerCase()))
      );
    });
  });
  if (namedIn && !visibleProjects.length)
    return {projectCount: 0, text: '', conversations: []};
  const projectCount = visibleProjects.length;
  const heading = delegation
    ? isEn
      ? `${projectCount} registered ${projectCount === 1 ? 'project' : 'projects'} available for read-only analysis.`
      : `有 ${projectCount} 个已登记工程可供只读分析。`
    : isEn
      ? `${projectCount} ${projectCount === 1 ? 'project' : 'projects'} in progress in this workspace.`
      : `这个工作区目前有 ${projectCount} 个项目在推进。`;
  const listedProjects =
    purpose === 'inventory' ? visibleProjects.slice(0, 12) : visibleProjects;
  const lines = listedProjects.map(project => {
    const sessions = [...project.stages].map(([stage, count]) =>
      isEn
        ? `${STAGES[stage][language]} (${count} ${count === 1 ? 'session' : 'sessions'})`
        : `${STAGES[stage][language]}（${count} 个会话）`,
    );
    const missions = [...project.missionStages].map(([stage, count]) =>
      isEn
        ? `${MISSION_STAGES[stage][language]} (${count} ${count === 1 ? 'mission' : 'missions'})`
        : `${MISSION_STAGES[stage][language]}（${count} 个任务流程）`,
    );
    const names = [...project.registeredNames].join(isEn ? ', ' : '、');
    const managedName =
      project.registeredNames.size === 1 &&
      dirname(project.path) === resolve(dataDir, 'projects')
        ? names
        : project.name;
    const label =
      purpose === 'list'
        ? `${managedName} (${project.path})`
        : isEn
          ? `Project directory name: ${project.name}; registered repository name: ${names || 'unrecorded'}`
          : `项目目录名称「${project.name}」，仓库登记全名「${names || '未登记'}」`;
    const stages = [...sessions, ...missions].join(isEn ? ', ' : '、');
    return `- ${label} · ${stages || (isEn ? 'Registered, no active thread' : '已登记，尚无活跃线程')}`;
  });
  const text = [heading, ...(lines.length ? ['', ...lines] : []), '', source];
  if (purpose === 'conversation' || delegation) {
    const rows = store.db
      .prepare(
        `
      WITH active(id) AS (SELECT value FROM json_each(?)),
      items AS (
        SELECT session_id, summary, created_at AS updated FROM v4_command_approvals
        WHERE status = 'pending' AND session_id IN active
        UNION ALL
        SELECT session_id, COALESCE(NULLIF(human_gate_prompt,''), title), updated_at FROM v4_swarm_threads t
        WHERE status = 'awaiting_human' AND session_id IN active AND NOT EXISTS (
          SELECT 1 FROM v4_command_approvals a WHERE a.approval_id = t.pending_approval_id AND a.status = 'pending')
      )
      SELECT s.title AS project, i.summary, i.updated, COUNT(*) OVER() AS total FROM items i
      JOIN v4_master_sessions s ON s.id = i.session_id ORDER BY i.updated DESC LIMIT 12
    `,
      )
      .all(JSON.stringify(activeSessions));
    const decisions = listOpenFormalDecisions(store.db, activeSessions);
    const total = Number(rows[0]?.total ?? 0) + decisions.length;
    text.push(
      '',
      isEn
        ? `Pending decisions: ${total}. Most recent first.`
        : `待确认事项共 ${total} 项，以下按最近更新时间排列。`,
    );
    const entries = [
      ...rows.map(row => ({
        project: String(row.project),
        summary: String(row.summary),
        updated: String(row.updated),
      })),
      ...decisions.map(item => ({
        project: store.v4.getSessionOrThrow(item.sessionId).title,
        summary: item.question,
        updated: item.updatedAt,
      })),
    ].sort((left, right) => right.updated.localeCompare(left.updated));
    for (const row of entries.slice(0, 12))
      text.push(`- ${row.project} · ${row.summary.slice(0, 360)}`);
  }
  return {
    projectCount,
    text: text.join('\n'),
    conversations: listedProjects.flatMap(project => project.conversations),
  };
}

export function describeWorkspaceProjects(
  ...input: Parameters<typeof workspaceProjectSummary>
): string {
  return workspaceProjectSummary(...input).text;
}

export function workspaceProjectAttachments(
  summary: WorkspaceProjectSummary,
  sourcePostId: string,
): PostAttachment[] {
  return summary.conversations.map(({title, ...conversation}) => ({
    id: `project-${sourcePostId}-${conversation.sessionId}`,
    kind: 'workspace_project',
    title,
    workspaceProject: {...conversation, sourcePostId},
  }));
}
