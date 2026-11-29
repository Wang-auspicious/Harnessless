import {useEffect, useMemo, useState, type ReactElement} from 'react';
import type {
  DashboardMetricsSnapshot,
  DashboardPerspectiveId,
  DashboardViewLayout,
  DashboardWidgetConfig,
  DashboardWidgetSize,
  DashboardWidgetType,
  EngineeringTaskRecord,
  MeetingRecord,
  AutomationWorkflowRecord,
} from '../../../../src/shared/workspace-suite-types.ts';
import type {SuperAgentOverviewPayload} from '../../../../src/shared/twin-checkpoint-types.ts';
import {
  fetchDashboardLayouts,
  fetchDashboardMetrics,
  fetchMeetings,
  fetchTasks,
  fetchWorkflows,
  resetDashboardLayouts,
  saveDashboardLayout,
} from '../../api/workspace-suite-client.ts';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface EngineeringDashboardViewProps {
  readonly overview: SuperAgentOverviewPayload | null;
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly busy: boolean;
  readonly onRefresh: () => Promise<void>;
  readonly onFocusWorkflow: (sessionId: string) => void;
  readonly onOpenTwinForWorkflow: (sessionId: string) => void;
  readonly onOpenPage: (
    page:
      | 'twin'
      | 'attention'
      | 'memory'
      | 'apps'
      | 'meetings'
      | 'tasks'
      | 'workflows'
      | 'whiteboards',
  ) => void;
  readonly onBackToChat: () => void;
}

const PERSPECTIVES: readonly {
  readonly id: DashboardPerspectiveId;
  readonly zh: string;
  readonly en: string;
}[] = [
  {id: 'overview', zh: '总览', en: 'Overview'},
  {id: 'delivery', zh: '交付与吞吐', en: 'Delivery & Velocity'},
  {id: 'quality', zh: '质量与门禁', en: 'Quality & Gates'},
  {id: 'pipelines', zh: '并行流水线', en: 'Parallel Pipelines'},
  {id: 'fleet', zh: '模型舰队', en: 'Agent Fleet'},
];

const WIDGET_CATALOG: readonly {
  readonly type: DashboardWidgetType;
  readonly titleEn: string;
  readonly titleZh: string;
  readonly defaultSize: DashboardWidgetSize;
}[] = [
  {
    type: 'kpi_active_pipelines',
    titleEn: 'Active Parallel Pipelines',
    titleZh: '活跃并行流程',
    defaultSize: 'sm',
  },
  {
    type: 'kpi_checkpoint_pass_rate',
    titleEn: 'Checkpoint Pass Rate',
    titleZh: '检查点通过率',
    defaultSize: 'sm',
  },
  {
    type: 'kpi_pending_decisions',
    titleEn: 'Pending Decisions',
    titleZh: '待人拍板队列',
    defaultSize: 'sm',
  },
  {
    type: 'kpi_cli_invocations',
    titleEn: 'Model CLI Calls (7d)',
    titleZh: '模型 CLI 调用 (7日)',
    defaultSize: 'sm',
  },
  {
    type: 'chart_throughput_7d',
    titleEn: '7-Day Delivery Throughput',
    titleZh: '近 7 日吞吐趋势',
    defaultSize: 'lg',
  },
  {
    type: 'chart_gate_breakdown',
    titleEn: 'Checkpoint & Gate Health',
    titleZh: '检查点与门禁分布',
    defaultSize: 'md',
  },
  {
    type: 'chart_vendor_fleet',
    titleEn: 'Multi-Vendor Agent Fleet',
    titleZh: '多厂商模型执行态',
    defaultSize: 'md',
  },
  {
    type: 'list_active_pipelines',
    titleEn: 'Parallel Engineering Flows',
    titleZh: '并行研发流程列表',
    defaultSize: 'md',
  },
  {
    type: 'list_upcoming_meetings',
    titleEn: 'Engineering Meetings',
    titleZh: '工程会议议程',
    defaultSize: 'md',
  },
  {
    type: 'list_open_tasks',
    titleEn: 'Open Engineering Tasks',
    titleZh: '进行中工程任务',
    defaultSize: 'md',
  },
  {
    type: 'list_recent_workflows',
    titleEn: 'Automation Rules',
    titleZh: '自动化触发规则',
    defaultSize: 'md',
  },
];

