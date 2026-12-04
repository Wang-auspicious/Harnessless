import {useState, type ReactElement} from 'react';
import type {
  HostedAppCard,
  KernelId,
  MasterSession,
  NativeKernelCard,
  ShipReviewFinding,
  TaskNodeRole,
  V4SessionDetail,
  WorkspaceTabId,
} from '../../api/v4-types.ts';
import {AgentBrandIcon, AppBrandIcon} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {DagCheckpointTab} from './DagCheckpointTab.tsx';
import {MountedKernelsTab} from './MountedKernelsTab.tsx';
import type {SettingsPageId} from './SettingsModal.tsx';
import {localizeSessionTitle, t, type StudioLang} from './studioLocale.ts';
import type {SidebarNavView} from './StudioSidebar.tsx';
import {kernelLabel, stageLabel} from './v4-labels.ts';

export interface LibraryViewsProps {
  readonly view: Exclude<SidebarNavView, 'chat' | 'triage' | 'dashboard'>;
  readonly detail: V4SessionDetail | null;
  readonly sessions: readonly MasterSession[];
  readonly kernels: readonly NativeKernelCard[];
  readonly roleRouting: Record<TaskNodeRole, KernelId>;
  readonly hostedApps: readonly HostedAppCard[];
  readonly theme: 'light' | 'dark';
  readonly language?: StudioLang;
  readonly busy: boolean;
  readonly onBackToChat: (openInspectorTab?: WorkspaceTabId) => void;
  readonly onSelectSession: (sessionId: string) => void;
  readonly onOnboardFolder: (folderPath: string) => Promise<void>;
  readonly onDemoRun: () => Promise<void>;
  readonly onProbeKernels: () => Promise<void>;
  readonly onUpdateRouting: (
    patch: Partial<Record<TaskNodeRole, KernelId>>,
  ) => Promise<void>;
  readonly onPostCollab: (input: {
    readonly fromKernel: KernelId;
    readonly toKernel: KernelId;
    readonly kind: string;
    readonly audienceScope: string;
    readonly content: string;
  }) => Promise<void>;
  readonly onControlApp: (
    appId: string,
    action: 'start' | 'stop' | 'restart' | 'fork_v2',
  ) => Promise<void>;
  readonly onRetryTask: (taskId: string) => Promise<void>;
  readonly onOpenSettings: (page?: SettingsPageId) => void;
  readonly onSwitchToLegacy: () => void;
  readonly onReportFinding?: (finding: ShipReviewFinding) => void;
}

