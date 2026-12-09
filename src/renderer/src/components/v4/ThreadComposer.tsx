import {useEffect, useRef, useState} from 'react';
import {
  DEFAULT_CLI_PERMISSION_MODE,
  type CliPermissionMode,
} from '../../../../shared/cli-permission-mode.ts';
import type {
  ConversationRunOptions,
  ExternalConnectorRecord,
} from '../../../../shared/v4-types.ts';
import type {ModelCatalogEntry} from './composer-models.ts';
import {
  ComposerContext,
  ComposerInput,
  ComposerSeat,
  hasCliEffort,
  type ComposerUsage,
} from './ConversationComposer.tsx';
import {
  ComposerRunControls,
  parseCompactModelHint,
} from './ComposerRunControls.tsx';
import {
  ComposerAddMenu,
  composerCommands,
  useComposerSkills,
} from './ComposerAddMenu.tsx';
import {
  anchorAboveRect,
  popupPosToStyle,
  type AnchoredPopupPos,
} from './composer-popup.ts';
import {v4Api} from '../../api/v4-client.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {SessionActionButton} from '../session/SessionComposer.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export function ThreadComposer({
  value,
  setValue,
  submit,
  stop,
  disabled,
  language,
  modelLabel,
  models,
  run,
  update,
  isReply = false,
  usage,
  theme,
  connectors,
  messageChars = 0,
  defaultCliId,
  onChangePermissionMode,
}: {
  value: string;
  setValue: (value: string) => void;
  submit: () => void;
  stop?: () => void;
  disabled: boolean;
  language: StudioLang;
  modelLabel: string;
  models: readonly ModelCatalogEntry[];
  run: ConversationRunOptions;
  update: (options: Partial<ConversationRunOptions>) => void;
  isReply?: boolean;
  usage?: ComposerUsage;
  theme: 'light' | 'dark';
  connectors?: readonly ExternalConnectorRecord[];
  messageChars?: number;
  defaultCliId?: string;
  onChangePermissionMode?: (mode: CliPermissionMode) => void | Promise<void>;
}) {
  const [popup, setPopup] = useState<'add' | 'slash' | null>(null);
  const [placement, setPlacement] = useState<AnchoredPopupPos>({
    left: 8,
    maxHeight: window.innerHeight - 20,
  });
  const [skillsOnly, setSkillsOnly] = useState(false);
  const [index, setIndex] = useState(0);
  const host = useRef<HTMLDivElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const latest = useRef(value);
  latest.current = value;
  const skills = useComposerSkills(!!popup);
  const filter =
    value.startsWith('/') && !/\s/.test(value)
      ? value.slice(1).toLowerCase()
      : '';
  const options = composerCommands(skills, filter, skillsOnly);
  const modelHint = parseCompactModelHint(modelLabel);
  const effectiveCliId = run.cliId ?? defaultCliId ?? modelHint.cliId;
  const selected =
    models.find(
      m =>
        m.modelId === run.model &&
        m.cliId === run.cliId &&
        m.providerId === run.providerId,
    ) ??
    (effectiveCliId && modelHint.shortModel
      ? models.find(
          m =>
            m.cliId === effectiveCliId &&
            (m.modelId === modelHint.shortModel ||
              m.modelId?.endsWith('/' + modelHint.shortModel) ||
              m.label === modelHint.shortModel),
        )
      : undefined);
  const canSend = Boolean(value.trim());
  const stopping = !canSend && Boolean(stop);
  const allowEffort = selected?.providerId
    ? selected.supportsEffort
    : hasCliEffort(effectiveCliId);
  function openSlash() {
    setPlacement(anchorAboveRect(add.current, 360, 260));
    setPopup('slash');
    setIndex(0);
  }
  function choose(command: string) {
    if (command === '/skills') {
      setSkillsOnly(true);
      setValue('/');
      openSlash();
      input.current?.focus();
      return;
    }
    const before = latest.current;
    setValue(command + ' ' + (/^\/[^\s]*$/.test(before) ? '' : before));
    setPopup(null);
    input.current?.focus();
  }
  useEffect(() => {
    if (!popup) return;
    const outside = (e: PointerEvent) => {
      if (
        !host.current?.contains(e.target as Node) ||
        (e.target as Element).closest('.composer-run-controls')
      )
        setPopup(null);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopup(null);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [popup]);
  useEffect(() => {
    if (popup === 'slash')
      host.current
        ?.querySelector('[aria-selected="true"].mpw-slash-row')
        ?.scrollIntoView({block: 'nearest'});
  }, [index, popup]);
  return (
    <ComposerSeat ref={host}>
      <div className="mpw-input-form mp-compact-composer mp-claude-composer">
        <div className="mpw-input-root">
          <div className="mpw-card is-claude-pill">
            <ComposerInput
              add={
                <button
                  type="button"
                  className="mpw-add is-claude-plus"
                  aria-expanded={popup === 'add'}
                  aria-haspopup="listbox"
                  aria-label={t(language, '添加内容', 'Add content')}
                  ref={add}
                  onClick={() => {
                    setPlacement(anchorAboveRect(add.current, 246, 210));
                    setPopup(popup === 'add' ? null : 'add');
                  }}
                >
                  <CdsIcon name="Add" size="small" />
                </button>
              }
              field={{
                value,
                ref: input,
                'data-testid': isReply
                  ? 'thread-reply-input'
                  : 'live-thread-steer-input',
                placeholder: t(language, '给线程发消息', 'Message this thread'),
                onChange: event => {
                  const next = event.target.value;
                  if (next === '/skills ') {
                    choose('/skills');
                    return;
                  }
                  if (!next.startsWith('/') || next === '/')
                    setSkillsOnly(false);
                  setValue(next);
                  setIndex(0);
                  if (/^\/[^\s]*$/.test(next)) openSlash();
                  else setPopup(null);
                },
                onKeyDown: event => {
                  if (
                    popup === 'slash' &&
                    !event.nativeEvent.isComposing &&
                    event.nativeEvent.keyCode !== 229 &&
                    options.length
                  ) {
                    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                      event.preventDefault();
                      setIndex(
                        i =>
                          (i +
                            (event.key === 'ArrowDown'
                              ? 1
                              : options.length - 1)) %
                          options.length,
                      );
                      return;
                    }
                    if (
                      event.key === 'Tab' ||
                      (event.key === 'Enter' && !event.shiftKey)
                    ) {
                      event.preventDefault();
                      choose(options[index]?.cmd ?? options[0]!.cmd);
                      return;
                    }
                  }
                  if (
                    event.key === 'Enter' &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing &&
                    event.nativeEvent.keyCode !== 229 &&
                    canSend &&
                    !disabled
                  ) {
                    event.preventDefault();
                    submit();
                  }
                },
              }}
              submit={
                <SessionActionButton
                  isRunning={stopping}
                  canSend={canSend && !disabled}
                  language={language}
                  testId={
                    isReply ? 'thread-reply-submit' : 'live-thread-steer-submit'
                  }
                  onStop={stop}
                  onSend={submit}
                />
              }
            />
          </div>
          <div className="mpw-claude-footer">
            <ComposerRunControls
              language={language}
              theme={theme}
              modelCatalog={models}
              activeEntry={selected}
              defaultCliId={effectiveCliId}
              modelLabel={modelLabel}
              runOptions={run}
              setRunOptions={update}
              canSetEffort={allowEffort}
              permissionMode={run.permissionMode ?? DEFAULT_CLI_PERMISSION_MODE}
              onChangePermissionMode={mode => {
                update({permissionMode: mode});
                return onChangePermissionMode?.(mode);
              }}
              thread
              context={
                <ComposerContext
                  usage={usage}
                  language={language}
                  limit={selected?.contextWindow}
                  estimate={{messages: Math.round(messageChars / 3.2)}}
                />
              }
            />
          </div>
          <input
            ref={files}
            type="file"
            hidden
            multiple
            accept="text/*,.md,.ts,.js,.tsx,.py,.json,.yaml,.yml,.log"
            onChange={async e => {
              const selectedFiles = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = '';
              const chunks = await Promise.all(
                selectedFiles.map(
                  async file => file.name + '\n' + (await file.text()),
                ),
              );
              if (chunks.length)
                setValue(
                  [latest.current, ...chunks].filter(Boolean).join('\n\n'),
                );
            }}
          />
          {popup === 'add' && (
            <ComposerAddMenu
              language={language}
              skills={skills}
              placement={placement}
              connectors={connectors}
              textFilesOnly
              onFiles={() => {
                setPopup(null);
                files.current?.click();
              }}
              onFolder={() => {
                setPopup(null);
                void v4Api.pickDirectory().then(path => {
                  if (path)
                    setValue([latest.current, path].filter(Boolean).join(' '));
                });
              }}
              onSelect={choose}
              onSlash={() => {
                setSkillsOnly(false);
                openSlash();
                input.current?.focus();
              }}
            />
          )}
          {popup === 'slash' && (
            <div
              role="listbox"
              className="mpw-add-menu mpw-slash-menu"
              style={popupPosToStyle(placement)}
            >
              <div className="mpw-slash-rows">
                {options.map((item, i) => (
                  <button
                    type="button"
                    key={item.cmd}
                    role="option"
                    aria-selected={i === index}
                    className="mpw-slash-row"
                    onClick={() => choose(item.cmd)}
                  >
                    <span className="mpw-slash-text">
                      <span className="mpw-slash-name">{item.cmd}</span>
                      <small>
                        {language === 'en' ? item.descEn : item.descZh}
                      </small>
                    </span>
                  </button>
                ))}
                {!options.length && (
                  <div className="mpw-slash-empty">
                    {t(language, '无匹配命令', 'No matching commands')}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </ComposerSeat>
  );
}
