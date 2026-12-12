import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {highlightWorkspaceSource} from './ClaudeShell.tsx';
import {
  leadingColumns,
  scrollScale,
  sourceLines,
  SourceRowHeights,
} from './workspace-wrapped-lines.ts';

type Anchor = {line: number; fraction: number; left: number; reveal?: number};
const positions = new Map<string, Anchor>();
function remember(key: string, anchor: Anchor) {
  positions.delete(key);
  positions.set(key, anchor);
  if (positions.size > 150) positions.delete(positions.keys().next().value!);
}

export function WorkspaceSource({
  content,
  path,
  line,
  endLine,
  reveal,
  dark,
  wordWrap,
  scrollKey,
}: {
  content: string;
  path: string;
  line?: number;
  endLine?: number;
  reveal?: number;
  dark: boolean;
  wordWrap: boolean;
  scrollKey: string;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [activeLine, setActiveLine] = useState<number>();
  const [textSelected, setTextSelected] = useState(false);
  useEffect(() => {
    const selectionChanged = () => {
      const selection = document.getSelection();
      setTextSelected(
        Boolean(
          selection &&
          !selection.isCollapsed &&
          viewport.current?.contains(selection.anchorNode),
        ),
      );
    };
    document.addEventListener('selectionchange', selectionChanged);
    return () =>
      document.removeEventListener('selectionchange', selectionChanged);
  }, []);
  const lines = useMemo(() => sourceLines(content), [content]);
  const [view, setView] = useState({
    top: 0,
    height: 700,
    width: 0,
    character: 7.8,
  });
  const gutter = Math.max(3, String(lines.count).length) + 2;
  const columns = wordWrap
    ? Math.max(1, Math.floor((view.width - 18) / view.character) - gutter)
    : Infinity;
  const rows = useMemo(
    () => new SourceRowHeights(lines, columns),
    [lines, columns],
  );
  const total = rows.offset(lines.count);
  const {physical, scale} = scrollScale(total, view.height);
  const logicalTop = view.top * scale;
  const from = Math.max(0, rows.at(logicalTop) - 8);
  const to = Math.min(lines.count, rows.at(logicalTop + view.height) + 9);
  const before = Math.max(0, view.top + rows.offset(from) - logicalTop);
  const after = Math.max(
    0,
    physical - before - (rows.offset(to) - rows.offset(from)),
  );
  const visible = useMemo(() => lines.range(from, to), [lines, from, to]);
  const small = content.length <= 128 * 1024 && lines.count <= 2048;
  const tokenStart = small
    ? 0
    : Math.max(0, Math.floor(from / 128) * 128 - 128);
  const tokenEnd = small
    ? lines.count
    : Math.min(lines.count, (Math.ceil(to / 128) + 1) * 128);
  const [paint, setPaint] = useState<{
    from: number;
    content: string;
    tokens: Awaited<ReturnType<typeof highlightWorkspaceSource>>;
  }>();
  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(
      () => {
        const snippet = lines
          .range(tokenStart, tokenEnd)
          .map(text => (text.length > 1000 ? '' : text))
          .join('\n');
        void highlightWorkspaceSource(snippet, path, dark)
          .then(tokens => {
            if (alive) setPaint({from: tokenStart, content, tokens});
          })
          .catch(() => {});
      },
      small ? 0 : 50,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [lines, tokenStart, tokenEnd, small, content, path, dark]);

  const pending = useRef<{top: number; left?: number} | undefined>(undefined);
  const scrollTo = useCallback((top: number, left?: number) => {
    const next = Math.max(0, top);
    pending.current = {top: next, left};
    setView(current => ({
      ...current,
      top: next,
    }));
  }, []);
  const aligning = useRef<{line: number; fraction: number} | undefined>(
    undefined,
  );
  // Restore a logical line rather than a pixel offset when width, wrapping, or the tab changes.
  useLayoutEffect(() => {
    const previous = positions.get(scrollKey);
    const explicit = line && (!previous || previous.reveal !== reveal);
    const index = explicit
      ? Math.min(lines.count - 1, Math.max(0, line - 1))
      : Math.min(lines.count - 1, previous?.line ?? 0);
    const fraction = explicit ? 0 : (previous?.fraction ?? 0);
    aligning.current = {line: index, fraction};
    const inset = fraction * (rows.offset(index + 1) - rows.offset(index));
    const available = viewport.current?.clientHeight || 700;
    const extent = rows.offset(lines.count),
      {scale} = scrollScale(extent, available - 12);
    scrollTo(
      (rows.offset(index) + inset) / scale,
      wordWrap ? 0 : (previous?.left ?? 0),
    );
  }, [rows, scrollKey, line, reveal, wordWrap, scrollTo, lines.count]);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el || !pending.current) return;
    const {top, left} = pending.current;
    pending.current = undefined;
    el.scrollTop = top;
    if (left !== undefined) el.scrollLeft = left;
    if (Math.abs(el.scrollTop - top) > 1)
      setView(current => ({...current, top: el.scrollTop}));
  }, [view]);

  const save = useCallback(
    (el: HTMLDivElement) => {
      const metrics = scrollScale(
        rows.offset(lines.count),
        Math.max(1, el.clientHeight - 12),
      );
      const top = el.scrollTop * metrics.scale,
        index = rows.at(top);
      remember(scrollKey, {
        line: index,
        fraction: Math.min(
          0.999999,
          Math.max(
            0,
            (top - rows.offset(index)) /
              (rows.offset(index + 1) - rows.offset(index)),
          ),
        ),
        left: el.scrollLeft,
        reveal,
      });
    },
    [scrollKey, rows, lines.count, reveal],
  );

  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const measure = () => {
      const width = el.clientWidth,
        height = Math.max(1, el.clientHeight - 12);
      const em =
        el
          .querySelector<HTMLElement>('.wf-character-measure')
          ?.getBoundingClientRect().width || 7.8;
      setView(v =>
        v.width === width && v.height === height && v.character === em
          ? v
          : {...v, width, height, character: em},
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    const ruler = el.querySelector('.wf-character-measure');
    if (ruler) observer.observe(ruler);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const children = [...el.querySelectorAll<HTMLElement>('.wf-source-line')];
    const measure = () => {
      const height = Math.max(1, el.clientHeight - 12);
      const oldScale = scrollScale(rows.offset(lines.count), height).scale;
      const position = el.scrollTop * oldScale,
        anchor = rows.at(position),
        inset = position - rows.offset(anchor);
      let changed = false;
      for (const child of children) {
        if (
          rows.measure(
            Number(child.dataset.line) - 1,
            child.getBoundingClientRect().height,
          )
        )
          changed = true;
      }
      const target = aligning.current;
      if (
        target &&
        children.some(child => Number(child.dataset.line) === target.line + 1)
      ) {
        const extent = rows.offset(lines.count);
        const {scale: nextScale, physical} = scrollScale(extent, height);
        const start = rows.offset(target.line);
        const dest = Math.min(
          Math.max(0, physical - height),
          (start + target.fraction * (rows.offset(target.line + 1) - start)) /
            nextScale,
        );
        if (changed || Math.abs(el.scrollTop - dest) > 1) {
          scrollTo(dest);
        } else if (!pending.current) {
          aligning.current = undefined;
          save(el);
        }
        return;
      }
      if (changed) {
        const nextScale = scrollScale(rows.offset(lines.count), height).scale;
        scrollTo(
          (rows.offset(anchor) +
            Math.min(
              inset,
              rows.offset(anchor + 1) - rows.offset(anchor) - 1,
            )) /
            nextScale,
        );
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const child of children) observer.observe(child);
    return () => observer.disconnect();
  }, [rows, lines.count, from, to, scrollTo, save]);

  return (
    <div
      className="wf-source"
      tabIndex={0}
      data-text-selection={textSelected || undefined}
      data-mode={dark ? 'dark' : 'light'}
      onWheel={() => {
        aligning.current = undefined;
      }}
      onKeyDown={() => {
        aligning.current = undefined;
      }}
      onTouchStart={() => {
        aligning.current = undefined;
      }}
      onPointerDown={event => {
        aligning.current = undefined;
        const row =
          event.target instanceof Element
            ? event.target.closest<HTMLElement>('[data-line]')
            : null;
        if (row) setActiveLine(Number(row.dataset.line));
      }}
      onBlur={() => setActiveLine(undefined)}
      ref={viewport}
      data-word-wrap={wordWrap}
      data-testid="workspace-source"
      style={{'--wf-gutter': gutter + 'ch'} as CSSProperties}
      onScroll={e => {
        const el = e.currentTarget;
        if (!pending.current && !aligning.current) save(el);
        const top = el.scrollTop;
        setView(v => (v.top === top ? v : {...v, top}));
      }}
    >
      <span className="wf-character-measure" aria-hidden="true" />
      <div style={{height: before}} />
      {visible.map((value, i) => {
        const index = from + i,
          n = index + 1;
        const tokens =
          paint?.content === content && value.length <= 1000
            ? paint.tokens[index - paint.from]
            : undefined;
        const indent = wordWrap ? leadingColumns(value, 2) : 0;
        return (
          <div
            key={index}
            className="wf-source-line"
            data-line={n}
            data-wf-line={n}
            data-active-line={activeLine === n || undefined}
            data-selected={!!line && n >= line && n <= (endLine ?? line)}
          >
            <span className="wf-line-number" aria-hidden="true">
              {n}
            </span>
            <code
              style={
                indent ? ({'--wf-indent': indent} as CSSProperties) : undefined
              }
            >
              {tokens?.length
                ? tokens.map((token, j) => (
                    <span
                      key={j}
                      style={{
                        color: token.color,
                        fontStyle:
                          (token.fontStyle ?? 0) & 1 ? 'italic' : undefined,
                        fontWeight:
                          (token.fontStyle ?? 0) & 2 ? 600 : undefined,
                      }}
                    >
                      {token.content}
                    </span>
                  ))
                : value.length > 65536
                  ? value.slice(0, 65536) + '…'
                  : value || '\u00a0'}
            </code>
          </div>
        );
      })}
      <div style={{height: after}} />
    </div>
  );
}
