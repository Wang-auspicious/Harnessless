import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {
  AcceptanceBlockerItem,
  ArchivedProjectRun,
  LiveAcceptanceProbeEntry,
} from '../../../../shared/acceptance-digest.ts';
import {v4Fetch} from '../../api/v4-client.ts';
import {MpMarkdown} from './MpMarkdown.tsx';
import {reviewSummary} from './approval/review-summary.ts';
import './qa-acceptance-panel.css';
import {t, type StudioLang} from './studioLocale.ts';

function when(value: string, language: StudioLang) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleString(language, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
}

export function acceptanceHistoryPath(
  apiBase: string,
  changeId: string | null,
) {
  return (
    apiBase +
    '/history' +
    (changeId ? '?changeId=' + encodeURIComponent(changeId) : '')
  );
}

export function ChatRunHistory({
  sessionId,
  language,
}: {
  sessionId: string;
  language: StudioLang;
}) {
  const apiBase =
    '/api/v4/sessions/' + encodeURIComponent(sessionId) + '/acceptance-digest';
  const [changes, setChanges] = useState<(string | null)[] | null>([]);
  const [selection, setSelection] = useState(0);
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    if (open) container.current?.scrollIntoView({block: 'nearest'});
  }, [open]);
  useEffect(() => {
    let current = true;
    void v4Fetch<{changes: (string | null)[]}>(apiBase + '/history?index=1')
      .then(result => {
        if (current) setChanges(result.changes);
      })
      .catch(() => {
        if (current) setChanges(null);
      });
    return () => {
      current = false;
    };
  }, [apiBase]);
  if (!changes)
    return (
      <p className="qa-note">
        {t(language, '读取本机记录失败', 'Could not read local history.')}
      </p>
    );
  if (!changes.length) return null;
  const path = acceptanceHistoryPath(apiBase, changes[selection] ?? null);
  return (
    <details
      ref={container}
      className="qa-details qa-chat-history"
      data-testid="chat-run-history"
      onToggle={event => setOpen(event.currentTarget.open)}
    >
      <summary>
        {t(language, '本机验收记录', 'Local verification history')}
      </summary>
      {open && (
        <div className="qa-chat-runs">
          {changes.length > 1 && (
            <select
              aria-label={t(language, '选择记录范围', 'Select history scope')}
              value={selection}
              onChange={event =>
                setSelection(Number(event.currentTarget.value))
              }
            >
              {changes.map((change, index) => (
                <option key={change ?? ''} value={index}>
                  {change ?? t(language, '项目记录', 'Project records')}
                </option>
              ))}
            </select>
          )}
          <AcceptanceHistory
            key={path}
            path={path}
            language={language}
            inline
          />
        </div>
      )}
    </details>
  );
}

