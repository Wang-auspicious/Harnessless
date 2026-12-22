import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
} from 'react';
import {
  buildOverviewExecutionFlow,
  nodeAcceptanceLabel,
  sessionPlanToParsedTasksMd,
  buildTaskDrilldownFlow,
  type FlowCardNode,
  type FlowNodeRunLogEntry,
  type FlowPlanLike,
  type ParsedTasksMdResult,
} from '../../../../main/orchestration/spec-task-graph.ts';
import type {ChangeExecutionLedger} from '../../../../shared/execution-ledger.ts';
import type {TwinWorkflowGraph} from '../../../../shared/twin-checkpoint-types.ts';
import type {SessionPlanView} from '../../../../shared/session-plan-types.ts';
import {v4Fetch} from '../../api/v4-client.ts';
import type {UnifiedThreadProjection} from '../../api/v4-types.ts';
import {ListChecks} from 'lucide-react';
import {AgentBrandIcon} from './AgentAvatar.tsx';
import type {DrawerTaskItem} from './CenterEdgeTaskDrawer.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {MpMarkdown} from './MpMarkdown.tsx';
import {WorkspaceSource} from './WorkspaceSource.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import './workspace-file-browser.css';
import './workspace-file-wrap.css';
import './execution-flow-canvas.css';

export interface ExecutionFlowCanvasProps {
  readonly sessionId?: string;
  readonly sessionTitle: string;
  readonly liveThreads: readonly UnifiedThreadProjection[];
  readonly sessionPlan?: SessionPlanView | null;
  readonly activePlan?: FlowPlanLike | null;
  readonly twinGraph?: TwinWorkflowGraph | null;
  readonly parsedTasksMd?: ParsedTasksMdResult | null;
  readonly focusedNodeId?: string | null;
  readonly focusedTask?: DrawerTaskItem | null;
  readonly consistencyStatus?: {
    readonly ok: boolean;
    readonly staleCount: number;
    readonly summary: string;
  } | null;
  readonly theme: 'light' | 'dark';
  readonly language: StudioLang;
  readonly busy?: boolean;
  readonly onSelectLiveThread?: (thread: UnifiedThreadProjection) => void;
  readonly onRollbackCheckpoint?: (checkpointId: string) => Promise<void>;
  readonly onRetryTask?: (taskId: string) => Promise<void>;
  readonly onOpenDocs?: () => void;
  readonly onClearFocusedTask?: () => void;
}

const CARD_W = 228;
const CARD_H = 112;
const COL_GAP = 94;
const ROW_GAP = 38;
const PAD_X = 28;
const PAD_Y = 38;

function nodePos(node: FlowCardNode): {x: number; y: number} {
  return {
    x: PAD_X + node.col * (CARD_W + COL_GAP),
    y: PAD_Y + node.row * (CARD_H + ROW_GAP),
  };
}

function edgePath(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
): {d: string; midX: number; midY: number} {
  if (tx - sx > COL_GAP || tx <= sx) {
    const gap = Math.min(PAD_X, COL_GAP / 4);
    const routeY = Math.min(sy, ty) - CARD_H / 2 - ROW_GAP / 2;
    const start = sx + gap,
      end = tx - gap;
    return {
      d: `M ${sx} ${sy} H ${start} V ${routeY} H ${end} V ${ty} H ${tx}`,
      midX: (start + end) / 2,
      midY: routeY - 6,
    };
  }
  if (Math.abs(sy - ty) < 4) {
    return {
      d: `M ${sx} ${sy} L ${tx} ${ty}`,
      midX: (sx + tx) / 2,
      midY: sy - 9,
    };
  }
  const midX = sx + Math.round((tx - sx) * 0.45);
  const r = Math.min(12, Math.abs(ty - sy) / 2, Math.abs(tx - sx) / 3);
  const down = ty > sy;
  const d = down
    ? `M ${sx} ${sy} L ${midX - r} ${sy} Q ${midX} ${sy} ${midX} ${sy + r} L ${midX} ${ty - r} Q ${midX} ${ty} ${midX + r} ${ty} L ${tx} ${ty}`
    : `M ${sx} ${sy} L ${midX - r} ${sy} Q ${midX} ${sy} ${midX} ${sy - r} L ${midX} ${ty + r} Q ${midX} ${ty} ${midX + r} ${ty} L ${tx} ${ty}`;
  return {
    d,
    midX: midX + (tx - midX) * 0.48,
    midY: ty - 9,
  };
}

const SPLIT_RATIO_STORAGE_KEY = 'harnessless.eflow.dagRatio';

