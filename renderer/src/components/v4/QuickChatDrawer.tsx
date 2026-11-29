import {useState, type ReactElement} from 'react';
import {AgentBrandIcon} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface QuickChatDrawerProps {
  readonly pageLabel: string;
  readonly contextSummary?: string;
  readonly language: StudioLang;
  readonly theme?: 'light' | 'dark';
  readonly busy: boolean;
  readonly onSendToMaster: (prompt: string) => Promise<void>;
  readonly onJumpToMaster: () => void;
}

const CONTEXT_SUGGESTIONS: Record<string, readonly {zh: string; en: string}[]> =
  {
    dashboard: [
      {
        zh: '总结全部并行流程的交付风险与卡点',
        en: 'Summarize delivery risks across all parallel pipelines',
      },
      {
        zh: '列出当前待拍板队列并给出推荐选项',
        en: 'List pending human decisions with recommendations',
      },
    ],
    twin: [
      {
        zh: '评估当前 Twin 检查点是否需要回退并保留 Ghost 分支',
        en: 'Assess whether to rollback current Twin checkpoint',
      },
      {
        zh: '检查当前波次文件边界与门禁覆盖率',
        en: 'Audit current wave file scopes and gate coverage',
      },
    ],
    meetings: [
      {
        zh: '总结当前工程会议的关键分歧与 ADR 草案',
        en: 'Summarize key disagreements and draft an ADR',
      },
      {
        zh: '把未完成议程拆解为可执行的工程任务',
        en: 'Convert open agenda items into engineering tasks',
      },
    ],
    whiteboards: [
      {
        zh: '把当前白板的架构便签整理为 Spec IR 契约',
        en: 'Compile whiteboard sticky notes into a Spec IR contract',
      },
      {
        zh: '找出白板中风险卡对应的待办任务',
        en: 'Identify tasks linked to risk sticky notes',
      },
    ],
    tasks: [
      {
        zh: '按优先级重排阻塞任务并建议派发的模型厂商',
        en: 'Prioritize blocked tasks and suggest vendor models',
      },
    ],
    workflows: [
      {
        zh: '建议一条新的 CI 失败自动分流自动化规则',
        en: 'Propose a new CI-failure triage automation rule',
      },
    ],
  };

/**
 * Accordee-inspired contextual Quick Chat drawer available on every dedicated page:
 * carries live page & entity context directly into the Master Super-Agent.
 */
export function QuickChatDrawer({
  pageLabel,
  contextSummary,
  language,
  theme = 'light',
  busy,
  onSendToMaster,
  onJumpToMaster,
}: QuickChatDrawerProps): ReactElement {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');

  const suggestions =
    CONTEXT_SUGGESTIONS[pageLabel] ?? CONTEXT_SUGGESTIONS.dashboard!;

  const handleSubmit = async (customText?: string): Promise<void> => {
    const clean = (customText ?? draft).trim();
    if (!clean || busy) return;
    setDraft('');
    const ctxTag = contextSummary
      ? `${pageLabel} · ${contextSummary}`
      : pageLabel;
    await onSendToMaster(`[Context: ${ctxTag}] ${clean}`);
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
          right: pageLabel === 'twin' ? 386 : 20,
          bottom: 22,
          borderRadius: 999,
          height: 36,
          padding: '0 14px',
          boxShadow: '0 6px 20px rgba(0, 0, 0, 0.14)',
          zIndex: 55,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 7,
        }}
        onClick={() => setOpen(true)}
      >
        <AgentBrandIcon
          kernelId="pi"
          theme={theme === 'light' ? 'dark' : 'light'}
          size={15}
        />
        <span>{t(language, 'Quick Chat · 问主 Agent', 'Quick Chat')}</span>
      </button>
    );
  }

  return (
    <div
      className="cds-quick-chat-drawer"
      role="dialog"
      aria-label="Quick Chat with Master Super-Agent"
      data-testid="quick-chat-drawer"
      style={{
        position: 'fixed',
        right: 20,
        bottom: 24,
        width: 380,
        maxWidth: 'calc(100vw - 32px)',
        borderRadius: 14,
        background: 'var(--cds-surface-1)',
        border: '1px solid var(--cds-hairline)',
        boxShadow: '0 16px 40px rgba(0, 0, 0, 0.18)',
        overflow: 'hidden',
        zIndex: 60,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '11px 14px',
          borderBottom: '1px solid var(--cds-hairline)',
          background: 'var(--cds-surface-0)',
        }}
      >
        <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
          <AgentBrandIcon kernelId="pi" theme={theme} size={18} />
          <div>
            <strong style={{fontSize: 12.8}}>
              {t(
                language,
                'Quick Chat · 主 Super-Agent',
                'Quick Chat · Master',
              )}
            </strong>
            <div style={{fontSize: 11, color: 'var(--cds-ink-muted)'}}>
              {t(language, `上下文：${pageLabel}`, `Context: ${pageLabel}`)}
              {contextSummary ? ` · ${contextSummary}` : ''}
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
        style={{padding: 12, display: 'flex', flexDirection: 'column', gap: 9}}
      >
        <div style={{display: 'flex', flexDirection: 'column', gap: 5}}>
          {suggestions.map((s, idx) => {
            const label = language === 'zh-CN' ? s.zh : s.en;
            return (
              <button
                key={idx}
                type="button"
                className="suite-card"
                style={{
                  padding: '7px 10px',
                  textAlign: 'left',
                  fontSize: 11.8,
                  color: 'var(--cds-ink-secondary)',
                  cursor: 'pointer',
                  background: 'var(--cds-surface-0)',
                }}
                onClick={() => void handleSubmit(label)}
              >
                ↗ {label}
              </button>
            );
          })}
        </div>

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
            '带着当前页面上下文向主 Agent 下达指令…',
            'Ask Master with current page context…',
          )}
          className="suite-textarea"
          style={{width: '100%', resize: 'none'}}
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
