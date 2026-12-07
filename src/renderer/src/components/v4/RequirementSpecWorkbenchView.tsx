import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
} from 'react';
import type {
  RequirementSpecWorkflow,
  SpecWorkflowStatus,
} from '../../../../shared/spec-workflow.ts';
import {
  freezeSpecWorkflow,
  handoffSpecWorkflow,
  listSpecWorkflows,
  runSpecBotGroupReview,
  startSpecWorkflow,
  submitSpecDecision,
} from '../../api/specWorkflowApi.ts';
import {ProjectDocsSplitPane} from './ProjectDocsSplitPane.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import './requirement-spec-workbench.css';

export interface SpecWorkspaceOption {
  readonly label: string;
  readonly workspacePath: string;
  readonly sessionId?: string | null;
}

export interface RequirementSpecWorkbenchViewProps {
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly activeWorkspacePath: string;
  readonly activeSessionId: string | null;
  readonly workspaceOptions: readonly SpecWorkspaceOption[];
  readonly onOpenBotGroup: (groupId: string) => void;
  readonly onOpenTasks: () => void;
  readonly onBackToChat: () => void;
}

function statusLabel(status: SpecWorkflowStatus, language: StudioLang): string {
  const zh: Record<SpecWorkflowStatus, string> = {
    grounding: '摸底中',
    drafting: '草案待审',
    reviewing: '评审中',
    awaiting_human: '待你拍板',
    changes_requested: '待修订阻塞项',
    ready_to_freeze: '可冻结',
    frozen: '已冻结',
    drifted: '已漂移',
    handed_off: '已投递任务',
  };
  const en: Record<SpecWorkflowStatus, string> = {
    grounding: 'Grounding',
    drafting: 'Draft',
    reviewing: 'Reviewing',
    awaiting_human: 'Needs You',
    changes_requested: 'Changes Needed',
    ready_to_freeze: 'Ready to Freeze',
    frozen: 'Frozen',
    drifted: 'Drifted',
    handed_off: 'Handed Off',
  };
  return language === 'en' ? en[status] : zh[status];
}

