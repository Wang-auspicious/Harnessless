import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {ClaudeFileIcon} from './ClaudeFileIcon.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {FilePaneTooltip} from './WorkspaceFileToolbar.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export function WorkspaceFileTabs({
  tabs,
  selected,
  language,
  expanded,
  onSelect,
  onCloseTab,
  onExpand,
  onClose,
}: {
  tabs: readonly {id: string; path: string}[];
  selected: string;
  language: StudioLang;
  expanded: boolean;
  onSelect: (id: string) => void;
  onCloseTab: (id: string) => void;
  onExpand: () => void;
  onClose: () => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({before: false, after: false});
  const sync = useCallback(() => {
    const el = strip.current;
    if (!el) return;
    const before = el.scrollLeft > 1,
      after = el.scrollWidth - el.clientWidth - el.scrollLeft > 1;
    setEdges(prev =>
      prev.before === before && prev.after === after ? prev : {before, after},
    );
  }, []);
  const reveal = useCallback(() => {
    const el = strip.current,
      tab = el
        ?.querySelector<HTMLElement>('[aria-selected=true]')
        ?.closest<HTMLElement>('.wf-tab');
    if (el && tab) {
      const frame = el.getBoundingClientRect(),
        item = tab.getBoundingClientRect();
      if (item.left < frame.left) el.scrollLeft += item.left - frame.left;
      else if (item.right > frame.right)
        el.scrollLeft += item.right - frame.right;
    }
    sync();
  }, [sync]);
  useLayoutEffect(reveal, [selected, tabs.length, reveal]);
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const ro = new ResizeObserver(reveal);
    ro.observe(el);
    const wheel = (e: WheelEvent) => {
      if (
        e.ctrlKey ||
        e.deltaX ||
        !e.deltaY ||
        el.scrollWidth <= el.clientWidth
      )
        return;
      const distance =
        e.deltaY *
        (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientWidth : 1);
      const next = Math.max(
        0,
        Math.min(el.scrollWidth - el.clientWidth, el.scrollLeft + distance),
      );
      if (next === el.scrollLeft) return;
      e.preventDefault();
      el.scrollLeft = next;
    };
    el.addEventListener('wheel', wheel, {passive: false});
    return () => {
      ro.disconnect();
      el.removeEventListener('wheel', wheel);
    };
  }, [reveal]);
  const labelExpand = expanded
    ? t(language, '还原文件面板', 'Restore files pane')
    : t(language, '展开文件面板', 'Expand files pane');
  const labelClose = t(language, '关闭文件面板', 'Close files pane');
  return (
    <header className="wf-tabbar">
      <div
        className="wf-tab-scroll"
        data-before={edges.before}
        data-after={edges.after}
      >
        <div
          ref={strip}
          className="wf-tabs"
          role="tablist"
          aria-label={t(language, '已打开的文件', 'Open files')}
          onScroll={sync}
          onKeyDown={e => {
            const buttons = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]'),
            );
            const at = buttons.indexOf(e.target as HTMLButtonElement);
            if (at < 0 || !tabs.length) return;
            if (e.key === 'Delete') {
              e.preventDefault();
              onCloseTab(tabs[at]!.id);
              requestAnimationFrame(() =>
                strip.current
                  ?.querySelector<HTMLElement>('[aria-selected=true]')
                  ?.focus(),
              );
              return;
            }
            const next =
              e.key === 'Home'
                ? 0
                : e.key === 'End'
                  ? tabs.length - 1
                  : e.key === 'ArrowLeft'
                    ? (at - 1 + tabs.length) % tabs.length
                    : e.key === 'ArrowRight'
                      ? (at + 1) % tabs.length
                      : -1;
            if (next >= 0) {
              e.preventDefault();
              onSelect(tabs[next]!.id);
              buttons[next]?.focus({preventScroll: true});
            }
          }}
        >
          {!tabs.length && <strong>{t(language, '文件', 'Files')}</strong>}
          {tabs.map(({id, path}) => (
            <div
              key={id}
              className="wf-tab"
              data-active={id === selected}
              onMouseDown={e => {
                if (e.button === 1) e.preventDefault();
              }}
              onAuxClick={e => {
                if (e.button === 1) {
                  e.preventDefault();
                  onCloseTab(id);
                }
              }}
            >
              <button
                type="button"
                role="tab"
                className="wf-tab-btn"
                aria-selected={id === selected}
                tabIndex={id === selected ? 0 : -1}
                title={path}
                onClick={() => onSelect(id)}
              >
                <ClaudeFileIcon path={path} size={14} />
                <span>{path.replaceAll('\\', '/').split('/').pop()}</span>
              </button>
              <button
                type="button"
                tabIndex={id === selected ? 0 : -1}
                aria-label={t(language, '关闭 ' + path, 'Close ' + path)}
                onClick={() => onCloseTab(id)}
              >
                <CdsIcon name="X" size="xs" />
              </button>
            </div>
          ))}
        </div>
      </div>
      <FilePaneTooltip label={labelExpand}>
        <button
          type="button"
          className="wf-icon"
          onClick={onExpand}
          aria-label={labelExpand}
          aria-pressed={expanded}
        >
          <CdsIcon name={expanded ? 'Collapse' : 'Expand'} size="sm" />
        </button>
      </FilePaneTooltip>
      <FilePaneTooltip label={labelClose}>
        <button
          type="button"
          className="wf-icon"
          data-testid="pane-view-close"
          aria-label={labelClose}
          onClick={onClose}
        >
          <CdsIcon name="X" size="sm" />
        </button>
      </FilePaneTooltip>
    </header>
  );
}
