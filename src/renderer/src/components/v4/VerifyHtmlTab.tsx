import {useState, type ReactElement} from 'react';
import type {VerifiedTaskCandidate} from '../../../../shared/v4-types.ts';
import {ProjectVerificationEditor} from './ProjectVerificationEditor.tsx';
import {AcceptanceDigestSection} from './AcceptanceDigestSection.tsx';
import {Phase3AdvancedVerificationCard} from './Phase3AdvancedVerificationCard.tsx';
import {ProjectAcceptanceCards} from './QualityAcceptanceCard.tsx';
import type {StudioLang} from './studioLocale.ts';

export interface VerifyHtmlTabProps {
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

export function VerifyHtmlTab({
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
}: VerifyHtmlTabProps): ReactElement {
  const [showFullReport, setShowFullReport] = useState(false);
  const activeSessionId = sessionId ?? verificationSessionId;

  return (
    <div className="sd-pane" data-testid="v4-verify-tab">
      {verificationSessionId && (
        <ProjectVerificationEditor
          key={verificationSessionId}
          sessionId={verificationSessionId}
          language={language}
          candidate={verifiedCandidate}
        />
      )}
      {activeSessionId ? (
        <AcceptanceDigestSection
          sessionPlan={sessionPlan}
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

      {showFullReport ? (
        <div className="qa-advanced-drawer" data-testid="qa-full-report-drawer">
          {activeSessionId ? (
            <>
              <Phase3AdvancedVerificationCard
                sessionId={activeSessionId}
                language={language}
              />
              <ProjectAcceptanceCards
                key={activeSessionId}
                showUsage
                sessionId={activeSessionId}
                language={language}
                onOpenThread={id => onOpenThread?.(id)}
              />
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
