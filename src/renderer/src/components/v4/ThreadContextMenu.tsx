import {useEffect, useRef, useState, type ReactElement} from 'react';
import type {UnifiedThreadProjection} from '../../../../shared/v4-types.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export type ThreadMenuAction =
  | {readonly type: 'open_pr'}
  | {readonly type: 'open_split'}
  | {readonly type: 'open_new_window'}
  | {
      readonly type: 'open_external';
      readonly target: 'cursor' | 'vscode' | 'explorer';
    }
  | {readonly type: 'toggle_pin'}
  | {readonly type: 'toggle_unread'}
  | {readonly type: 'toggle_completed'}
  | {readonly type: 'rename'}
  | {readonly type: 'fork'}
  | {readonly type: 'move_section'; readonly section: string}
  | {readonly type: 'nest_under'; readonly parentThreadId: string | null}
  | {readonly type: 'toggle_keep_awake'}
  | {readonly type: 'archive'}
  | {readonly type: 'delete'};

export interface ThreadContextMenuProps {
  readonly thread: UnifiedThreadProjection;
  readonly anchorRect: {
    readonly top: number;
    readonly left: number;
    readonly right: number;
    readonly bottom: number;
  };
  readonly siblingThreads?: readonly UnifiedThreadProjection[];
  readonly language: StudioLang;
  readonly onAction: (action: ThreadMenuAction) => void;
  readonly onClose: () => void;
}

