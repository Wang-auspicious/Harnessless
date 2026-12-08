import {useState, type ReactElement} from 'react';
import type {
  KernelId,
  ShipReviewBundle,
  ShipReviewFinding,
} from '../../api/v4-types.ts';
import type {VerifiedTaskCandidate} from '../../../../shared/v4-types.ts';
import {ProjectVerificationEditor} from './ProjectVerificationEditor.tsx';
import {AcceptanceDigestSection} from './AcceptanceDigestSection.tsx';
import {Phase3AdvancedVerificationCard} from './Phase3AdvancedVerificationCard.tsx';
import {ProjectAcceptanceCards} from './QualityAcceptanceCard.tsx';
import {AgentBrandIcon} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import {ALL_KERNELS, kernelLabel} from './v4-labels.ts';

export interface VerifyHtmlTabProps {
  readonly latestShip: ShipReviewBundle | null;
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
  readonly coderKernel?: KernelId;
  readonly theme: 'light' | 'dark';
  readonly language?: StudioLang;
  readonly selfApprovalBlockedMsg: string | null;
  readonly busy: boolean;
  readonly deliveryReady: boolean;
  readonly onRunShip: (opts: {
    readonly reviewDepth: 'fast' | 'standard' | 'deep';
    readonly reviewerKernel: KernelId;
    readonly policyMode: 'shadow' | 'enforced';
  }) => Promise<void>;
  readonly onApproveAndDeliver: (reviewId: string) => Promise<void>;
  readonly onMergeDelivery: () => Promise<void>;
  readonly onRejectAndPin: (reviewId: string, comment: string) => Promise<void>;
  readonly onSendFindingToTriage?: (finding: ShipReviewFinding) => void;
}

