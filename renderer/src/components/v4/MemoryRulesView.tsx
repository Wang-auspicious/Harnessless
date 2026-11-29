import {useState, type ReactElement} from 'react';
import type {
  ProactiveRuleRecord,
  ProactiveTrustMode,
  WorkspaceMemoryItem,
} from '../../../../src/shared/twin-checkpoint-types.ts';
import {localizeSessionTitle, t, type StudioLang} from './studioLocale.ts';

export interface MemoryRulesViewProps {
  readonly rules: readonly ProactiveRuleRecord[];
  readonly memoryItems: readonly WorkspaceMemoryItem[];
  readonly language: StudioLang;
  readonly busy: boolean;
  readonly onUpdateTrustMode: (
    ruleId: string,
    mode: ProactiveTrustMode,
  ) => Promise<void>;
  readonly onFocusWorkflow: (sessionId: string) => void;
  readonly onBackToChat: () => void;
}

/**
 * Combines DeepSeek Super-Agent Trust Ladder rules (off -> observe -> auto)
 * with Accordee-inspired Workspace Memory archive in one calm page.
 */
export function MemoryRulesView({
  rules,
  memoryItems,
  language,
  busy,
  onUpdateTrustMode,
  onFocusWorkflow,
  onBackToChat,
}: MemoryRulesViewProps): ReactElement {
  const [roleFilter, setRoleFilter] = useState<
    'all' | WorkspaceMemoryItem['agentRole']
  >('all');

  const filteredMemory =
    roleFilter === 'all'
      ? memoryItems
      : memoryItems.filter(m => m.agentRole === roleFilter);

  return (
    <section
      className="cds-page"
      data-testid="v4-view-memory"
      aria-label="Workspace Memory and Proactive Trust Rules"
    >
      <div className="cds-page-inner">
        <header className="cds-page-header">
          <div>
            <h1>
              {t(language, '工作区记忆与主动规则', 'Memory & Proactive Rules')}
            </h1>
            <p>
              {t(
                language,
                'Trust Ladder（关闭 → 观察记录 → 自动执行）约束主动行为边界；所有检查点摘要与架构决策自动沉淀于此。',
                'Trust Ladder (Off → Observe → Auto) governs proactive autonomy; sealed checkpoint digests and settled decisions live here.',
              )}
            </p>
          </div>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={onBackToChat}
          >
            {t(language, '返回主对话', 'Master Chat')}
          </button>
        </header>

        {/* Proactive Rules (DeepSeek Super-Agent Trust Ladder + Accordee Workflows) */}
        <div className="cds-section-card">
          <div className="cds-section-head">
            <h2>
              {t(
                language,
                '主动触发与准入信任阶梯 (Trust Ladder)',
                'Proactive Triggers & Trust Ladder',
              )}
            </h2>
          </div>

          <div style={{display: 'flex', flexDirection: 'column', gap: 10}}>
            {rules.map(rule => (
              <div
                key={rule.id}
                style={{
                  border: '1px solid var(--cds-hairline)',
                  borderRadius: 12,
                  padding: '12px 14px',
                  background: 'var(--cds-surface-1)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 14,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{flex: '1 1 320px', minWidth: 0}}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <strong style={{fontSize: 13.2}}>{rule.name}</strong>
                    <code
                      style={{
                        fontSize: 11,
                        color: 'var(--cds-ink-muted)',
                        padding: '1px 6px',
                        borderRadius: 5,
                        background: 'var(--cds-hover)',
                      }}
                    >
                      {rule.triggerExpr}
                    </code>
                  </div>
                  <div
                    style={{
                      fontSize: 12.2,
                      color: 'var(--cds-ink-secondary)',
                      marginTop: 4,
                    }}
                  >
                    {rule.actionSummary}
                  </div>
                </div>

                <div
                  className="cds-trust-seg"
                  role="group"
                  aria-label={`Trust mode for ${rule.name}`}
                >
                  {(
                    [
                      {id: 'off', zh: '关闭', en: 'Off'},
                      {id: 'observe', zh: '仅观察', en: 'Observe'},
                      {id: 'auto', zh: '自动', en: 'Auto'},
                    ] as const
                  ).map(opt => (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={busy}
                      className={
                        rule.trustMode === opt.id
                          ? `is-on ${opt.id === 'auto' ? 'is-auto' : ''}`
                          : ''
                      }
                      onClick={() => void onUpdateTrustMode(rule.id, opt.id)}
                    >
                      {t(language, opt.zh, opt.en)}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Workspace Memory Archive (Accordee /memory adapted to SDLC) */}
        <div className="cds-section-card">
          <div className="cds-section-head">
            <h2>
              {t(
                language,
                `工作区记忆沉淀 (${filteredMemory.length})`,
                `Workspace Memory (${filteredMemory.length})`,
              )}
            </h2>
            <div style={{display: 'flex', gap: 5, flexWrap: 'wrap'}}>
              {(
                [
                  {id: 'all', label: t(language, '全部', 'All')},
                  {id: 'master', label: 'Master'},
                  {id: 'pm', label: 'PM'},
                  {id: 'architect', label: 'Architect'},
                  {id: 'worker', label: 'Worker'},
                  {id: 'qa', label: 'QA'},
                ] as const
              ).map(f => (
                <button
                  key={f.id}
                  type="button"
                  className={`cds-specialist-chip ${roleFilter === f.id ? 'is-active' : ''}`}
                  onClick={() => setRoleFilter(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {filteredMemory.length === 0 ? (
            <div style={{fontSize: 13, color: 'var(--cds-ink-muted)'}}>
              {t(
                language,
                '推进检查点或达成规格决策后，结构化记忆将自动沉淀于此。',
                'Sealed checkpoints and settled decisions appear here automatically.',
              )}
            </div>
          ) : (
            <div style={{display: 'flex', flexDirection: 'column', gap: 8}}>
              {filteredMemory.map(item => (
                <div
                  key={item.id}
                  style={{
                    border: '1px solid var(--cds-hairline)',
                    borderRadius: 11,
                    padding: '10px 13px',
                    background: 'var(--cds-surface-1)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 12,
                    alignItems: 'flex-start',
                  }}
                >
                  <div style={{minWidth: 0}}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 7,
                        fontSize: 12.5,
                      }}
                    >
                      <span className="cds-assistant-lens-pill">
                        {item.agentRole.toUpperCase()}
                      </span>
                      <strong>{item.title}</strong>
                      <span
                        style={{fontSize: 11.5, color: 'var(--cds-ink-muted)'}}
                      >
                        · {localizeSessionTitle(item.workflowTitle, language)}
                      </span>
                    </div>
                    <div
                      style={{
                        marginTop: 4,
                        fontSize: 12.4,
                        color: 'var(--cds-ink-secondary)',
                      }}
                    >
                      {item.summary}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="cds-btn is-sm"
                    onClick={() => onFocusWorkflow(item.sessionId)}
                  >
                    {t(language, '打开流程', 'Open')}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
