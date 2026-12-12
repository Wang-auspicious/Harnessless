import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useRef,
  type ReactElement,
} from 'react';
import {ExternalLink, RefreshCw, Search, X} from 'lucide-react';
import {v4Api} from '../../api/v4-client.ts';
import type {
  ArtifactPin,
  LiveGitDiffFile,
  TurnDiffSnapshot,
} from '../../api/v4-types.ts';
import {ClaudeFileIcon} from './ClaudeFileIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import {kernelLabel} from './v4-labels.ts';
import './code-diff-pane.css';

interface ReviewTarget {
  readonly filePath: string;
  readonly line: number;
  readonly side: 'old' | 'new';
  readonly revision: string;
  readonly source: 'working' | 'turns';
}

function reviewLabel(target: Partial<ReviewTarget>) {
  const side = target.side === 'old' ? '−' : target.side === 'new' ? '+' : '';
  return (
    splitPathDirAndName(target.filePath ?? '').name + ':' + side + target.line
  );
}
function storedReviewLabel(raw: string) {
  try {
    const value = JSON.parse(raw);
    if (typeof value?.filePath === 'string' && Number.isInteger(value?.line)) {
      return reviewLabel(value);
    }
  } catch {
    // Older pins may store a plain path.
  }
  return raw;
}
export interface CodeDiffTabProps {
  readonly onOpenFileAtLine?: (filePath: string, line?: number) => void;
  readonly sessionId: string | null;
  readonly diffs: readonly TurnDiffSnapshot[];
  readonly pins: readonly ArtifactPin[];
  readonly language?: StudioLang;
  readonly busy: boolean;
  readonly onCreateCodePin: (
    input: ReviewTarget & {readonly promptText: string},
  ) => Promise<boolean>;
}

interface ParsedDiffRow {
  readonly kind: 'hunk' | 'add' | 'del' | 'ctx';
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly sign: string;
  readonly text: string;
  readonly noNewline?: boolean;
}

function parseUnifiedPatch(patch: string): readonly ParsedDiffRow[] {
  if (!patch.trim()) return [];
  const rows: ParsedDiffRow[] = [];
  let oldLn = 0;
  let newLn = 0;
  let inHunk = false;
  for (const raw of patch.replace(/\r?\n$/, '').split(/\r?\n/)) {
    if (raw.startsWith('@@')) {
      const m = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(raw);
      if (m) {
        inHunk = true;
        oldLn = Number(m[1]);
        newLn = Number(m[2]);
      }
      rows.push({
        kind: 'hunk',
        oldLine: null,
        newLine: null,
        sign: '',
        text: raw,
      });
      continue;
    }
    if (!inHunk || /^[^+ \-\\]/.test(raw)) {
      inHunk = false;
      continue;
    }
    if (raw.startsWith('+')) {
      rows.push({
        kind: 'add',
        oldLine: null,
        newLine: newLn || null,
        sign: '+',
        text: raw.slice(1),
      });
      if (newLn > 0) newLn += 1;
      continue;
    }
    if (raw.startsWith('-')) {
      rows.push({
        kind: 'del',
        oldLine: oldLn || null,
        newLine: null,
        sign: '−',
        text: raw.slice(1),
      });
      if (oldLn > 0) oldLn += 1;
      continue;
    }
    if (raw.startsWith('\\')) {
      const previous = rows.at(-1);
      if (previous && previous.kind !== 'hunk') {
        rows[rows.length - 1] = {...previous, noNewline: true};
      }
      continue;
    }
    rows.push({
      kind: 'ctx',
      oldLine: oldLn || null,
      newLine: newLn || null,
      sign: ' ',
      text: raw.startsWith(' ') ? raw.slice(1) : raw,
    });
    if (oldLn > 0) oldLn += 1;
    if (newLn > 0) newLn += 1;
  }
  return rows;
}

