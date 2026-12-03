import {useEffect, useMemo, useState} from 'react';
import type {MasterSession} from '../../../api/v4-types.ts';
import type {BotManifest} from '../../../../../src/shared/bot-workspace.ts';
import type {HandOverThreadResult} from '../../../../../src/shared/bot-system.ts';
import {t, type StudioLang} from '../studioLocale.ts';
import {BotAvatar} from './BotAvatar.tsx';
import {botApi, type BotBridgeCounts} from './botApi.ts';

export interface HandoverTargetSource {
  readonly source: 'chief_thread' | 'swarm_thread' | 'session';
  readonly externalId: string;
  readonly title: string;
  readonly repoId?: string;
  readonly sessionId?: string;
  readonly branch?: string;
  readonly worktreePath?: string;
  readonly currentBotId?: string;
}

export function HandToBotModal({
  language,
  bots,
  bridgeCounts,
  initialSource,
  defaultTargetBotId,
  onCreateNewBot,
  onCompleted,
  onClose,
}: {
  readonly language: StudioLang;
  readonly bots: readonly BotManifest[];
  readonly bridgeCounts?: Record<string, BotBridgeCounts>;
  readonly initialSource?: HandoverTargetSource | null;
  readonly defaultTargetBotId?: string;
  readonly onCreateNewBot: (prefill: {
    readonly name: string;
    readonly purpose: string;
  }) => void;
  readonly onCompleted: (result: HandOverThreadResult) => void;
  readonly onClose: () => void;
}) {
  const [sessions, setSessions] = useState<readonly MasterSession[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState(
    initialSource?.sessionId ?? initialSource?.externalId ?? '',
  );
  const [targetBotId, setTargetBotId] = useState(
    defaultTargetBotId ??
      bots.find(b => b.id !== initialSource?.currentBotId)?.id ??
      bots[0]?.id ??
      'chief-supervisor',
  );
  const [goal, setGoal] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    void botApi
      .listSessions()
      .then(({sessions: list}) => {
        if (!alive) return;
        const active = list.filter(s => s.sessionKind === 'workspace');
        setSessions(active);
        if (!initialSource && !selectedSessionId && active[0]) {
          setSelectedSessionId(active[0].id);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [initialSource, selectedSessionId]);

  const activeSource: HandoverTargetSource | null = useMemo(() => {
    if (initialSource) return initialSource;
    const sess = sessions.find(s => s.id === selectedSessionId);
    if (!sess) return null;
    return {
      source: 'session',
      externalId: sess.id,
      title: sess.title || sess.repoId,
      repoId: sess.repoId,
      sessionId: sess.id,
      worktreePath: sess.workspacePath,
    };
  }, [initialSource, sessions, selectedSessionId]);

  const targetBot = bots.find(b => b.id === targetBotId);
  const previousOwner = activeSource?.currentBotId
    ? bots.find(b => b.id === activeSource.currentBotId)
    : null;
  const sameOwner =
    Boolean(activeSource?.currentBotId) &&
    activeSource?.currentBotId === targetBotId;

  const handleSubmit = async () => {
    if (!activeSource) {
      setError(
        t(
          language,
          '请选择要交接的工作区或线程',
          'Select a workspace or thread to hand over',
        ),
      );
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await botApi.handOver(targetBotId, {
        source: activeSource.source,
        externalId: activeSource.externalId,
        title: activeSource.title,
        repoId: activeSource.repoId,
        sessionId: activeSource.sessionId,
        branch: activeSource.branch,
        worktreePath: activeSource.worktreePath,
        goal: goal.trim() || undefined,
      });
      onCompleted(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bot-modal-backdrop" role="dialog" aria-modal="true">
      <div className="bot-modal bot-handover-dialog">
        <header className="bot-modal-header">
          <div>
            <h3>
              {t(
                language,
                '交接工作线程给专职 Bot',
                'Hand Workspace / Thread to Bot',
              )}
            </h3>
            <p className="bot-muted-sub">
              {t(
                language,
                '将当前分支、工作树与交付追踪权平滑移交给指定 Bot，并绑定其 SOUL.md 准则版本。',
                'Transfer ownership of a thread or worktree cleanly and bind the receiving bot’s active SOUL.md.',
              )}
            </p>
          </div>
          <button type="button" className="bot-icon-btn" onClick={onClose}>
            ✕
          </button>
        </header>

        <div className="bot-handover-body">
          {!initialSource ? (
            <label className="bot-field-label">
              <span>
                {t(language, '待交接工作区 / 会话', 'Workspace to Hand Over')}
              </span>
              <select
                value={selectedSessionId}
                onChange={e => setSelectedSessionId(e.target.value)}
              >
                {sessions.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.title} ({s.workspacePath})
                  </option>
                ))}
                {sessions.length === 0 && (
                  <option value="">
                    {t(
                      language,
                      '暂无活跃项目会话',
                      'No active project workspaces',
                    )}
                  </option>
                )}
              </select>
            </label>
          ) : (
            <div className="bot-handover-source-card">
              <strong>{initialSource.title}</strong>
              <span className="bot-muted-sub">
                {initialSource.source} ·{' '}
                {initialSource.branch ||
                  initialSource.worktreePath ||
                  initialSource.externalId}
              </span>
            </div>
          )}

          <div className="bot-field-label">
            <div className="bot-picker-head">
              <span>{t(language, '接收 Bot', 'Receiving Specialist Bot')}</span>
              <button
                type="button"
                className="bot-link-btn"
                onClick={() => {
                  const baseTitle = activeSource?.title || 'Specialist';
                  onCreateNewBot({
                    name: `${baseTitle.slice(0, 24)} Steward`,
                    purpose: `Own and advance ${baseTitle} end-to-end.`,
                  });
                }}
              >
                {t(
                  language,
                  '+ 新建专属 Bot 并交接…',
                  '+ New bot for this work…',
                )}
              </button>
            </div>

            <div className="bot-handover-picker-list">
              {bots.map(b => {
                const counts = bridgeCounts?.[b.id];
                const isSelected = b.id === targetBotId;
                const isCurrent = initialSource?.currentBotId === b.id;
                return (
                  <button
                    key={b.id}
                    type="button"
                    className={`bot-handover-row ${isSelected ? 'is-selected' : ''}`}
                    onClick={() => setTargetBotId(b.id)}
                  >
                    <BotAvatar bot={b} size={32} />
                    <div className="bot-handover-row-info">
                      <div className="bot-handover-row-title">
                        <strong>{b.name}</strong>
                        <span className="bot-mini-pill">{b.kind}</span>
                        {isCurrent && (
                          <span className="bot-mini-pill is-accent">
                            {t(language, '当前归属', 'Has it now')}
                          </span>
                        )}
                      </div>
                      <p>
                        {b.soulSpecialty ||
                          b.purpose ||
                          t(
                            language,
                            '专职研发协作岗位',
                            'Specialist engineering bot',
                          )}
                      </p>
                    </div>
                    {counts &&
                      (counts.activeWork > 0 || counts.needsYou > 0) && (
                        <span className="bot-mini-pill">
                          {counts.activeWork} {t(language, '线程', 'threads')}
                        </span>
                      )}
                  </button>
                );
              })}
            </div>
          </div>

          <label className="bot-field-label">
            <span>
              {t(
                language,
                '交接目标说明 (可选)',
                'Handoff Goal / Next Instruction (Optional)',
              )}
            </span>
            <textarea
              rows={2}
              value={goal}
              onChange={e => setGoal(e.target.value)}
              placeholder={t(
                language,
                '例如：接手 auth-refactor 分支，跑通全量测试并提报审查结论。',
                'e.g. Review remaining auth diff, fix flaky checks, and update deliverable status.',
              )}
            />
          </label>

          {previousOwner && targetBot && !sameOwner && (
            <div className="bot-setup-hint">
              {t(
                language,
                `确认后将把该工作项控制权从「${previousOwner.name}」移交至「${targetBot.name}」。`,
                `Ownership moves from ${previousOwner.name} to ${targetBot.name}.`,
              )}
            </div>
          )}
        </div>

        {error && <p className="bot-inline-error">{error}</p>}

        <footer className="bot-modal-actions">
          <button type="button" className="bot-btn-secondary" onClick={onClose}>
            {t(language, '取消', 'Cancel')}
          </button>
          <button
            type="button"
            className="bot-btn-primary"
            disabled={busy || !activeSource}
            onClick={() => void handleSubmit()}
          >
            {busy
              ? t(language, '交接中…', 'Handing over…')
              : t(language, '确认交接', 'Hand to Bot')}
          </button>
        </footer>
      </div>
    </div>
  );
}
