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
  type CSSProperties,
  type ComponentProps,
  type ReactNode,
} from 'react';
import type {ConversationRunOptions} from '../../../../src/shared/v4-types.ts';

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
  effort: ReactNode;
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

export function ComposerSeat({children, ...props}: ComponentProps<'div'>) {
  return (
    <div {...props} className="mpw-composer-seat">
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
}

export function ComposerContext({
  usage,
  language = 'zh-CN',
  estimate = {messages: 0},
  limit = 200_000,
}: {
  usage?: ComposerUsage;
  language?: StudioLang;
  estimate?: ContextEstimate;
  limit?: number;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [placement, show] = useState<AnchoredPopupPos | null>(null);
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
  const rows = usage
    ? [
        [
          t(language, '已用上下文', 'Used context'),
          usage.tokens,
          '#678ac2',
        ] as const,
      ]
    : ([
        [t(language, '消息', 'Messages'), estimate.messages, '#678ac2'],
        [t(language, '文档', 'Documents'), estimate.documents ?? 0, '#ab8ac4'],
        [
          t(language, '附件', 'Attachments'),
          estimate.attachments ?? 0,
          '#d8a871',
        ],
        [
          t(language, '系统指令', 'System instructions'),
          estimate.system ?? 0,
          '#91a790',
        ],
      ] as const);
  const used = rows.reduce((sum, row) => sum + row[1], 0);
  const capacity = usage?.limit ?? limit;
  const percent = Math.min(100, Math.round((used * 100) / capacity));
  const allRows = [
    ...rows,
    [
      t(language, '可用空间', 'Available space'),
      Math.max(0, capacity - used),
      'var(--mp-border, #ccc)',
    ] as const,
  ];
  const label = t(language, '上下文用量', 'Context usage');
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="mpw-ring is-claude-ring"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={!!placement}
        title={
          label +
          ' · ' +
          (usage ? '' : '≈ ') +
          used.toLocaleString() +
          ' / ' +
          capacity.toLocaleString() +
          ' tokens'
        }
        data-empty={percent === 0}
        data-level={
          percent >= 90
            ? 'critical'
            : percent >= 75
              ? 'high'
              : percent >= 35
                ? 'mid'
                : 'low'
        }
        style={
          {
            '--mp-context-progress': String(Math.max(4, percent)),
          } as CSSProperties
        }
        onClick={() =>
          show(
            placement ? null : anchorAboveRect(trigger.current, 332, 280, true),
          )
        }
      >
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
          <circle
            className="mp-context-track"
            cx="10"
            cy="10"
            r="6.75"
            pathLength="100"
          />
          <circle
            className="mp-context-value"
            cx="10"
            cy="10"
            r="6.75"
            pathLength="100"
          />
        </svg>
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
              width: 'min(332px, calc(100vw - 20px))',
              zIndex: 1000,
            }}
          >
            <div className="ctx-ring-head">
              <strong>{label}</strong>
              <span className="ctx-ring-total">
                {usage ? '' : '≈ '}
                {used.toLocaleString()} / {capacity.toLocaleString()}
              </span>
            </div>
            <div className="ctx-ring-meter">
              {allRows
                .filter(row => row[1] > 0)
                .map(([key, count, color]) => (
                  <span
                    key={key}
                    className="ctx-ring-seg"
                    style={{flex: count, background: color}}
                  />
                ))}
            </div>
            <div className="ctx-ring-rows">
              {allRows.map(([key, count, color]) => (
                <div key={key} className="ctx-ring-row">
                  <span
                    className="ctx-ring-swatch"
                    style={{background: color}}
                  />
                  <span className="ctx-ring-name">{key}</span>
                  <span className="ctx-ring-tok">{count.toLocaleString()}</span>
                  <span className="ctx-ring-pct">
                    {Math.round((count * 100) / capacity)}%
                  </span>
                </div>
              ))}
            </div>
            <div className="ctx-ring-foot">
              <small className="ctx-ring-hint">
                {usage
                  ? t(
                      language,
                      '来自最近一次模型调用',
                      'From the last model call',
                    )
                  : t(
                      language,
                      '根据当前对话估算',
                      'Estimated from this conversation',
                    )}
              </small>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
