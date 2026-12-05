import {useState} from 'react';
import type {UnifiedThreadProjection} from '../../../../../shared/v4-types.ts';
import {CdsIcon} from '../CdsIcon.tsx';
import {
  formatRelativeCompact,
  formatWorkerStatusTag,
} from '../sidebarProjectTree.ts';
import {t, type StudioLang} from '../studioLocale.ts';
import {BotMailbox} from './BotMailbox.tsx';

export function BotConversationList({
  botId,
  language,
  threads,
  onOpenThread,
}: {
  botId: string;
  language: StudioLang;
  threads: readonly UnifiedThreadProjection[];
  onOpenThread?: (thread: UnifiedThreadProjection) => void;
}) {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const needle = query.trim().toLowerCase();
  const byId = new Map(threads.map(thread => [thread.threadId, thread]));
  const groups = new Map<string, UnifiedThreadProjection[]>();
  for (const thread of threads) {
    let root = thread;
    const seen = new Set([root.threadId]);
    while (root.parentThreadId) {
      const parent = byId.get(root.parentThreadId);
      if (!parent || seen.has(parent.threadId)) break;
      root = parent;
      seen.add(root.threadId);
    }
    const children = groups.get(root.threadId) ?? [];
    if (root !== thread) children.push(thread);
    groups.set(root.threadId, children);
  }
  const row = (thread: UnifiedThreadProjection) => {
    const status = formatWorkerStatusTag(
      thread.status,
      thread.isStalled,
      language,
    );
    return (
      <button
        type="button"
        className="bset-thread-row"
        disabled={!onOpenThread}
        title={thread.title}
        onClick={() => onOpenThread?.(thread)}
      >
        <CdsIcon
          name={thread.parentThreadId ? 'GitBranch' : 'ChatSimple'}
          size="small"
        />
        <span className="bset-row-copy">
          <strong>{thread.title}</strong>
          <small>
            {[thread.repoLabel, status].filter(Boolean).join(' · ')}
          </small>
        </span>
        <time dateTime={thread.updatedAt}>
          {formatRelativeCompact(thread.updatedAt, language, Date.now())}
        </time>
      </button>
    );
  };
  const hits = needle
    ? threads.filter(th =>
        [th.title, th.repoLabel, th.lastSummary].some(text =>
          text.toLowerCase().includes(needle),
        ),
      )
    : [];
  const searchLabel = t(language, '搜索对话与线程', 'Search chats and workers');
  return (
    <div className="bset-chats-list">
      <label className="wb-search bset-chat-search">
        <CdsIcon name="Search" size="small" />
        <input
          type="search"
          value={query}
          onChange={e => setQuery(e.target.value)}
          aria-label={searchLabel}
          placeholder={searchLabel}
        />
      </label>
      {needle
        ? hits.map(thread => <div key={thread.threadId}>{row(thread)}</div>)
        : [...groups].map(([id, children]) => (
            <div key={id}>
              <div className="bset-chat-line">
                {row(byId.get(id)!)}
                {children.length > 0 && (
                  <button
                    type="button"
                    className="bset-child-toggle"
                    aria-label={t(
                      language,
                      `子线程（${children.length}）`,
                      `Workers (${children.length})`,
                    )}
                    aria-expanded={expanded.has(id)}
                    onClick={() =>
                      setExpanded(previous => {
                        const next = new Set(previous);
                        if (next.has(id)) next.delete(id);
                        else next.add(id);
                        return next;
                      })
                    }
                  >
                    {children.length}
                    <CdsIcon
                      name={expanded.has(id) ? 'CaretDown' : 'CaretRight'}
                      size="xs"
                    />
                  </button>
                )}
              </div>
              {expanded.has(id) && (
                <div className="bset-chat-children">
                  {children.map(child => (
                    <div key={child.threadId}>{row(child)}</div>
                  ))}
                </div>
              )}
            </div>
          ))}
      {(!threads.length || (needle && !hits.length)) && (
        <p className="bset-panel-note" role="status">
          {needle
            ? t(language, '没有匹配的对话', 'No matching chats')
            : t(language, '暂无对话', 'No chats yet')}
        </p>
      )}
      {!needle && <BotMailbox botId={botId} language={language} />}
    </div>
  );
}