export function ThreadContextMenu({
  thread,
  anchorRect,
  siblingThreads = [],
  language,
  onAction,
  onClose,
}: ThreadContextMenuProps): ReactElement {
  const [submenu, setSubmenu] = useState<'open_in' | 'section' | 'nest' | null>(
    null,
  );
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  const maxTop = Math.max(12, window.innerHeight - 495);
  const top = Math.min(anchorRect.bottom + 4, maxTop);
  const left = Math.min(anchorRect.left, Math.max(12, window.innerWidth - 260));
  const openRight = left + 235 + 190 < window.innerWidth;

  const fire = (action: ThreadMenuAction) => {
    onAction(action);
    onClose();
  };

  const nestCandidates = siblingThreads
    .filter(item => item.threadId !== thread.threadId && !item.archived)
    .slice(0, 6);

  return (
    <div
      ref={menuRef}
      className="cds-thread-ctx-menu"
      data-testid="thread-context-menu"
      role="menu"
      style={{top, left}}
      onClick={e => e.stopPropagation()}
    >
      {thread.pullRequest ? (
        <button
          type="button"
          className="cds-ctx-item"
          role="menuitem"
          onClick={() => fire({type: 'open_pr'})}
        >
          <span>{t(language, 'Open PR', 'Open PR')}</span>
          <kbd className="cds-ctx-kbd">G</kbd>
        </button>
      ) : null}

      <div
        className={`cds-ctx-subwrap${submenu === 'open_in' ? ' is-open' : ''}`}
        onMouseEnter={() => setSubmenu('open_in')}
      >
        <button
          type="button"
          className="cds-ctx-item"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={submenu === 'open_in'}
          data-testid="ctx-open-in-trigger"
          onClick={() =>
            setSubmenu(prev => (prev === 'open_in' ? null : 'open_in'))
          }
        >
          <span>{t(language, 'Open in', 'Open in')}</span>
          <CdsIcon name="CaretRight" size="xs" />
        </button>
        {submenu === 'open_in' ? (
          <div
            className={`cds-ctx-submenu${openRight ? ' is-right' : ' is-left'}`}
            role="menu"
            data-testid="ctx-open-in-submenu"
          >
            <button
              type="button"
              className="cds-ctx-item"
              role="menuitem"
              data-testid="ctx-open-split-view"
              onClick={() => fire({type: 'open_split'})}
            >
              <span>{t(language, 'Split view', 'Split view')}</span>
              <kbd className="cds-ctx-kbd">1</kbd>
            </button>
            <button
              type="button"
              className="cds-ctx-item"
              role="menuitem"
              onClick={() => fire({type: 'open_new_window'})}
            >
              <span>{t(language, 'New window', 'New window')}</span>
              <kbd className="cds-ctx-kbd">2</kbd>
            </button>
            <div className="cds-ctx-sep" />
            <button
              type="button"
              className="cds-ctx-item"
              role="menuitem"
              onClick={() => fire({type: 'open_external', target: 'cursor'})}
            >
              <span>Cursor</span>
              <kbd className="cds-ctx-kbd">3</kbd>
            </button>
            <button
              type="button"
              className="cds-ctx-item"
              role="menuitem"
              onClick={() => fire({type: 'open_external', target: 'vscode'})}
            >
              <span>VS Code</span>
              <kbd className="cds-ctx-kbd">4</kbd>
            </button>
            <button
              type="button"
              className="cds-ctx-item"
              role="menuitem"
              onClick={() => fire({type: 'open_external', target: 'explorer'})}
            >
              <span>{t(language, 'Explorer', 'Explorer')}</span>
              <kbd className="cds-ctx-kbd">5</kbd>
            </button>
          </div>
        ) : null}
      </div>

      <div className="cds-ctx-sep" />

      <button
        type="button"
        className="cds-ctx-item"
        role="menuitem"
        onMouseEnter={() => setSubmenu(null)}
        onClick={() => fire({type: 'toggle_pin'})}
      >
        <span>
          {thread.pinned
            ? t(language, 'Unpin', 'Unpin')
            : t(language, 'Pin', 'Pin')}
        </span>
        <kbd className="cds-ctx-kbd">P</kbd>
      </button>

      <button
        type="button"
        className="cds-ctx-item"
        role="menuitem"
        disabled={thread.unread}
        onMouseEnter={() => setSubmenu(null)}
        onClick={() => fire({type: 'toggle_unread'})}
      >
        <span>{t(language, 'Mark as unread', 'Mark as unread')}</span>
      </button>

      <button
        type="button"
        className="cds-ctx-item"
        role="menuitem"
        onMouseEnter={() => setSubmenu(null)}
        onClick={() => fire({type: 'toggle_completed'})}
      >
        <span>
          {thread.completed
            ? t(language, 'Mark as active', 'Mark as active')
            : t(language, 'Mark as completed', 'Mark as completed')}
        </span>
        <kbd className="cds-ctx-kbd">U</kbd>
      </button>

      <button
        type="button"
        className="cds-ctx-item"
        role="menuitem"
        onMouseEnter={() => setSubmenu(null)}
        onClick={() => fire({type: 'rename'})}
      >
        <span>{t(language, 'Rename', 'Rename')}</span>
        <kbd className="cds-ctx-kbd">R</kbd>
      </button>

      <button
        type="button"
        className="cds-ctx-item"
        role="menuitem"
        data-testid="ctx-fork-thread"
        onMouseEnter={() => setSubmenu(null)}
        onClick={() => fire({type: 'fork'})}
      >
        <span>{t(language, 'Fork', 'Fork')}</span>
        <kbd className="cds-ctx-kbd">F</kbd>
      </button>

      <div className="cds-ctx-sep" />

      <div
        className={`cds-ctx-subwrap${submenu === 'section' ? ' is-open' : ''}`}
        onMouseEnter={() => setSubmenu('section')}
      >
        <button type="button" className="cds-ctx-item" role="menuitem">
          <span>{t(language, 'Move to section', 'Move to section')}</span>
          <CdsIcon name="CaretRight" size="xs" />
        </button>
        {submenu === 'section' ? (
          <div
            className={`cds-ctx-submenu${openRight ? ' is-right' : ' is-left'}`}
            role="menu"
          >
            {['Active', 'Review', 'Backlog'].map(sec => (
              <button
                key={sec}
                type="button"
                className="cds-ctx-item"
                role="menuitem"
                onClick={() => fire({type: 'move_section', section: sec})}
              >
                <span>{sec}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div
        className={`cds-ctx-subwrap${submenu === 'nest' ? ' is-open' : ''}`}
        onMouseEnter={() => setSubmenu('nest')}
      >
        <button type="button" className="cds-ctx-item" role="menuitem">
          <span>{t(language, 'Nest under', 'Nest under')}</span>
          <CdsIcon name="CaretRight" size="xs" />
        </button>
        {submenu === 'nest' ? (
          <div
            className={`cds-ctx-submenu${openRight ? ' is-right' : ' is-left'}`}
            role="menu"
          >
            {thread.parentThreadId ? (
              <button
                type="button"
                className="cds-ctx-item"
                role="menuitem"
                onClick={() => fire({type: 'nest_under', parentThreadId: null})}
              >
                <span>{t(language, 'Top level', 'Top level')}</span>
              </button>
            ) : null}
            {nestCandidates.map(cand => (
              <button
                key={cand.threadId}
                type="button"
                className="cds-ctx-item"
                role="menuitem"
                onClick={() =>
                  fire({type: 'nest_under', parentThreadId: cand.threadId})
                }
              >
                <span className="cds-ctx-ellipsis">{cand.title}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="cds-ctx-sep" />

      <button
        type="button"
        className="cds-ctx-item"
        role="menuitemcheckbox"
        aria-checked={Boolean(thread.keepAwake)}
        onMouseEnter={() => setSubmenu(null)}
        onClick={() => fire({type: 'toggle_keep_awake'})}
      >
        <span>{t(language, 'Keep computer awake', 'Keep computer awake')}</span>
        <span
          className={`cds-ctx-switch${thread.keepAwake ? ' is-on' : ''}`}
          aria-hidden="true"
        >
          <span className="cds-ctx-switch-thumb" />
        </span>
      </button>

      <div className="cds-ctx-sep" />

      <button
        type="button"
        className="cds-ctx-item"
        role="menuitem"
        onMouseEnter={() => setSubmenu(null)}
        onClick={() => fire({type: 'archive'})}
      >
        <span>{t(language, '归档', 'Archive')}</span>
        <kbd className="cds-ctx-kbd">A</kbd>
      </button>

      <button
        type="button"
        className="cds-ctx-item is-danger"
        role="menuitem"
        onMouseEnter={() => setSubmenu(null)}
        onClick={() => fire({type: 'delete'})}
      >
        <span>{t(language, '删除子线程…', 'Delete thread…')}</span>
        <kbd className="cds-ctx-kbd">D</kbd>
      </button>
    </div>
  );
}
