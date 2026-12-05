import {useEffect, useId, useLayoutEffect, useRef, useState} from 'react';
import {ChevronDown, ChevronUp, ShieldQuestion} from 'lucide-react';
import {NativeChatApprovalOption} from './NativeChatApprovalOption.tsx';
import {t, type StudioLang} from '../studioLocale.ts';
import './native-chat-approval.css';

type Option = {label: string; choose: () => void | Promise<boolean>};

export function NativeChatApprovalCard({
  title,
  detail,
  options,
  language,
  busy,
  expiresAt,
  memoryKey,
}: {
  title: string;
  detail: string;
  options: readonly Option[];
  language: StudioLang;
  busy: boolean;
  expiresAt?: string;
  memoryKey: string;
}) {
  const key = 'harnessless:folded-prompt:' + memoryKey;
  const [folded, setFolded] = useState(
    () => sessionStorage.getItem(key) === '1',
  );
  const detailKey = key + ':detail';
  const [open, setOpen] = useState(
    () => sessionStorage.getItem(detailKey) === '1',
  );
  const [clamped, setClamped] = useState(false);
  const [submitting, setSubmitting] = useState<number | null>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const contentId = useId();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!expiresAt) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);
  const remaining = expiresAt
    ? Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000))
    : undefined;
  const disabled = busy || submitting !== null || remaining === 0;
  useLayoutEffect(() => {
    const node = textRef.current;
    if (!node || open) return;
    const measure = () => setClamped(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [detail, open, folded]);

  function toggleFold() {
    if (folded) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, '1');
    setFolded(!folded);
  }

  const label = folded
    ? t(language, '展开', 'Expand')
    : t(language, '收起', 'Collapse');
  const toggle = (
    <button
      type="button"
      data-slot="button"
      aria-label={label}
      title={label}
      aria-expanded={!folded}
      disabled={disabled}
      onClick={toggleFold}
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
    >
      {folded ? (
        <ChevronUp className="size-3" />
      ) : (
        <ChevronDown className="size-3" />
      )}
    </button>
  );
  if (folded)
    return (
      <div className="shrink-0 bg-chat-pane">
        <div className="mx-auto w-full max-w-(--chat-content-max-width) px-3 pt-2 sm:px-4">
          <div
            data-native-chat-prompt-strip="true"
            className="flex items-center gap-2 rounded-lg border border-input bg-card py-1 pr-1.5 pl-3.5 shadow-xs"
          >
            <p className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
              {title}
            </p>
            {toggle}
          </div>
        </div>
      </div>
    );
  return (
    <div
      data-slot="security-surface"
      className="min-h-0 shrink overflow-hidden bg-chat-pane"
    >
      <div className="flex w-full px-3 pt-2 pb-1 sm:px-4 scrollbar-sleek overflow-hidden [scrollbar-gutter:stable_both-edges] h-full min-h-0 max-h-full">
        <div className="flex w-full mx-auto max-w-(--chat-content-max-width) px-[5px] h-full min-h-0 max-h-full">
          <div
            data-native-chat-approval-card="true"
            role="group"
            aria-label={title}
            tabIndex={-1}
            onKeyDown={e => {
              if (
                e.key === 'Escape' &&
                !disabled &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                e.stopPropagation();
                toggleFold();
              }
            }}
            className="flex min-h-0 w-full flex-1 flex-col overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-lg border border-border bg-card dark:border-foreground/10 dark:bg-[color-mix(in_srgb,var(--foreground)_4.5%,var(--card))] gap-1.5 px-2.5 pt-1.5 pb-2"
          >
            <div className="flex shrink-0 items-start min-h-6 gap-1.5">
              <ShieldQuestion className="shrink-0 mt-[5px] size-3.5 text-chat-foreground-faint" />
              <div className="min-w-0 flex-1">
                <p className="line-clamp-2 break-words text-sm font-medium leading-relaxed text-chat-foreground">
                  {title}
                </p>
              </div>
              {toggle}
            </div>
            {(detail || expiresAt) && (
              <div
                id={contentId}
                data-native-chat-approval-content="true"
                tabIndex={0}
                className="min-h-0 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-h-72 shrink overflow-auto scrollbar-sleek space-y-1.5 pl-5 text-chat-foreground-faint"
              >
                {remaining !== undefined && (
                  <p className="tabular-nums">
                    {t(language, '等待答复', 'Awaiting an answer')} ·{' '}
                    {Math.floor(remaining / 60)}:
                    {String(remaining % 60).padStart(2, '0')}
                  </p>
                )}
                <div
                  ref={textRef}
                  data-native-chat-approval-detail="true"
                  data-native-chat-code-content
                  className={
                    'whitespace-pre-wrap break-words font-mono text-chat-code text-chat-code-foreground' +
                    (open ? '' : ' line-clamp-3')
                  }
                >
                  {detail}
                </div>
              </div>
            )}
            <div
              data-native-chat-approval-actions="true"
              className="flex shrink-0 flex-wrap gap-1.5 pl-5"
            >
              {options.map((opt, i) => (
                <NativeChatApprovalOption
                  key={opt.label}
                  label={opt.label}
                  primary={i === 0}
                  describedBy={detail ? contentId : undefined}
                  urlRequest={false}
                  quiet
                  disabled={disabled}
                  sending={submitting === i}
                  onClick={() => {
                    setSubmitting(i);
                    void Promise.resolve()
                      .then(async () => (await opt.choose()) === true)
                      .then(
                        accepted => {
                          if (!accepted) setSubmitting(null);
                        },
                        () => setSubmitting(null),
                      );
                  }}
                />
              ))}
              {(clamped ||
                open ||
                detail.slice(0, 512).split('\n', 4).join('\n').trimEnd() !==
                  detail.trimEnd()) && (
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => {
                    if (open) sessionStorage.removeItem(detailKey);
                    else sessionStorage.setItem(detailKey, '1');
                    setOpen(!open);
                  }}
                  className="inline-flex h-6 items-center gap-0.5 rounded-md px-1.5 text-xs font-medium text-chat-foreground-faint transition-colors hover:bg-chat-foreground/5 hover:text-chat-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {t(language, '详情', 'Details')}
                  <ChevronDown
                    className={open ? 'size-3.5 rotate-180' : 'size-3.5'}
                    aria-hidden
                  />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
