import {
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type {ArchivedProjectRun} from '../../../../shared/acceptance-digest.ts';
import {v4Fetch} from '../../api/v4-client.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {MpMarkdown} from './MpMarkdown.tsx';
import {t, type StudioLang} from './studioLocale.ts';

interface HistoryProps {
  readonly path: string;
  readonly language: StudioLang;
  readonly scopePicker?: ReactNode;
}

const logHeading = /^(?:工具和授权记录|Tool and approval log)\s*$/im;

function toolFailed(status: string | undefined) {
  return /^(?:失败|中断|异常|failed|error|interrupted)$/i.test(
    status?.trim() ?? '',
  );
}

function describe(run: ArchivedProjectRun) {
  const parts = run.title.match(
    /^(第\s*\d+\s*[轮次]|Run\s+\d+)\s*·\s*(已返回|失败|中断|取消|执行中|Completed|Failed|Interrupted)\s*·\s*(.+)$/i,
  );
  const log = run.text.split(logHeading, 2)[1] ?? '';
  const errors = log
    .split('\n')
    .filter(line => toolFailed(line.split('\u3000')[2])).length;
  return {
    ...run,
    name: parts?.[3] || run.title,
    number: parts?.[1],
    status: parts?.[2],
    errors,
    attention:
      !!errors || /^(失败|中断|Failed|Interrupted)$/i.test(parts?.[2] ?? ''),
    search: [run.title, run.source, run.text].join('\n').toLowerCase(),
  };
}

type Run = ReturnType<typeof describe>;

function runDate(iso: string, language: StudioLang) {
  return new Date(iso).toLocaleString(language, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function splitRecord(text: string) {
  const value = text.replaceAll('\r\n', '\n');
  const logStart = value.search(logHeading);
  const body = logStart < 0 ? value : value.slice(0, logStart);
  const log =
    logStart < 0
      ? ''
      : value.slice(logStart).trim().split('\n').slice(1).join('\n').trim();
  const marks = [
    ...body.matchAll(/^(\d{1,2}月\d{1,2}日 \d\d:\d\d:\d\d)\u3000([^\n]+)\n/gm),
  ];
  const messages = marks.map((match, index) => ({
    time: match[1]!,
    speaker: match[2]!,
    content: body
      .slice(match.index! + match[0].length, marks[index + 1]?.index)
      .trim(),
  }));
  const result = [...messages]
    .reverse()
    .find(entry => /^(管家|Supervisor|Assistant)(?: ·|$)/i.test(entry.speaker));
  return {
    preface: body.slice(0, marks[0]?.index).trim(),
    messages,
    result,
    log,
  };
}

function RunLog({log, language}: {log: string; language: StudioLang}) {
  const rows = log.split('\n').map(value => {
    const [time, action, status, ...detail] = value.split('\u3000');
    return {
      time,
      action,
      status,
      detail: detail.join(' · '),
      failed: toolFailed(status),
    };
  });
  const failures = rows.filter(row => row.failed);
  const [onlyFailed, setOnlyFailed] = useState(failures.length > 0);
  return (
    <details className="run-log">
      <summary>
        {t(language, '工具与授权', 'Tools and approvals')} · {rows.length}
      </summary>
      {!!failures.length && (
        <label>
          <input
            type="checkbox"
            checked={onlyFailed}
            onChange={e => setOnlyFailed(e.target.checked)}
          />
          {t(language, '仅查看失败操作', 'Failed operations only')} (
          {failures.length})
        </label>
      )}
      <table>
        <thead>
          <tr>
            <th>{t(language, '时间', 'Time')}</th>
            <th>{t(language, '操作', 'Action')}</th>
            <th>{t(language, '结果', 'Result')}</th>
          </tr>
        </thead>
        <tbody>
          {(onlyFailed ? failures : rows).map((item, index) => (
            <tr key={index}>
              <td>{item.time}</td>
              <td>
                <code>{item.action}</code>
                {item.detail && <div>{item.detail}</div>}
              </td>
              <td className={item.failed ? 'run-failure' : undefined}>
                {item.status === 'answered'
                  ? t(language, '已答复', 'Answered')
                  : item.status}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

function RecordReader({run, language}: {run: Run; language: StudioLang}) {
  const {preface, messages, result, log} = useMemo(
    () => splitRecord(run.text),
    [run.text],
  );
  const [raw, setRaw] = useState(false);
  const history = messages.filter(item => item !== result);
  return (
    <article
      className="run-reader"
      data-testid="acceptance-record"
      tabIndex={0}
    >
      <div className="run-document">
        <div className="run-byline">
          <span>{[run.number, run.status].filter(Boolean).join(' · ')}</span>
          <time dateTime={run.startedAt}>
            {runDate(run.startedAt, language)}
          </time>
          <button type="button" aria-pressed={raw} onClick={() => setRaw(!raw)}>
            <CdsIcon name={raw ? 'History' : 'Code'} size="xs" />
            {raw
              ? t(language, '阅读视图', 'Reader')
              : t(language, '查看原文', 'Original')}
          </button>
        </div>
        <h2>{run.name}</h2>
        <div className="run-origin">
          {run.source}
          {run.errors > 0 && (
            <span>
              {' '}
              ·{' '}
              {t(
                language,
                `工具失败 ${run.errors} 次`,
                `${run.errors} failed calls`,
              )}
            </span>
          )}
        </div>
        {raw ? (
          <pre>{run.text}</pre>
        ) : (
          <>
            {result && (
              <section className="run-outcome">
                <h3>
                  {t(language, '最后回复', 'Last reply')}
                  <time>{result.time}</time>
                </h3>
                <MpMarkdown text={result.content} />
              </section>
            )}
            {!messages.length && preface && <MpMarkdown text={preface} />}
            {history.length > 0 && (
              <section className="run-exchanges">
                <h3>
                  {t(language, '执行过程', 'Activity')}
                  <span>{history.length}</span>
                </h3>
                {history.map((entry, i) => (
                  <section className="run-entry" key={i}>
                    <h4>
                      {entry.speaker}
                      <time>{entry.time}</time>
                    </h4>
                    <MpMarkdown text={entry.content} />
                  </section>
                ))}
              </section>
            )}
            {log && <RunLog log={log} language={language} />}
            {messages.length > 0 && preface && (
              <p className="run-context">{preface}</p>
            )}
          </>
        )}
      </div>
    </article>
  );
}

export function AcceptanceHistory({path, language, scopePicker}: HistoryProps) {
  const [runs, setRuns] = useState<Run[]>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [source, setSource] = useState('');
  const [text, setText] = useState('');
  const query = useDeferredValue(text.trim().toLowerCase());
  const [exceptions, setExceptions] = useState(false);
  const [selection, setSelection] = useState<Run>();
  const [reading, setReading] = useState(false);

  useEffect(() => {
    let active = true;
    setError(false);
    void v4Fetch<{runs: ArchivedProjectRun[]}>(path)
      .then(data => {
        if (!active) return;
        setRuns(
          data.runs
            .map(describe)
            .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)),
        );
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [path, retry]);

  const list = useMemo(
    () =>
      runs?.filter(
        entry =>
          (!source || entry.source === source) &&
          (!exceptions || entry.attention) &&
          (!query || entry.search.includes(query)),
      ) ?? [],
    [runs, source, exceptions, query],
  );
  const selected = selection && list.includes(selection) ? selection : list[0];
  const sources = [...new Set(runs?.map(run => run.source))];
  if (error)
    return (
      <div className="acceptance-empty">
        {t(language, '无法读取记录。', 'Could not read history.')}
        <button type="button" onClick={() => setRetry(r => r + 1)}>
          {t(language, '重试', 'Retry')}
        </button>
      </div>
    );
  if (!runs)
    return (
      <p className="acceptance-empty">
        {t(language, '正在读取记录…', 'Loading history…')}
      </p>
    );
  return (
    <div
      className="run-history"
      data-testid="qa-panel-history"
      data-reading={reading && !!selected}
    >
      <aside
        className="run-index"
        aria-label={t(language, '运行记录', 'Run history')}
      >
        <div className="run-filters">
          {scopePicker}
          <label className="run-search">
            <CdsIcon name="Search" size="small" />
            <input
              value={text}
              type="search"
              placeholder={t(
                language,
                '搜索需求、回复或错误',
                'Search requests, replies or errors',
              )}
              aria-label={t(language, '搜索记录', 'Search history')}
              onChange={e => setText(e.target.value)}
            />
          </label>
          <div className="run-scope">
            <select
              value={source}
              aria-label={t(language, '记录来源', 'Source')}
              onChange={e => setSource(e.target.value)}
            >
              <option value="">{t(language, '全部来源', 'All sources')}</option>
              {sources.map(s => (
                <option value={s} key={s}>
                  {s}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-pressed={exceptions}
              onClick={() => setExceptions(v => !v)}
            >
              <CdsIcon name="Warning" size="small" />
              {t(language, '仅看异常', 'Errors only')}
            </button>
          </div>
          <div className="run-total" role="status">
            {t(language, list.length + ' 条记录', list.length + ' runs')}
            <span>{t(language, '最近优先', 'Newest first')}</span>
          </div>
        </div>
        <div
          className="run-options"
          key={JSON.stringify([source, exceptions, query])}
        >
          {list.map((entry, i) => (
            <button
              key={i}
              type="button"
              className="run-option"
              aria-current={selected === entry ? 'true' : undefined}
              onClick={() => {
                setSelection(entry);
                setReading(true);
              }}
            >
              <span className="run-meta">
                <span>{entry.number || entry.source}</span>
                <time dateTime={entry.startedAt}>
                  {runDate(entry.startedAt, language)}
                </time>
              </span>
              <span className="run-option-title">{entry.name}</span>
              {entry.attention && (
                <span className="run-note">
                  {entry.errors
                    ? t(
                        language,
                        `工具失败 ${entry.errors} 次`,
                        `${entry.errors} failed calls`,
                      )
                    : entry.status}
                </span>
              )}
            </button>
          ))}
          {!list.length && (
            <p className="acceptance-empty">
              {t(language, '没有匹配的记录', 'No matching records')}
            </p>
          )}
        </div>
      </aside>
      <div className="run-content">
        <button
          type="button"
          className="run-return"
          onClick={() => setReading(false)}
        >
          <CdsIcon name="ArrowLeft" size="small" />
          {t(language, '记录列表', 'All records')}
        </button>
        {selected ? (
          <RecordReader
            key={String(runs.indexOf(selected))}
            run={selected}
            language={language}
          />
        ) : (
          <p className="acceptance-empty">
            {t(
              language,
              '尝试其他关键词或清除筛选条件。',
              'Try another search or clear filters.',
            )}
          </p>
        )}
      </div>
    </div>
  );
}