function formatMinute(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

let lastSelectedSpecWorkspace = '';

export function RequirementSpecWorkbenchView({
  language,
  activeWorkspacePath,
  activeSessionId,
  workspaceOptions,
  onOpenBotGroup,
  onOpenTasks,
}: RequirementSpecWorkbenchViewProps): ReactElement {
  const [selectedWorkspace, setSelectedWorkspace] = useState(
    lastSelectedSpecWorkspace ||
      activeWorkspacePath ||
      workspaceOptions[0]?.workspacePath ||
      '',
  );
  const [subTab, setSubTab] = useState<'pipeline' | 'docs'>('pipeline');
  const [workflows, setWorkflows] = useState<RequirementSpecWorkflow[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorText, setErrorText] = useState('');
  const [noticeText, setNoticeText] = useState('');
  const [showArchivedWorkflows, setShowArchivedWorkflows] = useState(false);

  // Create form state
  const [rawRequest, setRawRequest] = useState('');
  const [changeIdDraft, setChangeIdDraft] = useState('');
  const [nonGoalsDraft, setNonGoalsDraft] = useState('');
  const [humanQuestionDraft, setHumanQuestionDraft] = useState('');

  // Resolution drafts keyed by question/finding id
  const [resolutionDrafts, setResolutionDrafts] = useState<
    Record<string, string>
  >({});

  useEffect(() => {
    if (selectedWorkspace) {
      lastSelectedSpecWorkspace = selectedWorkspace;
    } else if (activeWorkspacePath) {
      setSelectedWorkspace(activeWorkspacePath);
    }
  }, [activeWorkspacePath, selectedWorkspace]);

  const effectiveOptions = useMemo(() => {
    const map = new Map<string, SpecWorkspaceOption>();
    for (const opt of workspaceOptions) {
      if (opt.workspacePath) {
        map.set(opt.workspacePath.toLowerCase(), opt);
      }
    }
    if (selectedWorkspace && !map.has(selectedWorkspace.toLowerCase())) {
      const name =
        selectedWorkspace.split(/[\\/]/).filter(Boolean).at(-1) ||
        selectedWorkspace;
      map.set(selectedWorkspace.toLowerCase(), {
        label: name,
        workspacePath: selectedWorkspace,
        sessionId: activeSessionId,
      });
    }
    return [...map.values()];
  }, [workspaceOptions, selectedWorkspace, activeSessionId]);

  const loadList = useCallback(
    async (preferId?: string) => {
      if (!selectedWorkspace) {
        setWorkflows([]);
        return;
      }
      setLoading(true);
      setErrorText('');
      try {
        const res = await listSpecWorkflows(selectedWorkspace);
        const items = [...res.workflows];
        setWorkflows(items);
        setSelectedId(prev => {
          if (preferId && items.some(w => w.id === preferId)) return preferId;
          if (prev && items.some(w => w.id === prev)) return prev;
          return items[0]?.id ?? null;
        });
      } catch (error) {
        setErrorText(error instanceof Error ? error.message : String(error));
      } finally {
        setLoading(false);
      }
    },
    [selectedWorkspace],
  );

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const selected = useMemo(
    () => workflows.find(w => w.id === selectedId) ?? null,
    [workflows, selectedId],
  );

  const selectedSessionId = useMemo(() => {
    const matched = effectiveOptions.find(
      o => o.workspacePath.toLowerCase() === selectedWorkspace.toLowerCase(),
    );
    return matched?.sessionId ?? activeSessionId;
  }, [effectiveOptions, selectedWorkspace, activeSessionId]);

  const replaceWorkflow = (wf: RequirementSpecWorkflow) => {
    setWorkflows(prev => {
      const idx = prev.findIndex(item => item.id === wf.id);
      if (idx === -1) return [wf, ...prev];
      const next = [...prev];
      next[idx] = wf;
      return next;
    });
    setSelectedId(wf.id);
  };

  const handleStartWorkflow = async () => {
    if (!selectedWorkspace || !rawRequest.trim() || busyAction) return;
    setBusyAction('start');
    setErrorText('');
    setNoticeText('');
    try {
      const nonGoals = nonGoalsDraft
        .split('\n')
        .map(s => s.trim())
        .filter(Boolean);
      const humanDecisionsNeeded = humanQuestionDraft.trim()
        ? [
            {
              topic: t(language, '关键产品边界', 'Key Scope Decision'),
              question: humanQuestionDraft.trim(),
            },
          ]
        : undefined;
      const res = await startSpecWorkflow({
        workspacePath: selectedWorkspace,
        rawRequest: rawRequest.trim(),
        changeId: changeIdDraft.trim() || undefined,
        nonGoals: nonGoals.length > 0 ? nonGoals : undefined,
        humanDecisionsNeeded,
      });
      replaceWorkflow(res.workflow);
      setCreating(false);
      setRawRequest('');
      setChangeIdDraft('');
      setNonGoalsDraft('');
      setHumanQuestionDraft('');
      setNoticeText(
        t(
          language,
          `已完成并行摸底并在目标项目生成 6 份规格草案（docs/changes/${res.workflow.changeId}/）。`,
          `Grounded workspace and wrote 6 draft spec docs in docs/changes/${res.workflow.changeId}/.`,
        ),
      );
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunReview = async () => {
    if (!selected || busyAction) return;
    setBusyAction('review');
    setErrorText('');
    setNoticeText('');
    try {
      const res = await runSpecBotGroupReview(selected.id);
      replaceWorkflow(res.workflow);
      setNoticeText(
        t(
          language,
          `零历史 BotGroup 评审第 ${res.workflow.reviewRounds.length} 轮已完成。`,
          `Zero-history BotGroup review round ${res.workflow.reviewRounds.length} completed.`,
        ),
      );
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleResolveQuestion = async (questionId: string) => {
    if (!selected || busyAction) return;
    const answer = (resolutionDrafts[questionId] ?? '').trim();
    if (!answer) return;
    setBusyAction(`q:${questionId}`);
    setErrorText('');
    try {
      const res = await submitSpecDecision(selected.id, {
        answers: {[questionId]: answer},
        confirmSpec: true,
      });
      replaceWorkflow(res.workflow);
      setResolutionDrafts(prev => ({...prev, [questionId]: ''}));
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleResolveFinding = async (findingId: string) => {
    if (!selected || busyAction) return;
    const resolution = (resolutionDrafts[findingId] ?? '').trim();
    if (!resolution) return;
    setBusyAction(`f:${findingId}`);
    setErrorText('');
    try {
      const res = await submitSpecDecision(selected.id, {
        resolveFindings: {[findingId]: resolution},
        confirmSpec: true,
      });
      replaceWorkflow(res.workflow);
      setResolutionDrafts(prev => ({...prev, [findingId]: ''}));
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleFreeze = async () => {
    if (!selected || busyAction) return;
    setBusyAction('freeze');
    setErrorText('');
    setNoticeText('');
    try {
      const res = await freezeSpecWorkflow(selected.id);
      replaceWorkflow(res.workflow);
      setNoticeText(
        t(
          language,
          `规格变更包已冻结并写入 SHA-256 校验清单（${res.workflow.freezeManifest?.files.length ?? 6} 份文档）。`,
          `Change package frozen with SHA-256 digest manifest (${res.workflow.freezeManifest?.files.length ?? 6} files).`,
        ),
      );
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleHandoff = async () => {
    if (!selected || busyAction) return;
    setBusyAction('handoff');
    setErrorText('');
    setNoticeText('');
    try {
      const res = await handoffSpecWorkflow(selected.id, selectedSessionId);
      replaceWorkflow(res.workflow);
      setNoticeText(
        t(
          language,
          `已投递至 Tasks 活文档：新建 ${res.createdCount} 项，复用 ${res.reusedCount} 项。`,
          `Handed off to Living Tasks: ${res.createdCount} created, ${res.reusedCount} reused.`,
        ),
      );
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const openBlockingCount =
    selected?.critiqueFindings.filter(
      f => f.severity === 'blocking' && f.status === 'open',
    ).length ?? 0;
  const openHumanCount =
    selected?.openQuestions.filter(q => q.requiresHuman && q.status === 'open')
      .length ?? 0;
  const canFreeze =
    Boolean(selected) &&
    openBlockingCount === 0 &&
    openHumanCount === 0 &&
    (selected?.reviewRounds.length ?? 0) > 0 &&
    selected?.consistencyReport?.ok === true;
  const canHandoff =
    Boolean(selected?.freezeManifest) && selected?.integrity?.ok === true;

  return (
    <div className="rsw-shell" data-testid="requirement-spec-workbench">
      <header className="rsw-header">
        <div className="rsw-header-left">
          <h1 className="rsw-title">
            {t(language, '需求与规格闭环', 'Requirement to Spec')}
          </h1>
          <select
            className="rsw-project-select"
            data-testid="rsw-workspace-select"
            aria-label={t(language, '目标项目工作区', 'Target workspace')}
            value={selectedWorkspace}
            onChange={e => {
              setSelectedWorkspace(e.currentTarget.value);
              setCreating(false);
            }}
          >
            {effectiveOptions.map(opt => (
              <option key={opt.workspacePath} value={opt.workspacePath}>
                {opt.label}
              </option>
            ))}
          </select>
          <div className="rsw-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'pipeline'}
              className={`rsw-tab ${subTab === 'pipeline' ? 'is-active' : ''}`}
              data-testid="rsw-tab-pipeline"
              onClick={() => setSubTab('pipeline')}
            >
              {t(language, '闭环推进', 'Pipeline')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'docs'}
              className={`rsw-tab ${subTab === 'docs' ? 'is-active' : ''}`}
              data-testid="rsw-tab-docs"
              onClick={() => setSubTab('docs')}
            >
              {t(language, '项目规格文档', 'Workspace Docs')}
            </button>
          </div>
        </div>

        <div className="rsw-header-actions">
          <button
            type="button"
            className="rsw-btn"
            onClick={() => void loadList(selectedId ?? undefined)}
            disabled={loading || !selectedWorkspace}
          >
            {t(language, '刷新', 'Refresh')}
          </button>
          <button
            type="button"
            className="rsw-btn is-primary"
            data-testid="rsw-new-workflow-btn"
            disabled={!selectedWorkspace}
            onClick={() => {
              setSubTab('pipeline');
              setCreating(true);
            }}
          >
            {t(language, '新建需求规格', 'New Spec Change')}
          </button>
        </div>
      </header>

      {subTab === 'docs' ? (
        <div className="rsw-docs-wrap" data-testid="rsw-docs-pane">
          {selectedWorkspace ? (
            <ProjectDocsSplitPane
              workspacePath={selectedWorkspace}
              language={language}
            />
          ) : (
            <div className="rsw-empty">
              {t(
                language,
                '请先在左侧打开或选择一个目标项目工作区。',
                'Select a target project workspace first.',
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="rsw-body">
          <aside className="rsw-list-pane">
            <div className="rsw-list-head">
              <span>{t(language, '变更规格包', 'Spec Changes')}</span>
              <span>{workflows.length}</span>
            </div>
            <div className="rsw-list-scroll">
              {(() => {
                const primaryList = workflows.filter(
                  (wf, idx) =>
                    idx === 0 ||
                    wf.status === 'handed_off' ||
                    wf.status === 'frozen' ||
                    wf.status === 'awaiting_human' ||
                    wf.status === 'reviewing',
                );
                const visibleList =
                  showArchivedWorkflows || primaryList.length === 0
                    ? workflows
                    : primaryList;
                const hiddenCount = workflows.length - primaryList.length;
                return (
                  <>
                    {visibleList.map(wf => (
                      <button
                        key={wf.id}
                        type="button"
                        className={`rsw-wf-item ${!creating && wf.id === selectedId ? 'is-selected' : ''}`}
                        data-testid={`rsw-wf-item-${wf.changeId}`}
                        onClick={() => {
                          setCreating(false);
                          setSelectedId(wf.id);
                        }}
                      >
                        <div className="rsw-wf-item-top">
                          <span className="rsw-wf-change">{wf.changeId}</span>
                          <span
                            className={`rsw-pill ${wf.status === 'frozen' || wf.status === 'handed_off' ? 'is-ok' : wf.status === 'drifted' || wf.status === 'changes_requested' ? 'is-warn' : ''}`}
                          >
                            {statusLabel(wf.status, language)}
                          </span>
                        </div>
                        <div className="rsw-wf-req">{wf.rawRequest}</div>
                        <div className="rsw-wf-meta">
                          <span>{wf.projectName}</span>
                          <span>{formatMinute(wf.updatedAt)}</span>
                        </div>
                      </button>
                    ))}
                    {hiddenCount > 0 ? (
                      <button
                        type="button"
                        className="rsw-btn"
                        style={{
                          width: '100%',
                          marginTop: '0.35rem',
                          fontSize: '0.78rem',
                        }}
                        onClick={() => setShowArchivedWorkflows(prev => !prev)}
                      >
                        {showArchivedWorkflows
                          ? t(
                              language,
                              `隐藏历史/草稿重试 (${hiddenCount})`,
                              `Hide older drafts (${hiddenCount})`,
                            )
                          : t(
                              language,
                              `显示历史/草稿重试 (${hiddenCount})`,
                              `Show older drafts (${hiddenCount})`,
                            )}
                      </button>
                    ) : null}
                  </>
                );
              })()}
              {!loading && workflows.length === 0 ? (
                <div className="rsw-empty">
                  <span>
                    {t(
                      language,
                      '当前项目还没有需求规格工作流。',
                      'No spec workflows yet for this workspace.',
                    )}
                  </span>
                </div>
              ) : null}
            </div>
          </aside>

          <main className="rsw-detail-pane">
            {errorText ? (
              <div className="rsw-error-banner" role="alert">
                {errorText}
              </div>
            ) : null}
            {noticeText ? (
              <div className="rsw-error-banner">{noticeText}</div>
            ) : null}

            {creating ? (
              <section
                className="rsw-card rsw-create-form"
                data-testid="rsw-create-form"
              >
                <div className="rsw-card-head">
                  <h2 className="rsw-card-title">
                    {t(
                      language,
                      '启动新的需求到规格闭环',
                      'Start New Requirement-to-Spec Change',
                    )}
                  </h2>
                </div>
                <p className="rsw-card-sub">
                  {t(
                    language,
                    `将对 ${selectedWorkspace} 运行并行只读摸底，并在目标项目 docs/changes/ 下生成 6 份结构化规格草案。`,
                    `Runs parallel read-only grounding on ${selectedWorkspace} and writes 6 draft spec docs under docs/changes/.`,
                  )}
                </p>
                <label className="rsw-field">
                  <span>{t(language, '原始需求描述', 'Raw requirement')}</span>
                  <textarea
                    className="rsw-textarea"
                    data-testid="rsw-input-request"
                    value={rawRequest}
                    placeholder={t(
                      language,
                      '例如：为磁盘扫描增加 30 秒超时保护和 SQLite 断点续扫',
                      'e.g. Add 30s scan timeout and SQLite resume checkpoint',
                    )}
                    onChange={e => setRawRequest(e.currentTarget.value)}
                  />
                </label>
                <label className="rsw-field">
                  <span>
                    {t(
                      language,
                      '变更 ID（可选，自动生成）',
                      'Change ID (optional)',
                    )}
                  </span>
                  <input
                    type="text"
                    className="rsw-input"
                    data-testid="rsw-input-change-id"
                    value={changeIdDraft}
                    placeholder="chg-scan-timeout"
                    onChange={e => setChangeIdDraft(e.currentTarget.value)}
                  />
                </label>
                <label className="rsw-field">
                  <span>
                    {t(
                      language,
                      '非目标边界（每行一条，可选）',
                      'Non-goals (one per line, optional)',
                    )}
                  </span>
                  <textarea
                    className="rsw-textarea"
                    value={nonGoalsDraft}
                    placeholder={t(
                      language,
                      '不改动现有扫描排序算法\n不引入新外部依赖',
                      'No changes to existing sort algorithm',
                    )}
                    onChange={e => setNonGoalsDraft(e.currentTarget.value)}
                  />
                </label>
                <label className="rsw-field">
                  <span>
                    {t(
                      language,
                      '需人类拍板的待决问题（可选）',
                      'Open human decision question (optional)',
                    )}
                  </span>
                  <input
                    type="text"
                    className="rsw-input"
                    value={humanQuestionDraft}
                    placeholder={t(
                      language,
                      '例如：默认超时设为 30s 还是 60s？',
                      'e.g. Default timeout 30s or 60s?',
                    )}
                    onChange={e => setHumanQuestionDraft(e.currentTarget.value)}
                  />
                </label>
                <div className="rsw-header-actions">
                  <button
                    type="button"
                    className="rsw-btn"
                    onClick={() => setCreating(false)}
                  >
                    {t(language, '取消', 'Cancel')}
                  </button>
                  <button
                    type="button"
                    className="rsw-btn is-primary"
                    data-testid="rsw-submit-create"
                    disabled={!rawRequest.trim() || busyAction === 'start'}
                    onClick={() => void handleStartWorkflow()}
                  >
                    {busyAction === 'start'
                      ? t(language, '摸底并生成草案中…', 'Grounding…')
                      : t(language, '并行摸底并生成草案', 'Ground & Draft')}
                  </button>
                </div>
              </section>
            ) : selected ? (
              <>
                <div className="rsw-card-head">
                  <div>
                    <h2 className="rsw-card-title">{selected.rawRequest}</h2>
                    <p className="rsw-card-sub">
                      {selected.projectName} ·{' '}
                      <code>docs/changes/{selected.changeId}/</code>
                    </p>
                  </div>
                  <span
                    className={`rsw-pill ${selected.status === 'frozen' || selected.status === 'handed_off' ? 'is-ok' : 'is-warn'}`}
                    data-testid="rsw-selected-status"
                  >
                    {statusLabel(selected.status, language)}
                  </span>
                </div>

                {/* 4-Stage Progress Bar */}
                <section className="rsw-stepper" data-testid="rsw-stepper">
                  <div className="rsw-step is-done">
                    <span className="rsw-step-kicker">01</span>
                    <span className="rsw-step-label">
                      {t(language, '并行代码库摸底', 'Parallel Grounding')}
                    </span>
                    <span className="rsw-step-sub">
                      {selected.grounding.evidenceItems.length}{' '}
                      {t(language, '条事实证据', 'facts')} ·{' '}
                      {selected.grounding.durationMs}ms
                    </span>
                  </div>
                  <div
                    className={`rsw-step ${selected.reviewRounds.length > 0 && openBlockingCount === 0 ? 'is-done' : ''}`}
                  >
                    <span className="rsw-step-kicker">02</span>
                    <span className="rsw-step-label">
                      {t(language, '零历史 BotGroup 评审', 'BotGroup Review')}
                    </span>
                    <span className="rsw-step-sub">
                      {selected.reviewRounds.length}{' '}
                      {t(language, '轮', 'round(s)')} · {openBlockingCount}{' '}
                      {t(language, '阻塞项', 'blocking')}
                    </span>
                  </div>
                  <div
                    className={`rsw-step ${selected.freezeManifest && selected.integrity?.ok ? 'is-done' : ''}`}
                  >
                    <span className="rsw-step-kicker">03</span>
                    <span className="rsw-step-label">
                      {t(language, '冻结 6 件套规格包', 'Freeze Package')}
                    </span>
                    <span className="rsw-step-sub">
                      {selected.integrity
                        ? selected.integrity.status
                        : selected.consistencyReport?.ok
                          ? 'Gate PASS'
                          : 'Pending'}
                    </span>
                  </div>
                  <div
                    className={`rsw-step ${selected.handedOffTaskIds.length > 0 ? 'is-done' : ''}`}
                  >
                    <span className="rsw-step-kicker">04</span>
                    <span className="rsw-step-label">
                      {t(language, '投递 Tasks 活文档', 'Handoff to Tasks')}
                    </span>
                    <span className="rsw-step-sub">
                      {selected.handedOffTaskIds.length}{' '}
                      {t(language, '项任务', 'task(s)')}
                    </span>
                  </div>
                </section>

                {/* Step 1: Grounding Evidence (collapsed by default to keep human-actionable items first) */}
                <section className="rsw-card" data-testid="rsw-grounding-card">
                  <details>
                    <summary
                      className="rsw-card-head"
                      style={{cursor: 'pointer', listStyle: 'none'}}
                    >
                      <h3 className="rsw-card-title">
                        {t(
                          language,
                          `1. 代码库摸底证据 (${selected.grounding.evidenceItems.length} 项 · ${selected.grounding.durationMs}ms)`,
                          `1. Codebase Grounding (${selected.grounding.evidenceItems.length} items · ${selected.grounding.durationMs}ms)`,
                        )}
                      </h3>
                      <div className="rsw-header-actions">
                        <span className="rsw-pill">
                          {selected.grounding.probes.testsAndVcs.isGitRepo
                            ? `Git · ${selected.grounding.probes.testsAndVcs.branch ?? 'HEAD'}`
                            : t(
                                language,
                                '普通目录工作区',
                                'Non-Git workspace',
                              )}
                        </span>
                        <button
                          type="button"
                          className="rsw-btn"
                          onClick={e => {
                            e.preventDefault();
                            setSubTab('docs');
                          }}
                        >
                          {t(language, '查看规格文档', 'View Spec Docs')}
                        </button>
                      </div>
                    </summary>
                    <div
                      className="rsw-evidence-list"
                      style={{marginTop: '0.65rem'}}
                    >
                      {selected.grounding.evidenceItems.map(ev => (
                        <div key={ev.id} className="rsw-evidence-item">
                          <div className="rsw-evidence-path">
                            {ev.id} · {ev.category} · {ev.path}
                          </div>
                          <div>{ev.summary}</div>
                        </div>
                      ))}
                    </div>
                    {selected.grounding.risks.length > 0 ? (
                      <div className="rsw-card-sub">
                        {t(language, '识别风险：', 'Risks: ')}
                        {selected.grounding.risks.join(' / ')}
                      </div>
                    ) : null}
                  </details>
                </section>

                {/* Step 2: Zero-History BotGroup Cross-Vendor Review */}
                <section className="rsw-card" data-testid="rsw-review-card">
                  <div className="rsw-card-head">
                    <div>
                      <h3 className="rsw-card-title">
                        {t(
                          language,
                          '2. 零历史跨模型 BotGroup 批判评审',
                          '2. Zero-History Cross-Vendor BotGroup Review',
                        )}
                      </h3>
                      <p className="rsw-card-sub">
                        {selected.reviewRounds.length > 0
                          ? t(
                              language,
                              `已执行 ${selected.reviewRounds.length} 轮评审，最近一轮：${selected.reviewRounds.at(-1)?.outcome}（${selected.reviewRounds.at(-1)?.crossVendor ? '跨厂商模型' : '单厂商模型'}）。`,
                              `${selected.reviewRounds.length} round(s) completed; latest: ${selected.reviewRounds.at(-1)?.outcome} (${selected.reviewRounds.at(-1)?.crossVendor ? 'cross-vendor' : 'single-vendor'}).`,
                            )
                          : t(
                              language,
                              '在隔离的 BotGroup 房间内点名独立审校、架构与 QA Bot 盲审当前草案。',
                              'Invoke critic, architect, and QA bots inside an isolated BotGroup room.',
                            )}
                      </p>
                    </div>
                    <div className="rsw-header-actions">
                      {selected.reviewGroupId ? (
                        <button
                          type="button"
                          className="rsw-btn"
                          data-testid="rsw-open-review-group"
                          onClick={() =>
                            onOpenBotGroup(selected.reviewGroupId!)
                          }
                        >
                          {t(language, '打开评审群聊', 'Open Review Room')}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="rsw-btn is-primary"
                        data-testid="rsw-run-review-btn"
                        disabled={busyAction !== null}
                        onClick={() => void handleRunReview()}
                      >
                        {busyAction === 'review'
                          ? t(language, '评审执行中…', 'Reviewing…')
                          : selected.reviewRounds.length > 0
                            ? t(
                                language,
                                '发起新一轮复审',
                                'Run Next Review Round',
                              )
                            : t(
                                language,
                                '发起零历史评审',
                                'Start BotGroup Review',
                              )}
                      </button>
                    </div>
                  </div>

                  {/* Open Questions & Critique Findings */}
                  {selected.openQuestions.length > 0 ? (
                    <div
                      style={{display: 'flex', flexDirection: 'column', gap: 8}}
                    >
                      {selected.openQuestions.map(q => (
                        <div key={q.id} className="rsw-finding-row">
                          <div className="rsw-finding-top">
                            <strong>
                              {q.id} · {q.topic}
                            </strong>
                            <span className="rsw-pill">
                              {q.status === 'resolved'
                                ? t(language, '已裁决', 'Resolved')
                                : t(language, '待拍板', 'Open')}
                            </span>
                          </div>
                          <div>{q.question}</div>
                          {q.status === 'resolved' ? (
                            <div className="rsw-card-sub">→ {q.resolution}</div>
                          ) : (
                            <div className="rsw-inline-form">
                              <input
                                type="text"
                                className="rsw-input"
                                value={resolutionDrafts[q.id] ?? ''}
                                placeholder={t(
                                  language,
                                  '输入你的裁决结论…',
                                  'Enter your decision…',
                                )}
                                onChange={e =>
                                  setResolutionDrafts(prev => ({
                                    ...prev,
                                    [q.id]: e.currentTarget.value,
                                  }))
                                }
                              />
                              <button
                                type="button"
                                className="rsw-btn"
                                disabled={
                                  !(resolutionDrafts[q.id] ?? '').trim() ||
                                  busyAction !== null
                                }
                                onClick={() => void handleResolveQuestion(q.id)}
                              >
                                {t(language, '提交裁决', 'Resolve')}
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {selected.critiqueFindings.length > 0 ? (
                    <div
                      style={{display: 'flex', flexDirection: 'column', gap: 8}}
                    >
                      {selected.critiqueFindings.map(f => (
                        <div key={f.id} className="rsw-finding-row">
                          <div className="rsw-finding-top">
                            <span>
                              <strong>[{f.severity.toUpperCase()}]</strong>{' '}
                              {f.id} · {f.authorBotName} ({f.modelLabel}) ·{' '}
                              <code>{f.targetDoc}</code>
                            </span>
                            <span className="rsw-pill">{f.status}</span>
                          </div>
                          <div>{f.summary}</div>
                          {f.status === 'resolved' ? (
                            <div className="rsw-card-sub">→ {f.resolution}</div>
                          ) : (
                            <div className="rsw-inline-form">
                              <input
                                type="text"
                                className="rsw-input"
                                value={resolutionDrafts[f.id] ?? ''}
                                placeholder={t(
                                  language,
                                  '记录修订方式并关闭此项…',
                                  'Record fix to resolve finding…',
                                )}
                                onChange={e =>
                                  setResolutionDrafts(prev => ({
                                    ...prev,
                                    [f.id]: e.currentTarget.value,
                                  }))
                                }
                              />
                              <button
                                type="button"
                                className="rsw-btn"
                                disabled={
                                  !(resolutionDrafts[f.id] ?? '').trim() ||
                                  busyAction !== null
                                }
                                onClick={() => void handleResolveFinding(f.id)}
                              >
                                {t(language, '标记解决', 'Resolve')}
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </section>

                {/* Step 3 & 4: Freeze & Handoff */}
                <section className="rsw-card" data-testid="rsw-freeze-card">
                  <div className="rsw-card-head">
                    <div>
                      <h3 className="rsw-card-title">
                        {t(
                          language,
                          '3. 目标项目规格变更包冻结与任务投递',
                          '3. Target-Project Change Package Freeze & Handoff',
                        )}
                      </h3>
                      <p className="rsw-card-sub">
                        {selected.consistencyReport?.summary ?? 'Pending'}
                        {selected.integrity
                          ? ` · ${selected.integrity.summary}`
                          : ''}
                      </p>
                    </div>
                    <div className="rsw-header-actions">
                      <button
                        type="button"
                        className="rsw-btn"
                        onClick={() => setSubTab('docs')}
                      >
                        {t(language, '查看文档源码', 'Inspect Docs')}
                      </button>
                      <button
                        type="button"
                        className={`rsw-btn ${!canHandoff ? 'is-primary' : ''}`}
                        data-testid="rsw-freeze-btn"
                        disabled={!canFreeze || busyAction !== null}
                        onClick={() => void handleFreeze()}
                      >
                        {busyAction === 'freeze'
                          ? t(language, '冻结中…', 'Freezing…')
                          : selected.status === 'drifted'
                            ? t(language, '重新冻结规格包', 'Re-Freeze Package')
                            : canHandoff
                              ? t(
                                  language,
                                  '已冻结（重新校验）',
                                  'Frozen (Re-Verify)',
                                )
                              : t(
                                  language,
                                  '冻结 6 件套规格包',
                                  'Freeze Package',
                                )}
                      </button>
                      <button
                        type="button"
                        className={`rsw-btn ${canHandoff && selected.handedOffTaskIds.length === 0 ? 'is-primary' : ''}`}
                        data-testid="rsw-handoff-btn"
                        disabled={!canHandoff || busyAction !== null}
                        onClick={() => void handleHandoff()}
                      >
                        {busyAction === 'handoff'
                          ? t(language, '投递中…', 'Handing off…')
                          : t(
                              language,
                              '投递到 Tasks 活文档',
                              'Handoff to Tasks',
                            )}
                      </button>
                      {selected.handedOffTaskIds.length > 0 ? (
                        <button
                          type="button"
                          className="rsw-btn is-primary"
                          data-testid="rsw-open-tasks-btn"
                          onClick={onOpenTasks}
                        >
                          {t(language, '打开 Tasks 查看', 'Open in Tasks')}
                        </button>
                      ) : null}
                    </div>
                  </div>

                  <div className="rsw-doc-grid">
                    {selected.generatedFiles.map(rel => {
                      const digest = selected.freezeManifest?.files.find(
                        f => f.relPath === rel,
                      );
                      return (
                        <div key={rel} className="rsw-doc-chip">
                          <span>{rel}</span>
                          <span className="rsw-doc-sha">
                            {digest
                              ? `sha256:${digest.sha256.slice(0, 14)}…`
                              : t(language, '草案（未冻结）', 'draft')}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </section>
              </>
            ) : (
              <div className="rsw-empty">
                <p>
                  {t(
                    language,
                    '点击右上角「新建需求规格」，从并行代码库摸底 → 零历史跨模型评审 → 冻结 6 件套规格包 → 投递至连续活文档任务全链路推进。',
                    'Click "New Spec Change" to run parallel grounding, zero-history BotGroup review, SHA-256 package freeze, and idempotent Living Tasks handoff.',
                  )}
                </p>
                <button
                  type="button"
                  className="rsw-btn is-primary"
                  disabled={!selectedWorkspace}
                  onClick={() => setCreating(true)}
                >
                  {t(language, '新建需求规格', 'New Spec Change')}
                </button>
              </div>
            )}
          </main>
        </div>
      )}
    </div>
  );
}
