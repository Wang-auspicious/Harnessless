import {QuickChatToolbarSlot} from './QuickChatToolbarSlot.tsx';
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
import './engineering-dashboard.css';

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
    titleEn: 'Live CLI Meeting Turns',
    titleZh: '会议 CLI 实跑轮次',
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

function widgetTitle(
  widget: DashboardWidgetConfig,
  language: StudioLang,
): string {
  const meta = WIDGET_CATALOG.find(entry => entry.type === widget.type);
  if (!meta) return widget.title;
  const canonicalTitle =
    widget.title === meta.titleEn ||
    widget.title === meta.titleZh ||
    (widget.type === 'kpi_cli_invocations' &&
      widget.title === 'Model CLI Calls (7d)');
  return canonicalTitle
    ? t(language, meta.titleZh, meta.titleEn)
    : widget.title;
}

function nextSize(size: DashboardWidgetSize): DashboardWidgetSize {
  const order: DashboardWidgetSize[] = ['sm', 'md', 'lg', 'full'];
  return order[(order.indexOf(size) + 1) % order.length]!;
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
  const [loadError, setLoadError] = useState(false);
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
    void loadAll().then(
      () => setLoadError(false),
      () => setLoadError(true),
    );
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
          <div className="eng-kpi">
            <strong>{metrics.activePipelines}</strong>
            <span>
              {t(language, '并行流程总数', 'All workflows')} ·{' '}
              {metrics.totalPipelines}
            </span>
            {(metrics.engineeringThreads?.length ?? 0) > 0 && (
              <span>
                {t(language, '总管研发线程', 'Chief threads')} ·{' '}
                {metrics.engineeringThreads!.length}
              </span>
            )}
          </div>
        );
      case 'kpi_checkpoint_pass_rate':
        return (
          <div className="eng-kpi">
            <strong>
              {metrics.checkpointPassRate === null
                ? '—'
                : metrics.checkpointPassRate + '%'}
            </strong>
            <span>
              {metrics.checkpointsTotal
                ? metrics.checkpointsPassed + ' / ' + metrics.checkpointsTotal
                : t(language, '暂无检查点', 'No checkpoints recorded')}
            </span>
          </div>
        );
      case 'kpi_pending_decisions':
        return (
          <div className="eng-kpi">
            <strong>{metrics.pendingDecisions}</strong>
            <span>
              {metrics.blockedTasks} {t(language, '项阻塞', 'blocked')} ·{' '}
              {metrics.unreadInbox} {t(language, '条未读', 'unread')}
            </span>
            <button
              type="button"
              className="cds-btn is-sm eng-kpi-action"
              data-testid="dashboard-open-inbox"
              onClick={() => onOpenPage('attention')}
            >
              {t(language, '收件箱', 'Inbox')}{' '}
              <CdsIcon name="ArrowRight" size="xs" />
            </button>
          </div>
        );
      case 'kpi_cli_invocations':
        return (
          <div className="eng-kpi">
            <strong>{metrics.cliCalls7d}</strong>
            <span>
              {t(
                language,
                '近 7 日会议实跑轮次',
                'Live CLI meeting turns in 7 days',
              )}
            </span>
          </div>
        );
      case 'chart_throughput_7d': {
        const pts = metrics.throughput7d;
        const series = [
          {
            key: 'checkpointsPassed',
            label: t(language, '已通过检查点', 'Passed checkpoints'),
            color: 'var(--eng-trend-blue)',
          },
          {
            key: 'tasksClosed',
            label: t(language, '已完成任务', 'Completed tasks'),
            color: 'var(--eng-trend-green)',
          },
          {
            key: 'meetingsHeld',
            label: t(language, '已结束会议', 'Ended meetings'),
            color: 'var(--eng-trend-orange)',
          },
        ] as const;
        const highest = Math.max(
          0,
          ...pts.flatMap(point => series.map(line => point[line.key])),
        );
        if (!highest)
          return (
            <p className="eng-dash-empty" data-testid="dashboard-empty-trend">
              {t(
                language,
                '近 7 日暂无交付记录。',
                'No delivery records in the last 7 days.',
              )}
            </p>
          );
        const step = Math.max(1, Math.ceil(highest / 4));
        const count = Math.ceil(highest / step);
        const toX = (index: number) =>
          34 + (index * 452) / Math.max(1, pts.length - 1);
        const toY = (value: number) => 138 - (value / (count * step)) * 120;
        const date = new Intl.DateTimeFormat(language, {
          month: 'short',
          day: 'numeric',
          timeZone: 'UTC',
        });
        return (
          <div className="eng-trend" data-testid="dashboard-delivery-chart">
            <div className="eng-trend-legend">
              {series.map(line => (
                <span key={line.key}>
                  <i style={{background: line.color}} />
                  {line.label}
                </span>
              ))}
            </div>
            <svg
              viewBox="0 0 520 167"
              role="img"
              aria-label={t(
                language,
                '近七日交付记录',
                'Last seven days of delivery records',
              )}
            >
              {Array.from({length: count + 1}, (_, index) => index * step).map(
                tick => (
                  <g key={tick}>
                    <line
                      x1="34"
                      x2="486"
                      y1={toY(tick)}
                      y2={toY(tick)}
                      stroke="var(--cds-hairline)"
                    />
                    <text
                      x="25"
                      y={toY(tick) + 3}
                      textAnchor="end"
                      fill="var(--cds-ink-muted)"
                      fontSize="10"
                    >
                      {tick}
                    </text>
                  </g>
                ),
              )}
              {series.map(line => (
                <g key={line.key} fill={line.color}>
                  <polyline
                    fill="none"
                    stroke={line.color}
                    strokeWidth="2"
                    points={pts
                      .map((point, index) =>
                        [toX(index), toY(point[line.key])].join(','),
                      )
                      .join(' ')}
                  />
                  {pts.map(
                    (point, index) =>
                      point[line.key] > 0 && (
                        <circle
                          key={point.day}
                          cx={toX(index)}
                          cy={toY(point[line.key])}
                          r="3"
                        >
                          <title>
                            {[
                              date.format(new Date(point.day)),
                              line.label,
                              point[line.key],
                            ].join(' · ')}
                          </title>
                        </circle>
                      ),
                  )}
                </g>
              ))}
              {pts.map((point, index) => (
                <text
                  key={point.day}
                  x={toX(index)}
                  y="158"
                  textAnchor="middle"
                  fill="var(--cds-ink-muted)"
                  fontSize="10"
                >
                  {date.format(new Date(point.day))}
                </text>
              ))}
            </svg>
            <p className="eng-trend-note">
              {t(
                language,
                '按记录最近更新日统计，UTC',
                'By record’s most recent update, UTC',
              )}
            </p>
          </div>
        );
      }

      case 'chart_gate_breakdown': {
        const g = metrics.gateBreakdown;
        if (!metrics.checkpointsTotal)
          return (
            <p className="eng-dash-empty" data-testid="dashboard-empty-gates">
              {t(
                language,
                '流程尚未记录检查点。',
                'No checkpoints recorded for these workflows.',
              )}
            </p>
          );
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
        const total = metrics.checkpointsTotal;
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
          <div className="eng-fleet">
            <p className="eng-trend-note">
              {metrics.cliCalls7d
                ? t(
                    language,
                    '按会议发言者厂商统计，近 7 日',
                    'Last 7 days, by meeting speaker vendor',
                  )
                : t(
                    language,
                    '近 7 日暂无会议 CLI 实跑记录。',
                    'No live CLI meeting turns in the last 7 days.',
                  )}
            </p>
            {metrics.vendorFleet.map(vendor => (
              <div className="eng-fleet-row" key={vendor.vendor}>
                <AgentBrandIcon
                  kernelId={normalizeVendorBrand(vendor.vendor)}
                  theme={theme}
                  size={17}
                />
                <strong>{vendor.label}</strong>
                <div className="eng-fleet-bar" aria-hidden="true">
                  <i
                    style={{
                      width:
                        (metrics.cliCalls7d
                          ? (vendor.calls7d / metrics.cliCalls7d) * 100
                          : 0) + '%',
                    }}
                  />
                </div>
                <span className="eng-fleet-sample">
                  {vendor.calls7d}
                  {vendor.avgLatencyMs === null
                    ? ''
                    : ' · ' + vendor.avgLatencyMs + ' ms'}
                </span>
                {vendor.ready !== null && (
                  <span
                    className={'suite-pill ' + (vendor.ready ? 'is-ok' : '')}
                  >
                    {vendor.ready
                      ? t(language, '已就绪', 'Ready')
                      : t(language, '未就绪', 'Unavailable')}
                  </span>
                )}
              </div>
            ))}
          </div>
        );

      case 'list_active_pipelines': {
        const flows =
          overview?.workflows.filter(workflow => workflow.source !== 'demo') ??
          [];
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
                        {wf.totalCheckpoints > 0
                          ? `${wf.passedCheckpoints}/${wf.totalCheckpoints} ${t(language, '检查点', 'checkpoints')}`
                          : t(language, '待拆解', 'No plan')}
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
    <section
      className="suite-page eng-dashboard"
      data-testid="engineering-dashboard-view"
    >
      {/* Top Bar */}
      <header className="suite-header eng-dashboard-header">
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
            {t(language, '工程总览', 'Engineering Dashboard')}
          </strong>
          {saving ? (
            <span className="suite-pill">
              {t(language, '正在保存…', 'Saving…')}
            </span>
          ) : null}
        </div>

        <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
          <QuickChatToolbarSlot />
          <button
            type="button"
            className="cds-btn is-sm"
            disabled={busy}
            onClick={() => {
              void onRefresh();
              void loadAll().then(
                () => setLoadError(false),
                () => setLoadError(true),
              );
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
      <div className="suite-body eng-dashboard-body">
        {loadError && (
          <p className="eng-dash-empty" role="alert">
            {t(
              language,
              '无法加载看板，请重试刷新。',
              'The dashboard could not load. Try refreshing.',
            )}
          </p>
        )}
        <div className="eng-dashboard-grid">
          {displayedWidgets.map(w => (
            <div
              key={w.id}
              draggable={editMode}
              onDragStart={() => setDragWidgetId(w.id)}
              onDragOver={e => {
                if (editMode) e.preventDefault();
              }}
              onDrop={() => handleDropWidget(w.id)}
              className="suite-card eng-dashboard-card"
              data-size={w.size}
              data-type={w.type}
              data-testid={`dashboard-widget-${w.id}`}
              style={{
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
                  {widgetTitle(w, language)}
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
