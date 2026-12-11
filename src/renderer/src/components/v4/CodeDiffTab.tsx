import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
} from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ExternalLink,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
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

export interface CodeDiffTabProps {
  readonly onOpenVerification?: () => void;
  readonly onOpenFileAtLine?: (filePath: string, line?: number) => void;
  readonly sessionId: string | null;
  readonly diffs: readonly TurnDiffSnapshot[];
  readonly pins: readonly ArtifactPin[];
  readonly language?: StudioLang;
  readonly busy: boolean;
  readonly onCreateCodePin: (input: {
    readonly filePath: string;
    readonly line: number;
    readonly promptText: string;
  }) => Promise<void>;
}

interface ParsedDiffRow {
  readonly kind: 'hunk' | 'add' | 'del' | 'ctx';
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly sign: string;
  readonly text: string;
}

function parseUnifiedPatch(patch: string): readonly ParsedDiffRow[] {
  if (!patch.trim()) return [];
  const rows: ParsedDiffRow[] = [];
  let oldLn = 0;
  let newLn = 0;
  for (const raw of patch.split(/\r?\n/)) {
    if (
      raw.startsWith('diff --git ') ||
      raw.startsWith('index ') ||
      raw.startsWith('--- ') ||
      raw.startsWith('+++ ')
    ) {
      continue;
    }
    if (raw.startsWith('@@')) {
      const m = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(raw);
      if (m) {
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
    if (raw.startsWith('\\')) continue;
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
  const [loadingLive, setLoadingLive] = useState(false);
  const [sourceMode, setSourceMode] = useState<'working' | 'turns'>('working');
  const [selectedDiffId, setSelectedDiffId] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [collapsedFiles, setCollapsedFiles] = useState<Record<string, boolean>>(
    {},
  );
  const autoCollapsedKeyRef = useState(() => ({key: ''}))[0];
  const [pinTarget, setPinTarget] = useState<{
    readonly filePath: string;
    readonly line: number;
  } | null>(null);
  const [pinText, setPinText] = useState('');

  const fetchLiveDiff = useCallback(() => {
    if (!sessionId) {
      setLiveFiles([]);
      setIsGitRepo(null);
      return;
    }
    setLoadingLive(true);
    void v4Api
      .listDiffs(sessionId)
      .then(res => {
        setLiveFiles(res.liveFiles ?? []);
        setIsGitRepo(res.isGitRepo ?? null);
      })
      .catch(() => {
        setLiveFiles([]);
      })
      .finally(() => {
        setLoadingLive(false);
      });
  }, [sessionId]);

  useEffect(() => {
    fetchLiveDiff();
  }, [fetchLiveDiff, diffs.length]);

  const effectiveSource =
    sourceMode === 'working' && liveFiles.length === 0 && diffs.length > 0
      ? 'turns'
      : sourceMode;

  const activeTurnDiff =
    diffs.find(d => d.id === selectedDiffId) ?? diffs[diffs.length - 1] ?? null;

  const displayFiles = useMemo<readonly LiveGitDiffFile[]>(() => {
    if (effectiveSource === 'turns' && activeTurnDiff) {
      return activeTurnDiff.files.map(f => ({
        path: f.path,
        status:
          f.added > 0 && f.removed === 0
            ? 'A'
            : f.removed > 0 && f.added === 0
              ? 'D'
              : 'M',
        added: f.added,
        removed: f.removed,
        patch: f.patch,
      }));
    }
    return liveFiles;
  }, [effectiveSource, activeTurnDiff, liveFiles]);

  useEffect(() => {
    const scopeKey = `${sessionId ?? ''}:${effectiveSource}:${displayFiles.length}`;
    if (autoCollapsedKeyRef.key === scopeKey) return;
    autoCollapsedKeyRef.key = scopeKey;
    if (displayFiles.length > 6) {
      const next: Record<string, boolean> = {};
      displayFiles.forEach((f, idx) => {
        if (idx >= 3) next[f.path] = true;
      });
      setCollapsedFiles(next);
    } else {
      setCollapsedFiles({});
    }
  }, [sessionId, effectiveSource, displayFiles, autoCollapsedKeyRef]);

  const filteredFiles = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return displayFiles;
    return displayFiles.filter(f => f.path.toLowerCase().includes(q));
  }, [displayFiles, filter]);

  const totalAdded = useMemo(
    () => filteredFiles.reduce((acc, f) => acc + f.added, 0),
    [filteredFiles],
  );
  const totalRemoved = useMemo(
    () => filteredFiles.reduce((acc, f) => acc + f.removed, 0),
    [filteredFiles],
  );

  const allCollapsed =
    filteredFiles.length > 0 &&
    filteredFiles.every(f => Boolean(collapsedFiles[f.path]));

  const toggleAllCollapsed = () => {
    if (allCollapsed) {
      setCollapsedFiles({});
      return;
    }
    const next: Record<string, boolean> = {};
    for (const f of filteredFiles) next[f.path] = true;
    setCollapsedFiles(next);
  };

  const toggleFile = (path: string) => {
    setCollapsedFiles(prev => ({...prev, [path]: !prev[path]}));
  };

  const codePins = pins.filter(p => p.surfaceType === 'code_diff');

  const handleSubmitPin = async (): Promise<void> => {
    if (!pinTarget || !pinText.trim()) return;
    await onCreateCodePin({
      filePath: pinTarget.filePath,
      line: pinTarget.line,
      promptText: pinText.trim(),
    });
    setPinTarget(null);
    setPinText('');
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
          {totalAdded > 0 && <span className="cd-stat-add">+{totalAdded}</span>}
          {totalRemoved > 0 && (
            <span className="cd-stat-del">−{totalRemoved}</span>
          )}
        </div>

        <div className="cd-topbar-actions">
          {filteredFiles.length > 0 ? (
            <button
              type="button"
              className="cd-icon-btn"
              title={
                allCollapsed
                  ? t(language, '展开全部文件', 'Expand all files')
                  : t(language, '折叠全部文件', 'Collapse all files')
              }
              aria-label={
                allCollapsed
                  ? t(language, '展开全部文件', 'Expand all files')
                  : t(language, '折叠全部文件', 'Collapse all files')
              }
              onClick={toggleAllCollapsed}
            >
              {allCollapsed ? (
                <ChevronsUpDown size={14} aria-hidden="true" />
              ) : (
                <ChevronsDownUp size={14} aria-hidden="true" />
              )}
            </button>
          ) : null}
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

        {liveFiles.length > 0 && diffs.length > 0 ? (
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

      {effectiveSource === 'turns' && diffs.length > 1 ? (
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

      {pinTarget ? (
        <div className="cd-pin-bar">
          <span className="cd-pin-anchor">
            {splitPathDirAndName(pinTarget.filePath).name}:{pinTarget.line}
          </span>
          <input
            type="text"
            className="cd-pin-input"
            value={pinText}
            onChange={e => setPinText(e.target.value)}
            placeholder={t(
              language,
              '输入行级审阅意见…',
              'Add review note for this line…',
            )}
            onKeyDown={e => {
              if (e.key === 'Enter' && pinText.trim()) {
                void handleSubmitPin();
              } else if (e.key === 'Escape') {
                setPinTarget(null);
              }
            }}
          />
          <button
            type="button"
            className="cd-pin-submit"
            disabled={busy || !pinText.trim()}
            onClick={() => void handleSubmitPin()}
          >
            {t(language, '标记', 'Pin')}
          </button>
          <button
            type="button"
            className="cd-icon-btn"
            aria-label={t(language, '取消', 'Cancel')}
            onClick={() => setPinTarget(null)}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      <div className="cd-list">
        {filteredFiles.length === 0 ? (
          <div className="cd-empty">
            {loadingLive
              ? t(language, '正在读取代码变更…', 'Loading changes…')
              : isGitRepo === false
                ? t(
                    language,
                    '当前目录未初始化 Git，执行任务波次后可在此查看快照变更。',
                    'Workspace is not a Git repository. Turn diff snapshots will appear here after runs.',
                  )
                : t(
                    language,
                    '工作区干净，当前没有未提交的代码变更。',
                    'Working tree is clean. No pending code changes.',
                  )}
          </div>
        ) : (
          filteredFiles.map(file => {
            const collapsed = Boolean(collapsedFiles[file.path]);
            const {name, dir} = splitPathDirAndName(file.path);
            const rows = collapsed ? [] : parseUnifiedPatch(file.patch);
            return (
              <section
                key={file.path}
                className="cd-file-card"
                data-testid="code-diff-file"
              >
                <div
                  className="cd-file-head"
                  role="button"
                  tabIndex={0}
                  aria-expanded={!collapsed}
                  onClick={() => toggleFile(file.path)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      toggleFile(file.path);
                    }
                  }}
                >
                  <div className="cd-file-head-left">
                    <span className="cd-file-chevron" aria-hidden="true">
                      {collapsed ? (
                        <ChevronRight size={14} />
                      ) : (
                        <ChevronDown size={14} />
                      )}
                    </span>
                    <ClaudeFileIcon path={file.path} size={14} />
                    <span className="cd-file-name" title={file.path}>
                      {name}
                    </span>
                    {dir ? (
                      <span className="cd-file-dir" title={dir}>
                        {dir}
                      </span>
                    ) : null}
                  </div>
                  <div className="cd-file-head-right">
                    {file.added > 0 ? (
                      <span className="cd-stat-add">+{file.added}</span>
                    ) : null}
                    {file.removed > 0 ? (
                      <span className="cd-stat-del">−{file.removed}</span>
                    ) : null}
                    <span
                      className="cd-status-badge"
                      data-status={file.status}
                      title={file.status}
                    >
                      {file.status}
                    </span>
                    {onOpenFileAtLine ? (
                      <button
                        type="button"
                        className="cd-file-open-btn"
                        title={t(language, '在文件视图打开', 'Open file')}
                        aria-label={t(language, '在文件视图打开', 'Open file')}
                        onClick={e => {
                          e.stopPropagation();
                          onOpenFileAtLine(file.path);
                        }}
                      >
                        <ExternalLink size={12.5} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                </div>

                {!collapsed ? (
                  <div className="cd-diff-body">
                    {rows.length === 0 ? (
                      <div
                        style={{
                          padding: '10px 12px',
                          color: 'var(--ws-ink-muted)',
                          fontFamily: 'var(--ws-font-sans)',
                        }}
                      >
                        {file.patch.trim() ||
                          t(language, '无文本差异内容', 'No textual diff')}
                      </div>
                    ) : (
                      rows.map((row, idx) => (
                        <div
                          key={`${file.path}-${idx}`}
                          className={`cd-diff-row is-${row.kind}`}
                          title={
                            row.kind !== 'hunk'
                              ? t(
                                  language,
                                  '点击此行添加审阅标记',
                                  'Click line to pin review comment',
                                )
                              : undefined
                          }
                          onClick={() => {
                            if (row.kind === 'hunk') return;
                            setPinTarget({
                              filePath: file.path,
                              line: row.newLine ?? row.oldLine ?? idx + 1,
                            });
                          }}
                        >
                          <span className="cd-ln">{row.oldLine ?? ''}</span>
                          <span className="cd-ln">{row.newLine ?? ''}</span>
                          <span className="cd-sign">{row.sign}</span>
                          <span className="cd-code">{row.text || ' '}</span>
                        </div>
                      ))
                    )}
                  </div>
                ) : null}
              </section>
            );
          })
        )}
      </div>

      {codePins.length > 0 ? (
        <div className="cd-pins-footer">
          {codePins.map(pin => (
            <div key={pin.id} className="cd-pin-row">
              <span className="cd-pin-anchor">
                {pin.anchorJson.slice(0, 48)}
              </span>
              <span>{pin.promptText}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
