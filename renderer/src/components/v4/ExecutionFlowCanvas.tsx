import {useMemo, useState, type ReactElement} from 'react';
import {
  buildOverviewExecutionFlow,
  buildTaskDrilldownFlow,
  type FlowCardNode,
  type FlowPlanLike,
  type ParsedTasksMdResult,
} from '../../../../src/engines/spec-task-graph.ts';
import type {TwinWorkflowGraph} from '../../../../src/shared/twin-checkpoint-types.ts';
import type {UnifiedThreadProjection} from '../../api/v4-types.ts';
import {AgentBrandIcon} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {PhaseNestedTwinCanvas} from './PhaseNestedTwinCanvas.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import './execution-flow-canvas.css';

export interface ExecutionFlowCanvasProps {
  readonly sessionTitle: string;
  readonly liveThreads: readonly UnifiedThreadProjection[];
  readonly activePlan?: FlowPlanLike | null;
  readonly twinGraph?: TwinWorkflowGraph | null;
  readonly parsedTasksMd?: ParsedTasksMdResult | null;
  readonly focusedNodeId?: string | null;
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
  readonly onOpenFullTwinGraph?: () => void;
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
  if (Math.abs(sy - ty) < 4) {
    return {
      d: `M ${sx} ${sy} L ${tx} ${ty}`,
      midX: (sx + tx) / 2,
      midY: sy - 9,
    };
  }
  const bendX = sx + Math.min(34, Math.max(18, (tx - sx) * 0.42));
  const r = 8;
  const down = ty > sy ? 1 : -1;
  const d = [
    `M ${sx} ${sy}`,
    `L ${bendX - r} ${sy}`,
    `Q ${bendX} ${sy} ${bendX} ${sy + down * r}`,
    `L ${bendX} ${ty - down * r}`,
    `Q ${bendX} ${ty} ${bendX + r} ${ty}`,
    `L ${tx} ${ty}`,
  ].join(' ');
  return {
    d,
    midX: bendX + (tx - bendX) * 0.5,
    midY: ty - 9,
  };
}