function splitPathDirAndName(relPath: string): {
  readonly name: string;
  readonly dir: string;
} {
  const norm = relPath.replaceAll('\\', '/');
  const slash = norm.lastIndexOf('/');
  if (slash < 0) return {name: norm, dir: ''};
  return {name: norm.slice(slash + 1), dir: norm.slice(0, slash)};
}

export function CodeDiffTab({
  onOpenFileAtLine,
  sessionId,
  diffs,
  pins,
  language = 'zh-CN',
  busy,
  onCreateCodePin,
}: CodeDiffTabProps): ReactElement {
  const [liveFiles, setLiveFiles] = useState<readonly LiveGitDiffFile[]>([]);
  const [isGitRepo, setIsGitRepo] = useState<boolean | null>(null);
  const [loadingLive, setLoadingLive] = useState(true);
  const [loadError, setLoadError] = useState('');
  const latestRequest = useRef(0);
  const [rowLimit, setRowLimit] = useState(600);
  const [sourceMode, setSourceMode] = useState<'working' | 'turns'>('working');
  const [selectedDiffId, setSelectedDiffId] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [selectedPath, setSelectedPath] = useState('');
  const [changedOnly, setChangedOnly] = useState(false);
  const [pinTarget, setPinTarget] = useState<ReviewTarget | null>(null);
  const [drafts, setDrafts] = useState<Map<string, string>>(() => new Map());
  const saving = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const draftKey = JSON.stringify(pinTarget);
  const pinText = drafts.get(draftKey) ?? '';
  const setPinText = (text: string) =>
    setDrafts(previous => {
      const next = new Map(previous);
      if (text) {
        next.set(draftKey, text);
      } else {
        next.delete(draftKey);
      }
      return next;
    });
  function dismissPin() {
    if (saving.current) {
      return;
    }
    setPinText('');
    setPinTarget(null);
  }

  const fetchLiveDiff = useCallback(() => {
    const request = ++latestRequest.current;
    setLoadError('');
    if (!sessionId) {
      setLiveFiles([]);
      setIsGitRepo(null);
      setLoadingLive(false);
      return;
    }
    setLoadingLive(true);
    void v4Api
      .listDiffs(sessionId)
      .then(res => {
        if (request !== latestRequest.current) {
          return;
        }
        setLiveFiles(res.liveFiles ?? []);
        setIsGitRepo(res.isGitRepo ?? null);
      })
      .catch(error => {
        if (request === latestRequest.current) {
          setLoadError(String(error.message ?? error));
        }
      })
      .finally(() => {
        if (request === latestRequest.current) {
          setLoadingLive(false);
        }
      });
  }, [sessionId]);

  useEffect(() => {
    fetchLiveDiff();
    return () => {
      latestRequest.current++;
    };
  }, [fetchLiveDiff, diffs.length]);

  const effectiveSource = diffs.length ? sourceMode : 'working';
  const activeTurnDiff =
    diffs.find(d => d.id === selectedDiffId) ?? diffs[diffs.length - 1] ?? null;

  const displayFiles = useMemo<readonly LiveGitDiffFile[]>(() => {
    if (effectiveSource === 'turns' && activeTurnDiff) {
      return activeTurnDiff.files.map(f => ({...f, status: f.status ?? 'M'}));
    }
    return liveFiles;
  }, [effectiveSource, activeTurnDiff, liveFiles]);

  const filteredFiles = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return displayFiles;
    return displayFiles.filter(f => f.path.toLowerCase().includes(q));
  }, [displayFiles, filter]);

  const totalAdded = useMemo(
    () => filteredFiles.reduce((acc, f) => acc + (f.added ?? 0), 0),
    [filteredFiles],
  );
  const totalRemoved = useMemo(
    () => filteredFiles.reduce((acc, f) => acc + (f.removed ?? 0), 0),
    [filteredFiles],
  );

  const selected =
    filteredFiles.find(file => file.path === selectedPath) ?? filteredFiles[0];
  const path = selected?.path;
  const [livePatch, setLivePatch] = useState<{
    sessionId: string;
    path: string;
    text: string;
    revision?: string;
    error?: string;
  }>();
  useEffect(() => {
    if (!sessionId || !path || effectiveSource !== 'working') {
      return;
    }
    let active = true;
    setLivePatch(undefined);
    void v4Api.workspaceDiffPatch(sessionId, path).then(
      ({patch, revision}) => {
        if (active) {
          setLivePatch({sessionId, path, text: patch, revision});
        }
      },
      failure => {
        if (active) {
          setLivePatch({
            sessionId,
            path,
            text: '',
            error: String(failure.message ?? failure),
          });
        }
      },
    );
    return () => {
      active = false;
    };
  }, [sessionId, path, effectiveSource, liveFiles]);
  const patch =
    effectiveSource === 'turns'
      ? selected?.patch
      : livePatch?.path === path && livePatch?.sessionId === sessionId
        ? livePatch
        : undefined;
  const text = typeof patch === 'string' ? patch : patch?.text;
  useEffect(() => setRowLimit(600), [text, path]);
  const rows = useMemo(() => parseUnifiedPatch(text ?? ''), [text]);
  const shownRows = changedOnly ? rows.filter(row => row.kind !== 'ctx') : rows;
  const file = selected && {...selected, ...splitPathDirAndName(selected.path)};

  const codePins = pins.filter(p => p.surfaceType === 'code_diff');

  const revision =
    effectiveSource === 'turns' ? activeTurnDiff?.id : livePatch?.revision;
  const handleSubmitPin = async () => {
    if (!pinTarget || !pinText.trim() || busy || saving.current) {
      return;
    }
    saving.current = true;
    setSubmitting(true);
    try {
      const ok = await onCreateCodePin({
        ...pinTarget,
        promptText: pinText.trim(),
      });
      if (ok) {
        setPinText('');
        setPinTarget(current => (current === pinTarget ? null : current));
      }
    } finally {
      saving.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div className="cd-shell" data-testid="code-diff-pane">
      <div className="cd-topbar">
        <div className="cd-summary">
          <span className="cd-summary-count">
            {t(
              language,
              `${filteredFiles.length} 个变更文件`,
              `${filteredFiles.length} changed file${filteredFiles.length === 1 ? '' : 's'}`,
            )}
          </span>
          {filteredFiles.some(entry => entry.added === null) ? (
            <span>
              {t(language, '部分行数未知', 'Some line counts unavailable')}
            </span>
          ) : null}
          {totalAdded > 0 && <span className="cd-stat-add">+{totalAdded}</span>}
          {totalRemoved > 0 && (
            <span className="cd-stat-del">−{totalRemoved}</span>
          )}
        </div>

        <div className="cd-topbar-actions">
          <button
            type="button"
            className="cd-icon-btn"
            title={t(language, '刷新变更', 'Refresh changes')}
            aria-label={t(language, '刷新变更', 'Refresh changes')}
            disabled={loadingLive}
            onClick={fetchLiveDiff}
          >
            <RefreshCw size={13.5} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="cd-subbar">
        <div className="cd-filter-bar">
          <Search size={13} aria-hidden="true" />
          <input
            type="text"
            className="cd-filter-input"
            value={filter}
            onChange={e => setFilter(e.target.value)}
            placeholder={t(language, '筛选文件路径…', 'Filter changed files…')}
            aria-label={t(language, '筛选变更文件', 'Filter changed files')}
          />
          {filter ? (
            <button
              type="button"
              className="cd-icon-btn"
              style={{width: 18, height: 18}}
              aria-label={t(language, '清除筛选', 'Clear filter')}
              onClick={() => setFilter('')}
            >
              <X size={12} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        {diffs.length > 0 ? (
          <div className="cd-source-pills">
            <button
              type="button"
              className={`cd-source-pill${effectiveSource === 'working' ? ' is-active' : ''}`}
              onClick={() => setSourceMode('working')}
            >
              {t(language, '工作区', 'Working')}
            </button>
            <button
              type="button"
              className={`cd-source-pill${effectiveSource === 'turns' ? ' is-active' : ''}`}
              onClick={() => setSourceMode('turns')}
            >
              {t(language, '波次', 'Turns')} ({diffs.length})
            </button>
          </div>
        ) : null}
      </div>

      {effectiveSource === 'turns' && diffs.length > 0 ? (
        <div className="cd-turn-strip">
          {diffs.map((d, idx) => (
            <button
              key={d.id}
              type="button"
              className={`cd-turn-chip${activeTurnDiff?.id === d.id ? ' is-active' : ''}`}
              onClick={() => setSelectedDiffId(d.id)}
            >
              #{idx + 1} · {kernelLabel(d.kernelId, language)}
            </button>
          ))}
        </div>
      ) : null}

      {loadError ? (
        <div role="alert" className="cd-load-error">
          {t(
            language,
            '工作区变更读取失败，请刷新重试。',
            'Could not load workspace changes. Refresh to retry.',
          )}{' '}
          {loadError}
          {liveFiles.length
            ? t(language, '正在显示上次结果。', 'Showing the previous results.')
            : null}
        </div>
      ) : null}
      {pinTarget &&
      pinTarget.filePath === path &&
      pinTarget.revision === revision ? (
        <div className="cd-pin-bar">
          <span className="cd-pin-anchor">{reviewLabel(pinTarget)}</span>
          <input
            type="text"
            className="cd-pin-input"
            value={pinText}
            maxLength={4000}
            disabled={submitting}
            onChange={e => setPinText(e.target.value)}
            placeholder={t(
              language,
              '输入行级审阅意见…',
              'Add review note for this line…',
            )}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) {
                return;
              }
              if (e.key === 'Enter' && pinText.trim()) {
                e.preventDefault();
                void handleSubmitPin();
              } else if (e.key === 'Escape') {
                dismissPin();
              }
            }}
          />
          <button
            type="button"
            className="cd-pin-submit"
            disabled={busy || submitting || !pinText.trim()}
            onClick={() => void handleSubmitPin()}
          >
            {t(language, '标记', 'Pin')}
          </button>
          <button
            type="button"
            className="cd-icon-btn"
            aria-label={t(language, '取消', 'Cancel')}
            onClick={dismissPin}
            disabled={submitting}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {file ? (
        <div className="cd-review">
          <nav
            className="cd-files"
            aria-label={t(language, '变更文件', 'Changed files')}
          >
            {filteredFiles.map(entry => {
              const {name, dir} = splitPathDirAndName(entry.path);
              return (
                <button
                  key={entry.path}
                  type="button"
                  className="cd-file-choice"
                  title={entry.path}
                  aria-current={entry.path === file.path || undefined}
                  data-testid="code-diff-file"
                  onClick={() => {
                    setSelectedPath(entry.path);
                    setPinTarget(null);
                  }}
                >
                  <ClaudeFileIcon path={entry.path} size={14} />
                  <span className="cd-file-location">
                    <span className="cd-file-name">{name}</span>
                    {dir ? <span className="cd-file-dir">{dir}</span> : null}
                  </span>
                  <span className="cd-file-status">{entry.status}</span>
                </button>
              );
            })}
          </nav>
          <section className="cd-patch" key={file.path} aria-label={file.path}>
            <header className="cd-patch-header">
              <span className="cd-patch-name" title={file.path}>
                {file.name}
              </span>
              <span className="cd-patch-stats">
                {(file.added ?? 0) > 0 ? (
                  <span className="cd-stat-add">+{file.added}</span>
                ) : null}
                {(file.removed ?? 0) > 0 ? (
                  <span className="cd-stat-del">−{file.removed}</span>
                ) : null}
              </span>
              <label className="cd-context-option">
                <input
                  type="checkbox"
                  checked={changedOnly}
                  onChange={event => setChangedOnly(event.target.checked)}
                />
                {t(language, '仅变更行', 'Changes only')}
              </label>
              {onOpenFileAtLine && file.status !== 'D' ? (
                <button
                  type="button"
                  className="cd-icon-btn"
                  aria-label={t(language, '在文件视图打开', 'Open file')}
                  onClick={() => onOpenFileAtLine(file.path)}
                >
                  <ExternalLink size={14} />
                </button>
              ) : null}
            </header>
            <div className="cd-diff-body" data-testid="code-diff-patch">
              {shownRows.length ? (
                shownRows.slice(0, rowLimit).map((row, index) => (
                  <div key={index} className={`cd-diff-row is-${row.kind}`}>
                    <span className="cd-ln">{row.oldLine ?? ''}</span>
                    <span className="cd-ln">{row.newLine ?? ''}</span>
                    <span className="cd-sign">
                      {row.kind === 'hunk' ? null : (
                        <button
                          type="button"
                          className="cd-line-pin"
                          disabled={submitting || !revision}
                          aria-label={t(
                            language,
                            `审阅第 ${row.newLine ?? row.oldLine} 行`,
                            `Review line ${row.newLine ?? row.oldLine}`,
                          )}
                          onClick={() =>
                            revision &&
                            setPinTarget({
                              filePath: file.path,
                              revision,
                              side: row.kind === 'del' ? 'old' : 'new',
                              source: effectiveSource,
                              line: row.newLine ?? row.oldLine ?? index + 1,
                            })
                          }
                        >
                          <span aria-hidden="true">{row.sign}</span>
                        </button>
                      )}
                    </span>
                    <span className="cd-code">
                      {row.text || ' '}
                      {row.noNewline ? (
                        <em>
                          {' '}
                          {t(
                            language,
                            '（行尾无换行符）',
                            '(no newline at end of file)',
                          )}
                        </em>
                      ) : null}
                    </span>
                  </div>
                ))
              ) : (
                <p className="cd-empty">
                  {(file.patchUnavailable &&
                    t(
                      language,
                      '补丁过大，仅保留文件变更统计。',
                      'Patch too large. File statistics only.',
                    )) ||
                    (typeof patch === 'object' && patch.error) ||
                    (patch === undefined
                      ? t(language, '正在读取补丁…', 'Loading patch…')
                      : t(language, '无文本差异内容', 'No textual diff'))}
                </p>
              )}
              {shownRows.length > rowLimit ? (
                <button
                  type="button"
                  className="cd-turn-chip"
                  onClick={() => setRowLimit(current => current + 600)}
                >
                  {t(
                    language,
                    '继续加载，剩余 ' + (shownRows.length - rowLimit) + ' 行',
                    'Load more (' +
                      (shownRows.length - rowLimit) +
                      ' lines remaining)',
                  )}
                </button>
              ) : null}
            </div>
          </section>
        </div>
      ) : (
        <p className="cd-empty" role="status">
          {loadError || !sessionId
            ? null
            : loadingLive
              ? t(language, '正在读取代码变更…', 'Loading changes…')
              : filter.trim()
                ? t(
                    language,
                    '没有匹配的变更文件。',
                    'No matching changed files.',
                  )
                : isGitRepo === false
                  ? t(
                      language,
                      '当前目录未初始化 Git。',
                      'Workspace is not a Git repository.',
                    )
                  : t(
                      language,
                      '当前没有未提交的代码变更。',
                      'No pending code changes.',
                    )}
        </p>
      )}

      {codePins.length > 0 ? (
        <div className="cd-pins-footer">
          {codePins.map(pin => (
            <div key={pin.id} className="cd-pin-row">
              <span className="cd-pin-anchor">
                {storedReviewLabel(pin.anchorJson)}
              </span>
              <span>{pin.promptText}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
