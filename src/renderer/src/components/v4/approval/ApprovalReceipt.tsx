import {ShieldCheck, ShieldMinus, ShieldX} from 'lucide-react';
import type {PendingApprovalRecord} from '../../../../../shared/command-types.ts';
import {t, type StudioLang} from '../studioLocale.ts';

export function ApprovalReceipt({
  approval,
  language,
}: {
  approval: PendingApprovalRecord;
  language: StudioLang;
}) {
  if (approval.status === 'pending') return null;
  const Icon =
    approval.status === 'approved'
      ? ShieldCheck
      : approval.status === 'stale'
        ? ShieldMinus
        : ShieldX;
  const who =
    approval.answeredBy === 'coordinator'
      ? t(language, '协调器', 'Coordinator')
      : t(language, '你', 'You');
  const resolution =
    approval.answeredBy === 'worker-ended'
      ? t(language, '工作线程已结束', 'Worker ended')
      : approval.status === 'expired'
        ? t(language, '等待超时', 'Expired')
        : approval.status === 'stale'
          ? t(language, '请求已失效', 'Request is stale')
          : approval.status === 'approved'
            ? t(language, `${who}已允许`, `${who} allowed`)
            : t(language, `${who}已拒绝`, `${who} denied`);
  return (
    <div className="orca-prompt" data-testid="chat-approval-receipt">
      <div className="flex min-h-6 items-start gap-1.5 text-sm leading-relaxed text-chat-foreground-faint">
        <Icon aria-hidden className="mt-[5px] size-3.5 shrink-0" />
        <span>
          {resolution} · {approval.summary}
        </span>
      </div>
      {approval.decisionNote && (
        <p className="pl-5 text-xs text-chat-foreground-faint">
          {approval.decisionNote}
        </p>
      )}
    </div>
  );
}
