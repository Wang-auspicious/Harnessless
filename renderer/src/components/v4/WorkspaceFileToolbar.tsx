import {
  breadcrumbButtonClass,
  breadcrumbKeyDown,
  breadcrumbPopupClass,
} from './assets/claude-file-toolbar.js';
import {
  cloneElement,
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import {createPortal} from 'react-dom';
import type {WorkspaceTreeEntry} from '../../../../src/shared/workspace-browser.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {ClaudeFileIcon} from './ClaudeFileIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import './workspace-file-toolbar.css';

export function FilePaneTooltip({
  label,
  shortcut,
  children,
  side = 'top',
}: {
  label: string;
  shortcut?: string;
  children: ReactElement;
  side?: 'top' | 'bottom';
}) {
  const id = useId(),
    ref = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [visible, setVisible] = useState(false);
  const popup = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({left: 0, top: 0});
  const close = useCallback(() => {
    clearTimeout(timer.current);
    setVisible(false);
  }, []);
  function open() {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setVisible(true), 300);
  }
  useEffect(() => () => clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    if (!visible || !ref.current || !popup.current) return;
    const r = ref.current.getBoundingClientRect(),
      p = popup.current.getBoundingClientRect();
    const above = r.top - p.height - 4;
    setPosition({
      left: Math.max(
        6,
        Math.min(innerWidth - p.width - 6, r.left + (r.width - p.width) / 2),
      ),
      top:
        (side === 'top' && above >= 4) || r.bottom + 4 + p.height > innerHeight
          ? above
          : r.bottom + 4,
    });
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', key);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [visible, side, close]);
  return (
    <span
      ref={ref}
      className="wft-tooltip-host"
      onPointerEnter={e => {
        if (e.pointerType !== 'touch') open();
      }}
      onPointerLeave={() => {
        clearTimeout(timer.current);
        if (visible) timer.current = setTimeout(close, 200);
      }}
      onFocusCapture={e => {
        if (e.target.matches(':focus-visible')) open();
      }}
      onBlurCapture={close}
      onPointerDownCapture={close}
    >
      {cloneElement(children as ReactElement<{'aria-describedby'?: string}>, {
        'aria-describedby': visible ? id : undefined,
      })}
      {visible &&
        createPortal(
          <div
            ref={popup}
            className="wft-tooltip"
            id={id}
            role="tooltip"
            style={position}
          >
            {label}
            {shortcut && <kbd>{shortcut}</kbd>}
          </div>,
          document.body,
        )}
    </span>
  );
}

export interface WorkspaceFileToolbarProps {
  language: StudioLang;
  path?: string;
  rootLabel?: string;
  browsePath?: boolean;
  tree: boolean;
  canCollapse: boolean;
  onToggleTree: () => void;
  onCollapseAll: () => void;
  listDirectory: (path: string) => Promise<readonly WorkspaceTreeEntry[]>;
  onOpenFile: (path: string, options?: {keep: boolean}) => void;
  onGoToFile?: () => void;
  onFind?: () => void;
  wordWrap?: boolean;
  onToggleWrap?: () => void;
  rendered?: boolean;
  onToggleRendered?: () => void;
  onSave?: () => void;
  onCopyPath?: () => void;
  onCopyContents?: () => void;
  onReload?: () => void;
}
type Crumb = {label: string; dir: string; current: string; path: string};
type Menu = (
  | {kind: 'folder'; dir: string; current: string; label: string}
  | {kind: 'more' | 'parents'}
) & {anchor: HTMLElement};
type Folder = {items: readonly WorkspaceTreeEntry[]} | {error: true};
const leaf = (path: string) => path.split('/').at(-1) ?? '';

export function WorkspaceFileToolbar(props: WorkspaceFileToolbarProps) {
  const {language, rootLabel, path = '', browsePath = true} = props;
  const label = (zh: string, en: string) => t(language, zh, en);
  const id = useId();
  const trail = useRef<HTMLDivElement>(null),
    measures = useRef<HTMLDivElement>(null),
    panel = useRef<HTMLDivElement>(null);
  const [first, setFirst] = useState(0);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [position, setPosition] = useState({left: 0, top: 0, maxHeight: 384});
  const [expanded, setExpanded] = useState(new Set<string>());
  const [folders, setFolders] = useState<Record<string, Folder>>({});
  const inFlight = useRef(new Map<string, Promise<void>>());
  const [ready, setReady] = useState(true);
  const pendingFocus = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const crumbs = useMemo<Crumb[]>(() => {
    const parts = path.replaceAll('\\', '/').split('/').filter(Boolean);
    return parts.map((part, i) => {
      const target = parts.slice(0, i + 1).join('/');
      return {
        label: part,
        path: target,
        dir: i === parts.length - 1 ? parts.slice(0, i).join('/') : target,
        current: parts.slice(0, Math.min(i + 2, parts.length)).join('/'),
      };
    });
  }, [path]);
  useLayoutEffect(() => {
    const host = trail.current,
      row = measures.current;
    if (!host || !row) return;
    const fit = () => {
      const widths = Array.from(
        row.children,
        element => element.getBoundingClientRect().width,
      );
      let w = widths.reduce((sum, width) => sum + width, 0),
        start = 0;
      if (w > host.clientWidth) {
        w += 24;
        while (start < widths.length - 1 && w > host.clientWidth) {
          w -= widths[start++]!;
        }
      }
      setFirst(start);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(host);
    observer.observe(row);
    return () => observer.disconnect();
  }, [crumbs]);
  const close = useCallback(
    (restore = false) => {
      if (restore) menu?.anchor.focus({preventScroll: true});
      setMenu(null);
      pendingFocus.current = false;
    },
    [menu],
  );
  useEffect(() => {
    setMenu(null);
    pendingFocus.current = false;
  }, [path]);
  const load = (dir: string, force = false) => {
    const existing = inFlight.current.get(dir);
    if (existing) return existing;
    if (!force && folders[dir] && 'items' in folders[dir]!)
      return Promise.resolve();
    const promise = props
      .listDirectory(dir)
      .then(
        items => {
          if (alive.current) setFolders(prev => ({...prev, [dir]: {items}}));
        },
        () => {
          if (alive.current)
            setFolders(prev => ({...prev, [dir]: {error: true}}));
        },
      )
      .finally(() => {
        inFlight.current.delete(dir);
      });
    inFlight.current.set(dir, promise);
    return promise;
  };
  const activate = (next: Menu) => {
    if (
      menu?.anchor === next.anchor &&
      next.kind === menu.kind &&
      (next.kind !== 'folder' ||
        (menu.kind === 'folder' && menu.dir === next.dir))
    ) {
      close(true);
      return;
    }
    pendingFocus.current = true;
    setExpanded(new Set());
    setReady(next.kind !== 'folder' || Boolean(folders[next.dir]));
    setMenu(next);
    if (next.kind === 'folder') void load(next.dir, true);
  };
  useEffect(() => {
    if (!menu || menu.kind !== 'folder' || ready) return;
    if (folders[menu.dir]) {
      setReady(true);
      return;
    }
    const timer = setTimeout(() => setReady(true), 150);
    return () => clearTimeout(timer);
  }, [menu, folders, ready]);
  useLayoutEffect(() => {
    if (!menu || !panel.current || !ready) return;
    const place = () => {
      const r = menu.anchor.getBoundingClientRect(),
        p = panel.current!.getBoundingClientRect();
      const below = innerHeight - r.bottom - 8,
        above = r.top - 8;
      const upwards = below < Math.min(p.height, 200) && above > below;
      const maxHeight = Math.min(384, Math.max(32, upwards ? above : below));
      setPosition({
        left: Math.max(
          6,
          Math.min(
            innerWidth - p.width - 6,
            menu.kind === 'more' ? r.right - p.width : r.left,
          ),
        ),
        top: upwards ? r.top - Math.min(maxHeight, p.height) - 4 : r.bottom + 4,
        maxHeight,
      });
    };
    place();
    window.addEventListener('resize', place);
    const scroll = (e: Event) => {
      if (!panel.current?.contains(e.target as Node)) place();
    };
    window.addEventListener('scroll', scroll, true);
    const obs = new ResizeObserver(place);
    obs.observe(panel.current);
    return () => {
      obs.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', scroll, true);
    };
  }, [menu, ready]);
  useEffect(() => {
    if (!menu) return;
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!panel.current?.contains(target) && !menu.anchor.contains(target))
        close();
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close(true);
      }
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', key, true);
    };
  }, [menu, close]);
  useLayoutEffect(() => {
    if (!ready || !menu || !pendingFocus.current) return;
    const element =
      panel.current?.querySelector<HTMLElement>('[data-current=true]') ??
      panel.current?.querySelector<HTMLElement>('button:not(:disabled)');
    if (element) {
      pendingFocus.current = false;
      element.focus({preventScroll: true});
      element.scrollIntoView({block: 'nearest'});
    } else panel.current?.focus({preventScroll: true});
  }, [menu, ready, folders]);
  function keyMenu(e: KeyboardEvent<HTMLDivElement>) {
    const items = [
      ...e.currentTarget.querySelectorAll<HTMLButtonElement>(
        'button:not(:disabled)',
      ),
    ];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Tab') {
      close(true);
      return;
    }
    const next =
      e.key === 'ArrowDown'
        ? (i + 1) % items.length
        : e.key === 'ArrowUp'
          ? (i + items.length - 1) % items.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : -1;
    if (next >= 0) {
      e.preventDefault();
      items[next]?.focus();
    }
    if (
      e.key === 'ArrowRight' &&
      items[i]?.getAttribute('aria-expanded') === 'false'
    ) {
      e.preventDefault();
      items[i]?.click();
    }
    if (
      e.key === 'ArrowLeft' &&
      items[i]?.getAttribute('aria-expanded') === 'true'
    ) {
      e.preventDefault();
      items[i]?.click();
    }
  }
  const openCrumb = (crumb: Crumb, anchor: HTMLElement) =>
    activate({
      kind: 'folder',
      dir: crumb.dir,
      current: crumb.current,
      label: leaf(crumb.dir) || rootLabel || label('工作区', 'Workspace'),
      anchor,
    });
  const crumbKey = (event: KeyboardEvent<HTMLButtonElement>) =>
    breadcrumbKeyDown(event, () => event.currentTarget.click());
  function entries(dir: string, current: string, depth = 0): ReactElement {
    const folder = folders[dir];
    if (!folder)
      return (
        <p className="wft-note">
          {label('正在列出文件…', 'Listing this folder…')}
        </p>
      );
    if ('error' in folder)
      return (
        <button
          type="button"
          role="menuitem"
          className="wft-item"
          onClick={() => void load(dir, true)}
        >
          {label('无法列出此目录，重试', 'Couldn’t list this folder. Retry')}
        </button>
      );
    if (!folder.items.length)
      return <p className="wft-note">{label('空文件夹', 'Empty folder')}</p>;
    return (
      <>
        {folder.items.slice(0, 200).map(item => {
          const directory = item.kind === 'directory',
            isOpen = expanded.has(item.path);
          return (
            <Fragment key={item.path}>
              <button
                type="button"
                role="menuitem"
                className="wft-item wft-entry"
                data-current={item.path === current}
                aria-expanded={directory ? isOpen : undefined}
                style={{paddingInlineStart: 6 + depth * 14}}
                title={item.path}
                onClick={e => {
                  if (!directory) {
                    close();
                    props.onOpenFile(item.path, {keep: e.detail === 0});
                    return;
                  }
                  setExpanded(old => {
                    const next = new Set(old);
                    if (isOpen) next.delete(item.path);
                    else next.add(item.path);
                    return next;
                  });
                  if (!isOpen) void load(item.path);
                }}
              >
                {directory ? (
                  <>
                    <CdsIcon
                      name={isOpen ? 'CaretDown' : 'CaretRight'}
                      size="micro"
                    />
                    <CdsIcon
                      name={isOpen ? 'FolderOpen' : 'Folder'}
                      size="xs"
                    />
                  </>
                ) : (
                  <>
                    <i />
                    <ClaudeFileIcon path={item.path} size={16} />
                  </>
                )}
                <span>{item.name}</span>
              </button>
              {directory && isOpen && entries(item.path, current, depth + 1)}
            </Fragment>
          );
        })}
      </>
    );
  }
  const command = (
    text: string,
    run: (() => void) | undefined,
    checked?: boolean,
    keep = false,
    disabled = false,
  ) =>
    run && (
      <button
        type="button"
        className="wft-item wft-command"
        role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
        aria-checked={checked}
        disabled={disabled}
        onClick={() => {
          if (!keep) close(true);
          run();
        }}
      >
        <span>{text}</span>
        {checked && <CdsIcon name="Check" size="xs" />}
      </button>
    );
  const moreName = label('更多选项', 'More options'),
    treeName = props.tree
      ? label('隐藏文件树', 'Hide file tree')
      : label('显示文件树', 'Show file tree'),
    collapseName = label('收起所有文件夹', 'Collapse all folders');
  return (
    <div className="wft-bar" data-testid="workspace-file-toolbar">
      <div
        className="wft-path"
        ref={trail}
        aria-label={label('文件路径', 'File path')}
        data-file-breadcrumb
      >
        <div ref={measures} className="wft-measure" aria-hidden="true">
          {crumbs.map((crumb, i) => (
            <span key={crumb.path}>
              <span className="wft-label">{crumb.label}</span>
              {i < crumbs.length - 1 && <span className="wft-slash">/</span>}
            </span>
          ))}
        </div>
        {first > 0 && (
          <>
            <button
              type="button"
              className={'wft-crumb ' + breadcrumbButtonClass}
              data-breadcrumb-segment
              aria-label={label('上级目录', 'Parent directories')}
              aria-expanded={menu?.kind === 'parents'}
              onKeyDown={crumbKey}
              onClick={e =>
                activate({kind: 'parents', anchor: e.currentTarget})
              }
            >
              …
            </button>
            <span className="wft-slash">/</span>
          </>
        )}
        {crumbs.slice(first).map((crumb, i) => (
          <Fragment key={crumb.path}>
            {i > 0 && (
              <span aria-hidden="true" className="wft-slash">
                /
              </span>
            )}
            {browsePath ? (
              <FilePaneTooltip label={crumb.path}>
                <button
                  type="button"
                  className={'wft-crumb ' + breadcrumbButtonClass}
                  data-breadcrumb-segment
                  data-leaf={crumb === crumbs.at(-1)}
                  aria-haspopup="menu"
                  aria-controls={
                    menu?.kind === 'folder' && menu.dir === crumb.dir
                      ? id
                      : undefined
                  }
                  aria-expanded={
                    menu?.kind === 'folder' &&
                    menu.dir === crumb.dir &&
                    menu.anchor.dataset.path === crumb.path
                  }
                  data-path={crumb.path}
                  onPointerEnter={() => void load(crumb.dir)}
                  onFocus={() => void load(crumb.dir)}
                  onKeyDown={crumbKey}
                  onClick={e => openCrumb(crumb, e.currentTarget)}
                >
                  {crumb.label}
                </button>
              </FilePaneTooltip>
            ) : (
              <span className="wft-label">{crumb.label}</span>
            )}
          </Fragment>
        ))}
      </div>
      <div className="wft-buttons">
        <FilePaneTooltip
          label={
            !props.tree
              ? label(
                  '先显示文件树，才能收起文件夹。',
                  'Show the file tree to collapse its folders.',
                )
              : !props.canCollapse
                ? label(
                    '没有展开的文件夹。',
                    'There are no open folders to collapse.',
                  )
                : collapseName
          }
        >
          <button
            type="button"
            disabled={!props.canCollapse || !props.tree}
            aria-label={collapseName}
            onClick={props.onCollapseAll}
          >
            <CdsIcon name="Compact" size="sm" />
          </button>
        </FilePaneTooltip>
        <FilePaneTooltip label={treeName}>
          <button
            type="button"
            aria-label={treeName}
            aria-pressed={props.tree}
            onClick={props.onToggleTree}
          >
            <CdsIcon name="ListBullet" size="sm" />
          </button>
        </FilePaneTooltip>
        <FilePaneTooltip label={moreName}>
          <button
            type="button"
            aria-label={moreName}
            aria-haspopup="menu"
            aria-expanded={menu?.kind === 'more'}
            onClick={e => activate({kind: 'more', anchor: e.currentTarget})}
          >
            <CdsIcon name="DotsHorizontal" size="sm" />
          </button>
        </FilePaneTooltip>
      </div>
      {menu &&
        ready &&
        createPortal(
          <div
            id={id}
            ref={panel}
            className={
              'wft-popover ' +
              (menu.kind === 'more'
                ? 'wft-options'
                : 'wft-list ' + breadcrumbPopupClass)
            }
            role="menu"
            tabIndex={-1}
            aria-label={
              menu.kind === 'folder'
                ? label('目录文件', 'Files in') + ' ' + menu.label
                : menu.kind === 'parents'
                  ? label('上级目录', 'Parent directories')
                  : moreName
            }
            style={position}
            onKeyDown={keyMenu}
          >
            {menu.kind === 'folder' ? (
              entries(menu.dir, menu.current)
            ) : menu.kind === 'parents' ? (
              crumbs.slice(0, first).map(crumb => (
                <button
                  role="menuitem"
                  className="wft-item"
                  key={crumb.path}
                  onClick={() => openCrumb(crumb, menu.anchor)}
                >
                  <CdsIcon name="Folder" size="xs" />
                  {crumb.label}
                </button>
              ))
            ) : (
              <>
                {command(
                  label('转到文件或搜索', 'Go to file or search'),
                  props.onGoToFile,
                )}
                {command(label('在文件中查找', 'Find in file'), props.onFind)}
                {command(
                  label('显示文件树', 'Show file tree'),
                  props.onToggleTree,
                  props.tree,
                  true,
                )}
                {command(
                  collapseName,
                  props.onCollapseAll,
                  undefined,
                  false,
                  !props.canCollapse || !props.tree,
                )}
                {command(
                  label('自动换行', 'Word wrap'),
                  props.onToggleWrap,
                  props.wordWrap ?? false,
                  true,
                )}
                {command(
                  props.rendered
                    ? label('查看源码', 'View source')
                    : label('预览', 'Preview'),
                  props.onToggleRendered,
                )}
                {command(label('保存', 'Save'), props.onSave)}
                {command(label('复制路径', 'Copy path'), props.onCopyPath)}
                {command(
                  label('复制文件内容', 'Copy file contents'),
                  props.onCopyContents,
                )}
                {command(label('重新加载文件', 'Reload file'), props.onReload)}
              </>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