export function AcceptanceHistory({
  path,
  language,
  inline = false,
}: {
  path: string;
  language: StudioLang;
  inline?: boolean;
}) {
  const [runs, setRuns] = useState<ArchivedProjectRun[]>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    void v4Fetch<{runs: ArchivedProjectRun[]}>(path)
      .then(({runs}) => {
        if (active) setRuns(runs);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [path]);
  if (error)
    return (
      <p>{t(language, '读取本机记录失败', 'Could not read local history.')}</p>
    );
  if (!runs) return <p>{t(language, '正在读取记录…', 'Loading history…')}</p>;
  const groups = new Map<string, ArchivedProjectRun[]>();
  for (const run of runs) {
    const items = groups.get(run.source) ?? [];
    items.push(run);
    groups.set(run.source, items);
  }
  return (
    <div
      data-testid={inline ? undefined : 'qa-panel-history'}
      className="qa-records"
    >
      <div className="qa-note">
        {t(
          language,
          '本机存档，按原始运行时间显示。历史结论不计入当前验收。',
          'Local archive in original run order. These results do not count towards acceptance.',
        )}
      </div>
      {[...groups].map(([source, items]) => (
        <details
          className="qa-file-group"
          key={source}
          open={source === runs[0]?.source}
        >
          <summary>
            {source}
            <span>{items.length}</span>
          </summary>
          {items.map((r, i) => (
            <details key={i} className="qa-record">
              <summary>
                <time dateTime={r.startedAt}>
                  {when(r.startedAt, language)}
                </time>
                <span className="qa-archived-title" title={r.title}>
                  {r.title}
                </span>
              </summary>
              <div className="qa-archived-text">{r.text}</div>
            </details>
          ))}
        </details>
      ))}
    </div>
  );
}

type Item = AcceptanceBlockerItem;
export function AcceptanceIssues({
  issues,
  failures,
  language,
  openFile,
  resolve,
  disabled,
}: {
  issues: readonly Item[];
  failures: readonly LiveAcceptanceProbeEntry[];
  language: StudioLang;
  openFile?: (path: string, start?: number, end?: number) => void;
  resolve: (id: string) => void;
  disabled: boolean;
}) {
  const decisions = issues.filter(i => i.annotation?.needsDecision);
  const checks = issues.filter(i => !i.annotation);
  const files = new Map<string, Item[]>();
  for (const item of issues) {
    if (!item.annotation || item.annotation.needsDecision) continue;
    const path = item.filePath ?? '';
    const items = files.get(path) ?? [];
    items.push(item);
    files.set(path, items);
  }
  const prior = issues.filter(
    i => i.annotation?.priorVersion && !i.annotation.needsDecision,
  ).length;
  const count = issues.length - checks.length - decisions.length;
  const note = (item: Item) => {
    const {observation, impact, evidence, suggestion, headline} = reviewSummary(
      {claim: item.title, proposedFix: item.annotation?.proposedFix ?? ''},
    );
    const file = item.filePath;
    const line = item.lineStart
      ? 'L' +
        item.lineStart +
        (item.lineEnd && item.lineEnd > item.lineStart
          ? '–' + item.lineEnd
          : '')
      : '';
    return (
      <details className="qa-record" key={item.id}>
        <summary>
          <span className="qa-origin">
            {item.author}
            {line && ' · ' + line}
            {item.annotation?.priorVersion &&
              t(language, ' · 旧版意见', ' · Earlier version')}
          </span>
          <span className="qa-headline">
            {headline.replace(/^[^\s#]+\.md#L\d+(?:-L?\d+)?\s*/i, '') ||
              headline}
          </span>
        </summary>
        <div className="qa-record-body">
          <div className="qa-origin">
            {file && (
              <button
                type="button"
                className="qa-file-anchor"
                title={file}
                onClick={() => openFile?.(file, item.lineStart, item.lineEnd)}
              >
                {file.split(/[\\/]/).pop()} {line}
              </button>
            )}
            {item.annotation && (
              <time dateTime={item.annotation.createdAt}>
                {when(item.annotation.createdAt, language)}
              </time>
            )}
          </div>
          <MpMarkdown text={observation} />
          {evidence && (
            <>
              <strong>{t(language, '依据', 'Evidence')}</strong>
              <MpMarkdown text={evidence} />
            </>
          )}
          {impact && (
            <>
              <strong>{t(language, '影响', 'Impact')}</strong>
              <MpMarkdown text={impact} />
            </>
          )}
          {suggestion && (
            <>
              <strong>{t(language, '建议', 'Suggestion')}</strong>
              <MpMarkdown text={suggestion} />
            </>
          )}
          {item.revisionPinId && (
            <button
              type="button"
              className="qa-btn"
              disabled={disabled}
              onClick={() => resolve(item.id)}
            >
              {t(language, '标记已解决', 'Mark resolved')}
            </button>
          )}
        </div>
      </details>
    );
  };
  return (
    <div className="qa-records">
      {decisions.length > 0 && (
        <section>
          <h4>
            {t(language, '发布前检查', 'Before release')} · {decisions.length}
          </h4>
          <div className="qa-note">
            {t(
              language,
              '保留现有限制。管家可继续其他工作。',
              'Restrictions remain in place. Other work can continue.',
            )}
          </div>
          {decisions.map(note)}
        </section>
      )}
      {checks.length + failures.length > 0 && (
        <section>
          <h4>
            {t(language, '验收未通过或退回', 'Failed checks and returns')} ·{' '}
            {checks.length + failures.length}
          </h4>
          {checks.map(note)}
          {failures.map(p => (
            <details key={p.id} className="qa-record">
              <summary>
                {p.title} · exit {p.exitCode ?? 1}
              </summary>
              <pre>{p.outputExcerpt}</pre>
            </details>
          ))}
        </section>
      )}
      {count > 0 && (
        <section>
          <h4>
            {t(language, 'Bot 复核记录', 'Bot review notes')} · {count}
          </h4>
          <div className="qa-note">
            {t(
              language,
              '多位评审可能指出同一问题。',
              'Several reviewers may flag the same issue.',
            )}
            {prior > 0 &&
              t(
                language,
                '其中 ' + prior + ' 条的投票对应旧版文档。',
                ' Votes for ' + prior + ' notes refer to earlier documents.',
              )}
          </div>
          {[...files]
            .sort((a, b) => b[1].length - a[1].length)
            .map(([path, items]) => (
              <details className="qa-file-group" key={path}>
                <summary title={path}>
                  <span>{path.replace(/^docs\/changes\/[^/]+\//, '')}</span>
                  <span>{items.length}</span>
                </summary>
                {items
                  .sort((a, b) => (a.lineStart ?? 0) - (b.lineStart ?? 0))
                  .map(note)}
              </details>
            ))}
        </section>
      )}
    </div>
  );
}