export function VerifyHtmlTab({
  latestShip,
  sessionId,
  verificationSessionId,
  verifiedCandidate,
  onOpenFileAtLine,
  onOpenDiff,
  onOpenThread,
  coderKernel = 'codex',
  theme,
  language = 'zh-CN',
  selfApprovalBlockedMsg,
  busy,
  deliveryReady,
  onRunShip,
  onApproveAndDeliver,
  onMergeDelivery,
  onRejectAndPin,
  onSendFindingToTriage,
}: VerifyHtmlTabProps): ReactElement {
  const [reviewerKernel, setReviewerKernel] = useState<KernelId>(
    coderKernel === 'claude-code' ? 'codex' : 'claude-code',
  );
  const [reviewDepth, setReviewDepth] = useState<'fast' | 'standard' | 'deep'>(
    'standard',
  );
  const [policyMode, setPolicyMode] = useState<'shadow' | 'enforced'>(
    'enforced',
  );
  const [rejectNote, setRejectNote] = useState('');
  const [showFullReport, setShowFullReport] = useState(false);

  const sameKernelConflict = reviewerKernel === coderKernel;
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
            } else if (latestShip) {
              await onApproveAndDeliver(latestShip.id);
            }
          }}
          onReturnForRevision={async note => {
            if (latestShip) {
              await onRejectAndPin(latestShip.id, note);
            }
          }}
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
          {/* Compact Three-Power Separation & Controls Bar */}
          <div className="sd-card">
            <div className="sd-power-strip">
              <div className="sd-power-actor">
                <span className="sd-power-role">Coder</span>
                <AgentBrandIcon
                  kernelId={coderKernel}
                  theme={theme}
                  size={16}
                />
                <strong>{kernelLabel(coderKernel, language)}</strong>
              </div>

              <span
                className={`sd-pill ${sameKernelConflict ? 'is-danger' : 'is-success'}`}
                title={
                  sameKernelConflict
                    ? t(
                        language,
                        '同内核冲突 — Enforced 模式将拦截 (HTTP 409)',
                        'Same-kernel conflict — Enforced mode blocks self-approval (HTTP 409)',
                      )
                    : t(
                        language,
                        '三权独立校验满足 (Coder ≠ Reviewer)',
                        'Separation verified (Coder ≠ Reviewer)',
                      )
                }
              >
                {sameKernelConflict ? '=' : '≠'}
              </span>

              <div className="sd-power-actor">
                <span className="sd-power-role">Reviewer</span>
                <AgentBrandIcon
                  kernelId={reviewerKernel}
                  theme={theme}
                  size={16}
                />
                <label className="settings-select sd-compact-select">
                  <select
                    aria-label={t(language, '独立审校内核', 'Reviewer kernel')}
                    value={reviewerKernel}
                    onChange={e =>
                      setReviewerKernel(e.target.value as KernelId)
                    }
                  >
                    {ALL_KERNELS.map(k => (
                      <option key={k} value={k}>
                        {kernelLabel(k, language)}
                      </option>
                    ))}
                  </select>
                  <CdsIcon name="CaretDownSmall" size="xs" />
                </label>
              </div>
            </div>

            <div className="sd-verify-toolbar">
              <div className="sd-verify-control-group">
                <span className="sd-verify-label">
                  {t(language, '深度', 'Depth')}
                </span>
                <div
                  className="sd-subtabs"
                  role="group"
                  aria-label={t(language, '审校深度', 'Review depth')}
                >
                  {(['fast', 'standard', 'deep'] as const).map(depth => (
                    <button
                      key={depth}
                      type="button"
                      className={reviewDepth === depth ? 'is-on' : ''}
                      onClick={() => setReviewDepth(depth)}
                    >
                      {depth === 'fast'
                        ? 'Fast'
                        : depth === 'standard'
                          ? 'Standard'
                          : 'Deep'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="sd-verify-control-group">
                <span className="sd-verify-label">
                  {t(language, '策略', 'Policy')}
                </span>
                <div
                  className="sd-subtabs"
                  role="group"
                  aria-label={t(language, '策略模式', 'Policy mode')}
                >
                  {(['enforced', 'shadow'] as const).map(mode => (
                    <button
                      key={mode}
                      type="button"
                      className={policyMode === mode ? 'is-on' : ''}
                      onClick={() => setPolicyMode(mode)}
                    >
                      {mode === 'enforced' ? 'Enforced' : 'Shadow'}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                className="sd-btn is-primary"
                style={{marginLeft: 'auto'}}
                disabled={busy}
                onClick={() =>
                  void onRunShip({reviewDepth, reviewerKernel, policyMode})
                }
              >
                <CdsIcon name="Verified" size="xs" />
                <span>{t(language, '发起独立审校', 'Run Ship Audit')}</span>
              </button>
            </div>
          </div>

          {selfApprovalBlockedMsg ? (
            <div
              className="sd-card"
              style={{
                borderColor:
                  'color-mix(in srgb, var(--mp-danger) 40%, var(--mp-rule))',
              }}
              role="alert"
            >
              <div className="sd-card-head">
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    color: 'var(--mp-danger)',
                  }}
                >
                  <CdsIcon name="LockShield" size="xs" />
                  <span>
                    {t(
                      language,
                      '物理防自批盾牌已拦截 (HTTP 409)',
                      'Anti-self-approval gate blocked request (HTTP 409)',
                    )}
                  </span>
                </span>
                <span className="sd-pill is-danger">SELF_APPROVAL_BLOCKED</span>
              </div>
              <div
                className="sd-card-body"
                style={{fontSize: 12.5, color: 'var(--mp-danger)'}}
              >
                {selfApprovalBlockedMsg}
              </div>
            </div>
          ) : null}

          {!latestShip ? (
            <div className="sd-card">
              <div className="sd-card-head">
                <span>
                  {t(
                    language,
                    '独立交叉审校流程说明',
                    'Independent Cross-Review Gate',
                  )}
                </span>
                <span className="sd-pill">{t(language, '就绪', 'Ready')}</span>
              </div>
              <div className="sd-card-body sd-verify-steps">
                <div className="sd-verify-step">
                  <span className="sd-step-num">1</span>
                  <div>
                    <strong>
                      {t(language, '防自批验证', 'Anti-Self-Approval')}
                    </strong>
                    <p>
                      {t(
                        language,
                        '确认编码与审校由不同模型或引擎承担，杜绝盲目自批。',
                        'Verifies builder and reviewer harnesses differ before merge sign-off.',
                      )}
                    </p>
                  </div>
                </div>
                <div className="sd-verify-step">
                  <span className="sd-step-num">2</span>
                  <div>
                    <strong>
                      {t(
                        language,
                        '契约与并发扫描',
                        'Contracts & Static Gates Scan',
                      )}
                    </strong>
                    <p>
                      {t(
                        language,
                        '核对 Spec 接口边界、权限范围与隔离工作区变更摘要。',
                        'Audits Spec boundary cases, suppression directives, config guards, and worktree diffs.',
                      )}
                    </p>
                  </div>
                </div>
                <div className="sd-verify-step">
                  <span className="sd-step-num">3</span>
                  <div>
                    <strong>
                      {t(
                        language,
                        '交互式验收报告',
                        'Interactive Walkthrough Report',
                      )}
                    </strong>
                    <p>
                      {t(
                        language,
                        '生成可审计 HTML 沙箱报告；发现项可一键转发至议题清单。',
                        'Generates a sandboxed HTML report; findings can be routed straight to Triage.',
                      )}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="sd-card">
                <div className="sd-card-head">
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <CdsIcon
                      name={
                        latestShip.antiSelfApprovalPassed
                          ? 'CheckCircle'
                          : 'WarningCircle'
                      }
                      size="xs"
                    />
                    <span>
                      {latestShip.antiSelfApprovalPassed
                        ? t(
                            language,
                            '独立审校校验通过 (实现与审校已分离)',
                            'Separation verified (Coder & Reviewer isolated)',
                          )
                        : t(
                            language,
                            '检测到同源角色冲突',
                            'Same-origin role conflict detected',
                          )}
                    </span>
                  </span>
                  <span
                    className={`sd-pill ${latestShip.antiSelfApprovalPassed ? 'is-success' : 'is-danger'}`}
                  >
                    {t(language, '结论:', 'Verdict:')} {latestShip.verdict}
                  </span>
                </div>
                <div
                  className="sd-card-body"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    flexWrap: 'wrap',
                    fontSize: 12,
                    color: 'var(--mp-text-secondary)',
                  }}
                >
                  <span>{t(language, '实现方:', 'Builders:')}</span>
                  {latestShip.coderKernels.map(ck => (
                    <span key={ck} className="sd-pill">
                      <AgentBrandIcon kernelId={ck} theme={theme} size={13} />
                      <span>{kernelLabel(ck, language)}</span>
                    </span>
                  ))}
                  <span>→ {t(language, '审校方:', 'Reviewer:')}</span>
                  <span className="sd-pill">
                    <AgentBrandIcon
                      kernelId={latestShip.reviewerKernel}
                      theme={theme}
                      size={13}
                    />
                    <span>
                      {kernelLabel(latestShip.reviewerKernel, language)}
                    </span>
                  </span>
                  <span className="sd-pill">
                    {t(language, '策略:', 'Policy:')}{' '}
                    {latestShip.policyMode.toUpperCase()}
                  </span>
                  <span className="sd-pill">
                    {t(language, '自动建议通过:', 'Auto-approve:')}{' '}
                    {latestShip.wouldApprove
                      ? t(language, '是', 'Yes')
                      : t(language, '否', 'No')}
                  </span>
                </div>
              </div>

              <div className="sd-card">
                <div className="sd-card-head">
                  <span>
                    {t(
                      language,
                      '沙箱交互验收报告',
                      'Sandboxed Verification Walkthrough',
                    )}
                  </span>
                  {deliveryReady && latestShip.verdict === 'passed' ? (
                    <button
                      type="button"
                      className="sd-btn"
                      disabled={busy}
                      onClick={() => void onMergeDelivery()}
                    >
                      {t(language, '合并到工作区', 'Merge into workspace')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="sd-btn is-primary"
                      disabled={busy}
                      onClick={() => void onApproveAndDeliver(latestShip.id)}
                    >
                      <CdsIcon name="Check" size="xs" />
                      <span>
                        {t(
                          language,
                          '通过并生成交付提交',
                          'Approve and create delivery',
                        )}
                      </span>
                    </button>
                  )}
                </div>

                <div
                  className="sd-card-body"
                  style={{display: 'flex', flexDirection: 'column', gap: 10}}
                >
                  <iframe
                    title={t(language, '交互验收报告', 'Verification report')}
                    className="sd-verify-iframe"
                    sandbox="allow-scripts"
                    srcDoc={latestShip.answerHtml}
                  />

                  <div className="sd-toolbar-row">
                    <input
                      type="text"
                      className="sd-input"
                      style={{flex: 1}}
                      value={rejectNote}
                      onChange={e => setRejectNote(e.target.value)}
                      placeholder={t(
                        language,
                        '若需驳回，输入修改意见并自动创建待修批注…',
                        'If rejecting, add feedback to create a blocking pin…',
                      )}
                    />
                    <button
                      type="button"
                      className="sd-btn"
                      style={{color: 'var(--mp-danger)'}}
                      disabled={busy}
                      onClick={() => {
                        const note =
                          rejectNote.trim() ||
                          t(
                            language,
                            '验收未通过，请依据审校发现项创建修复任务',
                            'Verification rejected; address audit findings before re-submitting',
                          );
                        setRejectNote('');
                        void onRejectAndPin(latestShip.id, note);
                      }}
                    >
                      {t(language, '驳回并创建修复批注', 'Reject & Pin')}
                    </button>
                  </div>
                </div>
              </div>

              {latestShip.findings.length > 0 ? (
                <div className="sd-card">
                  <div className="sd-card-head">
                    <span>
                      {t(
                        language,
                        `审校发现项 (${latestShip.findings.length})`,
                        `Audit Findings (${latestShip.findings.length})`,
                      )}
                    </span>
                  </div>
                  <table className="sd-table">
                    <thead>
                      <tr>
                        <th>{t(language, '级别', 'Severity')}</th>
                        <th>{t(language, '类别', 'Category')}</th>
                        <th>{t(language, '文件', 'File')}</th>
                        <th>{t(language, '摘要', 'Summary')}</th>
                        <th>{t(language, '处理', 'Action')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {latestShip.findings.map(f => (
                        <tr key={f.id}>
                          <td>
                            <span
                              className={`sd-pill ${f.severity === 'blocker' ? 'is-danger' : ''}`}
                            >
                              {f.severity}
                            </span>
                          </td>
                          <td>{f.category}</td>
                          <td>
                            <span
                              className="sd-pill"
                              style={{fontFamily: 'var(--mp-font-mono)'}}
                            >
                              {f.filePath}
                            </span>
                          </td>
                          <td>{f.summary}</td>
                          <td>
                            {onSendFindingToTriage ? (
                              <button
                                type="button"
                                className="sd-btn"
                                onClick={() => onSendFindingToTriage(f)}
                              >
                                {t(language, '转入议题追踪', 'Send to Triage')}
                              </button>
                            ) : (
                              <span>
                                {f.fixedBySteward
                                  ? t(language, '已自动修复', 'Fixed')
                                  : t(language, '待处理', 'Open')}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}

              {latestShip.stewardFixes.length > 0 ? (
                <div className="sd-card">
                  <div className="sd-card-head">
                    <span>
                      {t(
                        language,
                        `自动修复建议清单 (${latestShip.stewardFixes.length})`,
                        `Steward Fix Recommendations (${latestShip.stewardFixes.length})`,
                      )}
                    </span>
                  </div>
                  <div>
                    {latestShip.stewardFixes.map(fix => (
                      <div key={fix.id} className="sd-wbs-row">
                        <div className="sd-wbs-title">{fix.summary}</div>
                        <p className="sd-wbs-desc">
                          {fix.filesTouched.join(', ')} ·{' '}
                          {t(language, '回滚配方:', 'Rollback:')}{' '}
                          {fix.rollbackRecipe}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
