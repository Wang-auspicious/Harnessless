import {useEffect, useState, type ReactElement} from 'react';
import {
  filterHighSignalArchivedRuns,
  type ArchivedProjectRun,
} from '../../../../shared/acceptance-digest.ts';
import {v4Fetch} from '../../api/v4-client.ts';
import type {MasterSession} from '../../api/v4-types.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {AcceptanceHistory} from './AcceptanceHistory.tsx';
import {t} from './studioLocale.ts';
import './acceptance-workspace.css';

import type {VerifiedTaskCandidate} from '../../../../shared/v4-types.ts';
import {ProjectVerificationEditor} from './ProjectVerificationEditor.tsx';
import {AcceptanceDigestSection} from './AcceptanceDigestSection.tsx';
import {Phase3AdvancedVerificationCard} from './Phase3AdvancedVerificationCard.tsx';
import {ProjectAcceptanceCards} from './QualityAcceptanceCard.tsx';
import type {StudioLang} from './studioLocale.ts';

interface AcceptanceWorkspaceProps {
  readonly sessions: readonly MasterSession[];
  readonly onSelectProject: (sessionId: string) => void;
  readonly onBackToChat: () => void;
  readonly sessionPlan?:
    import('../../../../shared/session-plan-types.ts').SessionPlanView | null;
  readonly sessionId?: string;
  readonly verificationSessionId?: string;
  readonly verifiedCandidate?: VerifiedTaskCandidate;
  readonly onOpenFileAtLine?: (
    filePath: string,
    lineStart?: number,
    lineEnd?: number,
  ) => void;
  readonly onOpenDiff?: () => void;
  readonly onOpenThread?: (threadId: string) => void;
  readonly language?: StudioLang;
  readonly busy: boolean;
  readonly deliveryReady: boolean;
  readonly onMergeDelivery: (changeId: string | null) => Promise<void>;
}