function sizeToSpan(size: DashboardWidgetSize): string {
  switch (size) {
    case 'sm':
      return 'span 3';
    case 'md':
      return 'span 6';
    case 'lg':
      return 'span 8';
    case 'full':
      return 'span 12';
  }
}

function nextSize(size: DashboardWidgetSize): DashboardWidgetSize {
  const order: DashboardWidgetSize[] = ['sm', 'md', 'lg', 'full'];
  return order[(order.indexOf(size) + 1) % order.length]!;
}

function MiniSparkline({
  values,
  stroke = '#2563eb',
}: {
  readonly values: readonly number[];
  readonly stroke?: string;
}): ReactElement {
  const max = Math.max(1, ...values);
  const min = Math.min(0, ...values);
  const pts = values
    .map((v, i) => {
      const x = values.length > 1 ? (i / (values.length - 1)) * 68 : 34;
      const y = 22 - ((v - min) / Math.max(1, max - min)) * 18;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const last = pts.split(' ').at(-1)?.split(',') ?? ['68', '12'];
  return (
    <svg width="72" height="26" viewBox="0 0 72 26" aria-hidden="true">
      <polyline
        fill="none"
        stroke={stroke}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={pts}
      />
      <circle cx={last[0]} cy={last[1]} r="2.2" fill={stroke} />
    </svg>
  );
}

export function EngineeringDashboardView({
  overview,
  language,
  theme,
  busy,
  onRefresh,
  onFocusWorkflow,
  onOpenTwinForWorkflow,
  onOpenPage,
  onBackToChat,
}: EngineeringDashboardViewProps): ReactElement {
  const [layouts, setLayouts] = useState<DashboardViewLayout[]>([]);
  const [activeView, setActiveView] =
    useState<DashboardPerspectiveId>('overview');
  const [metrics, setMetrics] = useState<DashboardMetricsSnapshot | null>(null);
  const [meetings, setMeetings] = useState<MeetingRecord[]>([]);
  const [tasks, setTasks] = useState<EngineeringTaskRecord[]>([]);
  const [workflows, setWorkflows] = useState<AutomationWorkflowRecord[]>([]);
  const [editMode, setEditMode] = useState(false);
  const [showAddPicker, setShowAddPicker] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dragWidgetId, setDragWidgetId] = useState<string | null>(null);

  const loadAll = async (): Promise<void> => {
    const [lRes, mRes, mtgRes, tRes, wfRes] = await Promise.all([
      fetchDashboardLayouts(),
      fetchDashboardMetrics(),
      fetchMeetings(),
      fetchTasks(),
      fetchWorkflows(),
    ]);
    setLayouts(lRes.layouts);
    setMetrics(mRes.metrics);
    setMeetings(mtgRes.meetings);
    setTasks(tRes.tasks);
    setWorkflows(wfRes.workflows);
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const currentLayout = useMemo(
    () => layouts.find(l => l.viewId === activeView) ?? layouts[0] ?? null,
    [layouts, activeView],
  );

  const persistWidgets = async (
    nextWidgets: readonly DashboardWidgetConfig[],
  ): Promise<void> => {
    if (!currentLayout) return;
    setSaving(true);
    try {
      const updated: DashboardViewLayout = {
        ...currentLayout,
        widgets: nextWidgets.map((w, i) => ({...w, order: i})),
      };
      setLayouts(prev =>
        prev.map(l => (l.viewId === updated.viewId ? updated : l)),
      );
      const res = await saveDashboardLayout(updated);
      setLayouts(res.layouts);
    } finally {
      setSaving(false);
    }
  };

  const handleMoveWidget = (widgetId: string, dir: -1 | 1): void => {
    if (!currentLayout) return;
    const list = [...currentLayout.widgets].sort((a, b) => a.order - b.order);
    const idx = list.findIndex(w => w.id === widgetId);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= list.length) return;
    const tmp = list[idx]!;
    list[idx] = list[target]!;
    list[target] = tmp;
    void persistWidgets(list);
  };

  const handleDropWidget = (targetId: string): void => {
    if (!dragWidgetId || dragWidgetId === targetId || !currentLayout) return;
    const list = [...currentLayout.widgets].sort((a, b) => a.order - b.order);
    const fromIdx = list.findIndex(w => w.id === dragWidgetId);
    const toIdx = list.findIndex(w => w.id === targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, moved!);
    setDragWidgetId(null);
    void persistWidgets(list);
  };

  const handleToggleVisible = (widgetId: string): void => {
    if (!currentLayout) return;
    void persistWidgets(
      currentLayout.widgets.map(w =>
        w.id === widgetId ? {...w, visible: !w.visible} : w,
      ),
    );
  };

  const handleCycleSize = (widgetId: string): void => {
    if (!currentLayout) return;
    void persistWidgets(
      currentLayout.widgets.map(w =>
        w.id === widgetId ? {...w, size: nextSize(w.size)} : w,
      ),
    );
  };

  const handleAddWidget = (type: DashboardWidgetType): void => {
    if (!currentLayout) return;
    const meta = WIDGET_CATALOG.find(c => c.type === type)!;
    const next: DashboardWidgetConfig = {
      id: `w-${type}-${Date.now().toString(36)}`,
      type,
      title: language === 'zh-CN' ? meta.titleZh : meta.titleEn,
      size: meta.defaultSize,
      visible: true,
      order: currentLayout.widgets.length,
      metricWindow: type === 'chart_throughput_7d' ? '7d' : undefined,
    };
    setShowAddPicker(false);
    void persistWidgets([...currentLayout.widgets, next]);
  };

  const handleResetLayout = async (): Promise<void> => {
    setSaving(true);
    try {
      const res = await resetDashboardLayouts();
      setLayouts(res.layouts);
    } finally {
      setSaving(false);
    }
  };

  const displayedWidgets = useMemo(() => {
    const sorted = [...(currentLayout?.widgets ?? [])].sort(
      (a, b) => a.order - b.order,
    );
    return editMode ? sorted : sorted.filter(w => w.visible);
  }, [currentLayout, editMode]);

  const renderWidgetBody = (w: DashboardWidgetConfig): ReactElement => {
    if (!metrics) {
      return (
        <div
          style={{
            fontSize: 12,
            color: 'var(--cds-ink-muted)',
            padding: '12px 0',
          }}
        >
          {t(language, '正在聚合工程指标…', 'Aggregating metrics…')}
        </div>
      );
    }

    switch (w.type) {
      case 'kpi_active_pipelines':
        return (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-end',
              gap: 10,
            }}
          >
            <div>
              <div
                style={{
                  fontSize: 28,
                  fontWeight: 650,
                  fontVariantNumeric: 'tabular-nums',
                  lineHeight: 1.1,
                }}
              >
                {metrics.activePipelines}
              </div>
              <div
                style={{
                  fontSize: 11.5,
                  color: 'var(--cds-ink-muted)',
                  marginTop: 4,
                }}
              >
                {t(
                  language,
                  `共 ${metrics.totalPipelines} 条并行流程 · ${metrics.whiteboardsCount} 块白板`,
                  `${metrics.totalPipelines} total flows · ${metrics.whiteboardsCount} boards`,
                )}
              </div>
            </div>
            <MiniSparkline
              values={metrics.throughput7d.map(p => p.checkpointsPassed)}
              stroke="#2563eb"
            />
          </div>
        );

      case 'kpi_checkpoint_pass_rate':
        return (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-end',
              gap: 10,
            }}
          >
            <div>
              <div
                style={{
                  fontSize: 28,
                  fontWeight: 650,
                  fontVariantNumeric: 'tabular-nums',
                  lineHeight: 1.1,
                }}
              >
                {metrics.checkpointPassRate}%
              </div>
              <div
                style={{
                  fontSize: 11.5,
                  color: 'var(--cds-ink-muted)',
                  marginTop: 4,
                }}
              >
                {metrics.checkpointsPassed}/{metrics.checkpointsTotal}{' '}
                {t(language, '检查点已封板', 'checkpoints sealed')}
              </div>
            </div>
            <MiniSparkline
              values={[72, 76, 81, 84, 88, 91, metrics.checkpointPassRate]}
              stroke="#16a34a"
            />
          </div>
        );

      case 'kpi_pending_decisions':
        return (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-end',
              gap: 10,
            }}
          >
            <div>
              <div
                style={{
                  fontSize: 28,
                  fontWeight: 650,
                  fontVariantNumeric: 'tabular-nums',
                  lineHeight: 1.1,
                }}
              >
                {metrics.pendingDecisions}
              </div>
              <div
                style={{
                  fontSize: 11.5,
                  color:
                    metrics.blockedTasks > 0
                      ? '#b91c1c'
                      : 'var(--cds-ink-muted)',
                  marginTop: 4,
                }}
              >
                {metrics.blockedTasks} {t(language, '阻塞任务', 'blocked')} ·{' '}
                {metrics.unreadInbox} {t(language, '未读告警', 'unread')}
              </div>
            </div>
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() => onOpenPage('attention')}
            >
              {t(language, '去处理', 'Review')}
            </button>
          </div>
        );

      case 'kpi_cli_invocations':
        return (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-end',
              gap: 10,
            }}
          >
            <div>
              <div
                style={{
                  fontSize: 28,
                  fontWeight: 650,
                  fontVariantNumeric: 'tabular-nums',
                  lineHeight: 1.1,
                }}
              >
                {metrics.cliCalls7d}
              </div>
              <div
                style={{
                  fontSize: 11.5,
                  color: 'var(--cds-ink-muted)',
                  marginTop: 4,
                }}
              >
                {metrics.cliSuccessRate}%{' '}
                {t(
                  language,
                  '成功率 · 5 家厂商 CLI',
                  'success · 5 vendor CLIs',
                )}
              </div>
            </div>
            <MiniSparkline
              values={[18, 22, 19, 25, 28, 31, 34]}
              stroke="#0f766e"
            />
          </div>
        );

      case 'chart_throughput_7d': {
        const pts = metrics.throughput7d;
        const maxVal = Math.max(
          8,
          ...pts.flatMap(p => [p.checkpointsPassed, p.tasksClosed]),
        );
        const W = 520;
        const H = 160;
        const padX = 28;
        const padY = 16;
        const toX = (i: number) =>
          padX + (i / Math.max(1, pts.length - 1)) * (W - padX * 2);
        const toY = (v: number) => H - padY - (v / maxVal) * (H - padY * 2);
        const cpLine = pts
          .map((p, i) => `${toX(i)},${toY(p.checkpointsPassed)}`)
          .join(' ');
        const taskLine = pts
          .map((p, i) => `${toX(i)},${toY(p.tasksClosed)}`)
          .join(' ');
        return (
          <div>
            <div
              style={{
                display: 'flex',
                gap: 14,
                fontSize: 11.5,
                color: 'var(--cds-ink-secondary)',
                marginBottom: 8,
              }}
            >
              <span
                style={{display: 'inline-flex', alignItems: 'center', gap: 5}}
              >
                <span
                  style={{
                    width: 10,
                    height: 2.5,
                    background: '#2563eb',
                    borderRadius: 2,
                  }}
                />
                {t(language, '通过检查点', 'Checkpoints Passed')}
              </span>
              <span
                style={{display: 'inline-flex', alignItems: 'center', gap: 5}}
              >
                <span
                  style={{
                    width: 10,
                    height: 2.5,
                    background: '#16a34a',
                    borderRadius: 2,
                  }}
                />
                {t(language, '关闭任务', 'Tasks Closed')}
              </span>
            </div>
            <svg
              viewBox={`0 0 ${W} ${H + 18}`}
              style={{width: '100%', height: 185, display: 'block'}}
            >
              {[0.25, 0.5, 0.75, 1].map(ratio => {
                const y = H - padY - ratio * (H - padY * 2);
                return (
                  <line
                    key={ratio}
                    x1={padX}
                    y1={y}
                    x2={W - padX}
                    y2={y}
                    stroke="var(--cds-hairline)"
                    strokeDasharray="3 3"
                  />
                );
              })}
              <polyline
                fill="none"
                stroke="#2563eb"
                strokeWidth="2"
                points={cpLine}
              />
              <polyline
                fill="none"
                stroke="#16a34a"
                strokeWidth="2"
                points={taskLine}
              />
              {pts.map((p, i) => (
                <g key={p.day}>
                  <circle
                    cx={toX(i)}
                    cy={toY(p.checkpointsPassed)}
                    r="3.2"
                    fill="#2563eb"
                  />
                  <circle
                    cx={toX(i)}
                    cy={toY(p.tasksClosed)}
                    r="3.2"
                    fill="#16a34a"
                  />
                  <text
                    x={toX(i)}
                    y={H + 10}
                    textAnchor="middle"
                    fontSize="10.5"
                    fill="var(--cds-ink-muted)"
                  >
                    {p.day}
                  </text>
                </g>
              ))}
            </svg>
          </div>
        );
      }

      case 'chart_gate_breakdown': {
        const g = metrics.gateBreakdown;
        const segments = [
          {
            label: t(language, '已封板', 'Passed'),
            count: g.passed,
            color: '#16a34a',
          },
          {
            label: t(language, '执行中', 'Active'),
            count: g.active,
            color: '#2563eb',
          },
          {
            label: t(language, '待拍板', 'Awaiting Human'),
            count: g.awaitingHuman,
            color: '#d97706',
          },
          {
            label: t(language, '失败', 'Failed'),
            count: g.failed,
            color: '#dc2626',
          },
          {
            label: t(language, '待执行', 'Pending'),
            count: g.pending,
            color: '#94a3b8',
          },
        ];
        const total = Math.max(
          1,
          segments.reduce((a, s) => a + s.count, 0),
        );
        const R = 42;
        const C = 2 * Math.PI * R;
        let acc = 0;
        return (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 18,
              flexWrap: 'wrap',
            }}
          >
            <svg
              width="112"
              height="112"
              viewBox="0 0 112 112"
              style={{flexShrink: 0}}
            >
              <circle
                cx="56"
                cy="56"
                r={R}
                fill="none"
                stroke="var(--cds-surface-3)"
                strokeWidth="13"
              />
              {segments.map(seg => {
                const len = (seg.count / total) * C;
                const offset = -acc;
                acc += len;
                if (seg.count === 0) return null;
                return (
                  <circle
                    key={seg.label}
                    cx="56"
                    cy="56"
                    r={R}
                    fill="none"
                    stroke={seg.color}
                    strokeWidth="13"
                    strokeDasharray={`${len} ${C - len}`}
                    strokeDashoffset={offset}
                    transform="rotate(-90 56 56)"
                  />
                );
              })}
              <text
                x="56"
                y="54"
                textAnchor="middle"
                fontSize="18"
                fontWeight="650"
                fill="var(--cds-ink)"
              >
                {total}
              </text>
              <text
                x="56"
                y="69"
                textAnchor="middle"
                fontSize="10"
                fill="var(--cds-ink-muted)"
              >
                {t(language, '检查点', 'Gates')}
              </text>
            </svg>
            <div
              style={{
                flex: 1,
                minWidth: 150,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              {segments.map(seg => (
                <div
                  key={seg.label}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: 12,
                  }}
                >
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                    }}
                  >
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 2,
                        background: seg.color,
                      }}
                    />
                    <span>{seg.label}</span>
                  </span>
                  <span
                    style={{
                      fontFamily: 'var(--mp-font-mono)',
                      color: 'var(--cds-ink-secondary)',
                    }}
                  >
                    {seg.count} ({Math.round((seg.count / total) * 100)}%)
                  </span>
                </div>
              ))}
            </div>
          </div>
        );
      }

      case 'chart_vendor_fleet':
        return (
          <div style={{display: 'flex', flexDirection: 'column', gap: 9}}>
            {metrics.vendorFleet.map(v => {
              const brand = normalizeVendorBrand(v.vendor);
              const pct = Math.min(
                100,
                Math.round(
                  (v.calls7d / Math.max(1, metrics.cliCalls7d)) * 100 * 2.2,
                ),
              );
              return (
                <div
                  key={v.vendor}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    fontSize: 12.2,
                  }}
                >
                  <AgentBrandIcon kernelId={brand} theme={theme} size={18} />
                  <div style={{minWidth: 128}}>
                    <div style={{fontWeight: 560}}>{v.label}</div>
                    <div
                      style={{fontSize: 10.5, color: 'var(--cds-ink-muted)'}}
                    >
                      {v.avgLatencyMs}ms · {v.successRate}% ok
                    </div>
                  </div>
                  <div
                    style={{
                      flex: 1,
                      height: 7,
                      borderRadius: 99,
                      background: 'var(--cds-surface-3)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${pct}%`,
                        height: '100%',
                        background: 'var(--cds-accent)',
                      }}
                    />
                  </div>
                  <span
                    style={{
                      fontFamily: 'var(--mp-font-mono)',
                      fontSize: 11.5,
                      minWidth: 32,
                      textAlign: 'right',
                    }}
                  >
                    {v.calls7d}
                  </span>
                  <span
                    className={`suite-pill ${v.ready ? 'is-ok' : ''}`}
                    style={{fontSize: 10}}
                  >
                    {v.ready
                      ? t(language, '就绪', 'Ready')
                      : t(language, '待检', 'Standby')}
                  </span>
                </div>
              );
            })}
          </div>
        );

      case 'list_active_pipelines': {
        const flows = overview?.workflows ?? [];
        return (
          <div style={{display: 'flex', flexDirection: 'column', gap: 8}}>
            {flows.length === 0 ? (
              <div style={{fontSize: 12, color: 'var(--cds-ink-muted)'}}>
                {t(
                  language,
                  '暂无活跃并行流程',
                  'No active parallel pipelines yet.',
                )}
              </div>
            ) : (
              flows.slice(0, 5).map(wf => (
                <div
                  key={wf.sessionId}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '8px 10px',
                    borderRadius: 9,
                    border: '1px solid var(--cds-hairline)',
                    background: 'var(--cds-surface-0)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      minWidth: 0,
                    }}
                  >
                    <AgentBrandIcon
                      kernelId={normalizeVendorBrand(wf.executorLabel)}
                      theme={theme}
                      size={16}
                    />
                    <div style={{minWidth: 0}}>
                      <div
                        style={{
                          fontSize: 12.5,
                          fontWeight: 560,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {wf.title}
                      </div>
                      <div
                        style={{fontSize: 11, color: 'var(--cds-ink-muted)'}}
                      >
                        {wf.passedCheckpoints}/{wf.totalCheckpoints} CP ·{' '}
                        {wf.executorLabel}
                      </div>
                    </div>
                  </div>
                  <div style={{display: 'flex', gap: 6, flexShrink: 0}}>
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      onClick={() => onOpenTwinForWorkflow(wf.sessionId)}
                    >
                      Twin
                    </button>
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      onClick={() => onFocusWorkflow(wf.sessionId)}
                    >
                      {t(language, '打开', 'Open')}
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        );
      }

      case 'list_upcoming_meetings':
        return (
          <div style={{display: 'flex', flexDirection: 'column', gap: 7}}>
            {meetings.slice(0, 4).map(m => (
              <div
                key={m.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '8px 10px',
                  borderRadius: 9,
                  border: '1px solid var(--cds-hairline)',
                  background: 'var(--cds-surface-0)',
                }}
              >
                <div style={{minWidth: 0}}>
                  <div
                    style={{
                      fontSize: 12.5,
                      fontWeight: 560,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {m.title}
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      marginTop: 4,
                    }}
                  >
                    {m.participants.slice(0, 4).map(p => (
                      <AgentBrandIcon
                        key={p.id}
                        kernelId={normalizeVendorBrand(p.vendorBrand)}
                        theme={theme}
                        size={14}
                      />
                    ))}
                    <span
                      style={{
                        fontSize: 11,
                        color: 'var(--cds-ink-muted)',
                        marginLeft: 4,
                      }}
                    >
                      {m.repoLabel}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  className="cds-btn is-sm"
                  onClick={() => onOpenPage('meetings')}
                >
                  {m.status === 'live'
                    ? t(language, '进入', 'Join')
                    : t(language, '查看', 'View')}
                </button>
              </div>
            ))}
          </div>
        );

      case 'list_open_tasks':
        return (
          <div style={{display: 'flex', flexDirection: 'column', gap: 7}}>
            {tasks
              .filter(tk => tk.status !== 'done')
              .slice(0, 4)
              .map(tk => (
                <div
                  key={tk.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '8px 10px',
                    borderRadius: 9,
                    border: '1px solid var(--cds-hairline)',
                    background: 'var(--cds-surface-0)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      minWidth: 0,
                    }}
                  >
                    <AgentBrandIcon
                      kernelId={normalizeVendorBrand(tk.assigneeVendor)}
                      theme={theme}
                      size={16}
                    />
                    <div style={{minWidth: 0}}>
                      <div
                        style={{
                          fontSize: 12.2,
                          fontWeight: 550,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {tk.title}
                      </div>
                      <div
                        style={{fontSize: 11, color: 'var(--cds-ink-muted)'}}
                      >
                        {tk.assigneeName} · {tk.dueLabel}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`suite-pill ${tk.status === 'blocked' ? 'is-danger' : tk.status === 'in_review' ? 'is-info' : ''}`}
                  >
                    {tk.status}
                  </span>
                </div>
              ))}
          </div>
        );

      case 'list_recent_workflows':
        return (
          <div style={{display: 'flex', flexDirection: 'column', gap: 7}}>
            {workflows.slice(0, 4).map(wf => (
              <div
                key={wf.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '8px 10px',
                  borderRadius: 9,
                  border: '1px solid var(--cds-hairline)',
                  background: 'var(--cds-surface-0)',
                }}
              >
                <div style={{minWidth: 0}}>
                  <div style={{fontSize: 12.2, fontWeight: 550}}>{wf.name}</div>
                  <div style={{fontSize: 11, color: 'var(--cds-ink-muted)'}}>
                    {wf.triggerExpr} · {wf.runCount} runs
                  </div>
                </div>
                <span className={`suite-pill ${wf.enabled ? 'is-ok' : ''}`}>
                  {wf.enabled ? 'On' : 'Paused'}
                </span>
              </div>
            ))}
          </div>
        );
    }
  };

  return (
    <section className="suite-page" data-testid="engineering-dashboard-view">
      {/* Top Bar */}
      <header className="suite-header">
        <div style={{display: 'flex', alignItems: 'center', gap: 10}}>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={onBackToChat}
          >
            <CdsIcon name="ArrowLeft" size="xs" />
            <span>{t(language, '主对话', 'Agents')}</span>
          </button>
          <strong style={{fontSize: 15}}>
            {t(language, '工程总览 Dashboard', 'Engineering Dashboard')}
          </strong>
          {saving ? (
            <span className="suite-pill">
              {t(language, '已自动保存', 'Saving…')}
            </span>
          ) : null}
        </div>

        <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
          <button
            type="button"
            className="cds-btn is-sm"
            disabled={busy}
            onClick={() => {
              void onRefresh();
              void loadAll();
            }}
          >
            {t(language, '刷新', 'Refresh')}
          </button>
          <button
            type="button"
            className={`cds-btn is-sm ${editMode ? 'is-primary' : ''}`}
            data-testid="dashboard-edit-toggle"
            onClick={() => setEditMode(v => !v)}
          >
            {editMode
              ? t(language, '完成编辑', 'Done Editing')
              : t(language, '编辑卡片', 'Edit Cards')}
          </button>
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            data-testid="dashboard-add-card-btn"
            onClick={() => setShowAddPicker(v => !v)}
          >
            + {t(language, '添加卡片', 'Add Card')}
          </button>
        </div>
      </header>

      {/* Perspective Tabs Sub-Bar */}
      <div className="suite-subbar">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            flexWrap: 'wrap',
          }}
        >
          {PERSPECTIVES.map(p => (
            <button
              key={p.id}
              type="button"
              data-testid={`dashboard-tab-${p.id}`}
              className={`suite-tab-btn ${activeView === p.id ? 'is-active' : ''}`}
              onClick={() => setActiveView(p.id)}
            >
              {language === 'zh-CN' ? p.zh : p.en}
            </button>
          ))}
        </div>

        {editMode ? (
          <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
            <span style={{fontSize: 11.5, color: 'var(--cds-ink-muted)'}}>
              {t(
                language,
                '编辑模式：可拖拽/上下移动排序、切换尺寸、隐藏卡片，实时写入 SQLite',
                'Edit mode: drag or move cards, resize, hide/show — saved to SQLite',
              )}
            </span>
            <button
              type="button"
              className="cds-btn is-sm"
              data-testid="dashboard-reset-layout-btn"
              onClick={() => void handleResetLayout()}
            >
              {t(language, '恢复默认布局', 'Reset Defaults')}
            </button>
          </div>
        ) : null}
      </div>

      {/* Add Card Picker Banner */}
      {showAddPicker ? (
        <div
          style={{
            padding: '12px 20px',
            borderBottom: '1px solid var(--cds-hairline)',
            background: 'var(--cds-surface-0)',
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
            alignItems: 'center',
          }}
        >
          <span style={{fontSize: 12, fontWeight: 600, marginRight: 6}}>
            {t(language, '选择要添加的指标卡片：', 'Add widget to this view:')}
          </span>
          {WIDGET_CATALOG.map(item => (
            <button
              key={item.type}
              type="button"
              className="cds-btn is-sm"
              onClick={() => handleAddWidget(item.type)}
            >
              + {language === 'zh-CN' ? item.titleZh : item.titleEn}
            </button>
          ))}
        </div>
      ) : null}

      {/* 12-Column Responsive Widget Grid */}
      <div className="suite-body">
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(12, minmax(0, 1fr))',
            gap: 'var(--suite-gap, 14px)',
          }}
        >
          {displayedWidgets.map(w => (
            <div
              key={w.id}
              draggable={editMode}
              onDragStart={() => setDragWidgetId(w.id)}
              onDragOver={e => {
                if (editMode) e.preventDefault();
              }}
              onDrop={() => handleDropWidget(w.id)}
              className="suite-card"
              data-testid={`dashboard-widget-${w.id}`}
              style={{
                gridColumn: sizeToSpan(w.size),
                padding: '14px 16px',
                opacity: w.visible ? 1 : 0.48,
                borderStyle: editMode ? 'dashed' : 'solid',
                borderColor: editMode
                  ? 'var(--cds-hairline-strong)'
                  : 'var(--cds-hairline)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                minWidth: 0,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <span
                  style={{
                    fontSize: 12.5,
                    fontWeight: 560,
                    color: 'var(--cds-ink-secondary)',
                  }}
                >
                  {w.title}
                </span>

                {editMode ? (
                  <div style={{display: 'flex', alignItems: 'center', gap: 4}}>
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      style={{height: 24, padding: '0 6px'}}
                      onClick={() => handleMoveWidget(w.id, -1)}
                      title="Move earlier"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      style={{height: 24, padding: '0 6px'}}
                      onClick={() => handleMoveWidget(w.id, 1)}
                      title="Move later"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      style={{
                        height: 24,
                        padding: '0 7px',
                        fontFamily: 'var(--mp-font-mono)',
                      }}
                      onClick={() => handleCycleSize(w.id)}
                      title="Resize card"
                    >
                      {w.size.toUpperCase()}
                    </button>
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      style={{height: 24, padding: '0 7px'}}
                      onClick={() => handleToggleVisible(w.id)}
                    >
                      {w.visible
                        ? t(language, '隐藏', 'Hide')
                        : t(language, '显示', 'Show')}
                    </button>
                  </div>
                ) : null}
              </div>

              {renderWidgetBody(w)}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
