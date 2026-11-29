import {statSync} from 'node:fs';
import {basename, isAbsolute, relative, resolve, sep} from 'node:path';
import type {MasterSession, MasterStage} from '../shared/v4-types.ts';
import type {MissionStage} from '../shared/v3-types.ts';
import type {ForgeStore} from '../store/database.ts';

export const DEMO_WORKSPACES_DIR = 'demo-workspaces';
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

export function isWorkspaceProjectsCommand(text: string): boolean {
  return stripCoordinatorAddress(text).toLowerCase() === '/projects';
}

function stripCoordinatorAddress(text: string): string {
  return text
    .trim()
    .replace(/^@coordinator(?:[\s,，:：]+|$)/i, '')
    .trim();
}

export function isWorkspaceProjectQuery(text: string): boolean {
  if (isWorkspaceProjectsCommand(text)) return true;
  const question = stripCoordinatorAddress(text).replace(/[?？。.!！]+$/, '');
  const chinese = question
    .replace(/^(?:你)?(?:能不能|能否|可以|能|请)(?:帮我|给我)?/, '')
    .replace(/^(?:解答一下|看一下|看看|说一下)[，,\s]*/, '')
    .replace(/^我手上/, '我');
  return (
    /^(?:告诉我)?(?:目前|当前|现在)?我?(?:目前|当前|现在)?(?:正在|还在|在)?(?:同步|并行)?(?:推进|进行|开展|做)的项目(?:都有|有|是)(?:哪些|哪几个|什么)(?:吗|呢)?$/.test(
      chinese,
    ) ||
    /^(?:列出|列一下)(?:我)?(?:目前|当前|现在)?(?:正在|还在|在)?(?:同步|并行)?(?:推进|进行|开展|做)的(?:工作区)?项目$/.test(
      chinese,
    ) ||
    /^(?:我)?(?:目前|当前|现在)?(?:都有|有)哪些(?:正在|还在|在)?(?:同步|并行)?(?:推进|进行|开展|做)的(?:工作区)?项目(?:吗|呢)?$/.test(
      chinese,
    ) ||
    /^(?:(?:这个|当前)(?:工作区|工作空间)(?:里|中))?(?:我)?(?:目前|当前|现在)?(?:都)?(?:正在|还在|在)?(?:同步|并行)?(?:推进|进行|开展|做)(?:哪些|什么)(?:工作区)?项目(?:吗|呢)?$/.test(
      chinese,
    ) ||
    /^(?:please\s+)?(?:(?:can|could) you\s+)?(?:list (?:my|the) (?:currently )?(?:active|in-progress) (?:workspace )?projects|(?:tell me )?(?:what|which) projects (?:am i|are we) (?:currently )?working on(?: in parallel)?|(?:what|which) (?:workspace )?projects are (?:currently )?in progress)$/i.test(
      question,
    )
  );
}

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

export function describeWorkspaceProjects(
  store: ForgeStore,
  dataDir: string,
  language: 'en' | 'zh-CN',
): string {
  const repositories = new Map(
    store.listRepositories().map(repo => [repo.id, repo]),
  );
  const projects = new Map<
    string,
    {
      readonly path: string;
      readonly name: string;
      readonly stages: Map<keyof typeof STAGES, number>;
      readonly missionStages: Map<MissionStage, number>;
    }
  >();
  const demoRoots = [DEMO_WORKSPACES_DIR, DEMO_FEDERATION_DIR].map(dir =>
    resolve(dataDir, dir),
  );
  function projectForPath(knownPath: string) {
    if (!isAbsolute(knownPath)) return;
    const path = resolve(knownPath);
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
    let project = projects.get(key);
    if (!project) {
      project = {
        path,
        name: basename(path) || path,
        stages: new Map(),
        missionStages: new Map(),
      };
      projects.set(key, project);
    }
    return project;
  }
  for (const session of store.v4.listSessions()) {
    if (session.stage === 'delivered' || isQueryOnlySession(store, session))
      continue;
    const repository = repositories.get(session.repoId);
    const project = projectForPath(
      repository?.localPath || session.workspacePath,
    );
    if (!project) continue;
    project.stages.set(
      session.stage,
      (project.stages.get(session.stage) ?? 0) + 1,
    );
  }
  for (const mission of store.missions.listMissions()) {
    if (mission.status === 'delivered' || mission.status === 'aborted')
      continue;
    const seen = new Set<string>();
    for (const repoId of mission.configOverrides.targetRepoIds ?? []) {
      const repository = repositories.get(repoId);
      if (!repository || repository.hubId !== mission.hubId) continue;
      if (!isRegisteredDirectory(repository.localPath)) continue;
      const project = projectForPath(repository.localPath);
      if (!project || seen.has(project.path)) continue;
      seen.add(project.path);
      project.missionStages.set(
        mission.stage,
        (project.missionStages.get(mission.stage) ?? 0) + 1,
      );
    }
  }

  const isEn = language === 'en';
  const source = isEn
    ? 'Source: local repository registrations, session stages, and mission stages.'
    : '来源为本地工作区的仓库登记与会话阶段记录，以及任务流程阶段。';
  const heading = isEn
    ? `${projects.size} ${projects.size === 1 ? 'project' : 'projects'} in progress in this workspace.`
    : `这个工作区目前有 ${projects.size} 个项目在推进。`;
  const lines = [...projects.values()].map(project => {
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
    return `- ${project.name} (${project.path}) · ${[...sessions, ...missions].join(isEn ? ', ' : '、')}`;
  });
  return [heading, ...(lines.length ? ['', ...lines] : []), '', source].join(
    '\n',
  );
}