export function AcceptanceWorkspace(
  props: AcceptanceWorkspaceProps,
): ReactElement {
  const {
    sessions,
    sessionId,
    onSelectProject,
    onBackToChat,
    language = 'zh-CN',
  } = props;
  const [scope, setScope] = useState(0);
  const [changes, setChanges] = useState<readonly (string | null)[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const historyUrl = sessionId
    ? '/api/v4/sessions/' +
      encodeURIComponent(sessionId) +
      '/acceptance-digest/history'
    : '';

  useEffect(() => {
    setShowHistory(false);
    setScope(0);
    setChanges([]);
    if (!historyUrl) return;
    let current = true;
    void v4Fetch<{changes: (string | null)[]}>(historyUrl + '?index=1')
      .then(async data => {
        if (!current || !data.changes?.length) return;
        const verified = await Promise.all(
          data.changes.map(async id => {
            try {
              const runUrl =
                historyUrl + (id ? '?changeId=' + encodeURIComponent(id) : '');
              const payload = await v4Fetch<{runs: ArchivedProjectRun[]}>(
                runUrl,
              );
              return filterHighSignalArchivedRuns(payload.runs).length > 0
                ? id
                : undefined;
            } catch {
              return undefined;
            }
          }),
        );
        if (!current) return;
        setChanges(
          verified.filter((id): id is string | null => id !== undefined),
        );
      })
      .catch(() => {
        if (current) setChanges([]);
      });
    return () => {
      current = false;
    };
  }, [historyUrl]);

  const hasMilestones = changes.length > 0;
  const active = showHistory && hasMilestones;
  const safeScope = Math.max(
    0,
    Math.min(scope, Math.max(0, changes.length - 1)),
  );
  const change = changes[safeScope];
  const path =
    historyUrl + (change ? '?changeId=' + encodeURIComponent(change) : '');
  return (
    <section
      className="acceptance-page"
      data-testid="acceptance-workspace"
      aria-label={t(language, '验收', 'Verification')}
    >
      <header className="acceptance-bar">
        <h1>{t(language, '验收', 'Verification')}</h1>
        <select
          aria-label={t(language, '验收项目', 'Project')}
          value={sessionId ?? ''}
          onChange={e => onSelectProject(e.target.value)}
        >
          <option value="" disabled>
            {t(language, '选择项目', 'Select project')}
          </option>
          {sessions.map(session => (
            <option key={session.id} value={session.id}>
              {session.title || session.workspacePath}
            </option>
          ))}
        </select>
        {sessionId && hasMilestones ? (
          <div className="acceptance-tabs">
            <button
              type="button"
              aria-pressed={!active}
              onClick={() => setShowHistory(false)}
              data-testid="qa-tab-current"
            >
              {t(language, '当前验收', 'Current checks')}
            </button>
            <button
              type="button"
              aria-pressed={active}
              onClick={() => setShowHistory(true)}
              data-testid="qa-tab-history"
            >
              {t(language, '里程碑记录', 'Milestones')}
            </button>
          </div>
        ) : null}
        <button
          type="button"
          className="acceptance-back"
          onClick={onBackToChat}
          data-testid="acceptance-back"
        >
          <CdsIcon name="ArrowLeft" size="small" />
          {t(language, '返回主聊天', 'Back to chat')}
        </button>
      </header>
      {!sessionId ? (
        <p className="acceptance-empty">
          {t(
            language,
            '选择一个项目查看验收。',
            'Select a project to review its checks.',
          )}
        </p>
      ) : active ? (
        <div className="acceptance-archive">
          <AcceptanceHistory
            key={path}
            path={path}
            language={language}
            scopePicker={
              changes.length > 1 ? (
                <select
                  value={safeScope}
                  onChange={e => setScope(Number(e.target.value))}
                  aria-label={t(language, '选择记录范围', 'Record scope')}
                >
                  {changes.map((id, index) => (
                    <option value={index} key={id ?? ''}>
                      {id ?? t(language, '项目里程碑', 'Project milestones')}
                    </option>
                  ))}
                </select>
              ) : undefined
            }
          />
        </div>
      ) : (
        <CurrentChecks {...props} />
      )}
    </section>
  );
}

function CurrentChecks({
  sessionPlan,
  sessionId,
  verificationSessionId,
  verifiedCandidate,
  onOpenFileAtLine,
  onOpenDiff,
  onOpenThread,
  language = 'zh-CN',
  busy,
  deliveryReady,
  onMergeDelivery,
}: AcceptanceWorkspaceProps): ReactElement {
  const [showFullReport, setShowFullReport] = useState(false);
  const activeSessionId = sessionId ?? verificationSessionId;

  return (
    <div className="acceptance-current" data-testid="v4-verify-tab">
      {activeSessionId && (
        <ProjectAcceptanceCards
          key={activeSessionId}
          showUsage={showFullReport}
          sessionId={activeSessionId}
          language={language}
          onOpenThread={id => onOpenThread?.(id)}
        />
      )}
      {activeSessionId ? (
        <AcceptanceDigestSection
          sessionPlan={sessionPlan}
          candidateCommit={verifiedCandidate?.commit}
          key={JSON.stringify([
            activeSessionId,
            verifiedCandidate?.commit,
            deliveryReady,
          ])}
          sessionId={activeSessionId}
          language={language}
          deliveryReady={deliveryReady}
          busy={busy}
          showFullReport={showFullReport}
          onToggleFullReport={() => setShowFullReport(v => !v)}
          onConfirmDelivery={onMergeDelivery}
          onOpenFile={onOpenFileAtLine}
          onOpenDiff={onOpenDiff}
          onOpenThread={onOpenThread}
        />
      ) : null}

      {verificationSessionId && (
        <details className="qa-details acceptance-settings">
          <summary>
            {t(language, '配置验收命令', 'Configure verification commands')}
          </summary>
          <ProjectVerificationEditor
            key={verificationSessionId}
            sessionId={verificationSessionId}
            language={language}
            candidate={verifiedCandidate}
          />
        </details>
      )}
      {showFullReport ? (
        <div className="qa-advanced-drawer" data-testid="qa-full-report-drawer">
          {activeSessionId ? (
            <Phase3AdvancedVerificationCard
              sessionId={activeSessionId}
              language={language}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
