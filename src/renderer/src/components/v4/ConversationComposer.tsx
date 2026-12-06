import {createPortal} from 'react-dom';
import {
  anchorAboveRect,
  popupPosToStyle,
  type AnchoredPopupPos,
} from './composer-popup.ts';
import {t, type StudioLang} from './studioLocale.ts';
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from 'react';
import type {ConversationRunOptions} from '../../../../shared/v4-types.ts';

export function hasCliEffort(cli?: string) {
  return !cli || ['pi', 'codex', 'claude', 'claude-code', 'agy'].includes(cli);
}
const defaults: ConversationRunOptions = {};
const selections = new Map<string, ConversationRunOptions>();
const listeners = new Set<() => void>();

/** The same thread may be open in the centre column and the inspector. */
export function useComposerRun(target: string) {
  const run = useSyncExternalStore(subscribe, () => {
    if (!selections.has(target)) {
      let restored = defaults;
      try {
        const raw = localStorage.getItem('harnessless:composer-run:' + target);
        if (raw) restored = JSON.parse(raw) ?? defaults;
      } catch {
        /* Storage may be unavailable for a temporary preview. */
      }
      selections.set(target, restored);
    }
    return selections.get(target) ?? defaults;
  });
  function update(patch: Partial<ConversationRunOptions>) {
    selections.set(target, {...selections.get(target), ...patch});
    try {
      localStorage.setItem(
        'harnessless:composer-run:' + target,
        JSON.stringify(selections.get(target)),
      );
    } catch {
      /* Keep transient selection. */
    }
    for (const notify of listeners) notify();
  }
  return [run, update] as const;
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function ComposerInput({
  add,
  tokens,
  field,
  submit,
}: {
  add?: ReactNode;
  tokens?: ReactNode;
  field: ComponentProps<'textarea'> & {'data-testid'?: string};
  submit: ReactNode;
}) {
  return (
    <div className="mpw-scroll">
      <div className="mpw-input-line is-claude-pill-line">
        {add}
        <div
          className="mpw-grow"
          style={{minWidth: 0, flex: '1 1 0%', overflow: 'hidden'}}
        >
          {tokens}
          <textarea rows={1} className="mpw-input" {...field} />
        </div>
        {submit}
      </div>
    </div>
  );
}

export function ComposerToolbar({
  model,
  effort,
  mode,
  context,
}: {
  model: ReactNode;
  effort?: ReactNode;
  mode: ReactNode;
  context?: ReactNode;
}) {
  return (
    <div className="mpw-claude-footer-right">
      <span className="mpw-claude-model-group">
        {model}
        {effort}
      </span>
      {mode}
      {context}
    </div>
  );
}

export function ComposerSeat({
  children,
  prompt,
  ...props
}: ComponentProps<'div'> & {prompt?: ReactNode}) {
  return (
    <div {...props} className="mpw-composer-seat">
      {prompt}
      <div className="mpw-composer-stack">{children}</div>
    </div>
  );
}

export interface ComposerUsage {
  tokens: number;
  limit: number;
}
export function contextUsage(value: unknown): ComposerUsage | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const {lastContextTokens, contextWindow} = value as {
    lastContextTokens?: unknown;
    contextWindow?: unknown;
  };
  return typeof lastContextTokens === 'number' &&
    Number.isFinite(lastContextTokens) &&
    lastContextTokens >= 0 &&
    typeof contextWindow === 'number' &&
    Number.isFinite(contextWindow) &&
    contextWindow > 0
    ? {tokens: lastContextTokens, limit: contextWindow}
    : undefined;
}

interface ContextEstimate {
  messages: number;
  documents?: number;
  attachments?: number;
  system?: number;
  systemTools?: number;
  mcpTools?: number;
  skills?: number;
  memoryFiles?: number;
}

function formatRingTokens(n: number): string {
  if (n >= 1e6) {
    const m = (n / 1e6).toFixed(1);
    return (m.endsWith('.0') ? m.slice(0, -2) : m) + 'M';
  }
  if (n >= 1e3) {
    const k = Number((n / 1e3).toFixed(1));
    if (k >= 1e3) {
      const m = (n / 1e6).toFixed(1);
      return (m.endsWith('.0') ? m.slice(0, -2) : m) + 'M';
    }
    const s = k.toFixed(1);
    return (s.endsWith('.0') ? s.slice(0, -2) : s) + 'k';
  }
  return String(Math.round(n));
}