function parseFrontmatter(markdown: string): {
  readonly fields: readonly {readonly key: string; readonly value: string}[];
  readonly body: string;
} {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return {fields: [], body: markdown};
  const fields: {readonly key: string; readonly value: string}[] = [];
  for (const line of match[1]!.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const rawVal = line
      .slice(idx + 1)
      .trim()
      .replace(/^["']|["']$/g, '');
    if (key && rawVal && rawVal !== 'none') {
      fields.push({key, value: rawVal});
    }
  }
  return {fields, body: match[2]!.trimStart()};
}

function buildNodeMarkdownSummary(
  node: FlowCardNode | null,
  focusedTask: DrawerTaskItem | null,
  language: StudioLang,
): string {
  if (focusedTask) return focusedTask.markdown;
  if (!node) {
    return t(
      language,
      '在上方点击任意节点，或从中间栏右侧抽屉点选 `x.x.x` 任务查看规格摘要。',
      'Click any node above or pick an `x.x.x` task from the right-edge drawer to inspect its Markdown summary.',
    );
  }
  const lines = [
    '---',
    `node: "${node.id}"`,
    `stage: "${node.stageLabel.replace(/"/g, '\\"')}"`,
    `status: "${node.status}"`,
    `duration: "${node.durationLabel.replace(/"/g, '\\"')}"`,
    ...(node.subtitle
      ? [`executor: "${node.subtitle.replace(/"/g, '\\"')}"`]
      : []),
    '---',
    '',
    `# ${node.title}`,
    '',
    `| ${t(language, '字段', 'Field')} | ${t(language, '内容', 'Value')} |`,
    '| --- | --- |',
    `| **${t(language, '阶段', 'Stage')}** | \`${node.stageLabel}\` |`,
    `| **${t(language, '状态', 'Status')}** | \`${node.status}\` |`,
    `| **${t(language, '耗时', 'Duration')}** | ${node.durationLabel} |`,
    ...(node.subtitle
      ? [`| **${t(language, '执行体', 'Executor')}** | \`${node.subtitle}\` |`]
      : []),
  ];
  if (node.description?.trim()) {
    lines.push(
      '',
      `## ${t(language, '任务说明', 'Description')}`,
      '',
      node.description.trim(),
    );
  }
  if (node.inputRows.length > 0) {
    lines.push('', `## ${t(language, '输入契约', 'Inputs')}`, '');
    for (const r of node.inputRows.slice(0, 6)) {
      lines.push(`- **${r.key}**: ${r.value}`);
    }
  }
  if (node.outputRows.length > 0) {
    lines.push('', `## ${t(language, '交付摘要', 'Output Summary')}`, '');
    for (const r of node.outputRows.slice(0, 6)) {
      lines.push(`- **${r.key}**: ${r.value}`);
    }
  }
  return lines.join('\n');
}

export function ExecutionFlowCanvas({
  sessionId,
  sessionTitle,
  liveThreads,
  sessionPlan = null,
  activePlan = null,
  twinGraph = null,
  parsedTasksMd = null,
  focusedNodeId = null,
  focusedTask = null,
  consistencyStatus = null,
  theme,
  language,
  busy = false,
  onSelectLiveThread,
  onRollbackCheckpoint,
  onRetryTask,
  onOpenDocs,
  onClearFocusedTask,
}: ExecutionFlowCanvasProps): ReactElement {
  const [drillNodeId, setDrillNodeId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    focusedNodeId,
  );
  const [inspectorTab, setInspectorTab] = useState<
    'summary' | 'logs' | 'input' | 'output' | 'diff'
  >('summary');
  const [logScope, setLogScope] = useState<'node' | 'all'>('node');
  const [logFilter, setLogFilter] = useState<'all' | 'repair' | 'ci' | 'pass'>(
    'all',
  );
  const [mdViewMode, setMdViewMode] = useState<'rendered' | 'raw'>('rendered');
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
  const [inspectorMaximized, setInspectorMaximized] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);
  const [dagRatio, setDagRatio] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(SPLIT_RATIO_STORAGE_KEY));
      if (Number.isFinite(saved) && saved >= 0.2 && saved <= 0.72) {
        return saved;
      }
    } catch {
      // ignore storage failure
    }
    return 0.36;
  });
  const rootRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(0.88);
  const [rollbackNotice, setRollbackNotice] = useState<string | null>(null);

  const handleSplitterMouseDown = (
    e: ReactMouseEvent<HTMLDivElement>,
  ): void => {
    e.preventDefault();
    const rootEl = rootRef.current;
    if (!rootEl) return;
    const rect = rootEl.getBoundingClientRect();
    const usableHeight = Math.max(240, rect.height - 44);
    const onMove = (ev: MouseEvent) => {
      const y = ev.clientY - rect.top - 44;
      const ratio = Math.min(0.72, Math.max(0.2, y / usableHeight));
      setDagRatio(ratio);
      setInspectorMaximized(false);
      setInspectorCollapsed(false);
      try {
        localStorage.setItem(SPLIT_RATIO_STORAGE_KEY, ratio.toFixed(3));
      } catch {
        // ignore
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const [executionLedger, setExecutionLedger] =
    useState<ChangeExecutionLedger | null>(null);

  useEffect(() => {
    if (!sessionId) {
      setExecutionLedger(null);
      return;
    }
    let cancelled = false;
    setExecutionLedger(null);
    void v4Fetch<{ledger: ChangeExecutionLedger | null}>(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/execution-ledger`,
    )
      .then(res => {
        if (!cancelled)
          setExecutionLedger(
            res.ledger &&
              (!sessionPlan?.changeId ||
                sessionPlan.changeId === res.ledger.changeId)
              ? res.ledger
              : null,
          );
      })
      .catch(() => {
        if (!cancelled) setExecutionLedger(null);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, sessionPlan?.changeId]);

  const effectiveParsedTasksMd = useMemo(
    () => parsedTasksMd ?? sessionPlanToParsedTasksMd(sessionPlan),
    [parsedTasksMd, sessionPlan],
  );

  const flowInput = useMemo(
    () => ({
      sessionTitle,
      liveThreads,
      activePlan,
      twinGraph,
      parsedTasksMd: effectiveParsedTasksMd,
      executionLedger,
      language,
    }),
    [
      sessionTitle,
      liveThreads,
      activePlan,
      twinGraph,
      effectiveParsedTasksMd,
      executionLedger,
      language,
    ],
  );

  const overview = useMemo(
    () => buildOverviewExecutionFlow(flowInput),
    [flowInput],
  );

  // Archived plans and document writers are outside the current execution graph.
  const drawerPreview =
    focusedTask?.historyId || focusedTask?.phaseCode === 'DOC'
      ? focusedTask
      : null;

  useEffect(() => {
    if (focusedTask) {
      setDrillNodeId(null);
      setInspectorTab('summary');
      setInspectorCollapsed(false);
      if (drawerPreview) {
        setSelectedNodeId(null);
        return;
      }
      const matchedNode = overview.nodes.find(
        n =>
          n.linkedTaskId === focusedTask.id ||
          n.linkedThreadId === focusedTask.id,
      );
      if (matchedNode) {
        setSelectedNodeId(matchedNode.id);
      } else {
        const child = effectiveParsedTasksMd?.tasks.find(
          t => t.id === focusedTask.id,
        );
        if (child?.parentId) {
          setDrillNodeId('md:' + child.parentId);
          setSelectedNodeId('sub:' + child.id);
        }
      }
    }
  }, [focusedTask, drawerPreview, overview.nodes, effectiveParsedTasksMd]);

  const activeLevel = useMemo(() => {
    if (drillNodeId && overview.nodes.some(n => n.id === drillNodeId)) {
      return buildTaskDrilldownFlow(overview, drillNodeId, flowInput);
    }
    return overview;
  }, [drillNodeId, overview, flowInput]);

  const effectiveSelectedId = drawerPreview
    ? null
    : ((selectedNodeId && activeLevel.nodes.some(n => n.id === selectedNodeId)
        ? selectedNodeId
        : activeLevel.nodes[0]?.id) ?? null);

  const selectedNode =
    activeLevel.nodes.find(n => n.id === effectiveSelectedId) ?? null;

  const canvasDims = useMemo(() => {
    let maxCol = 0;
    let maxRow = 0;
    for (const n of activeLevel.nodes) {
      if (n.col > maxCol) maxCol = n.col;
      if (n.row > maxRow) maxRow = n.row;
    }
    return {
      width: Math.max(
        680,
        PAD_X * 2 + (maxCol + 1) * CARD_W + maxCol * COL_GAP + 40,
      ),
      height: Math.max(
        260,
        PAD_Y * 2 + (maxRow + 1) * CARD_H + maxRow * ROW_GAP + 48,
      ),
    };
  }, [activeLevel.nodes]);

  const nodeById = useMemo(
    () => new Map(activeLevel.nodes.map(n => [n.id, n])),
    [activeLevel.nodes],
  );

  const selectedTask = sessionPlan?.phases
    .flatMap(p => p.tasks)
    .find(t => t.id === selectedNode?.linkedTaskId);
  const summaryMarkdown =
    (activeLevel.level === 'overview' && selectedTask?.markdown) ||
    buildNodeMarkdownSummary(
      selectedNode,
      drawerPreview ??
        (focusedTask?.id === selectedNode?.linkedTaskId ? focusedTask : null),
      language,
    );

  useEffect(() => {
    if (!effectiveSelectedId) return;
    const node = Array.from(
      rootRef.current?.querySelectorAll<HTMLElement>('.eflow-card') ?? [],
    ).find(el => el.dataset.testid === 'flow-node-' + effectiveSelectedId);
    node?.scrollIntoView({block: 'nearest', inline: 'nearest'});
  }, [effectiveSelectedId]);

  const parsedSummary = useMemo(() => {
    const parsed = parseFrontmatter(summaryMarkdown);
    if (!selectedTask?.acceptance || !parsed.fields.length) return parsed;
    const fields = parsed.fields.filter(
      field => field.key.toLowerCase() !== 'status',
    );
    fields.unshift({
      key: t(language, '验收', 'Checks'),
      value: nodeAcceptanceLabel(selectedTask, language),
    });
    return {...parsed, fields};
  }, [summaryMarkdown, selectedTask, language]);

  const taskVirtualPath = useMemo(() => {
    const slug = (
      drawerPreview?.code ||
      selectedTask?.code ||
      selectedNode?.id ||
      'task'
    )
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .toLowerCase();
    return `tasks/${slug}.md`;
  }, [drawerPreview?.code, selectedTask?.code, selectedNode?.id]);

  const handleCopySummary = (): void => {
    void navigator.clipboard.writeText(summaryMarkdown).then(
      () => {
        setCopiedMd(true);
        window.setTimeout(() => setCopiedMd(false), 1400);
      },
      () => {},
    );
  };

  const handleOpenLinkedThread = (node: FlowCardNode): void => {
    if (!node.linkedThreadId || !onSelectLiveThread) return;
    const found = liveThreads.find(th => th.threadId === node.linkedThreadId);
    if (found) onSelectLiveThread(found);
  };

  const handleRollback = async (node: FlowCardNode): Promise<void> => {
    if (!node.checkpointId) return;
    setRollbackNotice(null);
    if (onRollbackCheckpoint) {
      await onRollbackCheckpoint(node.checkpointId);
      setRollbackNotice(
        t(
          language,
          `已触发回退至检查点 ${node.checkpointId}`,
          `Rolled back to checkpoint ${node.checkpointId}`,
        ),
      );
    }
  };

  return (
    <div
      className="eflow-root"
      ref={rootRef}
      data-testid="execution-flow-canvas"
    >
      {/* Top Canvas Header: Multi-level Breadcrumb + Spec Consistency + Needs You */}
      <div className="eflow-topbar">
        <div className="eflow-crumb-pill" data-testid="flow-level-breadcrumb">
          <button
            type="button"
            className={`eflow-crumb-item ${activeLevel.level === 'overview' ? 'is-current' : ''}`}
            data-testid="flow-breadcrumb-root"
            onClick={() => {
              setDrillNodeId(null);
              onClearFocusedTask?.();
              setRollbackNotice(null);
            }}
          >
            <CdsIcon name="Tasks" size="xs" />
            <span>{activeLevel.breadcrumbRoot}</span>
          </button>
          {activeLevel.breadcrumbCurrent ? (
            <>
              <span className="eflow-crumb-sep">/</span>
              <span
                className="eflow-crumb-item is-current"
                data-testid="flow-breadcrumb-drill"
                title={activeLevel.breadcrumbCurrent}
              >
                {activeLevel.breadcrumbCurrent}
              </span>
            </>
          ) : null}
        </div>

        <div className="eflow-topbar-right">
          {consistencyStatus ? (
            <button
              type="button"
              className={`eflow-badge ${consistencyStatus.ok ? 'is-ok' : 'is-warn'}`}
              data-testid="flow-consistency-badge"
              title={consistencyStatus.summary}
              onClick={onOpenDocs}
            >
              <span className="eflow-badge-dot" />
              <span>
                {consistencyStatus.ok
                  ? t(language, '规格一致', 'Specs synced')
                  : t(
                      language,
                      `${consistencyStatus.staleCount} 份文档失步`,
                      `${consistencyStatus.staleCount} stale docs`,
                    )}
              </span>
            </button>
          ) : null}

          {activeLevel.needsHumanCount > 0 ? (
            <span
              className="eflow-badge is-needs-you"
              data-testid="flow-needs-you-badge"
            >
              <CdsIcon name="Warning" size="xs" />
              <span>{t(language, '待拍板', 'Needs you')}</span>
            </span>
          ) : null}
        </div>
      </div>

      {/* Main Clean Flat Horizontal Multi-Level DAG Canvas */}
      <div
        className={`eflow-viewport ${inspectorMaximized ? 'is-minimized' : ''}`}
        style={
          inspectorCollapsed
            ? {flex: '1 1 auto'}
            : inspectorMaximized
              ? {flex: '0 0 0px', minHeight: 0, overflow: 'hidden'}
              : {flex: `0 0 ${Math.round(dagRatio * 100)}%`}
        }
      >
        {activeLevel.nodes.length === 0 ? (
          <div className="eflow-empty">
            <CdsIcon name="Tasks" size="small" />
            <strong>
              {t(language, '当前线程尚未拆解执行流', 'No execution flow yet')}
            </strong>
            <p>
              {t(
                language,
                '在左侧发起任务拆解或编写 tasks.md 后，执行节点与检查点将实时呈现于此。',
                'Decompose a task in chat or add tasks.md to visualize the execution DAG and checkpoints here.',
              )}
            </p>
          </div>
        ) : (
          <div
            className="eflow-stage"
            style={{
              width: canvasDims.width * zoom,
              height: canvasDims.height * zoom,
            }}
          >
            <div
              className="eflow-stage-inner"
              style={{
                width: canvasDims.width,
                height: canvasDims.height,
                transform: `scale(${zoom})`,
                transformOrigin: 'top left',
              }}
            >
              <svg
                className="eflow-edges-svg"
                width={canvasDims.width}
                height={canvasDims.height}
                aria-hidden="true"
              >
                {activeLevel.edges.map(edge => {
                  const s = nodeById.get(edge.source);
                  const tNode = nodeById.get(edge.target);
                  if (!s || !tNode) return null;
                  const sp = nodePos(s);
                  const tp = nodePos(tNode);
                  const sx = sp.x + CARD_W;
                  const sy = sp.y + CARD_H / 2;
                  const tx = tp.x;
                  const ty = tp.y + CARD_H / 2;
                  const {d, midX, midY} = edgePath(sx, sy, tx, ty);
                  return (
                    <g key={edge.id}>
                      <path
                        d={d}
                        className={`eflow-edge-path ${edge.active ? 'is-active' : 'is-skipped'}`}
                      />
                      <circle
                        cx={sx}
                        cy={sy}
                        r={3.5}
                        className={`eflow-edge-port ${edge.active ? 'is-active' : ''}`}
                      />
                      <circle
                        cx={tx}
                        cy={ty}
                        r={3.5}
                        className={`eflow-edge-port ${edge.active ? 'is-active' : ''}`}
                      />
                      {edge.label ? (
                        <text
                          x={midX}
                          y={midY}
                          textAnchor="middle"
                          className={`eflow-edge-label ${edge.active ? 'is-active' : 'is-skipped'}`}
                        >
                          {edge.label}
                        </text>
                      ) : null}
                    </g>
                  );
                })}
              </svg>

              {activeLevel.nodes.map(node => {
                const pos = nodePos(node);
                const isSelected = node.id === effectiveSelectedId;
                return (
                  <div
                    key={node.id}
                    className={`eflow-card ${isSelected ? 'is-selected' : ''} is-status-${node.status}`}
                    data-testid={`flow-node-${node.id}`}
                    data-status={node.status}
                    style={{left: pos.x, top: pos.y, width: CARD_W}}
                    onClick={() => {
                      onClearFocusedTask?.();
                      setSelectedNodeId(node.id);
                    }}
                    onDoubleClick={() => {
                      if (
                        activeLevel.level === 'overview' &&
                        node.drilldownCount > 0 &&
                        node.id !== 'orch-root'
                      ) {
                        setDrillNodeId(node.id);
                      }
                    }}
                  >
                    <span className={`eflow-stage-pill tone-${node.stageTone}`}>
                      {node.stageLabel}
                    </span>

                    <div className="eflow-card-head">
                      <span className="eflow-card-icon">
                        {node.id.startsWith('md:') && !node.linkedThreadId ? (
                          <ListChecks size={15} />
                        ) : (
                          <AgentBrandIcon
                            kernelId={
                              node.brand === 'code' ? 'codex' : node.brand
                            }
                            theme={theme}
                            size={15}
                          />
                        )}
                      </span>
                      <div className="eflow-card-titles">
                        <strong className="eflow-card-title" title={node.title}>
                          {node.title}
                        </strong>
                        <span className="eflow-card-sub">{node.subtitle}</span>
                      </div>
                      <span
                        className={`eflow-status-chip is-${node.status}`}
                        aria-label={node.status}
                      >
                        {node.status === 'done' ? (
                          <CdsIcon name="Check" size="xs" />
                        ) : node.status === 'running' ? (
                          <span className="eflow-spinner" />
                        ) : node.status === 'blocked' ||
                          node.status === 'failed' ||
                          node.status === 'awaiting_human' ||
                          node.status === 'paused' ? (
                          <CdsIcon name="Warning" size="xs" />
                        ) : (
                          <span className="eflow-pending-dot" />
                        )}
                      </span>
                    </div>

                    <p className="eflow-card-desc" title={node.description}>
                      {node.description}
                    </p>

                    <div className="eflow-card-foot">
                      <span className="eflow-card-metric">
                        {node.metricLabel}
                      </span>
                      {activeLevel.level === 'overview' &&
                      node.drilldownCount > 0 &&
                      node.id !== 'orch-root' ? (
                        <button
                          type="button"
                          className="eflow-drill-btn"
                          data-testid={`flow-drill-${node.id}`}
                          onClick={e => {
                            e.stopPropagation();
                            onClearFocusedTask?.();
                            setDrillNodeId(node.id);
                            setSelectedNodeId(null);
                          }}
                        >
                          {t(
                            language,
                            `展开层级 (${node.drilldownCount})`,
                            `Drill down (${node.drilldownCount})`,
                          )}
                        </button>
                      ) : activeLevel.level === 'drilldown' &&
                        node.checkpointId &&
                        node.status !== 'skipped' ? (
                        <button
                          type="button"
                          className="eflow-drill-btn is-rollback"
                          data-testid={`flow-rollback-${node.id}`}
                          disabled={busy}
                          onClick={e => {
                            e.stopPropagation();
                            void handleRollback(node);
                          }}
                        >
                          {t(language, '回退检查点', 'Rollback')}
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Bottom-left Zoom Controls */}
        <div className="eflow-canvas-controls">
          <div className="eflow-zoom-pill">
            <button
              type="button"
              aria-label="Zoom out"
              onClick={() =>
                setZoom(z => Math.max(0.65, +(z - 0.1).toFixed(2)))
              }
            >
              −
            </button>
            <button
              type="button"
              aria-label="Zoom in"
              onClick={() =>
                setZoom(z => Math.min(1.25, +(z + 0.1).toFixed(2)))
              }
            >
              +
            </button>
            <button
              type="button"
              aria-label="Fit view"
              title={t(language, '重置缩放', 'Reset zoom')}
              onClick={() => setZoom(0.95)}
            >
              1:1
            </button>
          </div>
          {rollbackNotice ? (
            <span className="eflow-notice-pill">{rollbackNotice}</span>
          ) : null}
        </div>
      </div>

      {!inspectorCollapsed && !inspectorMaximized ? (
        <div
          className="eflow-splitter"
          role="separator"
          aria-orientation="horizontal"
          aria-label={t(
            language,
            '拖拽调整任务文档区域高度',
            'Resize task inspector height',
          )}
          data-testid="flow-inspector-splitter"
          onMouseDown={handleSplitterMouseDown}
        >
          <span className="eflow-splitter-grip" />
        </div>
      ) : null}

      {/* Bottom Spacious Task Markdown (WorkspaceFileBrowser Parity) & I/O Inspector */}
      <div
        className={`eflow-inspector is-single-pane ${inspectorCollapsed ? 'is-collapsed' : ''} ${inspectorMaximized ? 'is-maximized' : ''}`}
        data-testid="flow-bottom-inspector"
      >
        <div className="eflow-inspector-right">
          <div className="eflow-inspector-head">
            <div className="eflow-io-title">
              <button
                type="button"
                className="eflow-logs-toggle"
                onClick={() => {
                  setInspectorCollapsed(prev => !prev);
                  if (!inspectorCollapsed) setInspectorMaximized(false);
                }}
              >
                <CdsIcon
                  name={inspectorCollapsed ? 'CaretRight' : 'CaretDown'}
                  size="xs"
                />
                <strong>
                  {drawerPreview?.code || selectedNode?.title || '—'}
                </strong>
              </button>
              {selectedNode?.linkedThreadId && onSelectLiveThread ? (
                <button
                  type="button"
                  className="eflow-io-link-btn"
                  onClick={() => handleOpenLinkedThread(selectedNode)}
                >
                  {t(language, '打开对话', 'Open thread')}
                </button>
              ) : null}
              {selectedNode?.linkedTaskId && onRetryTask ? (
                <button
                  type="button"
                  className="eflow-io-link-btn"
                  disabled={busy}
                  onClick={() => void onRetryTask(selectedNode.linkedTaskId!)}
                >
                  {t(language, '重试节点', 'Retry')}
                </button>
              ) : null}
            </div>

            <div className="eflow-inspector-controls">
              {inspectorTab === 'summary' && !inspectorCollapsed ? (
                <div
                  className="eflow-md-mode-group"
                  role="group"
                  aria-label={t(
                    language,
                    'Markdown 视图切换',
                    'Markdown view mode',
                  )}
                >
                  <button
                    type="button"
                    data-testid="flow-md-mode-rendered"
                    className={`eflow-io-tab ${mdViewMode === 'rendered' ? 'is-active' : ''}`}
                    onClick={() => setMdViewMode('rendered')}
                  >
                    {t(language, '渲染', 'Rendered')}
                  </button>
                  <button
                    type="button"
                    data-testid="flow-md-mode-raw"
                    className={`eflow-io-tab ${mdViewMode === 'raw' ? 'is-active' : ''}`}
                    onClick={() => setMdViewMode('raw')}
                  >
                    {t(language, '源码', 'Raw')}
                  </button>
                </div>
              ) : null}

              <div className="eflow-io-tabs" role="tablist">
                {(drawerPreview
                  ? (['summary'] as const)
                  : (['summary', 'logs', 'input', 'output', 'diff'] as const)
                ).map(tab => (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    data-testid={`flow-inspector-tab-${tab}`}
                    aria-selected={inspectorTab === tab}
                    className={`eflow-io-tab ${inspectorTab === tab ? 'is-active' : ''}`}
                    onClick={() => {
                      setInspectorTab(tab);
                      if (inspectorCollapsed) setInspectorCollapsed(false);
                    }}
                  >
                    {tab === 'summary'
                      ? t(language, '规格', 'Spec')
                      : tab === 'logs'
                        ? t(language, '运行日志', 'Run Logs')
                        : tab === 'input'
                          ? 'Input'
                          : tab === 'output'
                            ? 'Output'
                            : 'Diff'}
                  </button>
                ))}
              </div>

              {inspectorTab === 'summary' && !inspectorCollapsed ? (
                <button
                  type="button"
                  className="eflow-icon-btn"
                  title={t(language, '复制 Markdown', 'Copy Markdown')}
                  onClick={handleCopySummary}
                >
                  {copiedMd
                    ? t(language, '已复制', 'Copied')
                    : t(language, '复制', 'Copy')}
                </button>
              ) : null}

              <button
                type="button"
                className="eflow-icon-btn"
                data-testid="flow-inspector-maximize"
                title={
                  inspectorMaximized
                    ? t(language, '恢复上下分屏', 'Restore split view')
                    : t(language, '全屏阅读任务文档', 'Expand task document')
                }
                onClick={() => {
                  setInspectorCollapsed(false);
                  setInspectorMaximized(prev => !prev);
                }}
              >
                {inspectorMaximized
                  ? t(language, '分屏', 'Split')
                  : t(language, '放大', 'Expand')}
              </button>
            </div>
          </div>

          {!inspectorCollapsed ? (
            <div
              className={`eflow-io-body ${inspectorTab === 'summary' ? 'is-doc-mode' : ''}`}
              data-testid="flow-inspector-io"
            >
              {inspectorTab === 'summary' ? (
                mdViewMode === 'raw' ? (
                  <div
                    className="eflow-md-raw-wrap wf-browser"
                    data-testid="flow-task-md-raw"
                  >
                    <WorkspaceSource
                      content={summaryMarkdown}
                      path={taskVirtualPath}
                      dark={theme === 'dark'}
                      wordWrap={true}
                      scrollKey={`eflow-raw:${taskVirtualPath}`}
                    />
                  </div>
                ) : (
                  <div
                    className="wf-markdown eflow-wf-markdown"
                    data-word-wrap="true"
                    data-testid="flow-task-md-summary"
                  >
                    {drawerPreview && (
                      <div className="eflow-frontmatter-strip">
                        <span className="eflow-fm-chip">
                          {drawerPreview.historyId &&
                            t(language, '历史 · ', 'History · ')}
                          {drawerPreview.phaseTitle}
                        </span>
                      </div>
                    )}
                    {selectedTask?.bindingId &&
                      selectedTask.markdown &&
                      activeLevel.level === 'overview' && (
                        <div className="eflow-frontmatter-strip">
                          <span className="eflow-fm-chip">
                            <span className="eflow-fm-key">
                              {t(language, '当前进度', 'Current progress')}
                            </span>
                            <span className="eflow-fm-val">
                              {selectedNode?.metricLabel}
                            </span>
                          </span>
                          <span className="eflow-fm-chip">
                            {t(
                              language,
                              '以下为冻结时的任务原文',
                              'Original task at freeze time',
                            )}
                          </span>
                        </div>
                      )}
                    {parsedSummary.fields.length > 0 ? (
                      <div
                        className="eflow-frontmatter-strip"
                        data-testid="flow-task-frontmatter"
                      >
                        {parsedSummary.fields.map(field => (
                          <span key={field.key} className="eflow-fm-chip">
                            <span className="eflow-fm-key">{field.key}</span>
                            <span className="eflow-fm-val">{field.value}</span>
                          </span>
                        ))}
                      </div>
                    ) : null}
                    <MpMarkdown text={parsedSummary.body} />
                  </div>
                )
              ) : inspectorTab === 'logs' ? (
                (() => {
                  const parent =
                    activeLevel.level === 'overview'
                      ? selectedNode
                      : overview.nodes.find(
                          n => n.id === activeLevel.parentNodeId,
                        );
                  const allStageLogs: readonly FlowNodeRunLogEntry[] = parent
                    ?.runLogs?.length
                    ? parent.runLogs
                    : activeLevel.level === 'drilldown'
                      ? activeLevel.nodes.flatMap(n => n.runLogs ?? [])
                      : selectedNode
                        ? buildTaskDrilldownFlow(
                            overview,
                            selectedNode.id,
                            flowInput,
                          ).nodes.flatMap(n => n.runLogs ?? [])
                        : [];
                  const nodeOnlyLogs: readonly FlowNodeRunLogEntry[] =
                    selectedNode?.runLogs ?? [];
                  const baseLogs =
                    logScope === 'all' || activeLevel.level === 'overview'
                      ? allStageLogs
                      : nodeOnlyLogs;
                  const filteredLogs = baseLogs.filter(entry => {
                    if (logFilter === 'repair') {
                      return (
                        entry.level === 'error' ||
                        entry.level === 'warn' ||
                        entry.level === 'repair'
                      );
                    }
                    if (logFilter === 'ci') return entry.level === 'ci';
                    if (logFilter === 'pass') return entry.level === 'pass';
                    return true;
                  });
                  return (
                    <div
                      className="eflow-runlogs-wrap"
                      data-testid="flow-run-logs-panel"
                    >
                      <div className="eflow-runlogs-bar">
                        {activeLevel.level === 'drilldown' ? (
                          <div className="eflow-md-mode-group">
                            <button
                              type="button"
                              className={`eflow-io-tab ${logScope === 'node' ? 'is-active' : ''}`}
                              onClick={() => setLogScope('node')}
                            >
                              {t(
                                language,
                                `当前细节点 (${nodeOnlyLogs.length})`,
                                `Node (${nodeOnlyLogs.length})`,
                              )}
                            </button>
                            <button
                              type="button"
                              className={`eflow-io-tab ${logScope === 'all' ? 'is-active' : ''}`}
                              onClick={() => setLogScope('all')}
                            >
                              {t(
                                language,
                                `全链路存档 (${allStageLogs.length})`,
                                `Full Archive (${allStageLogs.length})`,
                              )}
                            </button>
                          </div>
                        ) : (
                          <span className="eflow-runlogs-meta">
                            {t(
                              language,
                              `已存档运行日志（共 ${allStageLogs.length} 条 · 含单测失败微调与 CI 层）`,
                              `Archived run logs (${allStageLogs.length} events)`,
                            )}
                          </span>
                        )}

                        <div className="eflow-runlogs-filters">
                          {(
                            [
                              ['all', '全部', 'All'],
                              ['repair', '失败与微调', 'Fail & Repair'],
                              ['ci', 'CI 门禁', 'CI Gate'],
                              ['pass', '通过回执', 'Passed'],
                            ] as const
                          ).map(([fid, zh, en]) => (
                            <button
                              key={fid}
                              type="button"
                              className={`eflow-runlogs-pill ${logFilter === fid ? 'is-active' : ''}`}
                              onClick={() => setLogFilter(fid)}
                            >
                              {t(language, zh, en)}
                            </button>
                          ))}
                        </div>
                      </div>

                      {filteredLogs.length === 0 ? (
                        <div className="eflow-runlogs-empty">
                          {t(
                            language,
                            '当前筛选条件下暂无存档日志。',
                            'No archived log entries match this filter.',
                          )}
                        </div>
                      ) : (
                        <div className="eflow-runlogs-timeline">
                          {filteredLogs.map(entry => (
                            <div
                              key={entry.id}
                              className={`eflow-runlog-item is-${entry.level}`}
                            >
                              <div className="eflow-runlog-head">
                                <code className="eflow-runlog-ts">
                                  {entry.timestamp}
                                </code>
                                <span
                                  className={`eflow-runlog-badge is-${entry.level}`}
                                >
                                  {entry.level === 'error'
                                    ? 'FAIL'
                                    : entry.level === 'repair'
                                      ? 'REPAIR'
                                      : entry.level === 'ci'
                                        ? 'CI'
                                        : entry.level === 'pass'
                                          ? 'PASS'
                                          : entry.level === 'warn'
                                            ? 'WARN'
                                            : 'INFO'}
                                </span>
                                <strong className="eflow-runlog-phase">
                                  {entry.phase}
                                </strong>
                                <span className="eflow-runlog-actor">
                                  {entry.actor}
                                </span>
                                {entry.exitCode !== undefined ? (
                                  <code
                                    className={`eflow-runlog-exit ${entry.exitCode === 0 ? 'is-ok' : 'is-err'}`}
                                  >
                                    exit {entry.exitCode}
                                  </code>
                                ) : null}
                                {entry.durationMs !== undefined ? (
                                  <span className="eflow-runlog-dur">
                                    {entry.durationMs}ms
                                  </span>
                                ) : null}
                              </div>
                              <div className="eflow-runlog-summary">
                                {entry.summary}
                              </div>
                              {entry.command ? (
                                <code className="eflow-runlog-cmd">
                                  $ {entry.command}
                                </code>
                              ) : null}
                              {entry.detail ? (
                                <pre className="eflow-runlog-detail">
                                  {entry.detail}
                                </pre>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()
              ) : inspectorTab === 'diff' ? (
                <pre className="eflow-diff-pre">
                  {selectedNode?.diffSummary ||
                    t(
                      language,
                      '当前节点无未归档工作树 diff。',
                      'No unarchived worktree diff on this node.',
                    )}
                </pre>
              ) : (
                <table className="eflow-io-table">
                  <tbody>
                    {(inspectorTab === 'input'
                      ? (selectedNode?.inputRows ?? [])
                      : (selectedNode?.outputRows ?? [])
                    ).map(row => (
                      <tr key={row.key}>
                        <td className="eflow-io-key">{row.key}</td>
                        <td className="eflow-io-val">
                          {row.status ? (
                            <span className={`eflow-io-pill is-${row.status}`}>
                              {row.value}
                            </span>
                          ) : (
                            row.value
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
