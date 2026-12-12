import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from 'react';
import {MessageSquare, Plus, X} from 'lucide-react';
import {v4Api} from '../../api/v4-client.ts';
import {
  WORKSPACE_COMMENT_LIMIT,
  WORKSPACE_QUOTE_LIMIT,
  workspaceLineLocation,
  workspaceLineQuote,
  type WorkspaceComment,
} from '../../../../shared/workspace-comments.ts';
import {t, type StudioLang} from './studioLocale.ts';
import './workspace-line-comments.css';

type Anchor = {
  outdated?: boolean;
  startLine: number;
  endLine: number;
  top: number;
};
type Editor = Anchor & {id: string; body: string};

const lineSelector = '[data-wf-line]';

function lineAt(node: Node | null): HTMLElement | null {
  const element = node instanceof Element ? node : node?.parentElement;
  return element?.closest<HTMLElement>(lineSelector) ?? null;
}

export function WorkspaceLineComments({
  sessionId,
  threadId,
  path,
  content,
  language,
  onReference,
  children,
}: {
  readonly sessionId: string;
  readonly threadId?: string;
  readonly path: string;
  readonly content: string;
  readonly language: StudioLang;
  readonly onReference: (comment: WorkspaceComment) => void;
  readonly children: ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [comments, setComments] = useState<readonly WorkspaceComment[]>([]);
  const [hovered, setHovered] = useState<Anchor>();
  const [open, setOpen] = useState<Anchor>();
  const [editor, setEditor] = useState<Editor>();
  const [busy, setBusy] = useState(false);
  const [moving, setMoving] = useState<WorkspaceComment>();
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const lines = useMemo(() => content.split(/\r\n?|\n/), [content]);
  const {visibleComments, outdated} = useMemo(() => {
    const visibleComments: WorkspaceComment[] = [];
    const outdated: WorkspaceComment[] = [];
    for (const comment of comments) {
      const matched =
        workspaceLineQuote(lines, comment.startLine, comment.endLine) ===
        comment.quote;
      (matched ? visibleComments : outdated).push(comment);
    }
    return {visibleComments, outdated};
  }, [comments, lines]);

  useEffect(() => {
    let current = true;
    setLoading(true);
    setLoadError('');
    void v4Api.listWorkspaceComments(sessionId, path, threadId).then(
      items => {
        if (current) {
          setComments(items);
          setLoading(false);
        }
      },
      failure => {
        if (current) {
          setLoadError(String(failure.message ?? failure));
        }
      },
    );
    return () => {
      current = false;
    };
  }, [sessionId, path, threadId, reload]);

  const findComments = (anchor: Anchor) =>
    visibleComments.filter(
      comment =>
        comment.startLine <= anchor.endLine &&
        comment.endLine >= anchor.startLine,
    );
  const shown = open?.outdated ? outdated : open ? findComments(open) : [];
  const hoverCount = hovered ? findComments(hovered).length : 0;

  const setLine = (event: PointerEvent<HTMLDivElement>) => {
    if (open || !(event.target instanceof Element) || !host.current) {
      return;
    }
    if (event.target.closest('.wf-line-comment-trigger')) {
      return;
    }
    const row = lineAt(event.target);
    if (!row) {
      const pointerTop =
        event.clientY - host.current.getBoundingClientRect().top;
      if (
        !hovered ||
        pointerTop < hovered.top ||
        pointerTop > hovered.top + 20
      ) {
        setHovered(undefined);
      }
      return;
    }
    const rowRect = row.getBoundingClientRect();
    const top = Math.max(
      1,
      rowRect.top +
        Math.min(11, rowRect.height / 2) -
        host.current.getBoundingClientRect().top -
        10,
    );
    const startLine = Number(row.dataset.wfLine);
    const endLine = Number(row.dataset.wfEndLine ?? startLine);
    setHovered(previous =>
      previous?.startLine === startLine && previous.top === top
        ? previous
        : {startLine, endLine, top},
    );
  };

  const openComments = (row: Anchor) => {
    if (loading || busy) {
      return;
    }
    const selection = document.getSelection();
    const first = lineAt(selection?.anchorNode ?? null);
    const last = lineAt(selection?.focusNode ?? null);
    const selectedLines =
      !selection?.isCollapsed &&
      first &&
      last &&
      host.current?.contains(first) &&
      host.current.contains(last)
        ? {
            startLine: Math.min(
              Number(first.dataset.wfLine),
              Number(last.dataset.wfLine),
            ),
            endLine: Math.max(
              Number(first.dataset.wfEndLine ?? first.dataset.wfLine),
              Number(last.dataset.wfEndLine ?? last.dataset.wfLine),
            ),
          }
        : undefined;
    const anchor =
      selectedLines &&
      row.startLine <= selectedLines.endLine &&
      row.endLine >= selectedLines.startLine
        ? {...row, ...selectedLines}
        : row;
    setOpen(anchor);
    setError('');
    if (moving) {
      setEditor({...anchor, id: moving.id, body: moving.body});
      setMoving(undefined);
    } else if (!findComments(anchor).length) {
      setEditor({...anchor, id: crypto.randomUUID(), body: ''});
    }
  };

  const close = () => {
    if (busy) {
      return;
    }
    setOpen(undefined);
    setEditor(undefined);
    setError('');
    requestAnimationFrame(() => trigger.current?.focus({preventScroll: true}));
  };

  const save = async () => {
    if (!editor || !editor.body.trim() || busy || loading) {
      return;
    }
    const {id, startLine, endLine, body} = editor;
    const quote = workspaceLineQuote(lines, startLine, endLine);
    if (
      quote === undefined ||
      quote.length > WORKSPACE_QUOTE_LIMIT ||
      endLine - startLine >= 100
    ) {
      setError(
        t(language, '请选择较短的行范围。', 'Select a shorter line range.'),
      );
      return;
    }
    setBusy(true);
    setError('');
    try {
      const saved = await v4Api.saveWorkspaceComment(
        sessionId,
        path,
        threadId,
        {id, startLine, endLine, body, quote},
      );
      setComments(current => [
        ...current.filter(comment => comment.id !== id),
        saved,
      ]);
      onReference(saved);
      setOpen(undefined);
      setEditor(undefined);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    if (busy) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await v4Api.deleteWorkspaceComment(sessionId, path, threadId, id);
      setComments(current => current.filter(comment => comment.id !== id));
      setEditor(current => (current?.id === id ? undefined : current));
      if (open?.outdated && outdated.length === 1) {
        setOpen(undefined);
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      ref={host}
      className="wf-line-comments"
      onPointerMove={setLine}
      onPointerLeave={() => {
        if (!open && trigger.current !== document.activeElement) {
          setHovered(undefined);
        }
      }}
      onScrollCapture={event => {
        if (
          trigger.current !== document.activeElement &&
          event.target instanceof Element &&
          !event.target.closest('.wf-line-comment-editor')
        ) {
          setHovered(undefined);
        }
      }}
      onKeyDown={event => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation();
          close();
        }
        if (event.altKey && event.key.toLowerCase() === 'c' && !open) {
          const row = lineAt(document.getSelection()?.anchorNode ?? null);
          if (!row || !host.current?.contains(row)) {
            return;
          }
          event.preventDefault();
          const startLine = Number(row.dataset.wfLine);
          openComments({
            startLine,
            endLine: Number(row.dataset.wfEndLine ?? startLine),
            top: 10,
          });
        }
      }}
    >
      {children}
      {loadError ? (
        <p className="wf-line-comment-error" role="status">
          {loadError}{' '}
          <button type="button" onClick={() => setReload(value => value + 1)}>
            {t(language, '重试', 'Retry')}
          </button>
        </p>
      ) : null}
      {!open && outdated.length > 0 ? (
        <button
          type="button"
          className="wf-outdated-comments"
          onClick={() => {
            if (moving) {
              setMoving(undefined);
              return;
            }
            setOpen({outdated: true, top: 4, startLine: 1, endLine: 1});
          }}
        >
          {moving
            ? t(language, '选择新位置 · 取消', 'Select a new line · Cancel')
            : t(language, '原文已变更', 'Outdated comments') +
              ' (' +
              outdated.length +
              ')'}
        </button>
      ) : null}
      {hovered && !open && !loading ? (
        <button
          ref={trigger}
          className="wf-line-comment-trigger"
          type="button"
          data-testid="workspace-line-comment-trigger"
          style={{top: hovered.top}}
          aria-label={t(
            language,
            '添加或查看行评论',
            'Add or view line comment',
          )}
          onPointerDown={event => event.preventDefault()}
          onClick={() => openComments(hovered)}
        >
          {hoverCount ? <MessageSquare size={13} /> : <Plus size={14} />}
        </button>
      ) : null}
      {open ? (
        <section
          className="wf-line-comment-editor"
          style={{'--wf-comment-top': open.top + 25 + 'px'} as CSSProperties}
          aria-label={t(language, '行评论', 'Line comments')}
        >
          <header>
            <span>
              {open.outdated
                ? t(language, '原文已变更', 'Outdated comments')
                : workspaceLineLocation(open.startLine, open.endLine)}
            </span>
            <button
              type="button"
              onClick={close}
              disabled={busy}
              aria-label={t(language, '关闭评论', 'Close comments')}
            >
              <X size={14} />
            </button>
          </header>
          {shown.map(comment => (
            <article key={comment.id}>
              {open.outdated ? (
                <p>
                  {workspaceLineLocation(comment.startLine, comment.endLine)} ·{' '}
                  {comment.quote}
                </p>
              ) : null}
              <p>{comment.body}</p>
              <div className="wf-line-comment-actions">
                {open.outdated ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setMoving(comment);
                      close();
                    }}
                  >
                    {t(language, '重新定位', 'Move to line')}
                  </button>
                ) : (
                  <>
                    {' '}
                    <button
                      type="button"
                      disabled={busy || Boolean(editor)}
                      onClick={() => {
                        onReference(comment);
                        close();
                      }}
                    >
                      {t(language, '引用到主聊天', 'Quote in main chat')}
                    </button>
                    <button
                      type="button"
                      disabled={busy || Boolean(editor)}
                      onClick={() => setEditor({...open, ...comment})}
                    >
                      {t(language, '编辑', 'Edit')}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void remove(comment.id)}
                >
                  {t(language, '删除', 'Delete')}
                </button>
              </div>
            </article>
          ))}
          {editor ? (
            <form
              onSubmit={event => {
                event.preventDefault();
                void save();
              }}
            >
              <textarea
                autoFocus
                data-testid="workspace-line-comment-input"
                aria-label={t(language, '评论', 'Comment')}
                placeholder={t(language, '写评论…', 'Write a comment…')}
                value={editor.body}
                disabled={busy}
                maxLength={WORKSPACE_COMMENT_LIMIT}
                onChange={event =>
                  setEditor({...editor, body: event.target.value})
                }
                onKeyDown={event => {
                  if (
                    event.key === 'Enter' &&
                    !event.nativeEvent.isComposing &&
                    (window.harnessless?.platform === 'darwin'
                      ? event.metaKey
                      : event.ctrlKey)
                  ) {
                    event.preventDefault();
                    void save();
                  }
                }}
              />
              <button
                type="submit"
                data-testid="workspace-line-comment-save"
                disabled={busy || !editor.body.trim()}
              >
                {t(language, '保存并引用', 'Save and quote')}
              </button>
            </form>
          ) : open.outdated ? null : (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                setEditor({...open, id: crypto.randomUUID(), body: ''})
              }
            >
              {t(language, '添加评论', 'Add comment')}
            </button>
          )}
          {error ? <p role="alert">{error}</p> : null}
        </section>
      ) : null}
    </div>
  );
}
