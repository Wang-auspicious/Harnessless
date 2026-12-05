import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {SLASH_COMMANDS} from './composer-commands.ts';
import {v4Fetch} from '../../api/v4-client.ts';
import type {ExternalConnectorRecord} from '../../api/v4-types.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {popupPosToStyle, type AnchoredPopupPos} from './composer-popup.ts';
import {t, type StudioLang} from './studioLocale.ts';
import './composer-menus.css';

interface Skill {
  cmd: string;
  name: string;
  description: string;
  plugin?: string;
}
let cached: Skill[] = [];
let expires = 0;
let loading: Promise<Skill[]> | undefined;
export function useComposerSkills(open: boolean) {
  const [skills, setSkills] = useState(cached);
  useEffect(() => {
    if (!open) return;
    if (Date.now() < expires) {
      setSkills(cached);
      return;
    }
    let live = true;
    loading ??= v4Fetch<{skills: Skill[]}>('/api/v4/composer/skills')
      .then(result => {
        cached = result.skills;
        expires = Date.now() + 60_000;
        return cached;
      })
      .catch(() => cached)
      .finally(() => {
        loading = undefined;
      });
    void loading.then(items => {
      if (live) setSkills(items);
    });
    return () => {
      live = false;
    };
  }, [open]);
  return skills;
}

export function composerCommands(
  skills: readonly Skill[],
  query: string,
  skillsOnly: boolean,
) {
  const builtins = skillsOnly
    ? []
    : [
        {
          cmd: '/skills',
          descZh: '浏览可用技能',
          descEn: 'Browse available skills',
        },
        ...SLASH_COMMANDS,
      ];
  const seen = new Set(builtins.map(item => item.cmd));
  const commands = [
    ...builtins,
    ...skills
      .filter(skill => !seen.has(skill.cmd))
      .map(skill => ({
        cmd: skill.cmd,
        descZh: skill.description,
        descEn: skill.description,
      })),
  ];
  return commands.filter(item =>
    item.cmd.toLowerCase().includes(query.toLowerCase()),
  );
}

function flyout(
  anchor: HTMLElement,
  width: number,
  compact = false,
): CSSProperties {
  const box = anchor.getBoundingClientRect();
  const parent = anchor.parentElement?.getBoundingClientRect() ?? box;
  const right = parent.right + width + 8 <= window.innerWidth;
  const available = Math.max(0, Math.min(window.innerHeight, box.bottom) - 8);
  return {
    position: 'fixed',
    width: Math.min(width, window.innerWidth - 16),
    left: right ? parent.right - 1 : Math.max(8, parent.left - width + 1),
    bottom: Math.max(8, window.innerHeight - box.bottom - 4),
    maxHeight: compact ? Math.min(300, Math.floor(available / 2)) : available,
  };
}

