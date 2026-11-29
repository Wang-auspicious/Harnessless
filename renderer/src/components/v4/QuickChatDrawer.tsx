import {useState, type ReactElement} from 'react';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface QuickChatDrawerProps {
  readonly pageLabel: string;
  readonly language: StudioLang;
  readonly busy: boolean;
  readonly onSendToMaster: (prompt: string) => Promise<void>;
  readonly onJumpToMaster: () => void;
}

/**
 * Accordee-inspired contextual Quick Chat drawer on dedicated pages:
 * lets the user command Master Super-Agent with current page context without
 * losing their visual place.
 */
export function QuickChatDrawer({
  pageLabel,
  language,
  busy,
  onSendToMaster,
  onJumpToMaster,
}: QuickChatDrawerProps): ReactElement {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');

  const handleSubmit = async (): Promise<void> => {
    const clean = draft.trim();
    if (!clean || busy) return;
    setDraft('');
    await onSendToMaster(`[Context: ${pageLabel}] ${clean}`);
    setOpen(false);
    onJumpToMaster();
  };

  if (!open) {
    return (
      <button
        type="button"
        className="cds-btn is-primary"
        data-testid="quick-chat-trigger"
        style={{
          position: 'fixed',
          right: 20,
          bottom: pageLabel === 'twin' ? 92 : 36,
          borderRadius: 999,
          height: 36,
          padding: '0 15px',
          boxShadow: '0 8px 22px rgba(0, 0, 0, 0.16)',
          zIndex: 55,
        }}
        onClick={() => setOpen(true)}
      >
        <CdsIcon name="Chat" size="xs" />
        <span>{t(language, '快捷问主 Agent', 'Ask Master')}</span>
      </button>
    );
  }

  return (
    <div
      className="cds-quick-chat-drawer"
      role="dialog"
      aria-label="Quick Chat with Master Super-Agent"
      data-testid="quick-chat-drawer"
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '10px 14px',
          borderBottom: '1px solid var(--cds-hairline)',
          background: 'var(--cds-surface-1)',
        }}
      >
        <div style={{display: 'flex', alignItems: 'center', gap: 7}}>
          <span className="cds-assistant-spark" aria-hidden="true">
            <CdsIcon name="Sparkle" size="xs" />
          </span>
          <div>
            <strong style={{fontSize: 12.8}}>
              {t(language, '主 Super-Agent 快捷指令', 'Quick Chat · Master')}
            </strong>
            <div style={{fontSize: 11, color: 'var(--cds-ink-muted)'}}>
              {t(
                language,
                `携带当前视图上下文：${pageLabel}`,
                `Context: ${pageLabel}`,
              )}
            </div>
          </div>
        </div>
        <button
          type="button"
          className="cds-quiet-action"
          onClick={() => setOpen(false)}
          aria-label="Close quick chat"
        >
          <CdsIcon name="X" size="xs" />
        </button>
      </div>

      <div
        style={{padding: 12, display: 'flex', flexDirection: 'column', gap: 8}}
      >
        <textarea
          rows={3}
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            const native = e.nativeEvent as KeyboardEvent;
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !native.isComposing &&
              native.keyCode !== 229
            ) {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          placeholder={t(
            language,
            '例如：汇总全部 3 条并行流程的待拍板事项并给出建议…',
            'e.g., Summarize pending decisions across all parallel workflows…',
          )}
          style={{
            width: '100%',
            resize: 'none',
            borderRadius: 11,
            border: '1px solid var(--cds-hairline-strong)',
            background: 'var(--cds-surface-1)',
            color: 'var(--cds-ink)',
            padding: '9px 11px',
            fontSize: 13,
            fontFamily: 'inherit',
          }}
        />
        <div style={{display: 'flex', justifyContent: 'space-between', gap: 8}}>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={() => {
              setOpen(false);
              onJumpToMaster();
            }}
          >
            {t(language, '切回完整主对话', 'Open full Master Chat')}
          </button>
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            disabled={busy || !draft.trim()}
            onClick={() => void handleSubmit()}
          >
            {t(language, '发送指令', 'Send')}
          </button>
        </div>
      </div>
    </div>
  );
}
