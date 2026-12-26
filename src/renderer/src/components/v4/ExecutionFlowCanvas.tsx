import {
  useCallback,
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
  type FlowExecutionGroupLike,
  type FlowNodeRunLogEntry,
  type FlowNodeStatus,
  type FlowPlanLike,
  type ParsedTasksMdResult,
} from '../../../../main/orchestration/spec-task-graph.ts';
import type {ChangeExecutionLedger} from '../../../../shared/execution-ledger.ts';
import type {TwinWorkflowGraph} from '../../../../shared/twin-checkpoint-types.ts';
import type {SessionPlanView} from '../../../../shared/session-plan-types.ts';
import {v4Api, v4Fetch} from '../../api/v4-client.ts';
import type {UnifiedThreadProjection} from '../../api/v4-types.ts';
import {
  ArrowUpRight,
  Check,
  Clock,
  Code2,
  Copy,
  Database,
  ExternalLink,
  FileText,
  Flag,
  GitBranch,
  ListChecks,
  Maximize2,
  Minimize2,
  PackageCheck,
  Pause,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {AgentBrandIcon, type AgentBrandId} from './AgentAvatar.tsx';
import type {DrawerTaskItem} from './CenterEdgeTaskDrawer.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {
  MarkdownFrontmatterBlock,
  parseMarkdownFrontmatter,
} from './MarkdownFrontmatterBlock.tsx';
import {MpMarkdown} from './MpMarkdown.tsx';
import {WorkspaceSource} from './WorkspaceSource.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import './workspace-file-browser.css';
import './workspace-file-wrap.css';
import './execution-flow-canvas.css';

export interface CheckpointRollbackContext {
  readonly checkpointId: string;
  readonly targetSha?: string | null;
  readonly taskId?: string | null;
  readonly nodeId?: string;
  readonly nodeTitle?: string;
}

export interface CheckpointRollbackReceipt {
  readonly checkpointId?: string;
  readonly backupRef?: string;
  readonly restoredSha?: string | null;
  readonly restoredFiles?: readonly string[];
  readonly removedFiles?: readonly string[];
  readonly openSpecRestored?: boolean;
  readonly rewoundAt?: string;
  readonly resetTaskIds?: readonly string[];
}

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
  readonly onRollbackCheckpoint?: (
    checkpointId: string,
    context?: CheckpointRollbackContext,
  ) => Promise<CheckpointRollbackReceipt | void>;
  readonly onRetryTask?: (taskId: string) => Promise<void>;
  readonly onOpenDocs?: () => void;
  readonly onOpenWorkspaceFile?: (
    filePath: string,
    lineStart?: number,
    lineEnd?: number,
  ) => void;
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

interface LiveCheckpointSummary {
  readonly checkpointId: string;
  readonly label?: string;
  readonly taskId?: string;
  readonly changeId?: string;
  readonly createdAt?: string;
}

interface SpecFlowEndpointResponse {
  readonly changeId?: string | null;
  readonly parsedTasksMd?: ParsedTasksMdResult | null;
  readonly plan?: SessionPlanView | null;
  readonly ledger?: ChangeExecutionLedger | null;
  readonly checkpoints?: readonly LiveCheckpointSummary[] | null;
  readonly executionGroups?: readonly FlowExecutionGroupLike[] | null;
}

type IoRefKind = 'task' | 'req' | 'file' | 'checkpoint' | 'dep';

interface IoDocLinkToken {
  readonly label: string;
  readonly kind: IoRefKind;
  readonly target: string;
}

function classifyIoTokens(
  key: string,
  value: string,
): readonly IoDocLinkToken[] {
  const raw = value.trim();
  if (
    !raw ||
    raw === '—' ||
    raw === '-' ||
    raw === '无' ||
    /^none$/i.test(raw)
  ) {
    return [];
  }
  const lowerKey = key.toLowerCase();
  if (/执行组|execution\s*group/i.test(lowerKey)) {
    return [];
  }
  const parts = raw
    .split(/[,，]\s*/)
    .map(p => p.trim())
    .filter(Boolean);

  const tokens: IoDocLinkToken[] = [];
  for (const part of parts) {
    if (
      /^req\b|需求|requirement/i.test(lowerKey) ||
      /^REQ[-_][A-Z0-9._-]+$/i.test(part)
    ) {
      tokens.push({label: part, kind: 'req', target: part});
      continue;
    }
    if (
      /checkpoint|回退锚点|检查点|rollback/i.test(lowerKey) ||
      /^CP[-_][A-Z0-9._-]+$/i.test(part)
    ) {
      tokens.push({label: part, kind: 'checkpoint', target: part});
      continue;
    }
    if (/任务编号|task\s*id|^task$/i.test(lowerKey)) {
      const code = part.replace(/^Task\s+/i, '').trim();
      if (code) tokens.push({label: part, kind: 'task', target: code});
      continue;
    }
    if (/前置依赖|depends|deps|依赖/i.test(lowerKey)) {
      const code = part.replace(/^Task\s+/i, '').trim();
      if (code && code !== '无' && !/^none$/i.test(code)) {
        tokens.push({label: part, kind: 'dep', target: code});
      }
      continue;
    }
    if (
      /目标文件|文件|scope|path|artifact|产物|源码|规格/i.test(lowerKey) ||
      /[\\/]/.test(part) ||
      /\.[a-z0-9]{1,8}(?::\d+(?:-\d+)?)?$/i.test(part)
    ) {
      const cleanPath = part.replace(/^`|`$/g, '').trim();
      if (cleanPath) {
        tokens.push({label: cleanPath, kind: 'file', target: cleanPath});
      }
      continue;
    }
    const embeddedTask = /^Task\s+([A-Za-z0-9._-]+)$/i.exec(part);
    if (embeddedTask) {
      tokens.push({label: part, kind: 'task', target: embeddedTask[1]!});
    }
  }
  return tokens;
}

function findMatchingLine(
  content: string,
  patterns: readonly string[],
): number | undefined {
  const lines = content.split(/\r?\n/);
  const needles = patterns.map(p => p.trim()).filter(Boolean);
  for (const needle of needles) {
    const idx = lines.findIndex(line => line.includes(needle));
    if (idx >= 0) return idx + 1;
  }
  return undefined;
}

interface SpecFlowDiffSummaryPayload {
  readonly addedIds?: readonly string[];
  readonly removedIds?: readonly string[];
  readonly updatedIds?: readonly string[];
}

function formatDiffDeltaBadge(
  diff: SpecFlowDiffSummaryPayload | undefined,
): string {
  if (!diff) return '';
  const parts: string[] = [];
  if (diff.addedIds?.length) parts.push(`+${diff.addedIds.length}`);
  if (diff.updatedIds?.length) parts.push(`~${diff.updatedIds.length}`);
  if (diff.removedIds?.length) parts.push(`-${diff.removedIds.length}`);
  return parts.join(' ');
}

function isRollbackableNode(
  node: FlowCardNode,
  persistedCheckpointIds?: ReadonlySet<string> | null,
): boolean {
  if (
    !node.checkpointId ||
    node.status === 'skipped' ||
    node.id === 'orch-root' ||
    node.id === 'delivery-gate'
  ) {
    return false;
  }
  if (!persistedCheckpointIds) return true;
  return (
    persistedCheckpointIds.has(node.checkpointId) ||
    /^[0-9a-f]{7,40}$/i.test(node.checkpointId)
  );
}