export function ExecutionFlowCanvas({
  sessionTitle,
  liveThreads,
  activePlan = null,
  twinGraph = null,
  parsedTasksMd = null,
  focusedNodeId = null,
  consistencyStatus = null,
  theme,
  language,
  busy = false,
  onSelectLiveThread,
  onRollbackCheckpoint,
  onRetryTask,
  onOpenDocs,
  onOpenFullTwinGraph,
}: ExecutionFlowCanvasProps): ReactElement {
  const [drillNodeId, setDrillNodeId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    focusedNodeId,
  );
  const [inspectorTab, setInspectorTab] = useState<'input' | 'output' | 'diff'>(
    'output',
  );
  const [logsCollapsed, setLogsCollapsed] = useState(false);
  const [zoom, setZoom] = useState(0.86);
  const [rollbackNotice, setRollbackNotice] = useState<string | null>(null);

  const flowInput = useMemo(
    () => ({
      sessionTitle,
      liveThreads,
      activePlan,
      twinGraph,
      parsedTasksMd,
      language,
    }),
    [sessionTitle, liveThreads, activePlan, twinGraph, parsedTasksMd, language],
  );

  const overview = useMemo(
    () => buildOverviewExecutionFlow(flowInput),
    [flowInput],
  );

  const activeLevel = useMemo(() => {
    if (drillNodeId && overview.nodes.some(n => n.id === drillNodeId)) {
      return buildTaskDrilldownFlow(overview, drillNodeId, flowInput);
    }
    return overview;
  }, [drillNodeId, overview, flowInput]);

  const effectiveSelectedId =
    (selectedNodeId && activeLevel.nodes.some(n => n.id === selectedNodeId)
      ? selectedNodeId
      : (activeLevel.nodes[Math.min(1, activeLevel.nodes.length - 1)]?.id ??
        activeLevel.nodes[0]?.id)) ?? null;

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
        300,
        PAD_Y * 2 + (maxRow + 1) * CARD_H + maxRow * ROW_GAP + 48,
      ),
    };
  }, [activeLevel.nodes]);

  const nodeById = useMemo(
    () => new Map(activeLevel.nodes.map(n => [n.id, n])),
    [activeLevel.nodes],
  );

  const groupedLogs = useMemo(() => {
    const groups: Array<{
      stageLabel: string;
      stageTone: string;
      entries: typeof activeLevel.logs;
    }> = [];
    for (const log of activeLevel.logs) {
      const last = groups[groups.length - 1];
      if (last && last.stageLabel === log.stageLabel) {
        (
          last.entries as typeof activeLevel.logs extends readonly (infer T)[]
            ? T[]
            : never
        ).push(log);
      } else {
        groups.push({
          stageLabel: log.stageLabel,
          stageTone: log.stageTone,
          entries: [log],
        });
      }
    }
    return groups;
  }, [activeLevel]);

  const handleOpenLinkedThread = (node: FlowCardNode): void => {
    if (!node.linkedThreadId || !onSelectLiveThread) return;
    const found = liveThreads.find(th => th.threadId === node.linkedThreadId);
    if (found) onSelectLiveThread(found);
  };

  const handleRollback = async (node: FlowCardNode): Promise<void> => {
    if (!node.checkpointId) return;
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

  const [flowMode, setFlowMode] = useState<'phase' | 'dispatch'>('phase');
  const hasPhaseContainers = Boolean(
    twinGraph && twinGraph.nodes.some(n => n.kind === 'phase'),
  );
  if (hasPhaseContainers && twinGraph && flowMode === 'phase') {
    return (
      <div style={{display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0}}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '6px 12px 0',
            gap: 8,
            flex: 'none',
          }}
        >
          <div className="eflow-mode-switch" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={true}
              className="eflow-mode-tab is-active"
              data-testid="flow-mode-phase"
              onClick={() => setFlowMode('phase')}
            >
              {t(language, '阶段任务图', 'Phase DAG')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={false}
              className="eflow-mode-tab"
              data-testid="flow-mode-dispatch"
              onClick={() => setFlowMode('dispatch')}
            >
              {t(language, '线程派发图', 'Dispatch')}
            </button>
          </div>
        </div>
        <div style={{flex: 1, minHeight: 0}}>
          <PhaseNestedTwinCanvas
            graph={twinGraph}
            sessionTitle={sessionTitle}
            liveThreads={liveThreads}
            consistencyStatus={consistencyStatus}
            theme={theme}
            language={language}
            busy={busy}
            onSelectLiveThread={onSelectLiveThread}
            onRollbackCheckpoint={onRollbackCheckpoint}
            onOpenDocs={onOpenDocs}
            onOpenFullTwinGraph={onOpenFullTwinGraph}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="eflow-root" data-testid="execution-flow-canvas">
      {/* Top Canvas Header: xxx / xxxxx Drill-down Breadcrumb + Needs You + Gate */}
      <div className="eflow-topbar">
        {hasPhaseContainers ? (
          <div className="eflow-mode-switch" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={false}
              className="eflow-mode-tab"
              data-testid="flow-mode-phase"
              onClick={() => setFlowMode('phase')}
            >
              {t(language, '阶段任务图', 'Phase DAG')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={true}
              className="eflow-mode-tab is-active"
              data-testid="flow-mode-dispatch"
              onClick={() => setFlowMode('dispatch')}
            >
              {t(language, '线程派发图', 'Dispatch')}
            </button>
          </div>
        ) : null}
        <div className="eflow-crumb-pill" data-testid="flow-level-breadcrumb">
          <button
            type="button"
            className={`eflow-crumb-item ${activeLevel.level === 'overview' ? 'is-current' : ''}`}
            data-testid="flow-breadcrumb-root"
            onClick={() => {
              setDrillNodeId(null);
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

          {onOpenFullTwinGraph ? (
            <button
              type="button"
              className="eflow-top-btn"
              title={t(language, '全屏检查点拓扑', 'Full checkpoint graph')}
              onClick={onOpenFullTwinGraph}
            >
              <CdsIcon name="GitBranch" size="xs" />
            </button>
          ) : null}
        </div>
      </div>

      {/* Main Dot-Grid Interactive DAG Canvas */}
      <div className="eflow-viewport">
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
                    onClick={() => setSelectedNodeId(node.id)}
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
                        {node.brand === 'code' ? (
                          <CdsIcon name="Terminal" size="xs" />
                        ) : (
                          <AgentBrandIcon
                            kernelId={node.brand}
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
                        ) : node.status === 'failed' ||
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
                            setDrillNodeId(node.id);
                            setSelectedNodeId(null);
                          }}
                        >
                          {t(
                            language,
                            `检查点 (${node.drilldownCount}) ›`,
                            `Details (${node.drilldownCount}) ›`,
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

        {/* Bottom-left Zoom Controls (exact Video 3 pill) */}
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

      {/* Bottom Sticky Master-Detail Inspector: Logs (Left) + Input/Output/Diff (Right) */}
      <div
        className={`eflow-inspector ${logsCollapsed ? 'is-collapsed' : ''}`}
        data-testid="flow-bottom-inspector"
      >
        <div className="eflow-inspector-left">
          <div className="eflow-inspector-head">
            <button
              type="button"
              className="eflow-logs-toggle"
              onClick={() => setLogsCollapsed(prev => !prev)}
            >
              <CdsIcon
                name={logsCollapsed ? 'CaretRight' : 'CaretDown'}
                size="xs"
              />
              <span>Logs</span>
            </button>
            <span className="eflow-live-pill">
              {activeLevel.totalDurationLabel !== '—'
                ? activeLevel.totalDurationLabel
                : t(language, '实时', 'Live')}
            </span>
          </div>

          {!logsCollapsed ? (
            <div className="eflow-logs-list">
              {groupedLogs.map(grp => (
                <div key={grp.stageLabel} className="eflow-log-group">
                  <span
                    className={`eflow-stage-pill is-inline tone-${grp.stageTone}`}
                  >
                    {grp.stageLabel}
                  </span>
                  {grp.entries.map(entry => (
                    <button
                      key={entry.id}
                      type="button"
                      className={`eflow-log-row ${entry.nodeId === effectiveSelectedId ? 'is-selected' : ''}`}
                      onClick={() => setSelectedNodeId(entry.nodeId)}
                    >
                      <span className="eflow-log-icon">
                        {entry.brand === 'code' ? (
                          <CdsIcon name="Terminal" size="xs" />
                        ) : (
                          <AgentBrandIcon
                            kernelId={entry.brand}
                            theme={theme}
                            size={12}
                          />
                        )}
                      </span>
                      <span className="eflow-log-title">{entry.title}</span>
                      <span className="eflow-log-dur">
                        {entry.durationLabel}
                      </span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
          ) : null}
        </div>

        {!logsCollapsed ? (
          <div className="eflow-inspector-right">
            <div className="eflow-inspector-head">
              <div className="eflow-io-title">
                <strong>{selectedNode?.title || '—'}</strong>
                {selectedNode?.linkedThreadId && onSelectLiveThread ? (
                  <button
                    type="button"
                    className="eflow-io-link-btn"
                    onClick={() => handleOpenLinkedThread(selectedNode)}
                  >
                    {t(language, '打开对话 ›', 'Open thread ›')}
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

              <div className="eflow-io-tabs" role="tablist">
                {(['input', 'output', 'diff'] as const).map(tab => (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={inspectorTab === tab}
                    className={`eflow-io-tab ${inspectorTab === tab ? 'is-active' : ''}`}
                    onClick={() => setInspectorTab(tab)}
                  >
                    {tab === 'input'
                      ? 'Input'
                      : tab === 'output'
                        ? 'Output'
                        : 'Diff'}
                  </button>
                ))}
              </div>
            </div>

            <div className="eflow-io-body" data-testid="flow-inspector-io">
              {inspectorTab === 'diff' ? (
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
          </div>
        ) : null}
      </div>
    </div>
  );
}