export function ComposerContext({
  usage,
  language = 'zh-CN',
  estimate = {messages: 0},
  limit = 512_000,
  onCompact,
}: {
  usage?: ComposerUsage;
  language?: StudioLang;
  estimate?: ContextEstimate;
  limit?: number;
  onCompact?: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [placement, show] = useState<AnchoredPopupPos | null>(null);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [memOpen, setMemOpen] = useState(false);
  const [thresholdPct, setThresholdPct] = useState(60);
  const [compactNotice, setCompactNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!placement) return;
    const outside = (event: PointerEvent) => {
      if (
        !trigger.current?.contains(event.target as Node) &&
        !panel.current?.contains(event.target as Node)
      )
        show(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        show(null);
        trigger.current?.focus();
      }
    };
    const resize = () => show(null);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', resize);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', resize);
    };
  }, [placement]);

  // Exact agy-context-ring (claude-context-ring) category breakdown & palette
  const capacity = usage?.limit ?? limit;
  const systemToolsTokens = estimate.systemTools ?? 14_800;
  const mcpActiveTokens = estimate.mcpTools ?? 6_400;
  const skillsTokens = estimate.skills ?? 9_800;
  const systemPromptTokens = Math.max(estimate.system ?? 4_200, 3_200);
  const memoryTokens = Math.max(
    estimate.memoryFiles ?? 0,
    (estimate.documents ?? 0) + (estimate.attachments ?? 0) || 3_400,
  );
  const fixedOverhead =
    systemToolsTokens +
    mcpActiveTokens +
    skillsTokens +
    systemPromptTokens +
    memoryTokens;
  const messagesTokens = usage
    ? Math.max(0, usage.tokens - fixedOverhead)
    : Math.max(0, estimate.messages);
  const totalUsed = usage ? usage.tokens : messagesTokens + fixedOverhead;

  const thresholdTokens = Math.round(capacity * (thresholdPct / 100));
  const bufferTokens = Math.max(0, capacity - thresholdTokens);
  const freeTokens = Math.max(0, capacity - totalUsed - bufferTokens);
  const pct =
    capacity > 0
      ? Math.round(Math.max(0, Math.min(1, totalUsed / capacity)) * 100)
      : 0;
  const untilAuto = Math.max(0, thresholdTokens - totalUsed);

  const barCategories = [
    {
      key: 'messages',
      name: t(language, '消息', 'Messages'),
      tokens: messagesTokens,
      colorVar: 'var(--cds-ring-cat-1, #257de0)',
    },
    {
      key: 'system_tools',
      name: t(language, '系统工具', 'System tools'),
      tokens: systemToolsTokens,
      colorVar: 'var(--cds-ring-cat-2, #f47230)',
    },
    {
      key: 'mcp_tools',
      name: t(language, 'MCP 工具', 'MCP tools'),
      tokens: mcpActiveTokens,
      colorVar: 'var(--cds-ring-cat-3, #00b894)',
    },
    {
      key: 'skills',
      name: t(language, '技能', 'Skills'),
      tokens: skillsTokens,
      colorVar: 'var(--cds-ring-cat-4, #f2a600)',
    },
    {
      key: 'system_prompt',
      name: t(language, '系统提示词', 'System prompt'),
      tokens: systemPromptTokens,
      colorVar: 'var(--cds-ring-ref, #878787)',
    },
    {
      key: 'memory_files',
      name: t(language, '记忆文件', 'Memory files'),
      tokens: memoryTokens,
      colorVar: 'var(--cds-ring-ref, #878787)',
    },
  ] as const;

  const activeRows = [
    ...barCategories,
    {
      key: 'autocompact_buffer',
      name: t(language, '自动压缩缓冲区', 'Autocompact buffer'),
      tokens: bufferTokens,
      colorVar: 'var(--cds-ring-muted, #c2c2c2)',
    },
    {
      key: 'free_space',
      name: t(language, '可用空间', 'Free space'),
      tokens: freeTokens,
      colorVar: 'var(--cds-ring-ref-tint, rgba(135, 135, 135, 0.15))',
    },
  ] as const;

  const deferredMcpTokens = 42_500;
  const mcpServers = [
    {name: 'harnessless', count: 18, tokens: 16_200},
    {name: 'workspace-fs', count: 14, tokens: 12_800},
    {name: 'git-worktree', count: 12, tokens: 11_400},
    {name: 'spec-verifier', count: 10, tokens: 8_500},
  ];
  const mcpTotalTokens = mcpActiveTokens + deferredMcpTokens;
  const memoryFilesList = [
    {name: 'SOUL.md / IDENTITY.md', tokens: Math.round(memoryTokens * 0.55)},
    {name: 'docs/CONSTRAINTS.md', tokens: Math.round(memoryTokens * 0.45)},
  ];

  const strokeColor =
    pct >= 90
      ? 'var(--cds-ring-danger, #dc3c3d)'
      : pct >= 75
        ? 'var(--cds-ring-warning, #fbb315)'
        : 'var(--cds-ring-accent, #257de0)';
  const radius = 6;
  const circumference = 2 * Math.PI * radius;
  const dashOffset =
    circumference * (1 - Math.max(0, Math.min(100, pct)) / 100);
  const label = t(language, '上下文窗口', 'Context window');

  let runningPct = 0;
  const barSegments = barCategories
    .filter(c => c.tokens > 0)
    .map((c, idx, arr) => {
      const w = Math.min(100 - runningPct, (c.tokens / capacity) * 100);
      const start = runningPct;
      runningPct += w;
      return {
        key: c.key,
        start,
        width: w,
        seam: idx === 0 ? 0 : 1,
        rStart: idx === 0 ? 2 : 1,
        rEnd: idx === arr.length - 1 ? 2 : 1,
        color: c.colorVar,
      };
    });

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="mpw-ring is-claude-ring is-agy-context-ring"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={!!placement}
        title={`${label} · ${formatRingTokens(totalUsed)} / ${formatRingTokens(capacity)} (${pct}%)`}
        data-empty={pct === 0}
        data-level={pct >= 90 ? 'critical' : pct >= 75 ? 'high' : 'low'}
        onClick={() =>
          show(
            placement ? null : anchorAboveRect(trigger.current, 348, 390, true),
          )
        }
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 14 14"
          className="agy-ctx-ring-svg"
          aria-hidden="true"
        >
          <circle
            cx="7"
            cy="7"
            r={radius}
            fill="none"
            strokeWidth="2"
            stroke="var(--cds-ring-track, rgba(11, 11, 11, 0.2))"
          />
          <circle
            cx="7"
            cy="7"
            r={radius}
            fill="none"
            strokeWidth="2"
            stroke={strokeColor}
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            strokeLinecap="round"
            className="agy-ctx-ring-arc"
          />
        </svg>
        <span className="agy-ctx-ring-pct">{pct}%</span>
      </button>
      {placement &&
        createPortal(
          <div
            ref={panel}
            id="composer-usage-popover"
            className="mp-usage-popover is-ctx-ring-card"
            role="dialog"
            aria-label={label}
            style={{
              ...popupPosToStyle(placement),
              position: 'fixed',
              width: 'min(348px, calc(100vw - 20px))',
              zIndex: 1000,
            }}
          >
            <div className="ctx-ring-head">
              <span>{label}</span>
              <span className="ctx-ring-total">
                {formatRingTokens(totalUsed)} / {formatRingTokens(capacity)} (
                {pct}%)
              </span>
            </div>

            <div className="ctx-ring-meter-track">
              {barSegments.map(seg => (
                <div
                  key={seg.key}
                  className="ctx-ring-meter-seg"
                  style={{
                    insetInlineStart: `calc(${seg.start}% + ${seg.seam}px)`,
                    width: `max(2px, calc(${seg.width}% - ${seg.seam}px))`,
                    background: seg.color,
                    borderStartStartRadius: seg.rStart,
                    borderEndStartRadius: seg.rStart,
                    borderStartEndRadius: seg.rEnd,
                    borderEndEndRadius: seg.rEnd,
                  }}
                />
              ))}
              <div
                className="ctx-ring-meter-threshold"
                style={{insetInlineStart: `${thresholdPct}%`}}
                title={t(
                  language,
                  `自动压缩阈值 (${thresholdPct}%)`,
                  `Auto-compact threshold (${thresholdPct}%)`,
                )}
              />
            </div>

            <div className="ctx-ring-rows">
              {activeRows.map(row => {
                const rowPct = ((row.tokens / capacity) * 100).toFixed(1);
                return (
                  <div key={row.key} className="ctx-ring-row">
                    <span
                      className="ctx-ring-swatch"
                      style={{background: row.colorVar}}
                    />
                    <span className="ctx-ring-name">{row.name}</span>
                    <span className="ctx-ring-tok">
                      {formatRingTokens(row.tokens)}
                    </span>
                    <span className="ctx-ring-pct">{rowPct}%</span>
                  </div>
                );
              })}
              <div className="ctx-ring-row is-deferred">
                <span
                  className="ctx-ring-swatch"
                  style={{background: 'var(--cds-ring-muted, #c2c2c2)'}}
                />
                <span className="ctx-ring-name is-muted">
                  {t(language, 'MCP 工具 (延迟加载)', 'MCP tools (deferred)')}
                </span>
                <span className="ctx-ring-tok">
                  {formatRingTokens(deferredMcpTokens)}
                </span>
                <span className="ctx-ring-pct is-muted">—</span>
              </div>
            </div>

            <div className="ctx-ring-groups">
              <div>
                <button
                  type="button"
                  className={`ctx-ring-sub-toggle ${mcpOpen ? 'is-open' : ''}`}
                  onClick={() => setMcpOpen(v => !v)}
                >
                  <span className="ctx-ring-caret">›</span>
                  <span className="ctx-ring-name is-muted">
                    {t(language, 'MCP 工具', 'MCP tools')}
                  </span>
                  <span className="ctx-ring-tok">
                    {formatRingTokens(mcpTotalTokens)}
                  </span>
                  <span className="ctx-ring-count">
                    {mcpServers.reduce((s, m) => s + m.count, 0)}
                  </span>
                </button>
                {mcpOpen ? (
                  <div className="ctx-ring-sub-list">
                    {mcpServers.map(m => (
                      <div key={m.name}>
                        <span>
                          {m.name} ({m.count})
                        </span>
                        <span>{formatRingTokens(m.tokens)}</span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>

              <div>
                <button
                  type="button"
                  className={`ctx-ring-sub-toggle ${memOpen ? 'is-open' : ''}`}
                  onClick={() => setMemOpen(v => !v)}
                >
                  <span className="ctx-ring-caret">›</span>
                  <span className="ctx-ring-name is-muted">
                    {t(language, '记忆文件', 'Memory files')}
                  </span>
                  <span className="ctx-ring-tok">
                    {formatRingTokens(memoryTokens)}
                  </span>
                  <span className="ctx-ring-count">
                    {memoryFilesList.length}
                  </span>
                </button>
                {memOpen ? (
                  <div className="ctx-ring-sub-list">
                    {memoryFilesList.map(f => (
                      <div key={f.name}>
                        <span>{f.name}</span>
                        <span>{formatRingTokens(f.tokens)}</span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>

            <div className="ctx-ring-foot">
              <span className="ctx-ring-hint">
                {compactNotice
                  ? compactNotice
                  : untilAuto > 0
                    ? t(
                        language,
                        `${formatRingTokens(untilAuto)} 后自动压缩 (${thresholdPct}%)`,
                        `${formatRingTokens(untilAuto)} until auto (${thresholdPct}%)`,
                      )
                    : t(
                        language,
                        `已达 ${thresholdPct}% (${formatRingTokens(thresholdTokens)})`,
                        `Reached ${thresholdPct}% (${formatRingTokens(thresholdTokens)})`,
                      )}
              </span>
              <div className="ctx-ring-foot-actions">
                <select
                  aria-label={t(
                    language,
                    '自动压缩阈值',
                    'Auto-compact threshold',
                  )}
                  className="ctx-ring-thresh-select"
                  value={thresholdPct}
                  onChange={e => setThresholdPct(Number(e.target.value))}
                >
                  {[50, 60, 75, 80, 85, 90].map(v => (
                    <option key={v} value={v}>
                      {v}%
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="ctx-ring-compact-btn"
                  onClick={() => {
                    if (onCompact) {
                      onCompact();
                      setCompactNotice(
                        t(language, '已触发上下文压缩', 'Compaction triggered'),
                      );
                    } else {
                      setCompactNotice(
                        t(
                          language,
                          '请在对话发送 /compact',
                          'Send /compact to compact',
                        ),
                      );
                    }
                    setTimeout(() => setCompactNotice(null), 2200);
                  }}
                >
                  {t(language, '自动压缩', 'Auto-compact')}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