function renderNodeStatusIndicator(
  status: FlowNodeStatus,
  language: StudioLang,
): ReactElement {
  if (status === 'done') {
    return (
      <span
        className="eflow-status-chip is-done"
        aria-label="done"
        title={t(language, '已完成', 'Done')}
      >
        <Check size={12} strokeWidth={2.4} />
      </span>
    );
  }
  if (status === 'running') {
    return (
      <span
        className="eflow-status-chip is-running"
        aria-label="running"
        title={t(language, '运行中', 'Running')}
      >
        <span className="eflow-spinner" />
      </span>
    );
  }
  if (status === 'blocked') {
    return (
      <span
        className="eflow-status-chip is-blocked"
        aria-label="blocked"
        title={t(language, '等待上游依赖', 'Waiting on upstream')}
      >
        <Clock size={12} strokeWidth={2} />
      </span>
    );
  }
  if (status === 'paused') {
    return (
      <span
        className="eflow-status-chip is-paused"
        aria-label="paused"
        title={t(language, '已暂停', 'Paused')}
      >
        <Pause size={12} strokeWidth={2} />
      </span>
    );
  }
  if (status === 'awaiting_human') {
    return (
      <span
        className="eflow-status-chip is-awaiting_human"
        aria-label="awaiting_human"
        title={t(language, '等待人工拍板', 'Needs human decision')}
      >
        {t(language, '待拍板', 'Review')}
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span
        className="eflow-status-chip is-failed"
        aria-label="failed"
        title={t(language, '执行失败', 'Failed')}
      >
        <X size={12} strokeWidth={2.4} />
      </span>
    );
  }
  return (
    <span
      className={`eflow-status-chip is-${status}`}
      aria-label={status}
      title={
        status === 'in_review'
          ? t(language, '待复核', 'In review')
          : status === 'skipped'
            ? t(language, '已跳过', 'Skipped')
            : t(language, '待排期', 'Pending')
      }
    >
      <span className="eflow-pending-dot" />
    </span>
  );
}

const REAL_CLI_BRANDS = new Set<string>([
  'codex',
  'pi',
  'claude-code',
  'gemini',
  'gemini-cli',
  'opencode',
  'deepseek',
]);

function renderFlowNodeIcon(
  node: FlowCardNode,
  theme: 'light' | 'dark',
  size = 15,
): ReactElement {
  if (
    node.id.startsWith('cp:') ||
    (node.id.startsWith('grp:') && node.id.endsWith(':cp')) ||
    (node.stageTone === 'schedule' && Boolean(node.checkpointId))
  ) {
    return (
      <Flag
        size={size}
        strokeWidth={1.9}
        className="eflow-node-glyph is-checkpoint"
      />
    );
  }
  if (node.id === 'delivery-gate') {
    return (
      <PackageCheck
        size={size}
        strokeWidth={1.9}
        className="eflow-node-glyph is-archive"
      />
    );
  }
  if (node.id === 'orch-root') {
    return (
      <GitBranch
        size={size}
        strokeWidth={1.9}
        className="eflow-node-glyph is-orchestrator"
      />
    );
  }
  if (node.linkedThreadId && REAL_CLI_BRANDS.has(node.brand)) {
    return (
      <AgentBrandIcon
        kernelId={node.brand as AgentBrandId}
        theme={theme}
        size={size}
      />
    );
  }
  const primaryCue = `${node.title} ${node.subtitle}`.toLowerCase();
  const stageCue = `${node.stageTone} ${node.stageLabel}`.toLowerCase();
  const pickSemanticIcon = (cue: string): ReactElement | null => {
    if (/qa|review|audit|verify|验收|复核|审校|测试|校验/.test(cue)) {
      return (
        <ShieldCheck
          size={size}
          strokeWidth={1.9}
          className="eflow-node-glyph is-verify"
        />
      );
    }
    if (/data|etl|parse|sql|schema|数据|清洗|解析|文献|索引/.test(cue)) {
      return (
        <Database
          size={size}
          strokeWidth={1.9}
          className="eflow-node-glyph is-data"
        />
      );
    }
    if (/architect|pm|spec|prd|proposal|原型|规格|架构|设计/.test(cue)) {
      return (
        <FileText
          size={size}
          strokeWidth={1.9}
          className="eflow-node-glyph is-spec"
        />
      );
    }
    if (/builder|coder|impl|ui|实现|前端|视图|动效|代码|脚本/.test(cue)) {
      return (
        <Code2
          size={size}
          strokeWidth={1.9}
          className="eflow-node-glyph is-code"
        />
      );
    }
    return null;
  };
  const matched =
    pickSemanticIcon(primaryCue) ||
    (node.stageTone === 'verify' || node.stageTone === 'review' ? (
      <ShieldCheck
        size={size}
        strokeWidth={1.9}
        className="eflow-node-glyph is-verify"
      />
    ) : (
      pickSemanticIcon(stageCue)
    ));
  if (matched) return matched;
  return (
    <ListChecks size={size} strokeWidth={1.9} className="eflow-node-glyph" />
  );
}

