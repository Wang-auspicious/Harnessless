import {useState, type ReactElement} from 'react';
import type {VerifiedTaskCandidate} from '../../../../shared/v4-types.ts';
import {ProjectVerificationEditor} from './ProjectVerificationEditor.tsx';
import {AcceptanceDigestSection} from './AcceptanceDigestSection.tsx';
import {Phase3AdvancedVerificationCard} from './Phase3AdvancedVerificationCard.tsx';
import {ProjectAcceptanceCards} from './QualityAcceptanceCard.tsx';
import type {StudioLang} from './studioLocale.ts';

export interface VerifyHtmlTabProps {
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
  readonly onMergeDelivery: () => Promise<void>;
}

export function VerifyHtmlTab({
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
      {activeSessionId ? (
        <AcceptanceDigestSection
          key={activeSessionId}
          sessionId={activeSessionId}
          language={language}
          deliveryReady={deliveryReady}
          busy={busy}
          showFullReport={showFullReport}
          onToggleFullReport={() => setShowFullReport(v => !v)}
          onConfirmDelivery={async () => {
            if (deliveryReady) {
              await onMergeDelivery();
            }
          }}
          onReturnForRevision={async () => {}}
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
                sessionId={activeSessionId}
                language={language}
                onOpenThread={id => onOpenThread?.(id)}
              />
            </>
          ) : null}

          {verificationSessionId && (
            <ProjectVerificationEditor
              key={verificationSessionId}
              sessionId={verificationSessionId}
              language={language}
              candidate={verifiedCandidate}
            />
          )}
        </div>
      ) : null}
    </div>
  );
}
