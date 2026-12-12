import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {v4Api} from '../../api/v4-client.ts';
import type {
  WorkspacePreview,
  WorkspaceTreeEntry,
} from '../../../../shared/workspace-browser.ts';
import {
  documentFileTarget,
  type WorkspaceFileRequest,
} from './workspace-file-navigation.ts';
import {ClaudeFileIcon} from './ClaudeFileIcon.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {WorkspaceSource} from './WorkspaceSource.tsx';
import {
  previewMode,
  savePreviewMode,
  usePreviewScroll,
} from './workspace-preview-scroll.ts';
import {MpMarkdown} from './MpMarkdown.tsx';
import {DocAnnotationsBanner} from './DocAnnotationsBanner.tsx';
import {WorkspaceLineComments} from './WorkspaceLineComments.tsx';
import type {WorkspaceComment} from '../../../../shared/workspace-comments.ts';
import {t, type StudioLang} from './studioLocale.ts';
import {WorkspaceFileToolbar} from './WorkspaceFileToolbar.tsx';
import {WorkspaceFileTabs} from './WorkspaceFileTabs.tsx';
import './workspace-file-browser.css';
import './workspace-file-wrap.css';

type Tab = Pick<
  WorkspaceFileRequest,
  'path' | 'line' | 'endLine' | 'attachment'
> & {reveal?: number; draft?: string; saved?: string};
function tabKeys(caseSensitive: boolean) {
  function normalizeTabPath(path: string) {
    const key = path.replaceAll('\\', '/').replace(/^\.\//, '');
    return caseSensitive ? key : key.toLowerCase();
  }
  const tabKey = (tab: Tab) =>
    tab.attachment
      ? 'attachment:' + tab.attachment.id
      : normalizeTabPath(tab.path);
  return {tabKey, normalizeTabPath};
}
const leaf = (path: string) =>
  path.replaceAll('\\', '/').split('/').at(-1) || path;
type Tabs = {tabs: Tab[]; selected: string; tree: boolean};
const scopes = new Map<string, Tabs>();
const lastFileRequest = new Map<string, WorkspaceFileRequest>();
const initial = (): Tabs => ({tabs: [], selected: '', tree: true});
function restoreTabs(
  scope: string,
  {normalizeTabPath, tabKey}: ReturnType<typeof tabKeys>,
): Tabs {
  const active = scopes.get(scope);
  if (active) return active;
  try {
    const stored = JSON.parse(
      sessionStorage.getItem('workspace.file-tabs.' + scope) ?? 'null',
    );
    if (!stored || !Array.isArray(stored.paths)) return initial();
    const rawPaths: string[] = stored.paths.filter(
      (path: unknown): path is string =>
        typeof path === 'string' && path.length > 0 && path.length <= 1024,
    );
    const deduped = new Map<string, Tab>();
    for (const path of rawPaths) {
      const k = normalizeTabPath(path);
      if (!deduped.has(k)) deduped.set(k, {path});
    }
    const tabs = [...deduped.values()];
    const storedSelKey =
      typeof stored.selected === 'string'
        ? normalizeTabPath(stored.selected)
        : '';
    return {
      tabs,
      selected: deduped.has(storedSelKey)
        ? storedSelKey
        : tabs.length > 0
          ? tabKey(tabs[tabs.length - 1]!)
          : '',
      tree: stored.tree !== false,
    };
  } catch {
    return initial();
  }
}

function Media({
  file,
  sessionId,
  threadId,
  language,
}: {
  file: Extract<WorkspacePreview, {kind: 'media'}>;
  sessionId: string;
  threadId?: string;
  language: StudioLang;
}) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    let blobUrl = '';
    setFailed(false);
    setUrl('');
    void v4Api
      .workspaceAsset(sessionId, file.path, threadId, abort.signal)
      .then(
        blob => {
          if (abort.signal.aborted) return;
          blobUrl = URL.createObjectURL(
            blob.type === file.mime
              ? blob
              : blob.slice(0, blob.size, file.mime),
          );
          setUrl(blobUrl);
        },
        () => {
          if (!abort.signal.aborted) setFailed(true);
        },
      );
    return () => {
      abort.abort();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [sessionId, threadId, file]);
  if (failed)
    return (
      <p className="wf-message">
        {t(language, '无法预览此文件。', 'This file could not be previewed.')}
      </p>
    );
  if (!url)
    return (
      <p className="wf-message">
        {t(language, '正在读取文件…', 'Loading file…')}
      </p>
    );
  const title = leaf(file.path);
  if (file.mime === 'application/pdf')
    return (
      <iframe
        data-testid="workspace-pdf"
        className="wf-pdf"
        src={url}
        referrerPolicy="no-referrer"
        title={title}
      />
    );
  if (file.mime.startsWith('image/'))
    return (
      <div className="wf-image">
        <img src={url} alt={title} onError={() => setFailed(true)} />
      </div>
    );
  return (
    <div className="wf-media">
      {file.mime.startsWith('audio/') ? (
        <audio
          controls
          src={url}
          aria-label={title}
          onError={() => setFailed(true)}
        />
      ) : (
        <video
          controls
          playsInline
          src={url}
          aria-label={title}
          onError={() => setFailed(true)}
        />
      )}
    </div>
  );
}

