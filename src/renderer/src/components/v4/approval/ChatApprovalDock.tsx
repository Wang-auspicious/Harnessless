import {useState, type ReactElement} from 'react';
import type {SuperAgentAttentionItem} from '../../../../../shared/twin-checkpoint-types.ts';
import type {PendingApprovalRecord} from '../../../../../shared/command-types.ts';
import {t, type StudioLang} from '../studioLocale.ts';
import {NativeChatApprovalCard} from './NativeChatApprovalCard.tsx';
export function ChatApprovalDock({
  approvals,
  decisions,
  onOpenDecision,
  language,
  busy,
  onResolve,
}: {
  readonly approvals: readonly PendingApprovalRecord[];
  readonly decisions: readonly SuperAgentAttentionItem[];
  readonly onOpenDecision?: (item: SuperAgentAttentionItem) => void;
  readonly language: StudioLang;
  readonly busy: boolean;
  readonly onResolve?: (
    id: string,
    action: 'approve' | 'reject',
    expectedApprovalRevision: number,
  ) => Promise<boolean>;
}): ReactElement | null {
  const [selected, setSelected] = useState('');
  const requests = [
    ...approvals.map(approval => ({
      id: approval.approvalId,
      title: approval.summary,
      createdAt: approval.createdAt,
      approval,
      decision: undefined,
    })),
    ...decisions.map(decision => ({
      id: decision.id,
      title: decision.question,
      createdAt: decision.createdAt,
      approval: undefined,
      decision,
    })),
  ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const request = requests.find(item => item.id === selected) ?? requests[0];
  if (!request) return null;
  const {approval, decision} = request;
  return (
    <div className="orca-prompt" data-testid="chat-approval-dock">
      {requests.length > 1 && (
        <select
          aria-label={t(language, '待确认请求', 'Pending requests')}
          value={request.id}
          onChange={e => setSelected(e.target.value)}
        >
          {requests.map(item => (
            <option key={item.id} value={item.id}>
              {item.title}
            </option>
          ))}
        </select>
      )}
      <NativeChatApprovalCard
        key={request.id}
        title={request.title}
        detail={
          approval
            ? [
                approval.commandId,
                ...Object.entries(approval.args).map(
                  ([key, value]) => key + ': ' + JSON.stringify(value),
                ),
              ].join('\n')
            : ''
        }
        language={language}
        expiresAt={approval?.expiresAt}
        busy={busy}
        memoryKey={request.id}
        options={
          approval
            ? [
                {
                  label: t(language, '允许', 'Allow'),
                  choose: () =>
                    onResolve?.(
                      approval.approvalId,
                      'approve',
                      approval.revision,
                    ),
                },
                {
                  label: t(language, '拒绝', 'Deny'),
                  choose: () =>
                    onResolve?.(
                      approval.approvalId,
                      'reject',
                      approval.revision,
                    ),
                },
              ]
            : [
                {
                  label: t(language, '查看选项', 'Review choices'),
                  choose: () => decision && onOpenDecision?.(decision),
                },
              ]
        }
      />
    </div>
  );
}
