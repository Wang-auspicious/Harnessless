import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react';
import {t, type StudioLang} from './studioLocale.ts';

export const ChapterScope = createContext('');
interface Chapter {
  id: string;
  title: string;
}
const key = 'harnessless.transcript-chapters';
let chapters: Record<string, readonly Chapter[]> = {};
const listeners = new Set<() => void>();
function load() {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (saved && typeof saved === 'object' && !Array.isArray(saved))
      chapters = Object.fromEntries(
        Object.entries(saved).filter(
          ([, list]) =>
            Array.isArray(list) &&
            list.every(
              v => v && typeof v.id === 'string' && typeof v.title === 'string',
            ),
        ),
      );
  } catch {
    /* Retain this window's chapters when storage is unavailable. */
  }
}
if (typeof window !== 'undefined') {
  load();
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) {
      load();
      listeners.forEach(fn => fn());
    }
  });
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
const empty: readonly Chapter[] = [];
function useChapters(scope: string) {
  return useSyncExternalStore(
    subscribe,
    () => chapters[scope] ?? empty,
    () => empty,
  );
}
export function useChapterPin(id: string, content: string) {
  const scope = useContext(ChapterScope),
    saved = useChapters(scope);
  return {
    available: Boolean(scope && content.trim()),
    pinned: saved.some(c => c.id === id),
    toggle: () => {
      load();
      const current = chapters[scope] ?? empty;
      chapters = {
        ...chapters,
        [scope]: current.some(c => c.id === id)
          ? current.filter(c => c.id !== id)
          : [
              ...current,
              {
                id,
                title: content
                  .trim()
                  .split(/\r?\n/, 1)[0]!
                  .replace(/^#+\s*/, '')
                  .slice(0, 160),
              },
            ],
      };
      try {
        localStorage.setItem(key, JSON.stringify(chapters));
      } catch {
        /* Session-only pins still work. */
      }
      listeners.forEach(fn => fn());
    },
  };
}

// Code's session TOC only mounts when there is at least one real chapter.
export function TranscriptChapters({
  viewport,
  scope,
  language,
}: {
  viewport: RefObject<HTMLDivElement | null>;
  scope: string;
  language: StudioLang;
}) {
  const skipOpen = useRef(false);
  const saved = useChapters(scope),
    id = useId(),
    nav = useRef<HTMLElement>(null),
    [open, setOpen] = useState(false);
  const [marks, setMarks] = useState<readonly Chapter[]>(empty),
    [active, setActive] = useState(''),
    [box, setBox] = useState({height: 0, left: 0, top: 0});
  const jump = useCallback(
    (key: string) => {
      const panel = viewport.current;
      if (!panel) return;
      const el = key
        ? panel
            .querySelector<HTMLElement>(
              '[data-chapter-anchor="' + CSS.escape(key) + '"]',
            )
            ?.closest('article')
        : null;
      panel.scrollTo({
        top: el
          ? panel.scrollTop +
            el.getBoundingClientRect().top -
            panel.getBoundingClientRect().top -
            20
          : 0,
        behavior: matchMedia('(prefers-reduced-motion:reduce)').matches
          ? 'instant'
          : 'smooth',
      });
      setOpen(false);
    },
    [viewport],
  );
  useLayoutEffect(() => {
    const panel = viewport.current,
      anchor = nav.current?.parentElement;
    if (!panel || !anchor || !saved.length) {
      setMarks(empty);
      return;
    }
    let frames = 0;
    let entries: {mark: Chapter; el: HTMLElement}[] = [];
    const sync = () => {
      const bounds = panel.getBoundingClientRect(),
        host = anchor.getBoundingClientRect();
      setBox(b =>
        b.top === bounds.top - host.top + 20 &&
        b.left === bounds.left - host.left &&
        b.height === bounds.height - 52
          ? b
          : {
              top: bounds.top - host.top + 20,
              left: bounds.left - host.left,
              height: bounds.height - 52,
            },
      );
      let visible = '';
      if (
        panel.scrollHeight > panel.clientHeight &&
        panel.scrollHeight - panel.clientHeight - panel.scrollTop <= 8
      )
        visible = entries.at(-1)?.mark.id ?? '';
      else
        for (const {mark, el} of entries) {
          if (el.getBoundingClientRect().top > bounds.top + 64) break;
          visible = mark.id;
        }
      setActive(visible);
    };
    const scan = () => {
      const pins = new Map(saved.map(c => [c.id, c]));
      entries = Array.from(
        panel.querySelectorAll<HTMLElement>('[data-chapter-anchor]'),
      ).flatMap(node => {
        const mark = pins.get(node.dataset.chapterAnchor!),
          el = node.closest('article');
        return mark && el ? [{mark, el}] : [];
      });
      setMarks(entries.map(e => e.mark));
      sync();
    };
    const queue = () => {
      if (!frames)
        frames = requestAnimationFrame(() => {
          frames = 0;
          sync();
        });
    };
    scan();
    const observer = new MutationObserver(scan);
    observer.observe(panel, {childList: true, subtree: true});
    const resize = new ResizeObserver(queue);
    resize.observe(panel);
    panel.addEventListener('scroll', queue, {passive: true});
    return () => {
      resize.disconnect();
      observer.disconnect();
      panel.removeEventListener('scroll', queue);
      cancelAnimationFrame(frames);
    };
  }, [saved, viewport, scope]);
  useEffect(() => {
    setOpen(false);
  }, [scope]);
  if (!saved.length) return null;
  const items = [
    {id: '', title: t(language, '会话起点', 'Session start')},
    ...marks,
  ];
  return (
    <nav
      ref={nav}
      className="code-session-chapters"
      style={{
        top: box.top,
        left: box.left,
        height: Math.max(0, box.height),
        visibility: marks.length ? 'visible' : 'hidden',
      }}
      aria-label={t(language, '会话章节', 'Session chapters')}
      onMouseLeave={() => {
        if (!nav.current?.contains(document.activeElement)) setOpen(false);
      }}
      onBlur={e => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          skipOpen.current = true;
          nav.current?.querySelector('button')?.focus();
          setOpen(false);
          skipOpen.current = false;
        }
      }}
    >
      <button
        type="button"
        className="code-chapter-dashes"
        aria-controls={id}
        aria-expanded={open}
        aria-label={t(language, '显示会话章节', 'Show session chapters')}
        onMouseEnter={() => setOpen(true)}
        onFocus={() => {
          if (!skipOpen.current) setOpen(true);
        }}
        onClick={() => setOpen(true)}
      >
        {items.map(c => (
          <span key={c.id} data-active={active === c.id || undefined} />
        ))}
      </button>
      <ol id={id} hidden={!open} className="code-chapter-menu">
        {items.map(c => (
          <li key={c.id}>
            <button
              type="button"
              aria-current={active === c.id ? 'location' : undefined}
              onClick={() => jump(c.id)}
            >
              {c.title}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}