export function LibraryViews({
  view,
  detail,
  sessions,
  kernels,
  roleRouting,
  hostedApps,
  theme,
  language = 'zh-CN',
  busy,
  onBackToChat,
  onSelectSession,
  onOnboardFolder,
  onDemoRun,
  onProbeKernels,
  onUpdateRouting,
  onPostCollab,
  onControlApp,
  onRetryTask,
  onOpenSettings,
}: LibraryViewsProps): ReactElement {
  const [folderPath, setFolderPath] = useState('');

  const pickNative = async (): Promise<void> => {
    if (window.harnessless?.pickDirectory) {
      const picked = await window.harnessless.pickDirectory();
      if (picked) {
        await onOnboardFolder(picked);
        onBackToChat('doc');
      }
    }
  };

  if (view === 'projects') {
    return (
      <section className="sd-library-page" data-testid="v4-view-projects">
        <div className="sd-library-inner">
          <header className="sd-library-header">
            <div>
              <h1>{t(language, '工程与工作区', 'Projects & Workspaces')}</h1>
              <p className="sd-triage-subtitle">
                {t(
                  language,
                  '多仓代码工程接入、Git Worktree 上下文与协同会话目录',
                  'Multi-repo onboarding, isolated git worktree contexts, and active engineering sessions',
                )}
              </p>
            </div>
            <div className="sd-toolbar-row">
              <button
                type="button"
                className="sd-btn"
                disabled={busy}
                onClick={() => void pickNative()}
              >
                <CdsIcon name="FolderOpen" size="small" />
                <span>{t(language, '选择本地目录…', 'Select folder…')}</span>
              </button>
              <button
                type="button"
                className="sd-btn is-primary"
                disabled={busy}
                onClick={() => {
                  void onDemoRun().then(() => onBackToChat('doc'));
                }}
              >
                {t(language, '一键运行示例项目', 'Run demo project')}
              </button>
            </div>
          </header>

          <div className="sd-card">
            <div className="sd-card-head">
              <span>
                {t(language, '接入本地代码工程', 'Onboard local repository')}
              </span>
              <div className="sd-toolbar-row">
                <AppBrandIcon app="vscode" theme={theme} size={14} />
                <AppBrandIcon app="cursor" theme={theme} size={14} />
                <AppBrandIcon app="github" theme={theme} size={14} />
              </div>
            </div>
            <div className="sd-card-body">
              <div className="sd-toolbar-row">
                <input
                  type="text"
                  className="sd-input"
                  style={{flex: 1}}
                  value={folderPath}
                  onChange={e => setFolderPath(e.target.value)}
                  placeholder={t(
                    language,
                    '例如 D:\\Projects\\my-app (若无 .git 将自动初始化)',
                    'e.g. D:\\Projects\\my-app (auto-initializes git if needed)',
                  )}
                />
                <button
                  type="button"
                  className="sd-btn is-ink"
                  disabled={busy || !folderPath.trim()}
                  onClick={() => {
                    const target = folderPath.trim();
                    if (!target) return;
                    setFolderPath('');
                    void onOnboardFolder(target).then(() =>
                      onBackToChat('doc'),
                    );
                  }}
                >
                  {t(language, '打开并接入', 'Open & Onboard')}
                </button>
              </div>
            </div>
          </div>

          <div className="sd-card">
            <div className="sd-card-head">
              <span>
                {t(
                  language,
                  `全部项目与协同会话 (${sessions.length})`,
                  `All projects & sessions (${sessions.length})`,
                )}
              </span>
            </div>
            {sessions.length === 0 ? (
              <div className="mp-inspector-empty">
                {t(language, '暂无历史项目会话', 'No project sessions yet')}
              </div>
            ) : (
              sessions.map(s => (
                <div key={s.id} className="sd-wbs-row">
                  <div className="sd-wbs-top">
                    <div className="sd-wbs-title">
                      <CdsIcon name="Folder" size="small" />
                      <span>{localizeSessionTitle(s.title, language)}</span>
                      <span className="sd-pill">
                        {stageLabel(s.stage, language)}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="sd-btn"
                      onClick={() => {
                        onSelectSession(s.id);
                        onBackToChat();
                      }}
                    >
                      {t(language, '打开会话', 'Open session')}
                    </button>
                  </div>
                  <p className="sd-wbs-desc">{s.workspacePath}</p>
                </div>
              ))
            )}
          </div>
        </div>
      </section>
    );
  }

  if (view === 'tasks') {
    return (
      <section className="sd-library-page" data-testid="v4-view-tasks">
        <div className="sd-library-inner">
          <header className="sd-library-header">
            <div>
              <h1>{t(language, '任务拆解与检查点', 'Tasks & Checkpoints')}</h1>
              <p className="sd-triage-subtitle">
                {t(
                  language,
                  'WBS 任务依赖 DAG 与断点恢复状态视图',
                  'Wave-ordered task dependency DAG and phase-barrier checkpoint telemetry',
                )}
              </p>
            </div>
            <button
              type="button"
              className="sd-btn"
              onClick={() => onBackToChat('tasks')}
            >
              {t(language, '在右侧工作区查看', 'Open in workspace pane')}
            </button>
          </header>
          <DagCheckpointTab
            plan={detail?.activePlan ?? null}
            language={language}
            busy={busy}
            onRetryTask={onRetryTask}
          />
        </div>
      </section>
    );
  }

  if (view === 'artifacts') {
    return (
      <section className="sd-library-page" data-testid="v4-view-artifacts">
        <div className="sd-library-inner">
          <header className="sd-library-header">
            <div>
              <h1>
                {t(
                  language,
                  '产物与已交付应用',
                  'Artifacts & Delivered Services',
                )}
              </h1>
              <p className="sd-triage-subtitle">
                {t(
                  language,
                  'Design Doc 契约、架构白板、交互验收报告与本地托管服务',
                  'Living Design Docs, architecture diagrams, interactive verification reports, and hosted services',
                )}
              </p>
            </div>
            <div className="sd-toolbar-row">
              <button
                type="button"
                className="sd-btn"
                onClick={() => onBackToChat('doc')}
              >
                {t(language, '打开 Design Doc', 'Design Doc')}
              </button>
              <button
                type="button"
                className="sd-btn"
                onClick={() => onBackToChat('board')}
              >
                {t(language, '架构白板', 'Whiteboard')}
              </button>
              <button
                type="button"
                className="sd-btn"
                onClick={() => onBackToChat('verify')}
              >
                {t(language, '验收报告 HTML', 'Verification HTML')}
              </button>
            </div>
          </header>

          <div className="sd-artifact-template-grid">
            <button
              type="button"
              className="sd-template-card"
              onClick={() => onBackToChat('board')}
            >
              <div className="sd-template-preview">
                <CdsIcon name="Palette" size="large" />
              </div>
              <div className="sd-template-copy">
                <strong>
                  {t(language, '架构白板', 'Architecture Whiteboard')}
                </strong>
                <small>
                  {t(
                    language,
                    '手绘风节点连线 · Pin 批注联动 Spec IR',
                    'Interactive node graph & anchored Pin links to Spec IR',
                  )}
                </small>
              </div>
            </button>

            <button
              type="button"
              className="sd-template-card"
              onClick={() => onBackToChat('verify')}
            >
              <div className="sd-template-preview">
                <CdsIcon name="Verified" size="large" />
              </div>
              <div className="sd-template-copy">
                <strong>
                  {t(
                    language,
                    '交互式验收报告',
                    'Interactive Verification Report',
                  )}
                </strong>
                <small>
                  {t(
                    language,
                    '独立交叉审校结果与沙箱验收预览',
                    'Independent cross-audit evidence & headless probe report',
                  )}
                </small>
              </div>
            </button>

            <button
              type="button"
              className="sd-template-card"
              onClick={() => onBackToChat('code')}
            >
              <div className="sd-template-preview">
                <CdsIcon name="ChangesPlusMinus" size="large" />
              </div>
              <div className="sd-template-copy">
                <strong>
                  {t(language, 'Worktree 变更快照', 'Worktree Diff Snapshot')}
                </strong>
                <small>
                  {t(
                    language,
                    '行级增量 Diff 与 Tree SHA 审计',
                    'Line-level incremental diff & git write-tree SHA audit',
                  )}
                </small>
              </div>
            </button>
          </div>

          <div className="sd-card">
            <div className="sd-card-head">
              <span>
                {t(
                  language,
                  `已交付与托管应用 (${hostedApps.length})`,
                  `Delivered & Hosted Services (${hostedApps.length})`,
                )}
              </span>
            </div>
            {hostedApps.length === 0 ? (
              <div className="mp-inspector-empty">
                {t(
                  language,
                  '完成 Ship 独立审校并生成交付提交后，交付产出的应用会显示在这里。',
                  'Delivered services will appear here once Ship cross-review passes and merges.',
                )}
              </div>
            ) : (
              hostedApps.map(app => (
                <div key={app.id} className="sd-wbs-row">
                  <div className="sd-wbs-top">
                    <div className="sd-wbs-title">
                      <AppBrandIcon app="antigravity" theme={theme} size={18} />
                      <span>
                        {app.name} · {app.versionTag}
                      </span>
                      <span
                        className={`sd-pill ${app.status === 'running' ? 'is-success' : ''}`}
                      >
                        {app.status}
                      </span>
                    </div>
                    <div className="sd-toolbar-row">
                      <button
                        type="button"
                        className="sd-btn"
                        disabled={busy}
                        onClick={() =>
                          void onControlApp(
                            app.id,
                            app.status === 'running' ? 'stop' : 'start',
                          )
                        }
                      >
                        {app.status === 'running'
                          ? t(language, '停止', 'Stop')
                          : t(language, '启动', 'Start')}
                      </button>
                      <button
                        type="button"
                        className="sd-btn"
                        disabled={busy}
                        onClick={() => {
                          void onControlApp(app.id, 'fork_v2').then(() =>
                            onBackToChat(),
                          );
                        }}
                      >
                        Fork vNext
                      </button>
                    </div>
                  </div>
                  <p className="sd-wbs-desc">
                    Commit {app.commitSha.slice(0, 8)} · Updated{' '}
                    {new Date(app.updatedAt).toLocaleString(
                      language === 'en' ? 'en-US' : 'zh-CN',
                    )}
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="sd-library-page" data-testid={`v4-view-${view}`}>
      <div className="sd-library-inner">
        <header className="sd-library-header">
          <div>
            <h1>
              {view === 'kernels'
                ? t(language, '本地引擎探测', 'Local CLI Kernels')
                : t(language, '能力与外部连接器', 'Customize & Connectors')}
            </h1>
            <p className="sd-triage-subtitle">
              {t(
                language,
                '管理本地编码助手引擎、模型供应商路由及外部平台同步通道',
                'Manage local CLI execution harnesses, model provider routing, and external workflow connectors',
              )}
            </p>
          </div>
          <div className="sd-toolbar-row">
            <button
              type="button"
              className="sd-btn"
              onClick={() => onOpenSettings('models')}
            >
              {t(language, '在设置中编辑模型', 'Configure in Settings')}
            </button>
            <button
              type="button"
              className="sd-btn is-primary"
              onClick={() => onBackToChat('kernels')}
            >
              {t(language, '在工作区中查看', 'Open workspace tab')}
            </button>
          </div>
        </header>

        {view === 'customize' ? (
          <div className="sd-connector-strip">
            <div className="sd-connector-card">
              <AppBrandIcon app="slack" theme={theme} size={20} />
              <div>
                <strong>
                  {t(language, '团队频道与外部同步', 'Channels & Webhook Sync')}
                </strong>
                <small>
                  {t(
                    language,
                    '#需求讨论 · #架构与原型 · Slack Webhook',
                    '#requirements · #architecture · Slack Webhook',
                  )}
                </small>
              </div>
              <span className="sd-pill is-success">
                {t(language, '内建实时', 'Built-in Live')}
              </span>
            </div>
            <div className="sd-connector-card">
              <AppBrandIcon app="linear" theme={theme} size={20} />
              <div>
                <strong>
                  {t(
                    language,
                    '议题追踪与独立审校',
                    'Issue Tracking & Review Gate',
                  )}
                </strong>
                <small>
                  {t(
                    language,
                    '文档锚点批注 + 代码评审风险联动',
                    'Doc anchor comments + code review risk gates',
                  )}
                </small>
              </div>
              <span className="sd-pill is-success">
                {t(language, '已启用', 'Enabled')}
              </span>
            </div>
            <div className="sd-connector-card">
              <AppBrandIcon app="figma" theme={theme} size={20} />
              <div>
                <strong>
                  {t(
                    language,
                    'Design Doc 与架构白板联动',
                    'Design Doc & Architecture Board',
                  )}
                </strong>
                <small>
                  {t(
                    language,
                    '双向绑定架构图 ↔ 结构化 Spec IR',
                    'Two-way sync between architecture graph & Spec IR',
                  )}
                </small>
              </div>
              <span className="sd-pill is-success">
                {t(language, '已就绪', 'Ready')}
              </span>
            </div>
            <div className="sd-connector-card">
              <AgentBrandIcon
                kernelId={roleRouting.reviewer}
                theme={theme}
                size={20}
              />
              <div>
                <strong>{kernelLabel(roleRouting.reviewer, language)}</strong>
                <small>
                  {t(
                    language,
                    '强制与编码角色模型物理隔离',
                    'Physically isolated from coding/builder harnesses',
                  )}
                </small>
              </div>
              <span className="sd-pill">
                {t(language, '独立审校', 'Independent Auditor')}
              </span>
            </div>
          </div>
        ) : null}

        <MountedKernelsTab
          sessionId={detail?.session.id ?? null}
          kernels={kernels}
          roleRouting={roleRouting}
          collabFeed={detail?.collabFeed ?? []}
          theme={theme}
          language={language}
          busy={busy}
          onProbeKernels={onProbeKernels}
          onUpdateRouting={onUpdateRouting}
          onPostCollab={onPostCollab}
        />
      </div>
    </section>
  );
}