interface PreviewCommands {
  key: string;
  rendered?: boolean;
  onToggleRendered?: () => void;
  onCopyContents?: () => void;
  onReload?: () => void;
  onSave?: () => void;
}

function Preview({
  tabId,
  tab,
  sessionId,
  threadId,
  language,
  dark,
  wordWrap = true,
  onCommands,
  onDraft,
  onOpenFileLink,
  onCommentReference,
}: {
  tabId: string;
  tab: Tab;
  sessionId: string;
  threadId?: string;
  language: StudioLang;
  dark: boolean;
  wordWrap?: boolean;
  onCommands: (commands: PreviewCommands) => void;
  onDraft: (patch: Pick<Tab, 'draft' | 'saved'>) => void;
  onOpenFileLink?: (filePath: string) => void;
  onCommentReference?: (comment: WorkspaceComment) => void;
}) {
  const [result, setResult] = useState<WorkspacePreview>();
  const [error, setError] = useState('');
  const draft = tab.draft ?? tab.attachment?.content ?? '';
  const saved = tab.saved ?? tab.attachment?.content ?? '';
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const isMd = /\.(?:md|markdown|mdown)$/i.test(tab.path);
  const isHtml =
    tab.attachment?.format === 'html' || /\.html?$/i.test(tab.path);
  const isSvg = /\.svg$/i.test(tab.path);
  const scrollKey = JSON.stringify([sessionId, threadId ?? '', tabId]);
  const [rendered, setRendered] = useState(() =>
    previewMode(
      scrollKey,
      isMd || tab.attachment?.format === 'html',
      tab.line,
      tab.reveal,
    ),
  );
  const previousReveal = useRef(tab.reveal);
  useEffect(() => {
    const freshJump = tab.line && previousReveal.current !== tab.reveal;
    previousReveal.current = tab.reveal;
    if (freshJump) setRendered(false);
    savePreviewMode(scrollKey, freshJump ? false : rendered, tab.reveal);
  }, [scrollKey, rendered, tab.line, tab.reveal]);
  useEffect(() => {
    let alive = true;
    setError('');
    if (tab.attachment)
      setResult({
        kind: 'text',
        path: tab.path,
        content: tab.attachment.content,
      });
    else {
      setResult(undefined);
      void v4Api.workspacePreview(sessionId, tab.path, threadId).then(
        file => {
          if (alive) setResult(file);
        },
        ex => {
          if (alive) setError(String(ex.message || ex));
        },
      );
    }
    return () => {
      alive = false;
    };
  }, [tab.attachment, tab.path, tab.reveal, sessionId, threadId, reload]);
  const bodyScroll = usePreviewScroll(
    scrollKey,
    rendered ? 'rendered' : 'edit',
    result?.kind,
    tab.reveal,
  );
  const body = tab.attachment
    ? draft
    : result?.kind === 'text'
      ? result.content
      : '';
  const save = tab.attachment?.save;
  useEffect(() => {
    onCommands({
      key: tabId,
      rendered,
      onCopyContents:
        result?.kind === 'text'
          ? () => {
              void navigator.clipboard.writeText(body).catch(() => {});
            }
          : undefined,
      onReload: tab.attachment ? undefined : () => setReload(v => v + 1),
      onToggleRendered:
        isMd || isHtml || isSvg ? () => setRendered(v => !v) : undefined,
      onSave:
        save && !saving && draft !== saved
          ? () => {
              setSaving(true);
              void save(draft)
                .then(
                  () => onDraft({saved: draft}),
                  ex => setError(String(ex)),
                )
                .finally(() => setSaving(false));
            }
          : undefined,
    });
  }, [
    tabId,
    tab.path,
    tab.attachment,
    onCommands,
    onDraft,
    rendered,
    result?.kind,
    body,
    save,
    saving,
    draft,
    saved,
    isMd,
    isHtml,
    isSvg,
  ]);
  const previewContent =
    !error &&
    (!result ? (
      <p className="wf-message">
        {t(language, '正在读取文件…', 'Loading file…')}
      </p>
    ) : result.kind === 'media' ? (
      <Media
        file={result}
        sessionId={sessionId}
        threadId={threadId}
        language={language}
      />
    ) : result.kind !== 'text' ? (
      <p className="wf-message">
        {result.kind === 'large'
          ? t(
              language,
              '文件过大，无法预览。',
              'This file is too large to preview.',
            )
          : t(
              language,
              '无法预览此二进制文件。',
              'This binary file cannot be previewed.',
            )}
      </p>
    ) : rendered && isHtml ? (
      <iframe
        className="wf-html"
        sandbox=""
        referrerPolicy="no-referrer"
        title={leaf(tab.path)}
        srcDoc={body}
      />
    ) : rendered && isSvg ? (
      <div className="wf-image">
        <img
          alt={leaf(tab.path)}
          src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(body)}
        />
      </div>
    ) : rendered && isMd ? (
      <div className="wf-markdown" data-word-wrap={wordWrap} ref={bodyScroll}>
        <MpMarkdown
          text={body}
          onFileClick={onOpenFileLink}
          sourceLocations={Boolean(onCommentReference && !tab.attachment)}
        />
      </div>
    ) : save ? (
      <textarea
        className="wf-edit"
        data-word-wrap={wordWrap}
        wrap={wordWrap ? 'soft' : 'off'}
        ref={bodyScroll}
        value={draft}
        aria-label={tab.path}
        onChange={e => onDraft({draft: e.target.value})}
      />
    ) : (
      <WorkspaceSource
        scrollKey={scrollKey}
        wordWrap={wordWrap}
        content={body}
        path={tab.path}
        line={tab.line}
        endLine={tab.endLine}
        reveal={tab.reveal}
        dark={dark}
      />
    ));
  return (
    <section className="wf-preview" aria-label={tab.path}>
      {error && (
        <p className="wf-message" role="status">
          {error}
        </p>
      )}
      {result?.kind === 'text' && isMd && !tab.attachment ? (
        <DocAnnotationsBanner
          sessionId={sessionId}
          filePath={tab.path}
          language={language}
        />
      ) : null}
      {result?.kind === 'text' &&
      onCommentReference &&
      !tab.attachment &&
      (!rendered || isMd) ? (
        <WorkspaceLineComments
          sessionId={sessionId}
          threadId={threadId}
          path={result.path}
          content={body}
          language={language}
          onReference={onCommentReference}
        >
          {previewContent}
        </WorkspaceLineComments>
      ) : (
        previewContent
      )}
    </section>
  );
}