export function ComposerAddMenu({
  language,
  placement,
  skills,
  connectors = [],
  onFiles,
  onFolder,
  onSlash,
  onSelect,
  onManageConnectors,
  textFilesOnly,
}: {
  language: StudioLang;
  placement: AnchoredPopupPos;
  skills: readonly Skill[];
  connectors?: readonly ExternalConnectorRecord[];
  onFiles: () => void;
  onFolder: () => void;
  onSlash: () => void;
  onSelect: (command: string) => void;
  onManageConnectors?: () => void;
  textFilesOnly?: boolean;
}) {
  const [branch, setBranch] = useState<'connectors' | 'plugins' | null>(null);
  const [group, setGroup] = useState<string>();
  const [subPosition, setSubPosition] = useState<CSSProperties>({});
  const [skillPosition, setSkillPosition] = useState<CSSProperties>({});
  const plugins = [
    ...new Set(skills.flatMap(skill => (skill.plugin ? [skill.plugin] : []))),
  ];
  const root = useRef<HTMLDivElement>(null);
  const keyboardFocus = useRef<0 | 1 | 2>(0);
  useLayoutEffect(() => {
    if (keyboardFocus.current)
      root.current
        ?.querySelector<HTMLElement>(
          '[data-level="' + keyboardFocus.current + '"] [role=menuitem]',
        )
        ?.focus();
    keyboardFocus.current = 0;
  }, [branch, group]);
  function openBranch(which: 'connectors' | 'plugins', anchor: HTMLElement) {
    setSubPosition(flyout(anchor, 176));
    if (which !== branch) setGroup(undefined);
    setBranch(which);
  }
  const row = 'mp-compact-menu-row';
  const clear = () => {
    setBranch(null);
    setGroup(undefined);
  };
  return (
    <div
      ref={root}
      className="mp-compact-menu mp-claude-attach-menu composer-add-catalog"
      role="menu"
      aria-label={t(language, '添加内容', 'Add content')}
      style={popupPosToStyle(placement)}
      onKeyDown={event => {
        const button = (event.target as HTMLElement).closest<HTMLButtonElement>(
          'button',
        );
        if (!button) return;
        const menu = button.closest('[role=menu]')!;
        const items = [
          ...menu.querySelectorAll<HTMLButtonElement>(':scope > button'),
        ];
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          items[
            (items.indexOf(button) +
              (event.key === 'ArrowDown' ? 1 : items.length - 1)) %
              items.length
          ]?.focus();
        } else if (
          event.key === 'ArrowRight' &&
          button.hasAttribute('aria-haspopup')
        ) {
          event.preventDefault();
          keyboardFocus.current = menu === root.current ? 1 : 2;
          button.click();
          root.current
            ?.querySelector<HTMLElement>(
              '[data-level="' + keyboardFocus.current + '"] > button',
            )
            ?.focus();
        } else if (event.key === 'ArrowLeft' && menu !== root.current) {
          event.preventDefault();
          menu.parentElement
            ?.querySelector<HTMLElement>(':scope > [aria-expanded=true]')
            ?.focus();
          if (group) setGroup(undefined);
          else clear();
        }
      }}
    >
      <button
        type="button"
        role="menuitem"
        className={row}
        onMouseEnter={clear}
        onClick={onFiles}
      >
        <CdsIcon name="attach-file" size="small" />
        <span>
          {textFilesOnly
            ? t(language, '添加文本文件', 'Add text files')
            : t(language, '添加文件或图片', 'Add files or photos')}
        </span>
        {!textFilesOnly && <kbd>Ctrl+U</kbd>}
      </button>
      <button
        type="button"
        role="menuitem"
        className={row}
        onMouseEnter={clear}
        onClick={onFolder}
      >
        <CdsIcon name="Folder" size="small" />
        <span>{t(language, '添加文件夹', 'Add folder')}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className={row}
        onMouseEnter={clear}
        onClick={onSlash}
      >
        <CdsIcon name="SlashShortcutCommand" size="small" />
        <span>{t(language, '斜杠命令', 'Slash commands')}</span>
      </button>
      {(['connectors', 'plugins'] as const).map(which => (
        <button
          type="button"
          role="menuitem"
          key={which}
          className={row}
          aria-haspopup="menu"
          aria-expanded={branch === which}
          onMouseEnter={e => openBranch(which, e.currentTarget)}
          onClick={e => openBranch(which, e.currentTarget)}
        >
          <CdsIcon
            name={which === 'plugins' ? 'attach-plugins' : 'attach-connector'}
            size="small"
          />
          <span>
            {which === 'plugins'
              ? t(language, '插件', 'Plugins')
              : t(language, '连接器', 'Connectors')}
          </span>
          <CdsIcon name="CaretRight" size="xs" />
        </button>
      ))}
      {branch && (
        <div
          className="composer-catalog-flyout"
          role="menu"
          data-level="1"
          style={subPosition}
        >
          {branch === 'connectors' ? (
            <>
              {connectors
                .filter(c => c.enabled)
                .map(c => (
                  <button
                    key={c.id}
                    role="menuitem"
                    type="button"
                    className={row}
                    onClick={() => onSelect('@' + c.displayName)}
                  >
                    {c.displayName}
                  </button>
                ))}
              {!connectors.some(c => c.enabled) && (
                <small>
                  {t(language, '没有已启用的连接器', 'No enabled connectors')}
                </small>
              )}
              {onManageConnectors && (
                <button
                  type="button"
                  role="menuitem"
                  className={row}
                  onClick={onManageConnectors}
                >
                  {t(language, '管理连接器', 'Manage connectors')}
                </button>
              )}
            </>
          ) : (
            <>
              {!plugins.length && (
                <small>
                  {t(language, '暂无可用插件', 'No available plugins')}
                </small>
              )}
              {plugins.map(plugin => {
                const display =
                  plugin.charAt(0).toUpperCase() + plugin.slice(1);
                const expand = (anchor: HTMLElement) => {
                  setSkillPosition(flyout(anchor, 328, true));
                  setGroup(plugin);
                };
                return (
                  <button
                    type="button"
                    key={plugin}
                    className={row}
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={group === plugin}
                    onClick={e => expand(e.currentTarget)}
                    onMouseEnter={e => expand(e.currentTarget)}
                  >
                    <span>{display}</span>
                    <CdsIcon name="CaretRight" size="xs" />
                  </button>
                );
              })}
              {group && (
                <div
                  role="menu"
                  data-level="2"
                  className="composer-catalog-flyout"
                  style={skillPosition}
                >
                  {skills
                    .filter(s => s.plugin === group)
                    .map(skill => (
                      <button
                        key={skill.cmd}
                        type="button"
                        role="menuitem"
                        className="composer-skill-item"
                        onClick={() => onSelect(skill.cmd)}
                      >
                        <span>{skill.name}</span>
                        <small>{skill.description}</small>
                      </button>
                    ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