function buildNodeMarkdownSummary(
  node: FlowCardNode | null,
  focusedTask: DrawerTaskItem | null,
  language: StudioLang,
): string {
  if (focusedTask?.markdown?.trim()) return focusedTask.markdown;
  if (!node) {
    return t(
      language,
      '在上方点击任意节点，或从中间栏右侧抽屉点选任务查看节点文档。',
      'Click any node above or pick a task from the right-edge drawer to inspect its document.',
    );
  }
  const cleanId =
    node.linkedTaskId ||
    (node.id.startsWith('md:') ? node.id.slice(3) : node.id);
  const lines = [
    '---',
    `id: "${cleanId.replace(/"/g, '\\"')}"`,
    `stage: "${node.stageLabel.replace(/"/g, '\\"')}"`,
    `status: "${node.status}"`,
    ...(node.subtitle
      ? [`executor: "${node.subtitle.replace(/"/g, '\\"')}"`]
      : []),
    ...(node.executionGroupId
      ? [`execution_group: "${node.executionGroupId.replace(/"/g, '\\"')}"`]
      : []),
    ...(node.isDrilldownEntry ? ['drilldown_entry: "true"'] : []),
    ...(node.checkpointId
      ? [`checkpoint: "${node.checkpointId.replace(/"/g, '\\"')}"`]
      : []),
    ...(node.durationLabel && node.durationLabel !== '—'
      ? [`duration: "${node.durationLabel.replace(/"/g, '\\"')}"`]
      : []),
    '---',
    '',
    `# ${node.title}`,
  ];
  if (node.description?.trim()) {
    lines.push('', node.description.trim());
  }
  const scopeBullets = node.inputRows.filter(
    r => !/^阶段|^stage|^状态|^status/i.test(r.key),
  );
  if (scopeBullets.length > 0) {
    lines.push('');
    for (const row of scopeBullets.slice(0, 6)) {
      lines.push(`- ${row.key}：${row.value}`);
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
  onOpenWorkspaceFile,
  onClearFocusedTask,
}: ExecutionFlowCanvasProps): ReactElement {
  const [drillNodeId, setDrillNodeId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    focusedNodeId,
  );
  const [inspectorTab, setInspectorTab] = useState<
    'summary' | 'io' | 'logs' | 'diff'
  >('summary');
  const [logScope, setLogScope] = useState<'node' | 'all'>('node');
  const [logFilter, setLogFilter] = useState<'all' | 'repair' | 'ci' | 'pass'>(
    'all',
  );
  const [expandedLogIds, setExpandedLogIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [liveChangeId, setLiveChangeId] = useState<string | null>(null);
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
  const viewportRef = useRef<HTMLDivElement>(null);
  const lastFocusedDrillEntryKeyRef = useRef<string | null>(null);
  const skipNearestScrollNodeIdRef = useRef<string | null>(null);
  const [zoom, setZoom] = useState(0.88);
  const latestZoomRef = useRef(zoom);
  latestZoomRef.current = zoom;
  const [rollbackFeedback, setRollbackFeedback] = useState<{
    readonly ok: boolean;
    readonly text: string;
  } | null>(null);
  const [pendingRollbackNode, setPendingRollbackNode] =
    useState<FlowCardNode | null>(null);
  const [rollbackInFlight, setRollbackInFlight] = useState(false);
  const [liveSessionPlan, setLiveSessionPlan] =
    useState<SessionPlanView | null>(sessionPlan);
  const [liveParsedTasksMd, setLiveParsedTasksMd] =
    useState<ParsedTasksMdResult | null>(null);
  const [syncState, setSyncState] = useState<'live' | 'syncing' | 'synced'>(
    'live',
  );
  const [syncDeltaText, setSyncDeltaText] = useState<string>('');
  const syncFadeTimerRef = useRef<number | null>(null);
  const lastSyncAtRef = useRef<number>(0);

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
  const [liveCheckpoints, setLiveCheckpoints] = useState<
    readonly LiveCheckpointSummary[]
  >([]);
  const [liveExecutionGroups, setLiveExecutionGroups] = useState<
    readonly FlowExecutionGroupLike[]
  >([]);
  const [checkpointsLoaded, setCheckpointsLoaded] = useState(false);

  useEffect(() => {
    setLiveSessionPlan(sessionPlan);
  }, [sessionPlan]);

  useEffect(() => {
    setLiveParsedTasksMd(null);
    setLiveChangeId(null);
    setLiveCheckpoints([]);
    setLiveExecutionGroups([]);
    setCheckpointsLoaded(false);
    setPendingRollbackNode(null);
    setRollbackFeedback(null);
  }, [sessionId]);

  const markRecentlySynced = useCallback((deltaText = '') => {
    lastSyncAtRef.current = Date.now();
    setSyncState('synced');
    setSyncDeltaText(deltaText);
    if (syncFadeTimerRef.current !== null) {
      window.clearTimeout(syncFadeTimerRef.current);
    }
    syncFadeTimerRef.current = window.setTimeout(() => {
      syncFadeTimerRef.current = null;
      setSyncState('live');
      setSyncDeltaText('');
    }, 5500);
  }, []);

  useEffect(
    () => () => {
      if (syncFadeTimerRef.current !== null) {
        window.clearTimeout(syncFadeTimerRef.current);
      }
    },
    [],
  );

  const refreshLiveFlow = useCallback(
    async (deltaText = '') => {
      if (!sessionId) return;
      setSyncState('syncing');
      try {
        let handledByFlowEndpoint = false;
        try {
          const flowRes = await v4Fetch<SpecFlowEndpointResponse>(
            `/api/v4/sessions/${encodeURIComponent(sessionId)}/execution-flow`,
          );
          if (flowRes && typeof flowRes === 'object') {
            if (
              typeof flowRes.changeId === 'string' &&
              flowRes.changeId.trim()
            ) {
              setLiveChangeId(flowRes.changeId.trim());
            }
            if (flowRes.parsedTasksMd) {
              setLiveParsedTasksMd(flowRes.parsedTasksMd);
              handledByFlowEndpoint = true;
            }
            if (flowRes.plan) {
              setLiveSessionPlan(flowRes.plan);
              handledByFlowEndpoint = true;
            }
            if (flowRes.ledger !== undefined) {
              setExecutionLedger(flowRes.ledger ?? null);
              handledByFlowEndpoint = true;
            }
            if (Array.isArray(flowRes.checkpoints)) {
              setLiveCheckpoints(flowRes.checkpoints);
              setCheckpointsLoaded(true);
            }
            if (Array.isArray(flowRes.executionGroups)) {
              setLiveExecutionGroups(flowRes.executionGroups);
            }
          }
        } catch {
          // Fall back to existing session plan + ledger endpoints.
        }

        if (!handledByFlowEndpoint) {
          const [planRes, ledgerRes] = await Promise.all([
            v4Api.getSessionPlan(sessionId).catch(() => null),
            v4Fetch<{ledger: ChangeExecutionLedger | null}>(
              `/api/v4/sessions/${encodeURIComponent(sessionId)}/execution-ledger`,
            ).catch(() => null),
          ]);
          if (planRes?.plan) {
            setLiveSessionPlan(planRes.plan);
          }
          if (ledgerRes) {
            const activeChangeId =
              planRes?.plan?.changeId ?? sessionPlan?.changeId;
            setExecutionLedger(
              ledgerRes.ledger &&
                (!activeChangeId ||
                  activeChangeId === ledgerRes.ledger.changeId)
                ? ledgerRes.ledger
                : null,
            );
          }
        }
        markRecentlySynced(deltaText);
      } catch {
        setSyncState('live');
      }
    },
    [sessionId, sessionPlan?.changeId, markRecentlySynced],
  );

  useEffect(() => {
    if (!sessionId) {
      setExecutionLedger(null);
      return;
    }
    void refreshLiveFlow();
  }, [sessionId, refreshLiveFlow]);

  useEffect(() => {
    if (!sessionId) return;
    let unsubscribe: (() => void) | null = null;
    try {
      unsubscribe = v4Api.subscribeEvents(ev => {
        if (ev.sessionId && ev.sessionId !== sessionId) return;
        const isSpecFlowEvent =
          ev.type === 'spec_flow_updated' ||
          ev.type === 'spec.flow.updated' ||
          ev.type === 'session.plan.updated' ||
          ev.type === 'execution_ledger_updated' ||
          ev.type === 'checkpoint.rewound';
        if (!isSpecFlowEvent) return;

        if (ev.plan) {
          setLiveSessionPlan(ev.plan);
        }
        const payload =
          ev.payload && typeof ev.payload === 'object'
            ? (ev.payload as {
                readonly parsedTasks?: ParsedTasksMdResult;
                readonly parsedTasksMd?: ParsedTasksMdResult;
                readonly diff?: SpecFlowDiffSummaryPayload;
              })
            : null;
        const directParsed = payload?.parsedTasks ?? payload?.parsedTasksMd;
        const deltaText = formatDiffDeltaBadge(payload?.diff);
        if (directParsed && Array.isArray(directParsed.tasks)) {
          setLiveParsedTasksMd(directParsed);
          markRecentlySynced(deltaText);
        }
        void refreshLiveFlow(deltaText);
      });
    } catch {
      // EventSource may be unavailable in isolated test environments.
    }

    const onCustomSpecFlow = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          readonly sessionId?: string;
          readonly parsedTasks?: ParsedTasksMdResult;
          readonly diff?: SpecFlowDiffSummaryPayload;
        }>
      ).detail;
      if (detail?.sessionId && detail.sessionId !== sessionId) return;
      const deltaText = formatDiffDeltaBadge(detail?.diff);
      if (detail?.parsedTasks && Array.isArray(detail.parsedTasks.tasks)) {
        setLiveParsedTasksMd(detail.parsedTasks);
        markRecentlySynced(deltaText);
      }
      void refreshLiveFlow(deltaText);
    };
    window.addEventListener('harnessless:spec-flow-updated', onCustomSpecFlow);

    const onVisibility = () => {
      if (
        document.visibilityState === 'visible' &&
        Date.now() - lastSyncAtRef.current > 4000
      ) {
        void refreshLiveFlow();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    const pollId = window.setInterval(() => {
      if (
        document.visibilityState === 'visible' &&
        Date.now() - lastSyncAtRef.current > 12_000
      ) {
        void refreshLiveFlow();
      }
    }, 15_000);

    return () => {
      unsubscribe?.();
      window.removeEventListener(
        'harnessless:spec-flow-updated',
        onCustomSpecFlow,
      );
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(pollId);
    };
  }, [sessionId, refreshLiveFlow, markRecentlySynced]);

  useEffect(() => {
    if (!pendingRollbackNode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !rollbackInFlight) {
        setPendingRollbackNode(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingRollbackNode, rollbackInFlight]);

  const activeSessionPlan = liveSessionPlan ?? sessionPlan;
  const effectiveParsedTasksMd = useMemo(
    () =>
      liveParsedTasksMd ??
      parsedTasksMd ??
      sessionPlanToParsedTasksMd(activeSessionPlan),
    [liveParsedTasksMd, parsedTasksMd, activeSessionPlan],
  );

  const flowInput = useMemo(
    () => ({
      sessionTitle,
      liveThreads,
      activePlan,
      twinGraph,
      parsedTasksMd: effectiveParsedTasksMd,
      executionLedger,
      executionGroups: liveExecutionGroups,
      language,
    }),
    [
      sessionTitle,
      liveThreads,
      activePlan,
      twinGraph,
      effectiveParsedTasksMd,
      executionLedger,
      liveExecutionGroups,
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

  const persistedCheckpointIds = useMemo(
    () =>
      checkpointsLoaded
        ? new Set(liveCheckpoints.map(cp => cp.checkpointId))
        : null,
    [checkpointsLoaded, liveCheckpoints],
  );

  const activeLevel = useMemo(() => {
    const rawLevel =
      drillNodeId && overview.nodes.some(n => n.id === drillNodeId)
        ? buildTaskDrilldownFlow(overview, drillNodeId, flowInput)
        : overview;
    if (liveCheckpoints.length === 0) return rawLevel;
    const byTaskId = new Map<string, LiveCheckpointSummary>();
    const byId = new Set<string>();
    for (const cp of liveCheckpoints) {
      byId.add(cp.checkpointId);
      if (cp.taskId && !byTaskId.has(cp.taskId)) {
        byTaskId.set(cp.taskId, cp);
      }
    }
    const enrichedNodes = rawLevel.nodes.map(node => {
      if (node.id.startsWith('grp:') && node.id.endsWith(':impl')) return node;
      if (node.checkpointId && byId.has(node.checkpointId)) return node;
      const matchedByTask = node.linkedTaskId
        ? byTaskId.get(node.linkedTaskId)
        : undefined;
      if (matchedByTask) {
        return {
          ...node,
          checkpointId: matchedByTask.checkpointId,
        };
      }
      if (
        node.stageTone === 'schedule' &&
        node.checkpointId &&
        !byId.has(node.checkpointId)
      ) {
        const anchorCell = node.outputRows.find(
          c => c.key === '回退锚点' || c.key === 'Rollback Anchor',
        );
        const anchorIds = (anchorCell?.value ?? '')
          .split(',')
          .map(s => s.trim())
          .filter(Boolean);
        const realAnchor = anchorIds.find(id => byId.has(id));
        if (realAnchor) {
          return {
            ...node,
            checkpointId: realAnchor,
          };
        }
      }
      return node;
    });
    return {
      ...rawLevel,
      nodes: enrichedNodes,
    };
  }, [drillNodeId, overview, flowInput, liveCheckpoints]);

  useEffect(() => {
    if (!focusedNodeId) return;
    const cleanFocus = focusedNodeId.replace(/^md:/, '').trim();
    const matchedNode = overview.nodes.find(
      n =>
        n.id === focusedNodeId ||
        n.id === `md:${cleanFocus}` ||
        n.linkedTaskId === cleanFocus ||
        n.checkpointId === focusedNodeId ||
        n.linkedThreadId === focusedNodeId,
    );
    if (matchedNode) {
      setDrillNodeId(null);
      setSelectedNodeId(matchedNode.id);
      setInspectorTab('summary');
      return;
    }
    const child = effectiveParsedTasksMd?.tasks.find(
      tk => tk.id === cleanFocus || tk.id === focusedNodeId,
    );
    if (child?.parentId) {
      setDrillNodeId(`md:${child.parentId}`);
      setSelectedNodeId(`sub:${child.id}`);
      setInspectorTab('summary');
    }
  }, [focusedNodeId, overview.nodes, effectiveParsedTasksMd]);

  const activeChangeId = useMemo(
    () =>
      liveChangeId ||
      activeSessionPlan?.changeId ||
      executionLedger?.changeId ||
      liveCheckpoints.find(c => c.changeId)?.changeId ||
      null,
    [
      liveChangeId,
      activeSessionPlan?.changeId,
      executionLedger?.changeId,
      liveCheckpoints,
    ],
  );

  const openDocumentForReference = useCallback(
    async (kind: IoRefKind, rawTarget: string): Promise<void> => {
      const target = rawTarget.trim();
      if (!target) return;

      if (kind === 'file') {
        const lineMatch = /^(.+?):(\d+)(?:-(\d+))?$/.exec(target);
        const filePath = lineMatch ? lineMatch[1]! : target;
        const startLine = lineMatch ? Number(lineMatch[2]) : undefined;
        const endLine = lineMatch?.[3] ? Number(lineMatch[3]) : startLine;
        if (onOpenWorkspaceFile) {
          onOpenWorkspaceFile(filePath, startLine, endLine);
        } else {
          onOpenDocs?.();
        }
        return;
      }

      if (kind === 'dep') {
        const matchedNode = overview.nodes.find(
          n =>
            n.linkedTaskId === target ||
            n.id === target ||
            n.id === `md:${target}`,
        );
        if (!activeChangeId && matchedNode) {
          setSelectedNodeId(matchedNode.id);
          setInspectorTab('summary');
          return;
        }
      }

      const candidates: string[] = [];
      const searchPatterns: string[] = [];

      if (activeChangeId) {
        const base = `docs/changes/${activeChangeId}`;
        if (kind === 'req') {
          candidates.push(
            `${base}/prd.md`,
            `${base}/spec.md`,
            `${base}/proposal.md`,
            `${base}/tasks.md`,
          );
          searchPatterns.push(target);
        } else if (kind === 'checkpoint') {
          candidates.push(
            `${base}/evidence.md`,
            `${base}/tasks.md`,
            `${base}/test.md`,
          );
          searchPatterns.push(target, `cp:${target}`);
        } else {
          candidates.push(
            `${base}/tasks.md`,
            `${base}/prd.md`,
            `${base}/spec.md`,
          );
          searchPatterns.push(
            `id:${target}`,
            `**${target}**`,
            `Task ${target}`,
            target,
          );
        }
      }

      if (sessionId && onOpenWorkspaceFile && candidates.length > 0) {
        let fallbackPath: string | null = null;
        for (const candidate of candidates) {
          try {
            const preview = await v4Api.workspacePreview(sessionId, candidate);
            if (preview && preview.kind === 'text') {
              if (!fallbackPath) fallbackPath = preview.path || candidate;
              const line = findMatchingLine(preview.content, searchPatterns);
              if (line !== undefined) {
                onOpenWorkspaceFile(preview.path || candidate, line, line);
                return;
              }
            }
          } catch {
            // Try next candidate spec document
          }
        }
        if (fallbackPath) {
          onOpenWorkspaceFile(fallbackPath);
          return;
        }
      }

      const fallbackNode = overview.nodes.find(
        n =>
          n.linkedTaskId === target ||
          n.checkpointId === target ||
          n.id === `md:${target}`,
      );
      if (fallbackNode) {
        setSelectedNodeId(fallbackNode.id);
        setInspectorTab('summary');
        return;
      }
      onOpenDocs?.();
    },
    [
      sessionId,
      activeChangeId,
      overview.nodes,
      onOpenWorkspaceFile,
      onOpenDocs,
    ],
  );

  const toggleLogExpanded = useCallback((id: string) => {
    setExpandedLogIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const effectiveSelectedId = drawerPreview
    ? null
    : ((selectedNodeId && activeLevel.nodes.some(n => n.id === selectedNodeId)
        ? selectedNodeId
        : activeLevel.entryNodeId &&
            activeLevel.nodes.some(n => n.id === activeLevel.entryNodeId)
          ? activeLevel.entryNodeId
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

  const selectedTask = activeSessionPlan?.phases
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

  const activeLevelNodesRef = useRef(activeLevel.nodes);
  activeLevelNodesRef.current = activeLevel.nodes;

  const drillEntryKey =
    activeLevel.level === 'drilldown' && activeLevel.entryNodeId
      ? `${activeLevel.parentNodeId ?? ''}:${activeLevel.entryNodeId}`
      : null;

  useEffect(() => {
    if (!drillEntryKey || !activeLevel.entryNodeId) {
      lastFocusedDrillEntryKeyRef.current = null;
      return;
    }
    if (lastFocusedDrillEntryKeyRef.current === drillEntryKey) return;
    const entryNode = activeLevelNodesRef.current.find(
      n => n.id === activeLevel.entryNodeId,
    );
    if (!entryNode) return;
    lastFocusedDrillEntryKeyRef.current = drillEntryKey;
    skipNearestScrollNodeIdRef.current = entryNode.id;
    setSelectedNodeId(entryNode.id);
    setInspectorCollapsed(false);

    const frameId = window.requestAnimationFrame(() => {
      const viewport = viewportRef.current;
      if (!viewport) return;
      const currentZoom = latestZoomRef.current;
      const pos = nodePos(entryNode);
      const centerX = (pos.x + CARD_W / 2) * currentZoom;
      const centerY = (pos.y + CARD_H / 2) * currentZoom;
      const maxLeft = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
      const maxTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      viewport.scrollTo({
        left: Math.min(
          maxLeft,
          Math.max(0, Math.round(centerX - viewport.clientWidth / 2)),
        ),
        top: Math.min(
          maxTop,
          Math.max(0, Math.round(centerY - viewport.clientHeight / 2)),
        ),
        behavior: 'auto',
      });
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [drillEntryKey, activeLevel.entryNodeId]);

  useEffect(() => {
    if (!effectiveSelectedId) return;
    if (skipNearestScrollNodeIdRef.current === effectiveSelectedId) {
      skipNearestScrollNodeIdRef.current = null;
      return;
    }
    const node = Array.from(
      rootRef.current?.querySelectorAll<HTMLElement>('.eflow-card') ?? [],
    ).find(el => el.dataset.testid === 'flow-node-' + effectiveSelectedId);
    node?.scrollIntoView({block: 'nearest', inline: 'nearest'});
  }, [effectiveSelectedId]);

  const parsedSummary = useMemo(() => {
    const parsed = parseMarkdownFrontmatter(summaryMarkdown);
    const fields = [...parsed.fields];
    if (selectedTask?.acceptance) {
      const idx = fields.findIndex(f => f.key.toLowerCase() === 'status');
      const acceptanceRow = {
        key: 'acceptance',
        value: nodeAcceptanceLabel(selectedTask, language),
      };
      if (idx >= 0) {
        fields.splice(idx + 1, 0, acceptanceRow);
      } else {
        fields.unshift(acceptanceRow);
      }
    }
    if (
      selectedTask?.bindingId &&
      selectedTask.markdown &&
      activeLevel.level === 'overview' &&
      selectedNode?.metricLabel
    ) {
      fields.push({
        key: 'progress',
        value: selectedNode.metricLabel,
      });
    }
    return {fields, body: parsed.body};
  }, [
    summaryMarkdown,
    selectedTask,
    language,
    activeLevel.level,
    selectedNode?.metricLabel,
  ]);

  const inspectorMetrics = useMemo(() => {
    const ioCount =
      (selectedNode?.inputRows.length ?? 0) +
      (selectedNode?.outputRows.length ?? 0);
    const parent =
      activeLevel.level === 'overview'
        ? selectedNode
        : overview.nodes.find(n => n.id === activeLevel.parentNodeId);
    const allStageLogs: readonly FlowNodeRunLogEntry[] = parent?.runLogs?.length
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
    const hasDiff = Boolean(selectedNode?.diffSummary?.trim());
    return {ioCount, allStageLogs, nodeOnlyLogs, hasDiff};
  }, [activeLevel, overview, selectedNode, flowInput]);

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

  const handleRequestRollback = (node: FlowCardNode): void => {
    if (!isRollbackableNode(node, persistedCheckpointIds)) return;
    setRollbackFeedback(null);
    setPendingRollbackNode(node);
  };

  const handleConfirmRollback = async (node: FlowCardNode): Promise<void> => {
    if (!node.checkpointId) return;
    if (!onRollbackCheckpoint) {
      setPendingRollbackNode(null);
      setRollbackFeedback({
        ok: false,
        text: t(
          language,
          '当前视图未连接检查点回退接口',
          'Checkpoint rollback handler is not connected',
        ),
      });
      return;
    }
    setRollbackInFlight(true);
    setRollbackFeedback(null);
    try {
      const receipt = await onRollbackCheckpoint(node.checkpointId, {
        checkpointId: node.checkpointId,
        taskId: node.linkedTaskId,
        nodeId: node.id,
        nodeTitle: node.title,
      });
      setPendingRollbackNode(null);
      const parts: string[] = [
        t(
          language,
          `已回退至检查点 ${node.checkpointId}`,
          `Rewound to checkpoint ${node.checkpointId}`,
        ),
      ];
      if (receipt?.restoredFiles?.length) {
        parts.push(
          t(
            language,
            `还原 ${receipt.restoredFiles.length} 个文件`,
            `${receipt.restoredFiles.length} files restored`,
          ),
        );
      }
      if (receipt?.removedFiles?.length) {
        parts.push(
          t(
            language,
            `清理 ${receipt.removedFiles.length} 个新增文件`,
            `${receipt.removedFiles.length} added files removed`,
          ),
        );
      }
      if (receipt?.backupRef) {
        parts.push(
          t(
            language,
            `备份 ${receipt.backupRef}`,
            `Backup ${receipt.backupRef}`,
          ),
        );
      }
      setRollbackFeedback({ok: true, text: parts.join(' · ')});
      void refreshLiveFlow();
    } catch (err) {
      setPendingRollbackNode(null);
      const message =
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : t(language, '检查点回退失败', 'Checkpoint rollback failed');
      setRollbackFeedback({ok: false, text: message});
    } finally {
      setRollbackInFlight(false);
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
              setPendingRollbackNode(null);
              setRollbackFeedback(null);
            }}
          >
            <CdsIcon name="Tasks" size="xs" />
            <span>{activeLevel.breadcrumbRoot}</span>
          </button>
          {activeLevel.breadcrumbCurrent ? (
            <>
              <span className="eflow-crumb-sep">/</span>
              <span
                className={`eflow-crumb-item is-current ${activeLevel.executionGroupId ? 'is-group-drill' : ''}`}
                data-testid="flow-breadcrumb-drill"
                data-execution-group={activeLevel.executionGroupId ?? undefined}
                title={activeLevel.breadcrumbCurrent}
              >
                {activeLevel.breadcrumbCurrent}
              </span>
            </>
          ) : null}
        </div>

        <div className="eflow-topbar-right">
          {sessionId ? (
            <button
              type="button"
              className={`eflow-badge is-sync-${syncState}`}
              data-testid="flow-spec-sync-badge"
              title={t(
                language,
                '点击立即从 OpenSpec 同步最新任务节点',
                'Click to refresh task nodes from OpenSpec now',
              )}
              onClick={() => void refreshLiveFlow()}
            >
              <span className="eflow-badge-dot" />
              <span>
                {syncState === 'syncing'
                  ? t(language, '正在同步规格…', 'Syncing specs…')
                  : syncState === 'synced'
                    ? `${t(language, '刚刚同步', 'Just synced')}${syncDeltaText ? ` · ${syncDeltaText}` : ''}`
                    : t(language, '规格实时同步中', 'Live spec sync')}
              </span>
            </button>
          ) : null}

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
              <span className="eflow-badge-dot" />
              <span>
                {t(
                  language,
                  `待拍板 (${activeLevel.needsHumanCount})`,
                  `Needs you (${activeLevel.needsHumanCount})`,
                )}
              </span>
            </span>
          ) : null}
        </div>
      </div>

      {pendingRollbackNode && pendingRollbackNode.checkpointId ? (
        <div
          className="eflow-rollback-confirm"
          role="alertdialog"
          aria-label={t(
            language,
            '确认回退检查点',
            'Confirm checkpoint rollback',
          )}
          data-testid="flow-rollback-confirm"
        >
          <div className="eflow-rollback-confirm-body">
            <strong className="eflow-rollback-confirm-title">
              <RotateCcw size={13} />
              <span>
                {t(
                  language,
                  `回退至检查点 ${pendingRollbackNode.checkpointId}`,
                  `Rewind to checkpoint ${pendingRollbackNode.checkpointId}`,
                )}
              </span>
            </strong>
            <span className="eflow-rollback-confirm-desc">
              {t(
                language,
                `节点「${pendingRollbackNode.title}」：回退前会自动创建安全备份，该检查点之后的下游节点将重置为待执行。`,
                `Node "${pendingRollbackNode.title}": a safety backup will be created first, and downstream nodes after this checkpoint will reset to pending.`,
              )}
            </span>
          </div>
          <div className="eflow-rollback-confirm-actions">
            <button
              type="button"
              className="eflow-rollback-cancel-btn"
              data-testid="flow-rollback-cancel"
              disabled={rollbackInFlight}
              onClick={() => setPendingRollbackNode(null)}
            >
              {t(language, '取消', 'Cancel')}
            </button>
            <button
              type="button"
              className="eflow-rollback-submit-btn"
              data-testid="flow-rollback-submit"
              disabled={rollbackInFlight || busy}
              onClick={() => void handleConfirmRollback(pendingRollbackNode)}
            >
              {rollbackInFlight
                ? t(language, '回退中…', 'Rewinding…')
                : t(language, '确认回退', 'Confirm rollback')}
            </button>
          </div>
        </div>
      ) : null}

      {/* Main Clean Flat Horizontal Multi-Level DAG Canvas */}
      <div
        ref={viewportRef}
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
                    className={`eflow-card ${isSelected ? 'is-selected' : ''} ${node.isDrilldownEntry ? 'is-drilldown-entry' : ''} is-status-${node.status}`}
                    data-testid={`flow-node-${node.id}`}
                    data-status={node.status}
                    data-execution-group={node.executionGroupId ?? undefined}
                    data-drilldown-entry={
                      node.isDrilldownEntry ? 'true' : undefined
                    }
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
                        onClearFocusedTask?.();
                        setDrillNodeId(node.id);
                        setSelectedNodeId(null);
                      }
                    }}
                  >
                    <span className={`eflow-stage-pill tone-${node.stageTone}`}>
                      {node.stageLabel}
                    </span>
                    {node.isDrilldownEntry ? (
                      <span
                        className="eflow-entry-badge"
                        data-testid={`flow-entry-badge-${node.id}`}
                      >
                        {t(language, '当前入口', 'Entry')}
                      </span>
                    ) : activeLevel.level === 'overview' &&
                      node.executionGroupId ? (
                      <span
                        className="eflow-group-pill"
                        data-testid={`flow-group-badge-${node.id}`}
                        title={t(
                          language,
                          `执行组 ${node.executionGroupId}`,
                          `Execution group ${node.executionGroupId}`,
                        )}
                      >
                        {node.executionGroupId}
                      </span>
                    ) : null}

                    <div className="eflow-card-head">
                      <span className="eflow-card-icon">
                        {renderFlowNodeIcon(node, theme, 15)}
                      </span>
                      <div className="eflow-card-titles">
                        <strong className="eflow-card-title" title={node.title}>
                          {node.title}
                        </strong>
                        <span className="eflow-card-sub">{node.subtitle}</span>
                      </div>
                      {renderNodeStatusIndicator(node.status, language)}
                    </div>

                    <p className="eflow-card-desc" title={node.description}>
                      {node.description}
                    </p>

                    <div className="eflow-card-foot">
                      <span className="eflow-card-metric">
                        {node.metricLabel}
                      </span>
                      <div className="eflow-card-actions">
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
                              `展开 (${node.drilldownCount})`,
                              `Drill (${node.drilldownCount})`,
                            )}
                          </button>
                        ) : null}
                        {isRollbackableNode(node, persistedCheckpointIds) ? (
                          <button
                            type="button"
                            className="eflow-drill-btn is-rollback"
                            data-testid={`flow-rollback-${node.id}`}
                            disabled={busy || rollbackInFlight}
                            title={t(
                              language,
                              `回退至检查点 ${node.checkpointId}`,
                              `Rewind to checkpoint ${node.checkpointId}`,
                            )}
                            onClick={e => {
                              e.stopPropagation();
                              handleRequestRollback(node);
                            }}
                          >
                            <RotateCcw size={10} />
                            <span>
                              {activeLevel.level === 'overview' &&
                              node.drilldownCount > 0
                                ? t(language, '回退', 'Rewind')
                                : t(language, '回退到此检查点', 'Rewind')}
                            </span>
                          </button>
                        ) : null}
                      </div>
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
          {rollbackFeedback ? (
            <span
              className={`eflow-notice-pill ${rollbackFeedback.ok ? '' : 'is-error'}`}
              data-testid="flow-rollback-feedback"
              title={rollbackFeedback.text}
            >
              {rollbackFeedback.text}
            </span>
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

      {/* Bottom Document & Execution Inspector */}
      <div
        className={`eflow-inspector is-single-pane ${inspectorCollapsed ? 'is-collapsed' : ''} ${inspectorMaximized ? 'is-maximized' : ''}`}
        data-testid="flow-bottom-inspector"
      >
        <div className="eflow-inspector-right">
          {/* Tier 1: Calm Document Header Bar (Title + Preview/Raw + Minimal Icon Actions) */}
          <div className="eflow-doc-bar">
            <div className="eflow-doc-crumb">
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
                {selectedNode && !drawerPreview ? (
                  <span className="eflow-doc-crumb-icon" aria-hidden="true">
                    {renderFlowNodeIcon(selectedNode, theme, 14)}
                  </span>
                ) : null}
                <strong
                  title={drawerPreview?.code || selectedNode?.title || ''}
                >
                  {drawerPreview?.code || selectedNode?.title || '—'}
                </strong>
              </button>
            </div>

            <div className="eflow-doc-actions">
              {inspectorTab === 'summary' && !inspectorCollapsed ? (
                <div
                  className="eflow-preview-toggle"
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
                    className={`eflow-preview-seg ${mdViewMode === 'rendered' ? 'is-active' : ''}`}
                    onClick={() => setMdViewMode('rendered')}
                  >
                    {t(language, '预览', 'Preview')}
                  </button>
                  <button
                    type="button"
                    data-testid="flow-md-mode-raw"
                    className={`eflow-preview-seg ${mdViewMode === 'raw' ? 'is-active' : ''}`}
                    onClick={() => setMdViewMode('raw')}
                  >
                    {t(language, '源码', 'Raw')}
                  </button>
                </div>
              ) : null}

              {!drawerPreview &&
              selectedNode &&
              isRollbackableNode(selectedNode, persistedCheckpointIds) ? (
                <button
                  type="button"
                  className="eflow-action-btn is-rewind"
                  data-testid="flow-inspector-rollback"
                  disabled={busy || rollbackInFlight}
                  title={t(
                    language,
                    `回退至检查点 ${selectedNode.checkpointId}`,
                    `Rewind to checkpoint ${selectedNode.checkpointId}`,
                  )}
                  onClick={() => handleRequestRollback(selectedNode)}
                >
                  <RotateCcw size={12} />
                  <span>{t(language, '回退', 'Rewind')}</span>
                </button>
              ) : null}

              {!drawerPreview &&
              selectedNode?.linkedThreadId &&
              onSelectLiveThread ? (
                <button
                  type="button"
                  className="eflow-action-icon-btn"
                  title={t(language, '打开关联对话', 'Open linked thread')}
                  onClick={() => handleOpenLinkedThread(selectedNode)}
                >
                  <ExternalLink size={13} />
                </button>
              ) : null}

              {!drawerPreview && selectedNode?.linkedTaskId && onRetryTask ? (
                <button
                  type="button"
                  className="eflow-action-icon-btn"
                  disabled={busy}
                  title={t(language, '重试此节点', 'Retry node')}
                  onClick={() => void onRetryTask(selectedNode.linkedTaskId!)}
                >
                  <RefreshCw size={13} />
                </button>
              ) : null}

              {inspectorTab === 'summary' && !inspectorCollapsed ? (
                <button
                  type="button"
                  className="eflow-action-icon-btn"
                  title={
                    copiedMd
                      ? t(language, '已复制 Markdown', 'Copied Markdown')
                      : t(language, '复制 Markdown', 'Copy Markdown')
                  }
                  onClick={handleCopySummary}
                >
                  {copiedMd ? <Check size={13} /> : <Copy size={13} />}
                </button>
              ) : null}

              <button
                type="button"
                className="eflow-action-icon-btn"
                data-testid="flow-inspector-maximize"
                title={
                  inspectorMaximized
                    ? t(language, '恢复上下分屏', 'Restore split view')
                    : t(language, '全屏阅读节点详情', 'Expand inspector')
                }
                onClick={() => {
                  setInspectorCollapsed(false);
                  setInspectorMaximized(prev => !prev);
                }}
              >
                {inspectorMaximized ? (
                  <Minimize2 size={13} />
                ) : (
                  <Maximize2 size={13} />
                )}
              </button>
            </div>
          </div>

          {/* Tier 2: Clean Underline Section Strip (4 Non-Redundant Sections) */}
          {!inspectorCollapsed ? (
            <div className="eflow-section-bar" role="tablist">
              {(
                [
                  {
                    id: 'summary' as const,
                    label: t(language, '文档', 'Document'),
                    count: null,
                    dot: false,
                  },
                  {
                    id: 'io' as const,
                    label: t(language, '输入输出', 'I/O'),
                    count:
                      inspectorMetrics.ioCount > 0
                        ? inspectorMetrics.ioCount
                        : null,
                    dot: false,
                  },
                  {
                    id: 'logs' as const,
                    label: t(language, '运行日志', 'Run Logs'),
                    count:
                      inspectorMetrics.allStageLogs.length > 0
                        ? inspectorMetrics.allStageLogs.length
                        : null,
                    dot: false,
                  },
                  {
                    id: 'diff' as const,
                    label: t(language, '代码变更', 'Diff'),
                    count: null,
                    dot: inspectorMetrics.hasDiff,
                  },
                ] as const
              ).map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  data-testid={`flow-inspector-tab-${tab.id}`}
                  aria-selected={inspectorTab === tab.id}
                  className={`eflow-section-tab ${inspectorTab === tab.id ? 'is-active' : ''}`}
                  onClick={() => setInspectorTab(tab.id)}
                >
                  <span>{tab.label}</span>
                  {tab.count !== null ? (
                    <span className="eflow-section-count">{tab.count}</span>
                  ) : null}
                  {tab.dot ? <span className="eflow-section-dot" /> : null}
                </button>
              ))}
            </div>
          ) : null}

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
                    <MarkdownFrontmatterBlock
                      fields={
                        drawerPreview
                          ? [
                              {
                                key: drawerPreview.historyId
                                  ? 'history'
                                  : 'phase',
                                value: drawerPreview.phaseTitle,
                              },
                              ...parsedSummary.fields,
                            ]
                          : parsedSummary.fields
                      }
                      testId="flow-task-frontmatter"
                    />
                    <MpMarkdown
                      text={parsedSummary.body}
                      onFileClick={filePath =>
                        void openDocumentForReference('file', filePath)
                      }
                    />
                  </div>
                )
              ) : inspectorTab === 'io' ? (
                <div
                  className="eflow-io-structured"
                  data-testid="flow-io-panel"
                >
                  {(selectedNode?.inputRows.length ?? 0) === 0 &&
                  (selectedNode?.outputRows.length ?? 0) === 0 ? (
                    <div className="eflow-runlogs-empty">
                      {t(
                        language,
                        '当前节点尚未产生输入或输出记录。',
                        'No input or output records on this node yet.',
                      )}
                    </div>
                  ) : (
                    <>
                      {(selectedNode?.inputRows.length ?? 0) > 0 ? (
                        <section className="eflow-io-group">
                          <h4 className="eflow-io-group-title">
                            {t(language, '输入', 'Inputs')}
                          </h4>
                          <dl className="md-fm-grid eflow-io-dl">
                            {selectedNode!.inputRows.map(row => {
                              const tokens = classifyIoTokens(
                                row.key,
                                row.value,
                              );
                              return (
                                <div key={row.key} className="md-fm-row">
                                  <dt className="md-fm-key">{row.key}</dt>
                                  <dd className="md-fm-val">
                                    {tokens.length > 0 ? (
                                      <span className="eflow-io-links">
                                        {row.status ? (
                                          <span
                                            className={`eflow-io-inline-dot is-${row.status}`}
                                            aria-hidden="true"
                                          />
                                        ) : null}
                                        {tokens.map((tok, i) => (
                                          <span
                                            key={`${tok.kind}:${tok.target}:${i}`}
                                            className="eflow-io-link-wrap"
                                          >
                                            {i > 0 ? (
                                              <span className="eflow-io-link-sep">
                                                ,{' '}
                                              </span>
                                            ) : null}
                                            <button
                                              type="button"
                                              className="eflow-io-doc-link"
                                              data-testid="flow-io-doc-link"
                                              data-ref-kind={tok.kind}
                                              data-ref-target={tok.target}
                                              title={t(
                                                language,
                                                `跳转到文档查看 ${tok.label}`,
                                                `Open document for ${tok.label}`,
                                              )}
                                              onClick={() =>
                                                void openDocumentForReference(
                                                  tok.kind,
                                                  tok.target,
                                                )
                                              }
                                            >
                                              <span>{tok.label}</span>
                                              <ArrowUpRight
                                                size={11}
                                                className="eflow-io-link-arrow"
                                              />
                                            </button>
                                          </span>
                                        ))}
                                      </span>
                                    ) : row.status ? (
                                      <span
                                        className={`eflow-io-inline-status is-${row.status}`}
                                      >
                                        <span className="eflow-io-inline-dot" />
                                        <span>{row.value}</span>
                                      </span>
                                    ) : (
                                      row.value
                                    )}
                                  </dd>
                                </div>
                              );
                            })}
                          </dl>
                        </section>
                      ) : null}

                      {(selectedNode?.outputRows.length ?? 0) > 0 ? (
                        <section className="eflow-io-group">
                          <h4 className="eflow-io-group-title">
                            {t(language, '输出', 'Outputs')}
                          </h4>
                          <dl className="md-fm-grid eflow-io-dl">
                            {selectedNode!.outputRows.map(row => {
                              const tokens = classifyIoTokens(
                                row.key,
                                row.value,
                              );
                              return (
                                <div key={row.key} className="md-fm-row">
                                  <dt className="md-fm-key">{row.key}</dt>
                                  <dd className="md-fm-val">
                                    {tokens.length > 0 ? (
                                      <span className="eflow-io-links">
                                        {row.status ? (
                                          <span
                                            className={`eflow-io-inline-dot is-${row.status}`}
                                            aria-hidden="true"
                                          />
                                        ) : null}
                                        {tokens.map((tok, i) => (
                                          <span
                                            key={`${tok.kind}:${tok.target}:${i}`}
                                            className="eflow-io-link-wrap"
                                          >
                                            {i > 0 ? (
                                              <span className="eflow-io-link-sep">
                                                ,{' '}
                                              </span>
                                            ) : null}
                                            <button
                                              type="button"
                                              className="eflow-io-doc-link"
                                              data-testid="flow-io-doc-link"
                                              data-ref-kind={tok.kind}
                                              data-ref-target={tok.target}
                                              title={t(
                                                language,
                                                `跳转到文档查看 ${tok.label}`,
                                                `Open document for ${tok.label}`,
                                              )}
                                              onClick={() =>
                                                void openDocumentForReference(
                                                  tok.kind,
                                                  tok.target,
                                                )
                                              }
                                            >
                                              <span>{tok.label}</span>
                                              <ArrowUpRight
                                                size={11}
                                                className="eflow-io-link-arrow"
                                              />
                                            </button>
                                          </span>
                                        ))}
                                      </span>
                                    ) : row.status ? (
                                      <span
                                        className={`eflow-io-inline-status is-${row.status}`}
                                      >
                                        <span className="eflow-io-inline-dot" />
                                        <span>{row.value}</span>
                                      </span>
                                    ) : (
                                      row.value
                                    )}
                                  </dd>
                                </div>
                              );
                            })}
                          </dl>
                        </section>
                      ) : null}
                    </>
                  )}
                </div>
              ) : inspectorTab === 'logs' ? (
                (() => {
                  const {allStageLogs, nodeOnlyLogs} = inspectorMetrics;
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
                      <div className="eflow-log-toolbar">
                        {activeLevel.level === 'drilldown' ? (
                          <div className="eflow-log-scope-links">
                            <button
                              type="button"
                              className={`eflow-log-filter-btn ${logScope === 'node' ? 'is-active' : ''}`}
                              onClick={() => setLogScope('node')}
                            >
                              {t(
                                language,
                                `当前节点 (${nodeOnlyLogs.length})`,
                                `Node (${nodeOnlyLogs.length})`,
                              )}
                            </button>
                            <span className="eflow-log-sep">/</span>
                            <button
                              type="button"
                              className={`eflow-log-filter-btn ${logScope === 'all' ? 'is-active' : ''}`}
                              onClick={() => setLogScope('all')}
                            >
                              {t(
                                language,
                                `全链路 (${allStageLogs.length})`,
                                `All (${allStageLogs.length})`,
                              )}
                            </button>
                          </div>
                        ) : (
                          <span className="eflow-runlogs-meta">
                            {t(
                              language,
                              `共 ${allStageLogs.length} 条记录`,
                              `${allStageLogs.length} entries`,
                            )}
                          </span>
                        )}

                        <div className="eflow-log-filters" role="group">
                          {(
                            [
                              ['all', '全部', 'All'],
                              ['repair', '异常与修复', 'Issues'],
                              ['ci', 'CI 检查', 'CI'],
                              ['pass', '已通过', 'Passed'],
                            ] as const
                          ).map(([fid, zh, en]) => (
                            <button
                              key={fid}
                              type="button"
                              className={`eflow-log-filter-btn ${logFilter === fid ? 'is-active' : ''}`}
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
                            '暂无匹配的运行记录。',
                            'No matching execution logs.',
                          )}
                        </div>
                      ) : (
                        <ol className="eflow-log-stream">
                          {filteredLogs.map(entry => {
                            const isExpanded = expandedLogIds.has(entry.id);
                            const metaParts: string[] = [];
                            if (entry.actor) metaParts.push(entry.actor);
                            if (entry.durationMs !== undefined) {
                              metaParts.push(`${entry.durationMs}ms`);
                            }
                            if (entry.exitCode !== undefined) {
                              metaParts.push(`exit ${entry.exitCode}`);
                            }
                            return (
                              <li
                                key={entry.id}
                                className={`eflow-log-entry is-${entry.level}`}
                              >
                                <time className="eflow-log-ts">
                                  {entry.timestamp}
                                </time>
                                <div className="eflow-log-main">
                                  <div className="eflow-log-line">
                                    <span
                                      className={`eflow-log-dot is-${entry.level}`}
                                      aria-hidden="true"
                                    />
                                    <span className="eflow-log-phase">
                                      {entry.phase}
                                    </span>
                                    <span className="eflow-log-summary">
                                      {entry.summary}
                                    </span>
                                    {metaParts.length > 0 ? (
                                      <span
                                        className={`eflow-log-meta ${entry.exitCode !== undefined && entry.exitCode !== 0 ? 'is-err' : ''}`}
                                      >
                                        {metaParts.join(' · ')}
                                      </span>
                                    ) : null}
                                  </div>
                                  {entry.command ? (
                                    <div className="eflow-log-cmd-row">
                                      <code className="eflow-log-cmd">
                                        $ {entry.command}
                                      </code>
                                      {entry.detail ? (
                                        <button
                                          type="button"
                                          className="eflow-log-expand-btn"
                                          onClick={() =>
                                            toggleLogExpanded(entry.id)
                                          }
                                        >
                                          {isExpanded
                                            ? t(language, '收起', 'Hide')
                                            : t(language, '查看输出', 'Output')}
                                        </button>
                                      ) : null}
                                    </div>
                                  ) : entry.detail ? (
                                    <button
                                      type="button"
                                      className="eflow-log-expand-btn"
                                      onClick={() =>
                                        toggleLogExpanded(entry.id)
                                      }
                                    >
                                      {isExpanded
                                        ? t(language, '收起详情', 'Hide detail')
                                        : t(language, '查看详情', 'Detail')}
                                    </button>
                                  ) : null}
                                  {entry.detail && isExpanded ? (
                                    <pre className="eflow-log-detail">
                                      {entry.detail}
                                    </pre>
                                  ) : null}
                                </div>
                              </li>
                            );
                          })}
                        </ol>
                      )}
                    </div>
                  );
                })()
              ) : (
                (() => {
                  const rawDiff = selectedNode?.diffSummary?.trim();
                  if (!rawDiff) {
                    return (
                      <div className="eflow-runlogs-empty">
                        {t(
                          language,
                          '当前节点暂无未归档代码变更。',
                          'No unarchived worktree diff on this node.',
                        )}
                      </div>
                    );
                  }
                  const diffLines = rawDiff.split(/\r?\n/);
                  return (
                    <div
                      className="eflow-diff-view"
                      data-testid="flow-diff-panel"
                    >
                      {diffLines.map((line, idx) => {
                        const cls = line.startsWith('@@')
                          ? 'is-hunk'
                          : line.startsWith('+++') || line.startsWith('---')
                            ? 'is-meta'
                            : line.startsWith('+')
                              ? 'is-add'
                              : line.startsWith('-')
                                ? 'is-del'
                                : '';
                        return (
                          <div key={idx} className={`eflow-diff-line ${cls}`}>
                            {line || ' '}
                          </div>
                        );
                      })}
                    </div>
                  );
                })()
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