interface BrowserProps {
  rootLabel?: string;
  paneExpanded?: boolean;
  onPaneExpand?: (expanded: boolean) => void;
  sessionId?: string;
  threadId?: string;
  request?: WorkspaceFileRequest;
  language: StudioLang;
  dark: boolean;
  onCommentReference?: (comment: WorkspaceComment) => void;
  onClose: () => void;
}

export function WorkspaceFileBrowser(props: BrowserProps) {
  const {sessionId, threadId, rootLabel} = props;
  const [root, setRoot] = useState<{name: string; caseSensitive: boolean}>();
  useEffect(() => {
    let active = true;
    if (!sessionId) {
      return;
    }
    void v4Api.workspaceRoot(sessionId, threadId).then(
      root => {
        if (active) {
          setRoot(root);
        }
      },
      () => {
        if (active) {
          setRoot({name: '', caseSensitive: true});
        }
      },
    );
    return () => {
      active = false;
    };
  }, [sessionId, threadId]);
  if (sessionId && !root) {
    return (
      <p className="wf-message">
        {t(props.language, '正在读取工作区…', 'Loading workspace…')}
      </p>
    );
  }
  return (
    <WorkspaceFiles
      {...props}
      rootLabel={root?.name || rootLabel}
      caseSensitive={root?.caseSensitive ?? true}
    />
  );
}
function WorkspaceFiles({
  caseSensitive,
  paneExpanded,
  onPaneExpand,
  rootLabel,
  sessionId,
  threadId,
  request,
  language,
  dark,
  onClose,
  onCommentReference,
}: BrowserProps & {caseSensitive: boolean}) {
  const scope = (sessionId ?? '') + '\n' + (threadId ?? '');
  const keys = useMemo(() => tabKeys(caseSensitive), [caseSensitive]);
  const {tabKey, normalizeTabPath} = keys;
  const [state, setState] = useState<Tabs>(() => restoreTabs(scope, keys));
  const [commands, setCommands] = useState<PreviewCommands>();
  const [localFill, setLocalFill] = useState(false);
  const [wordWrap, setWordWrap] = useState(() => {
    try {
      return localStorage.getItem('workspace.files.word-wrap') !== 'off';
    } catch {
      return true;
    }
  });
  const [narrow, setNarrow] = useState(false);
  const [overlay, setOverlay] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const anchor = useRef('');
  const search = useRef<HTMLInputElement>(null);
  const browserRef = useRef<HTMLDivElement>(null);
  const updateDraft = useCallback(
    (patch: Pick<Tab, 'draft' | 'saved'>) =>
      setState(old => ({
        ...old,
        tabs: old.tabs.map(tab =>
          tabKey(tab) === old.selected ? {...tab, ...patch} : tab,
        ),
      })),
    [tabKey],
  );
  useEffect(() => {
    const pane = browserRef.current;
    if (!pane) return;
    const observe = () => setNarrow(pane.clientWidth <= 400);
    const observer = new ResizeObserver(observe);
    observe();
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);
  const [folders, setFolders] = useState<Record<string, WorkspaceTreeEntry[]>>(
    {},
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const tree = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [treeWidth, setTreeWidth] = useState(() => {
    try {
      return Math.max(
        160,
        Math.min(
          640,
          Number(localStorage.getItem('workspace.files.tree.width')) || 240,
        ),
      );
    } catch {
      return 240;
    }
  });
  const drag = useRef<{x: number; width: number} | null>(null);
  const alive = useRef(true);
  const requests = useRef(new Map<string, symbol>());
  const [filter, setFilter] = useState('');
  const [searchAttempt, retrySearch] = useState(0);
  const [searchResult, setSearchResult] = useState<{
    query: string;
    error?: string;
    entries: WorkspaceTreeEntry[];
  }>();
  const result = searchResult?.query === filter ? searchResult : undefined;
  const matches = result?.entries ?? [];
  useEffect(() => {
    if (!filter.trim() || !sessionId) {
      setSearchResult(undefined);
      return;
    }
    setSearchResult(undefined);
    let active = true;
    const timer = window.setTimeout(
      () =>
        void v4Api.searchWorkspaceFiles(sessionId, filter, threadId).then(
          entries => {
            if (active) {
              setSearchResult({query: filter, entries});
            }
          },
          failure => {
            if (active) {
              setSearchResult({
                query: filter,
                entries: [],
                error: String(failure?.message ?? failure),
              });
            }
          },
        ),
      150,
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [filter, sessionId, threadId, searchAttempt]);
  useEffect(() => {
    scopes.delete(scope);
    scopes.set(scope, state);
    if (scopes.size > 24) {
      const oldest = scopes.keys().next().value!;
      scopes.delete(oldest);
      lastFileRequest.delete(oldest);
    }
    try {
      // Disk tabs can be reopened after a renderer reload. Virtual attachment contents stay in memory.
      sessionStorage.setItem(
        'workspace.file-tabs.' + scope,
        JSON.stringify({
          paths: state.tabs.filter(tab => !tab.attachment).map(tab => tab.path),
          selected: state.selected,
          tree: state.tree,
        }),
      );
    } catch {
      /* Session storage is optional for embedded viewers. */
    }
  }, [scope, state]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const load = useCallback(
    (path: string, refresh = false) => {
      if (!sessionId || (!refresh && requests.current.has(path))) return;
      const generation = Symbol();
      requests.current.set(path, generation);
      setErrors(prev => ({...prev, [path]: ''}));
      const current = () =>
        alive.current && requests.current.get(path) === generation;
      void v4Api.workspaceTree(sessionId, path, threadId).then(
        entries => {
          if (current()) {
            requests.current.delete(path);
            setFolders(prev => ({...prev, [path]: entries}));
          }
        },
        ex => {
          if (current()) {
            requests.current.delete(path);
            setErrors(prev => ({...prev, [path]: String(ex.message || ex)}));
          }
        },
      );
    },
    [sessionId, threadId],
  );
  useEffect(() => load(''), [load]);
  const select = useCallback(
    (tab: Tab, refresh = false) => {
      tab = {...tab, reveal: performance.now()};
      setState(old => {
        const key = tabKey(tab),
          exists = old.tabs.some(item => tabKey(item) === key);
        return {
          ...old,
          selected: key,
          tabs: exists
            ? old.tabs.map(item =>
                tabKey(item) === key ? {...item, ...tab} : item,
              )
            : [...old.tabs, tab],
        };
      });
      if (!tab.attachment) {
        const pieces = tab.path.replaceAll('\\', '/').split('/');
        let parent = '';
        const ancestors: string[] = [];
        if (refresh) load('', true);
        for (const part of pieces.slice(0, -1)) {
          if (!part) continue;
          parent = parent ? parent + '/' + part : part;
          ancestors.push(parent);
          load(parent, refresh);
        }
        setExpanded(old => new Set([...old, ...ancestors]));
      }
    },
    [load, tabKey],
  );
  useEffect(() => {
    if (
      request &&
      request.sessionId === sessionId &&
      request.threadId === threadId &&
      lastFileRequest.get(scope) !== request
    ) {
      lastFileRequest.set(scope, request);
      select(request, true);
      setPicked(new Set());
      setOverlay(false);
    }
  }, [scope, request, sessionId, threadId, select]);
  const selected = state.tabs.find(tab => tabKey(tab) === state.selected);
  const compact = narrow && Boolean(selected);
  const showTree = state.tree && (!compact || overlay);
  const toggleTree = useCallback(() => {
    setPicked(new Set());
    if (compact) {
      setOverlay(!showTree);
      if (!showTree) setState(old => ({...old, tree: true}));
    } else setState(old => ({...old, tree: !old.tree}));
  }, [compact, showTree]);
  const findFile = useCallback(() => {
    setState(old => ({...old, tree: true}));
    if (compact) setOverlay(true);
    requestAnimationFrame(() => {
      search.current?.focus();
      search.current?.select();
    });
  }, [compact]);
  const openPath = (path: string, line?: number, endLine?: number) => {
    select({path, line, endLine});
    anchor.current = path;
    setPicked(new Set());
    setOverlay(false);
    setFilter('');
  };
  const openPicked = () => {
    const files = [...picked];
    if (!files.length) return;
    setState(old => {
      const have = new Set(old.tabs.map(tabKey));
      const added: Tab[] = [];
      for (const path of files) {
        const k = normalizeTabPath(path);
        if (!have.has(k)) {
          have.add(k);
          added.push({path});
        }
      }
      return {
        ...old,
        tabs: [...old.tabs, ...added],
        selected: normalizeTabPath(files[files.length - 1]!),
      };
    });
    openPath(files[files.length - 1]!);
  };
  const pickFile = (
    e: React.MouseEvent<HTMLButtonElement>,
    item: WorkspaceTreeEntry,
  ) => {
    if (!(e.ctrlKey || e.metaKey || e.shiftKey)) {
      openPath(item.path, item.line);
      return;
    }
    const visible = Array.from(
      tree.current?.querySelectorAll<HTMLButtonElement>(
        'button[data-wf-path]',
      ) ?? [],
      row => row.dataset.wfPath!,
    );
    const start = visible.indexOf(anchor.current),
      end = visible.indexOf(item.path);
    if (e.shiftKey && start >= 0 && end >= 0) {
      const range = visible.slice(
        Math.min(start, end),
        Math.max(start, end) + 1,
      );
      setPicked(
        old => new Set([...(e.ctrlKey || e.metaKey ? old : []), ...range]),
      );
    } else {
      setPicked(old => {
        const next = new Set(old);
        if (next.has(item.path)) next.delete(item.path);
        else next.add(item.path);
        return next;
      });
      anchor.current = item.path;
    }
  };
  const getDirectory = useCallback(
    (path: string) =>
      sessionId
        ? v4Api.workspaceTree(sessionId, path, threadId)
        : Promise.resolve([]),
    [sessionId, threadId],
  );
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        !(e.ctrlKey || e.metaKey) ||
        e.altKey ||
        !browserRef.current?.getClientRects().length
      )
        return;
      if (e.key.toLowerCase() === 'p' && !e.shiftKey) {
        e.preventDefault();
        findFile();
      }
      if (e.key.toLowerCase() === 'y' && e.shiftKey) {
        e.preventDefault();
        toggleTree();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [findFile, toggleTree]);
  const close = (key: string) => {
    setState(old => {
      const pos = old.tabs.findIndex(t => tabKey(t) === key),
        tabs = old.tabs.filter(t => tabKey(t) !== key);
      return {
        ...old,
        tabs,
        selected:
          old.selected === key
            ? tabs.length
              ? tabKey(tabs[Math.min(pos, tabs.length - 1)]!)
              : ''
            : old.selected,
      };
    });
    if (!state.tree && state.tabs.length === 1) onClose();
  };
  function nodes(parent: string, depth: number): ReactNode {
    if (errors[parent])
      return (
        <button className="wf-tree-error" onClick={() => load(parent)}>
          {errors[parent]}
        </button>
      );
    return folders[parent]?.map(item => {
      const folder = item.kind === 'directory',
        open = expanded.has(item.path);
      return (
        <div key={item.path}>
          <button
            role="treeitem"
            aria-level={depth + 1}
            aria-expanded={folder ? open : undefined}
            aria-selected={
              picked.size
                ? picked.has(item.path)
                : state.selected === normalizeTabPath(item.path)
            }
            data-wf-path={folder ? undefined : item.path}
            data-status={item.status}
            title={item.path}
            className="wf-tree-row"
            style={{paddingInlineStart: 8 + depth * 12}}
            onClick={e => {
              if (!folder) {
                pickFile(e, item);
                return;
              }
              setExpanded(prev => {
                const next = new Set(prev);
                if (open) next.delete(item.path);
                else next.add(item.path);
                return next;
              });
              if (!open) {
                load(item.path, true);
              }
            }}
          >
            {folder ? (
              <>
                <CdsIcon
                  name={open ? 'CaretDown' : 'CaretRight'}
                  size="micro"
                />
              </>
            ) : (
              <>
                <ClaudeFileIcon path={item.path} size={16} />
              </>
            )}
            <span className="wf-node-name">{item.name}</span>
            {item.status && (
              <span className="wf-node-status" aria-hidden="true">
                {folder ? '•' : item.status}
              </span>
            )}
          </button>
          {folder && open && (
            <div role="group">{nodes(item.path, depth + 1)}</div>
          )}
        </div>
      );
    });
  }
  return (
    <div
      ref={browserRef}
      className="wf-browser"
      data-standalone-fill={localFill}
      data-testid="workspace-file-browser"
    >
      <WorkspaceFileTabs
        tabs={state.tabs.map(tab => ({id: tabKey(tab), path: tab.path}))}
        selected={state.selected}
        language={language}
        expanded={paneExpanded ?? localFill}
        onSelect={key => {
          setState(old => ({...old, selected: key}));
          setOverlay(false);
        }}
        onCloseTab={close}
        onExpand={() =>
          onPaneExpand ? onPaneExpand(!paneExpanded) : setLocalFill(v => !v)
        }
        onClose={onClose}
      />
      <WorkspaceFileToolbar
        language={language}
        path={selected?.path}
        browsePath={!selected?.attachment}
        rootLabel={rootLabel}
        tree={showTree}
        onToggleTree={toggleTree}
        canCollapse={expanded.size > 0}
        onCollapseAll={() => {
          setExpanded(new Set());
          setPicked(new Set());
        }}
        onGoToFile={findFile}
        onOpenFile={path => openPath(path)}
        listDirectory={getDirectory}
        wordWrap={wordWrap}
        onToggleWrap={() => {
          const next = !wordWrap;
          setWordWrap(next);
          try {
            localStorage.setItem(
              'workspace.files.word-wrap',
              next ? 'on' : 'off',
            );
          } catch {
            // Storage may be unavailable in restricted contexts.
          }
        }}
        onCopyPath={
          selected
            ? () => {
                void navigator.clipboard
                  .writeText(selected.path)
                  .catch(() => {});
              }
            : undefined
        }
        onCopyContents={
          commands?.key === state.selected ? commands.onCopyContents : undefined
        }
        onReload={
          commands?.key === state.selected ? commands.onReload : undefined
        }
        onSave={commands?.key === state.selected ? commands.onSave : undefined}
        rendered={
          commands?.key === state.selected ? commands.rendered : undefined
        }
        onToggleRendered={
          commands?.key === state.selected
            ? commands.onToggleRendered
            : undefined
        }
      />
      <div
        ref={contentRef}
        className="wf-content"
        data-preview={!!selected}
        data-overlay={compact && showTree}
      >
        {selected && sessionId ? (
          <Preview
            key={tabKey(selected)}
            tabId={tabKey(selected)}
            tab={selected}
            onCommands={setCommands}
            wordWrap={wordWrap}
            sessionId={sessionId}
            threadId={threadId}
            language={language}
            dark={dark}
            onDraft={updateDraft}
            onCommentReference={onCommentReference}
            onOpenFileLink={rawPath => {
              const target = documentFileTarget(selected.path, rawPath);
              if (!target) {
                return;
              }
              if (target.path.endsWith('/')) {
                findFile();
                setFilter(target.path.replace(/\/+$/, ''));
                return;
              }
              openPath(target.path, target.line, target.endLine);
            }}
          />
        ) : (
          <section className="wf-empty">
            <strong>
              {t(language, '打开的文件会显示在这里', 'Open files appear here')}
            </strong>
            <span>
              {t(
                language,
                '在文件树中选择文件，或点击对话中的文件路径。',
                'Pick a file in the tree, or click a file path in the conversation.',
              )}
            </span>
          </section>
        )}
        {showTree && !compact && (
          <div
            role="separator"
            aria-orientation="vertical"
            tabIndex={0}
            aria-valuenow={treeWidth}
            aria-label={t(language, '调整文件树宽度', 'Resize file tree')}
            className="wf-resize"
            onPointerDown={e => {
              drag.current = {
                x: e.clientX,
                width: tree.current?.clientWidth ?? treeWidth,
              };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={e => {
              if (drag.current)
                setTreeWidth(
                  Math.max(
                    80,
                    Math.min(
                      640,
                      (contentRef.current?.clientWidth ?? 800) - 160,
                      drag.current.width + drag.current.x - e.clientX,
                    ),
                  ),
                );
            }}
            onPointerUp={e => {
              if (!drag.current) return;
              const width = drag.current.width + drag.current.x - e.clientX;
              drag.current = null;
              if (width < 80) setState(old => ({...old, tree: false}));
              const next = Math.max(160, Math.min(640, width));
              setTreeWidth(next);
              try {
                localStorage.setItem(
                  'workspace.files.tree.width',
                  String(next),
                );
              } catch {
                // Storage may be unavailable in restricted contexts.
              }
            }}
            onPointerCancel={() => {
              drag.current = null;
            }}
            onKeyDown={e => {
              if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                e.preventDefault();
                setTreeWidth(w =>
                  Math.max(
                    160,
                    Math.min(640, w + (e.key === 'ArrowRight' ? -16 : 16)),
                  ),
                );
              }
            }}
          />
        )}
        {showTree && (
          <nav
            ref={tree}
            className="wf-tree"
            style={{width: treeWidth}}
            aria-label={t(language, '文件树', 'File tree')}
          >
            <div className="wf-tree-head">
              <label className="wf-filter">
                <CdsIcon name="Search" size="sm" />
                <input
                  ref={search}
                  value={filter}
                  aria-label={t(language, '筛选文件', 'Filter files')}
                  onChange={e => {
                    setFilter(e.target.value);
                    setPicked(new Set());
                  }}
                  onKeyDown={e => {
                    if (e.key === 'Escape') {
                      setFilter('');
                    }
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      tree.current
                        ?.querySelector<HTMLButtonElement>('[role=treeitem]')
                        ?.focus();
                    }
                    if (e.key === 'Enter' && matches.length && filter.trim()) {
                      e.preventDefault();
                      openPath(matches[0]!.path, matches[0]!.line);
                    }
                  }}
                  placeholder={t(
                    language,
                    '筛选文件，或用 ? 搜索内容',
                    'Filter, or ? to search in files…',
                  )}
                />
                {filter && (
                  <button
                    type="button"
                    aria-label={t(language, '清除筛选', 'Clear filter')}
                    onClick={() => {
                      setFilter('');
                      search.current?.focus();
                    }}
                  >
                    <CdsIcon name="X" size="xs" />
                  </button>
                )}
              </label>
            </div>
            {filter.trim() && !matches.length ? (
              <div
                className="wf-message"
                role={result?.error ? 'alert' : 'status'}
              >
                {!result ? (
                  t(language, '正在搜索…', 'Searching…')
                ) : result.error ? (
                  <>
                    {t(language, '搜索失败', 'Search failed')} · {result.error}{' '}
                    <button
                      type="button"
                      onClick={() => retrySearch(value => value + 1)}
                    >
                      {t(language, '重试', 'Retry')}
                    </button>
                  </>
                ) : (
                  t(language, '没有匹配的文件', 'No matching files')
                )}
              </div>
            ) : null}
            <div
              role="tree"
              aria-multiselectable="true"
              onKeyDown={e => {
                if (e.key === 'Escape') {
                  setPicked(new Set());
                  setOverlay(false);
                  return;
                }
                if (e.key === 'Enter' && picked.size) {
                  e.preventDefault();
                  openPicked();
                  return;
                }

                const items = Array.from(
                  e.currentTarget.querySelectorAll<HTMLButtonElement>(
                    '[role=treeitem]',
                  ),
                );
                const i = items.indexOf(
                  document.activeElement as HTMLButtonElement,
                );
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  items[
                    Math.max(
                      0,
                      Math.min(
                        items.length - 1,
                        i + (e.key === 'ArrowDown' ? 1 : -1),
                      ),
                    )
                  ]?.focus();
                }
              }}
            >
              {filter.trim()
                ? matches.map(file => (
                    <button
                      key={file.path}
                      role="treeitem"
                      className="wf-tree-row"
                      title={file.path}
                      data-wf-path={file.path}
                      aria-selected={
                        picked.size
                          ? picked.has(file.path)
                          : state.selected === normalizeTabPath(file.path)
                      }
                      onClick={e => pickFile(e, file)}
                    >
                      <ClaudeFileIcon path={file.path} size={16} />
                      <span className="wf-node-name">
                        {file.path}
                        {file.line ? ':' + file.line : ''}
                      </span>
                    </button>
                  ))
                : nodes('', 0)}
            </div>
            {picked.size > 0 && (
              <div className="wf-multi-open">
                <button type="button" onClick={openPicked}>
                  {t(
                    language,
                    '打开 ' + picked.size + ' 个文件',
                    'Open ' + picked.size + ' files',
                  )}
                </button>
              </div>
            )}
          </nav>
        )}
      </div>
    </div>
  );
}
