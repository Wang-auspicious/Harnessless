import {useCallback, useEffect, useRef, useState} from 'react';
import type {
  QualityAcceptanceCard as Acceptance,
  QualityExecution,
  QualityFinding,
  RepairOwner,
  RecoveryRequest,
  ProjectNativeUsage,
  AcceptanceStageResult,
} from '../../../../shared/quality-acceptance.ts';
import {v4Fetch} from '../../api/v4-client.ts';
import {
  ImageCarouselLightbox,
  type LightboxImageItem,
} from './ImageCarouselLightbox.tsx';
import {MpMarkdown} from './MpMarkdown.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import './quality-acceptance-card.css';

const statusLabels: Record<Acceptance['status'], [string, string]> = {
  PASS: ['自动验证通过', 'Objective checks passed'],
  FAIL: ['测试失败', 'Tests failed'],
  BLOCKED: ['验收未通过', 'Acceptance blocked'],
  NOT_RUN: ['未执行验收', 'Acceptance pending execution'],
  REVIEW_REQUIRED: [
    '测试通过，待确认交付',
    'Tests passed, awaiting delivery approval',
  ],
  STALE: ['证据已过期', 'Evidence is stale'],
  APPROVED: ['已批准交付', 'Delivery approved'],
  RETURNED: ['已退回修改', 'Returned for revision'],
};

const ownerNames: Record<RepairOwner, [string, string]> = {
  'core-builder': ['开发', 'Development'],
  'qa-visual-verifier': ['验收', 'QA'],
  'architect-lead': ['需求与规格', 'Requirements'],
  'independent-critic': ['独立审查', 'Independent review'],
};

const stageNames: Record<AcceptanceStageResult['stage'], [string, string]> = {
  coding: ['实现', 'Implementation'],
  module: ['模块验证', 'Module'],
  integration: ['集成验证', 'Integration'],
  review: ['验收检查', 'Acceptance checks'],
  system: ['整体验收', 'Acceptance'],
};

function ReworkRows({
  rows,
  language,
}: {
  rows: readonly QualityFinding[];
  language: StudioLang;
}) {
  return (
    <ul className="acceptance-findings">
      {rows.map(issue => (
        <li key={issue.id}>
          <span>{t(language, ...ownerNames[issue.owner])}</span>
          <div>
            {issue.summary}
            <small>
              {[
                issue.requirementId,
                issue.criterionId,
                issue.suite,
                issue.test?.file,
                issue.measurementFile,
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
            {issue.verification && <code>{issue.verification.note}</code>}
          </div>
        </li>
      ))}
    </ul>
  );
}

const budgetLabels: Record<string, string> = {
  formal: '正式验收',
  recheck: '增量复核',
  infrastructure: '环境',
  protocol: '协议',
  context: '上下文',
  diagnosis: '待诊断',
  acceptance: '验收脚本',
  business: '业务',
  verification: '验证失败',
  interrupted: '中断',
  edit: '编辑',
  candidate: '已产出候选',
  blocked: '受阻',
  RECOVERY_LIMIT: '恢复额度用完',
  FORMAL_LIMIT: '正式额度用完',
  NO_PROGRESS: '连续无进展',
  TASK_LIMIT: '单卡派工特批 10 → 11',
  RETURN_REGRESSION: '仅修复退回后的浏览器回归',
  TEST_EXTENSION: '只追加测试并增量复核',
  REVIEW_RECOVERY: '同一候选只读复核',
  REPORT_REVISION: '补充独立 QA 报告',
  report: '报告复核',
  REPLAY_LIMIT: '原提案复测特批 10 → 11',
  MANUAL_DIAGNOSIS: '需要人工诊断',
  REVISION_LIMIT: '修订额度用完',
};
function budgetText(
  counts: Readonly<Record<string, number>>,
  language: StudioLang,
) {
  return Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(
      ([key, count]) =>
        t(language, budgetLabels[key] ?? key, key) + ' ' + count,
    )
    .join(' · ');
}

function sliceUtf16Safe(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  const sliced = value.slice(0, maxLength);
  const lastCode = sliced.charCodeAt(sliced.length - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    return sliced.slice(0, -1);
  }
  return sliced;
}

function RecoveryCard({
  request: r,
  language,
  refresh,
}: {
  request: RecoveryRequest;
  language: StudioLang;
  refresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [note, setNote] = useState('');
  const requireNote = !!(
    r.reviewRecovery ||
    r.regression ||
    r.extension ||
    r.reportRevision ||
    r.replay?.test
  );
  // Matches run-acceptance.ts grantRecovery limits: 400 chars for thread repair notes, 500 chars for authorization references.
  const noteMaxLength = requireNote || r.replay ? 500 : 400;
  const noteLength = note.length;
  const remainingChars = Math.max(0, noteMaxLength - noteLength);
  const isAtLimit = remainingChars === 0;
  const isNearLimit = !isAtLimit && remainingChars <= 40;
  const label = (key: string) => t(language, budgetLabels[key] ?? key, key);
  async function grant() {
    if (busy || done || !window.harnessless?.grantRecovery) return;
    setBusy(true);
    try {
      const {notified} = await window.harnessless.grantRecovery({
        ...r,
        note: requireNote || r.replay || r.threadId ? note.trim() : undefined,
      });
      setDone(true);
      if (notified) await refresh();
      else
        setError(
          t(
            language,
            '额度已保留，管家未收到通知。可在原会话继续。',
            'Grant saved. Resume in the original session.',
          ),
        );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="quality-acceptance-card" data-testid="recovery-grant">
      <header>
        <strong>{r.title}</strong>
        <span>
          {r.reportRevision?.interruption
            ? t(language, '只读双审中断', 'Read-only review interrupted')
            : r.reportRevision?.citationReview
              ? t(
                  language,
                  '原报告只读双审',
                  'Read-only review of the original report',
                )
              : r.entryLink
                ? t(language, '入口未加载后续模块', 'Missing module imports')
                : r.replay?.test
                  ? t(language, '原测试提案复测', 'Replay saved tests') +
                    ' ' +
                    (r.replay.test.attempt - 1) +
                    ' → ' +
                    r.replay.test.attempt
                  : label(r.limit)}
        </span>
      </header>
      <p>
        <code>{r.project}</code>
      </p>
      <p>{r.failure}</p>
      <p>
        {budgetText(r.counts, language)} ·{' '}
        {t(language, '有效候选', 'Distinct candidates')} {r.candidates}
      </p>
      <p>
        {r.reviewRecovery?.coverage
          ? t(
              language,
              '仅复核同一候选的跨套件覆盖问题，并检查剩余批次。保留已通过批次和原失败。每批须有依据，最多纠正一次格式。其他额度不变。',
              'Recheck the disputed test coverage and remaining batches on this revision only. Preserve prior approvals and failures. Require evidence and allow one correction per batch. No other budget changes.',
            )
          : r.reviewRecovery
            ? t(
                language,
                '原审校没有提供可核验的依据。仅允许对同一候选再审一次。每批都要提供证据，同批最多纠正一次格式。保留原失败及其他额度。',
                'One read-only review of the same revision after a protocol failure. Require evidence for every batch and at most one format correction per batch. Preserve the failure and all other limits.',
              )
            : r.extension?.nodeGap
              ? t(
                  language,
                  `仅给原卡第 ${r.extension.nodeGap.attempt} 次派工和一次节点返工。只向指定文件补测，保留原 ${r.extension.nodeGap.passed} 项及全部断言。仅为新版本各做一次增量审校、系统测试、独立报告和双审。拒收即停。`,
                  `One original-card dispatch (#${r.extension.nodeGap.attempt}) and node repair. Append only, retaining all ${r.extension.nodeGap.passed} cases and every assertion. One incremental review, system run, independent report and review pair on the new revision only. Stop on refusal.`,
                )
              : r.extension?.continuation
                ? t(
                    language,
                    '只续修独立对照失败的原提案一次。集成前必须通过原浏览器套件和全部交互对照。原审校、系统测试和其他任务均不追加。',
                    'Continue the saved edit once. Require every original browser and interaction check before integration. Preserve all other limits.',
                  )
                : r.extension?.paired?.source && r.regression?.comparison
                  ? t(
                      language,
                      `先复现失败，限原实现文件修订一次。集成前须通过原 ${r.extension.paired.source.passed} 项浏览器测试和 ${r.regression.comparison.total} 项交互对照。仅对新候选增量审校一次，保留测试卡和其他额度。`,
                      `Reproduce first. One source edit and one recheck of the new candidate. All ${r.extension.paired.source.passed} browser and ${r.regression.comparison.total} interaction checks must pass before integration. Preserve the test card and all other limits.`,
                    )
                  : r.regression?.comparison
                    ? t(
                        language,
                        `先由宿主在当前版本复现交互失败。只允许原卡修复一次指定文件。集成前原浏览器套件和独立交互对照 ${r.regression.comparison.total} 项均须通过。保留全部断言和下游额度。`,
                        `Reproduce the interaction failure on this revision. Allow one fix to this file. All original browser cases and ${r.regression.comparison.total} independent checks must pass before integration. Preserve assertions and downstream budgets.`,
                      )
                    : r.regression
                      ? t(
                          language,
                          '先由宿主在隔离副本复现原套件失败。只允许原卡修复一次指定文件，原套件通过后才能继续下游卡。保留全部断言和验收额度。',
                          'One correction on the returned implementation file. The original browser suite must pass before the next task. No change to assertions or downstream budgets.',
                        )
                      : r.reportRevision?.interruption
                        ? t(
                            language,
                            `宿主退出中断了两个只读会话，均未收到结论。仅用原报告和相同的 ${(r.reportRevision.citationReview?.images ?? 0) + (r.reportRevision.citationReview?.comparison?.images ?? 0)} 张图补一次只读双审。保留中断记录，不重写报告、不派工、不重跑系统测试。`,
                            'Both read-only sessions ended during shutdown without a verdict. Recover once with the same report and images. Preserve the interruption. No changes, dispatch or system run.',
                          )
                        : r.reportRevision?.citationReview?.comparison
                          ? t(
                              language,
                              `在原 ${r.reportRevision.citationReview.images} 张系统截图外，附上同一候选的 ${r.reportRevision.citationReview.comparison.images} 张独立对照图。只读 QA 与审校各一次。原报告及拒收保持不变，不派工、不重跑测试。`,
                              `Add ${r.reportRevision.citationReview.comparison.images} comparison images of the same candidate alongside ${r.reportRevision.citationReview.images} system images. One fresh QA and critic pair. Preserve the report and refusal. No dispatch or rerun.`,
                            )
                          : r.reportRevision?.citationReview
                            ? t(
                                language,
                                `仅对原候选、原报告和原 ${r.reportRevision.citationReview.images} 张截图各开一个全新的 QA 和审校会话。保留拒收，不改写报告、不派工、不重跑系统验收。`,
                                `One fresh QA session and one critic session for the unchanged candidate, report and ${r.reportRevision.citationReview.images} original images. Keep the refusal. No new report, dispatch or system run.`,
                              )
                            : r.reportRevision?.browserCheck
                              ? t(
                                  language,
                                  `本次补证含 ${r.reportRevision.browserCheck.total} 项同版本只读浏览器检查。独立 QA 补充报告后，两个新会话各自复核原拒收。保留系统记录，不派开发。`,
                                  `Include ${r.reportRevision.browserCheck.total} read-only observations of this revision in one QA addendum and one fresh review pair. Keep the original system results. No new development dispatch.`,
                                )
                              : r.reportRevision
                                ? t(
                                    language,
                                    '仅用现有系统实测和截图补充一次 QA 报告，再由新会话独立双审一次。保留原报告和拒收记录，不改候选、不增派工或系统验收。',
                                    'One QA addendum using the archived run and images, followed by one fresh independent pair. Preserve all refusals. No code change, dispatch or system run.',
                                  )
                                : r.extension
                                  ? t(
                                      language,
                                      '只允许原卡在指定测试文件末尾追加一次，修改后增量审校一次。保留原断言、业务代码和系统测试额度。',
                                      'Allow one append to this test and one independent recheck of the new revision. Preserve earlier assertions, production code and the system test budget.',
                                    )
                                  : r.entryLink
                                    ? t(
                                        language,
                                        `仅授权 ${r.entryLink.ownerCode} 在 ${r.entryLink.entry} 加载 ${r.entryLink.modules.join('、')}。通过验证后恢复 ${r.entryLink.code} 一次。保留原任务范围和全部测试。`,
                                        `Allow ${r.entryLink.ownerCode} to load ${r.entryLink.modules.join(', ')} in ${r.entryLink.entry} only. Resume ${r.entryLink.code} once after verification. Keep all scopes and tests.`,
                                      )
                                    : r.replay?.test
                                      ? t(
                                          language,
                                          '仅重放本次静态检查拒收的测试提案，不再调用开发模型。必须重新执行原检查和测试。失败即停止，原失败记录、断言和其他额度保持不变。',
                                          'Replay only the saved test proposal rejected by the static check. No developer call. Rerun all checks and stop on failure. Preserve failures, assertions and all other budgets.',
                                        )
                                      : r.replay
                                        ? t(
                                            language,
                                            r.replay.browserTest
                                              ? '宿主会在临时目录提供 Playwright，原样复测已保存的代码和界面测试。仅执行一次，保留原断言、失败记录和独立验收。'
                                              : '仅原样复测已保存的第 9 次提案。第 10 次未启动开发，保留失败记录。此次不调用开发模型，仍须通过全部验证和独立验收。',
                                            r.replay.browserTest
                                              ? 'Provide Playwright in an isolated directory and rerun the saved code and UI tests unchanged once. Keep all assertions, failure records and independent checks.'
                                              : 'Replay the saved ninth proposal unchanged. Dispatch ten did not start a worker. Keep both failures and every check. No new developer model call.',
                                          )
                                        : r.limit === 'TASK_LIMIT'
                                          ? t(
                                              language,
                                              '此卡已派工 10 次。仅允许原任务再派工 1 次，使用已有修订余额。工作流上限和全部检查不变。',
                                              'This task has used 10 dispatches. Allow one more using the remaining revision budget. All workflow limits and checks still apply.',
                                            )
                                          : t(
                                              language,
                                              '仅追加本任务一次机会，继续原有检查和审批。',
                                              'One attempt on this task only. All checks and approvals still apply.',
                                            )}{' '}
        {label(r.lane)} ·{' '}
        {t(language, '距硬上限剩余', 'Capacity before hard limit')}{' '}
        {r.remaining}
      </p>
      <details>
        <summary>{t(language, '授权范围', 'Scope')}</summary>
        <pre>
          {[
            r.workflowId,
            r.runId,
            r.taskId,
            r.threadId,
            r.dispatchId,
            ...(r.extension
              ? [
                  r.extension.evidenceId,
                  r.extension.issueId,
                  r.extension.criterionId,
                  r.extension.threadId,
                  r.extension.taskId,
                  r.extension.dispatchId,
                  r.extension.revision,
                  r.extension.tree,
                  r.extension.file,
                  ...(r.extension.nodeGap
                    ? [
                        r.extension.nodeGap.receipt,
                        r.extension.nodeGap.digest,
                        r.extension.nodeGap.systemDispatch,
                        r.extension.reviewDispatch,
                        r.extension.nodeGap.suite,
                        ...r.extension.nodeGap.criteria,
                      ]
                    : []),
                  ...(r.extension.continuation
                    ? [
                        r.extension.continuation.worker,
                        r.extension.continuation.revision,
                        r.extension.continuation.tree,
                        r.extension.continuation.logDigest,
                        r.extension.continuation.digest,
                      ]
                    : []),
                  ...(r.extension.paired
                    ? [
                        t(
                          language,
                          '仅一次派工及节点返工',
                          'One dispatch and node repair',
                        ) +
                          ' #' +
                          r.extension.paired.attempt,
                        r.extension.paired.returnId,
                        r.extension.paired.receiptHash,
                      ]
                    : []),
                ]
              : []),
            r.reviewRecovery?.coverage?.criterionId,
            r.reviewRecovery?.coverage?.assigned,
            r.reviewRecovery?.coverage?.browser,
            r.reviewRecovery?.coverage?.issueId,
            r.reviewRecovery?.evidenceId,
            r.reviewRecovery?.returnId,
            r.reviewRecovery?.revision,
            r.reviewRecovery?.tree,
            r.reviewRecovery?.digest,
            r.regression?.dispatchId,
            r.regression?.evidenceId,
            r.regression?.revision,
            r.regression?.tree,
            r.regression?.file,
            r.regression?.digest,
            r.regression?.comparison?.suite,
            r.reportRevision?.code,
            r.reportRevision?.rejected,
            r.reportRevision?.evidenceId,
            r.reportRevision?.revision,
            r.reportRevision?.tree,
            r.reportRevision?.report,
            r.reportRevision?.interruption,
            r.reportRevision?.citationReview?.digest,
            r.reportRevision?.citationReview?.comparison?.digest,
            r.reportRevision?.browserCheck?.suite,
            r.reportRevision?.browserCheck?.digest,
            r.entryLink?.ownerThreadId,
            r.entryLink?.ownerDispatchId,
            r.entryLink?.base,
            r.entryLink?.digest,
            r.replay?.test?.eventId,
            r.replay?.test?.evidenceId,
            r.replay?.test?.base,
            r.replay?.test?.sha256,
            r.replay?.dispatchId,
            r.replay?.workerId,
            r.replay?.tree,
            r.replay?.digest,
            ...(r.replay?.files ?? []),
          ]
            .filter(Boolean)
            .join('\n')}
        </pre>
      </details>
      {!done && !r.entryLink && (requireNote || r.replay || r.threadId) && (
        <label>
          {requireNote
            ? t(
                language,
                '授权依据（必填）',
                'Authorization reference (required)',
              )
            : r.replay
              ? t(
                  language,
                  '授权依据（可选）',
                  'Authorization reference (optional)',
                )
              : t(
                  language,
                  '给开发 Bot 的续修说明（可选）',
                  'Repair notes for the developer (optional)',
                )}
          <textarea
            rows={2}
            maxLength={noteMaxLength}
            placeholder={
              requireNote || r.replay
                ? undefined
                : t(
                    language,
                    '补充本次失败的复现步骤或诊断结果，原授权范围不变。',
                    'Share reproduction steps or findings for this attempt. The authorized scope stays the same.',
                  )
            }
            value={note}
            onChange={e =>
              setNote(sliceUtf16Safe(e.target.value, noteMaxLength))
            }
            disabled={busy || done}
          />
          <div
            data-testid="recovery-note-counter"
            aria-live={isNearLimit || isAtLimit ? 'polite' : undefined}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '0.5rem',
              marginBlockStart: '0.25rem',
              fontSize: '0.75rem',
              color: isAtLimit
                ? 'var(--ws-coral)'
                : isNearLimit
                  ? 'var(--ws-amber)'
                  : 'var(--ws-ink-muted)',
            }}
          >
            <span>
              {isAtLimit
                ? t(
                    language,
                    `已达上限（最多 ${noteMaxLength} 字）`,
                    `Character limit reached (max ${noteMaxLength})`,
                  )
                : isNearLimit
                  ? t(
                      language,
                      `还可输入 ${remainingChars} 字`,
                      `${remainingChars} characters left`,
                    )
                  : t(
                      language,
                      `剩余 ${remainingChars} 字`,
                      `${remainingChars} remaining`,
                    )}
            </span>
            <span style={{fontFamily: 'var(--font-mono)'}}>
              {noteLength} / {noteMaxLength}
            </span>
          </div>
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="quality-acceptance-actions">
        <button
          type="button"
          className="sd-btn"
          disabled={
            !window.harnessless?.grantRecovery ||
            busy ||
            done ||
            noteLength > noteMaxLength ||
            (requireNote && !note.trim())
          }
          onClick={() => void grant()}
        >
          {done
            ? t(language, '已追加', 'Granted')
            : r.reviewRecovery
              ? t(language, '仅授权一次只读复核', 'Allow one read-only review')
              : r.extension?.continuation
                ? t(
                    language,
                    '仅续修原提案一次',
                    'Continue the saved proposal once',
                  )
                : r.regression
                  ? t(
                      language,
                      '仅授权一次回归修复',
                      'Allow one regression fix',
                    )
                  : r.reportRevision?.interruption
                    ? t(
                        language,
                        '仅恢复中断的只读双审一次',
                        'Recover the interrupted pair once',
                      )
                    : r.reportRevision?.citationReview?.comparison
                      ? t(
                          language,
                          '仅授权带对照图只读双审一次',
                          'Allow one review pair with comparison images',
                        )
                      : r.reportRevision?.citationReview
                        ? t(
                            language,
                            '仅授权原报告只读双审一次',
                            'Allow one read-only review pair',
                          )
                        : r.reportRevision
                          ? t(
                              language,
                              '仅授权补充报告和双审各一次',
                              'Allow one addendum and one review pair',
                            )
                          : r.extension
                            ? t(
                                language,
                                '仅授权补测和复核各一次',
                                'Allow one test append and one recheck',
                              )
                            : r.entryLink
                              ? t(
                                  language,
                                  '授权原任务补接入口并继续',
                                  'Allow entry repair and resume',
                                )
                              : r.replay
                                ? t(
                                    language,
                                    '仅授权原样复测一次',
                                    'Allow one unchanged replay',
                                  )
                                : r.limit === 'TASK_LIMIT'
                                  ? t(
                                      language,
                                      '仅授权第 11 次派工',
                                      'Allow dispatch 11 only',
                                    )
                                  : t(
                                      language,
                                      '授权一次并继续',
                                      'Allow one attempt and resume',
                                    )}
        </button>
      </div>
    </section>
  );
}

function UsageDetails({
  usage,
  language,
}: {
  usage: ProjectNativeUsage;
  language: StudioLang;
}) {
  const unknown = t(language, '未知', 'Unknown');
  const total = usage.rows.reduce((n, r) => n + r.attempts, 0);
  const format = (n: number | null) =>
    n === null ? unknown : n.toLocaleString();
  return (
    <section
      className="quality-acceptance-card"
      data-testid="project-native-usage"
    >
      <header>
        <strong>
          {t(language, '项目原生模型用量', 'Project model usage')}
        </strong>
        <span>
          {total} / {format(usage.limits.attempts)}{' '}
          {t(language, '次调用', 'calls')}
        </span>
      </header>
      <p>
        {t(
          language,
          '输入包含缓存，推理计入输出。部分回执仅显示已知值和样本数，调用耗时含工具等待。',
          'Input includes cache, output includes reasoning. Partial figures show known totals and sample counts. Duration includes tool waits.',
        )}
      </p>
      {usage.limits.tokens > 0 && (
        <p>
          {t(language, 'Token 准入上限', 'Token admission limit')}{' '}
          {format(usage.limits.tokens)}
        </p>
      )}
      {usage.rows.map(r => {
        const metric = (value: number | null, n: number) =>
          format(value) +
          (value !== null && n < r.attempts
            ? ' (' + n + '/' + r.attempts + ')'
            : '');
        return (
          <details key={JSON.stringify([r.role, r.cli, r.model])}>
            <summary>
              {r.role} · {r.cli} · {r.model ?? unknown} · {r.attempts}{' '}
              {t(language, '次', 'calls')}
            </summary>
            <p>
              {t(language, '已核实模型', 'Attested model')} {r.attested}/
              {r.attempts} · {t(language, '失败', 'Failed')} {r.failed} ·{' '}
              {t(language, '未结算', 'Unsettled')} {r.unsettled} ·{' '}
              {t(language, '供应商重试', 'Provider retries')}{' '}
              {format(r.providerRetries)}
            </p>
            <p>
              {t(language, '输入', 'Input')}{' '}
              {metric(r.inputTokens, r.withInput)} ·{' '}
              {t(language, '缓存命中', 'Cached')}{' '}
              {metric(r.cachedTokens, r.withCache)} ·{' '}
              {t(language, '输出', 'Output')}{' '}
              {metric(r.outputTokens, r.withOutput)} ·{' '}
              {t(language, '推理', 'Reasoning')}{' '}
              {metric(r.reasoningTokens, r.withReasoning)}
            </p>
            <p>
              {t(language, '累计耗时', 'Duration')}{' '}
              {r.milliseconds === null
                ? unknown
                : (r.milliseconds / 1000).toFixed(1) + ' s'}{' '}
              · {t(language, '费用', 'Cost')}{' '}
              {r.costUSD === null ? unknown : 'USD ' + r.costUSD}
            </p>
          </details>
        );
      })}
    </section>
  );
}

export function ProjectAcceptanceCards({
  sessionId,
  showUsage = false,
  language,
  onOpenThread,
}: {
  readonly sessionId: string;
  readonly showUsage?: boolean;
  readonly language: StudioLang;
  readonly onOpenThread: (id: string) => void;
}) {
  const root = `/api/v4/sessions/${encodeURIComponent(sessionId)}/quality-acceptance`;
  const [usage, setUsage] = useState<ProjectNativeUsage>();
  const [requests, setRequests] = useState<RecoveryRequest[]>([]);
  const [cards, setCards] = useState<readonly Acceptance[]>([]);
  const [error, setError] = useState('');
  const requestVersion = useRef(0);
  const refresh = useCallback(async () => {
    const version = ++requestVersion.current;
    try {
      const data = await v4Fetch<{
        cards: Acceptance[];
        requests?: RecoveryRequest[];
        usage?: ProjectNativeUsage;
      }>(root + (showUsage ? '?usage=1' : ''));
      if (version !== requestVersion.current) return;
      setUsage(data.usage);
      setCards(data.cards);
      setRequests(
        (data.requests ?? []).filter(item => item.sessionId === sessionId),
      );
      setError('');
    } catch (error) {
      if (version === requestVersion.current)
        setError(error instanceof Error ? error.message : String(error));
    }
  }, [root, sessionId, showUsage]);
  useEffect(() => {
    void refresh();
    const whenVisible = () => {
      if (!document.hidden) void refresh();
    };
    const clock = window.setInterval(whenVisible, 15_000);
    window.addEventListener('focus', whenVisible);
    document.addEventListener('visibilitychange', whenVisible);
    return () => {
      requestVersion.current++;
      window.clearInterval(clock);
      window.removeEventListener('focus', whenVisible);
      document.removeEventListener('visibilitychange', whenVisible);
    };
  }, [refresh]);
  const [showOlder, setShowOlder] = useState(false);
  if (!requests.length && !cards.length && !error && !usage?.rows.length)
    return null;
  const primaryCards = cards.filter(
    (card, i) =>
      i === cards.findIndex(c => c.workflowId === card.workflowId) ||
      card.status === 'REVIEW_REQUIRED',
  );
  const primaryIds = new Set(primaryCards.map(c => c.taskId));
  const olderCards = cards.filter(c => !primaryIds.has(c.taskId));
  return (
    <div className="quality-acceptance-stack">
      {error ? <p role="alert">{error}</p> : null}
      {requests
        .filter(r => r.sessionId === sessionId)
        .map(request => (
          <RecoveryCard
            key={
              request.reportRevision?.interruption ??
              request.reportRevision?.rejected ??
              request.dispatchId
            }
            request={request}
            language={language}
            refresh={refresh}
          />
        ))}
      {primaryCards.map(card => (
        <AcceptanceCard
          key={JSON.stringify([sessionId, card.taskId, card.evidence?.id])}
          card={card}
          root={root}
          sessionId={sessionId}
          language={language}
          onOpenThread={onOpenThread}
          refresh={refresh}
        />
      ))}
      {usage?.rows.length ? (
        <UsageDetails language={language} usage={usage} />
      ) : null}
      {olderCards.length > 0 ? (
        <div className="quality-acceptance-older">
          <button
            type="button"
            className="quality-acceptance-older-toggle"
            onClick={() => setShowOlder(prev => !prev)}
          >
            {showOlder
              ? t(
                  language,
                  `收起历史验收记录 (${olderCards.length})`,
                  `Hide older acceptance runs (${olderCards.length})`,
                )
              : t(
                  language,
                  `历史验收记录 (${olderCards.length} 条)`,
                  `Older acceptance runs (${olderCards.length})`,
                )}
          </button>
          {showOlder
            ? olderCards.map(card => (
                <AcceptanceCard
                  key={JSON.stringify([
                    sessionId,
                    card.taskId,
                    card.evidence?.id,
                  ])}
                  card={card}
                  root={root}
                  sessionId={sessionId}
                  language={language}
                  onOpenThread={onOpenThread}
                  refresh={refresh}
                />
              ))
            : null}
        </div>
      ) : null}
    </div>
  );
}

function AcceptanceCard({
  card,
  root,
  sessionId,
  language,
  onOpenThread,
  refresh,
}: {
  readonly card: Acceptance;
  readonly root: string;
  readonly sessionId: string;
  readonly language: StudioLang;
  readonly onOpenThread: (id: string) => void;
  readonly refresh: () => Promise<void>;
}) {
  const defaultCollapsed = card.status !== 'REVIEW_REQUIRED';
  const [collapsed, setCollapsed] = useState<boolean>(defaultCollapsed);
  const [userToggledCollapse, setUserToggledCollapse] = useState(false);
  useEffect(() => {
    if (!userToggledCollapse) {
      setCollapsed(defaultCollapsed);
    }
  }, [defaultCollapsed, userToggledCollapse]);
  const [feedback, setFeedback] = useState('');
  const [selected, setSelected] = useState(new Map<string, string>());
  const [returning, setReturning] = useState(false);
  const [extend, setExtend] = useState(false);
  const [authorization, setAuthorization] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [doc, setDoc] = useState<{name: string; content: string} | null>(null);
  const [historyReport, setHistoryReport] = useState<QualityExecution | null>(
    null,
  );
  const [gallery, setGallery] = useState<{
    evidenceId: string;
    images: LightboxImageItem[];
    index: number;
  } | null>(null);
  const evidence = historyReport ?? card.evidence;
  const progress = !historyReport && card.returnProgress;
  const waitingNodes = card.pendingNodes?.filter(
    code => !card.failedNodes?.some(node => node.code === code),
  );
  const historical =
    !!historyReport || card.status === 'RETURNED' || card.status === 'STALE';
  const ready =
    !historyReport &&
    card.status === 'REVIEW_REQUIRED' &&
    Boolean(window.harnessless?.resolveQualityAcceptance);
  const options = card.criteria
    .filter(c => card.returnableCriteria?.includes(c.id))
    .map(c => ({...c, taskId: card.returnTaskCodes?.[c.id] ?? c.taskId}));
  const canReturn =
    ready ||
    (!historyReport &&
      options.length > 0 &&
      card.status === 'BLOCKED' &&
      Boolean(window.harnessless?.resolveQualityAcceptance));
  const observations = [...selected].map(([criterionId, observation]) => ({
    criterionId,
    observation,
  }));
  const offer = card.returnAllowance;
  const nodes =
    offer?.nodes.filter(n =>
      options.some(c => c.taskId === n.code && selected.has(c.id)),
    ) ?? [];
  const extra = nodes.filter(n => n.extraNodeRepair);
  const scoped = offer?.nodes.some(n => n.restriction);
  const canExtend =
    !!offer &&
    selected.size > 0 &&
    nodes.length === selected.size &&
    (!scoped || nodes.length === offer.nodes.length) &&
    extra.length <= 1;
  const returnLength = observations.reduce(
    (n, o) => n + o.observation.length,
    0,
  );
  const cases = evidence?.reports.flatMap(item => item.report.cases) ?? [];
  const objective = card.criteria.filter(
    item => item.required && item.kind !== 'human_visual',
  );
  const findings = historyReport
    ? (historyReport.findings ?? [])
    : (card.stages?.flatMap(s => s.findings) ?? evidence?.findings ?? []);
  const open = findings.filter(f => !f.verification);
  const verified = findings.filter(f => f.verification);
  const criterionStatus = (id: string) => {
    const results =
      evidence?.reports
        .filter(s => Object.hasOwn(s.report.acceptance, id))
        .map(s => s.report.acceptance[id]) ?? [];
    const measured = evidence?.measurements?.find(m => m.criterionId === id);
    if (measured?.decision === 'FAIL') return 'failed';
    if (measured?.decision === 'BLOCKED') return 'not_run';
    if (results.includes('failed')) return 'failed';
    if (results.includes('skipped')) return 'skipped';
    if (!results.length || results.includes('not_run')) return 'not_run';
    return 'passed';
  };
  const passed = (id: string) => criterionStatus(id) === 'passed';

  async function act(action: 'approve' | 'return') {
    if (
      busy ||
      !(action === 'return' ? canReturn : ready) ||
      !evidence ||
      !window.harnessless?.resolveQualityAcceptance
    )
      return;
    setBusy(true);
    setError('');
    try {
      await window.harnessless.resolveQualityAcceptance({
        sessionId,
        taskId: card.taskId,
        evidenceId: evidence.id,
        action,
        note: feedback,
        ...(action === 'return' &&
          canExtend &&
          extend &&
          offer && {allowance: {...offer, nodes, note: authorization}}),
        ...(action === 'return' && observations.length ? {observations} : {}),
      });
      setReturning(false);
      setSelected(new Map());
      setExtend(false);
      setAuthorization('');
      setFeedback('');
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  async function viewDoc(name: 'test.md' | 'evidence.md') {
    setError('');
    try {
      const result = await v4Fetch<{content: string}>(
        `${root}/${card.taskId}/${name}`,
      );
      setDoc({name, content: result.content});
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  }

  async function viewAttempt(id: string) {
    try {
      setHistoryReport(
        await v4Fetch<QualityExecution>(`${root}/${id}/report.json`),
      );
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  }

  async function viewGallery(index: number) {
    if (!evidence) return;
    if (gallery?.evidenceId === evidence.id) {
      setGallery({...gallery, index});
      return;
    }
    setError('');
    try {
      const images = await Promise.all(
        evidence.files
          .filter(file => file.mediaType === 'image/png')
          .map(async file => {
            const response = await v4Fetch<{base64: string; mediaType: string}>(
              `${root}/${evidence.id}/${file.index}`,
            );
            return {
              src: `data:image/png;base64,${response.base64}`,
              alt: [file.name, ...file.criteria].join(' · '),
              fileName: file.name.split('/').at(-1),
            };
          }),
      );
      setGallery({images, index, evidenceId: evidence.id});
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <section
      className={`quality-acceptance-card${collapsed ? ' is-collapsed' : ''}`}
      data-task-id={card.taskId}
      data-status={card.status}
      aria-label={t(language, '候选验收', 'Candidate acceptance')}
    >
      <header>
        <div className="quality-acceptance-title-group">
          <strong>
            {t(language, '候选验收', 'Candidate acceptance')} · {card.project}
          </strong>
          {open.length > 0 && (
            <span className="acceptance-pending-count">
              {t(language, `${open.length} 项待复验`, `${open.length} open`)}
            </span>
          )}
          {progress && (
            <span className="acceptance-pending-count">
              {t(language, '返工已集成', 'Repairs integrated')}{' '}
              {progress.integrated}/{progress.total}
              {progress.code && (
                <>
                  {' '}
                  · {progress.code}{' '}
                  {progress.state === 'needs_regression'
                    ? t(
                        language,
                        '缺少上游浏览器回归通过记录',
                        'Upstream browser check unverified',
                      )
                    : progress.state === 'running'
                      ? t(language, '修订中', 'In progress')
                      : progress.state === 'blocked'
                        ? t(language, '已暂停', 'Blocked')
                        : t(language, '待修订', 'Pending')}
                </>
              )}
            </span>
          )}
          {!historical && verified.length > 0 && (
            <span>
              {t(
                language,
                `${verified.length} 项已核销`,
                `${verified.length} verified`,
              )}
            </span>
          )}
          {collapsed && evidence?.revision && (
            <code>{evidence.revision.slice(0, 12)}</code>
          )}
          {collapsed && !historical && cases.length > 0 && !open.length && (
            <span>
              {cases.filter(c => c.status === 'passed').length}/{cases.length}{' '}
              {t(language, '项通过', 'passed')}
            </span>
          )}
        </div>
        <div className="quality-acceptance-header-right">
          {(!open.length || card.status !== 'BLOCKED') && (
            <span role="status">
              {waitingNodes?.length && !card.failedNodes?.length
                ? t(language, '等待节点双审', 'Awaiting independent reviews')
                : t(language, ...statusLabels[card.status])}
            </span>
          )}
          <button
            type="button"
            className="quality-acceptance-collapse-btn"
            data-testid="quality-acceptance-toggle"
            aria-expanded={!collapsed}
            onClick={() => {
              setUserToggledCollapse(true);
              setCollapsed(prev => !prev);
            }}
          >
            {collapsed
              ? t(language, '展开', 'Expand')
              : t(language, '收起', 'Collapse')}
          </button>
        </div>
      </header>
      {collapsed ? null : (
        <>
          {historyReport && (
            <div className="quality-acceptance-actions">
              <span>
                {t(language, '执行报告', 'Execution report')} ·{' '}
                {historyReport.decision}
              </span>
              <button
                className="sd-btn"
                type="button"
                onClick={() => setHistoryReport(null)}
              >
                {t(language, '返回验收', 'Back to acceptance')}
              </button>
            </div>
          )}
          {open.length > 0 && <ReworkRows rows={open} language={language} />}
          {verified.length > 0 && (
            <details>
              <summary>
                {t(language, '复验证据', 'Resolution evidence')}
              </summary>
              <ReworkRows rows={verified} language={language} />
            </details>
          )}
          {!historyReport && historical && evidence && (
            <p>
              {t(
                language,
                '以下为历史实测，不能用于当前候选交付。',
                'Past checks cannot authorize delivery of the current candidate.',
              )}
            </p>
          )}
          {!historyReport &&
            card.failedNodes?.map(node => (
              <details key={node.code} open>
                <summary>
                  {t(language, '节点验收未通过', 'Node acceptance failed')} ·{' '}
                  {node.code}
                </summary>
                <p>{node.reason}</p>
              </details>
            ))}
          {!historyReport && waitingNodes?.length ? (
            <p>
              {t(
                language,
                '等待当前候选的任务测试通过',
                'Waiting for task tests to pass',
              )}{' '}
              · {waitingNodes.join(', ')}
            </p>
          ) : null}
          {!historyReport && card.requirementTrace && (
            <details>
              <summary>{t(language, '原始需求追溯', 'Source trace')}</summary>
              <pre>{card.requirementTrace}</pre>
            </details>
          )}
          {!historyReport && !!card.stages?.length && (
            <details>
              <summary>
                {t(language, '各阶段结果', 'Stage results')} ·{' '}
                {card.stages.filter(s => s.decision === 'PASS').length}/
                {card.stages.length}
              </summary>
              <ul className="acceptance-stage-list">
                {card.stages.map(stage => (
                  <li key={stage.taskId}>
                    <span>
                      {stage.suite?.replace(/^@integration\//, '') ||
                        t(language, ...stageNames[stage.stage])}
                    </span>
                    <span>
                      {stage.decision === 'REVIEW_REQUIRED'
                        ? t(language, '待复核', 'Needs review')
                        : t(language, ...statusLabels[stage.decision])}
                    </span>
                    {stage.budget && (
                      <span>
                        {budgetText(stage.budget.used, language)}
                        {stage.decision !== 'PASS' &&
                          stage.evidenceId &&
                          stage.budget.reason === 'RESOURCE_LIMIT' &&
                          ' · ' +
                            (stage.budget.remaining.workflow === 0
                              ? t(
                                  language,
                                  '工作流派工已到上限',
                                  'Workflow limit reached',
                                )
                              : t(
                                  language,
                                  '此阶段派工已到上限',
                                  'Stage limit reached',
                                ))}
                      </span>
                    )}
                    {stage.evidenceId && (
                      <button
                        type="button"
                        className="sd-btn"
                        onClick={() => void viewAttempt(stage.evidenceId!)}
                      >
                        {t(language, '查看依据', 'Evidence')}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {!!evidence?.reports.length && (
            <p>
              <code>{evidence?.revision.slice(0, 12) || card.changeId}</code> ·{' '}
              {t(language, '必需客观 AC', 'Required objective ACs')}{' '}
              {objective.filter(item => passed(item.id)).length}/
              {objective.length} · {t(language, '测试通过', 'Tests passed')}{' '}
              {cases.filter(item => item.status === 'passed').length}/
              {cases.length}
            </p>
          )}
          {!historyReport && card.checkout && (
            <p>
              {t(language, '测试版本目录', 'Tested checkout')}{' '}
              <code className="quality-acceptance-checkout" dir="ltr">
                {card.checkout}
              </code>
            </p>
          )}
          {evidence && !open.length && evidence.decision !== 'PASS' && (
            <p>{evidence.reason}</p>
          )}
          <details>
            <summary>
              {t(
                language,
                '验收标准与执行报告',
                'Criteria and execution report',
              )}
            </summary>
            <ul>
              {card.criteria.map(item => (
                <li key={item.id}>
                  <code>{item.id}</code> · {item.condition} ·{' '}
                  {item.kind === 'human_visual'
                    ? t(language, '参考项', 'Reference only')
                    : criterionStatus(item.id).toUpperCase()}
                  {!item.required && ` · ${t(language, '非必需', 'Optional')}`}
                </li>
              ))}
            </ul>
            {evidence?.measurements?.map(m => (
              <p key={m.criterionId}>
                <code>{m.criterionId}</code> · {m.check.file} ·{' '}
                {t(language, '预期', 'Expected')}{' '}
                {JSON.stringify(m.check.expected)} ·{' '}
                {t(language, '实测', 'Observed')}{' '}
                {m.actual === null
                  ? t(language, '无法读取', 'Unavailable')
                  : JSON.stringify(m.actual)}
              </p>
            ))}
            {evidence?.reports.map(({key, report}) => (
              <details key={key}>
                <summary>
                  {key} · {report.decision} ·{' '}
                  {t(language, '退出码', 'Exit code')} {report.exitCode ?? '—'}
                </summary>
                <code>{report.command.join(' ')}</code>
                {report.log && <pre>{report.log}</pre>}
                {report.defect && (
                  <p>
                    {report.defect.category} · {report.defect.summary}
                  </p>
                )}
              </details>
            ))}
            <div className="quality-acceptance-actions">
              <button
                className="sd-btn"
                type="button"
                onClick={() => void viewDoc('test.md')}
              >
                test.md
              </button>
              <button
                className="sd-btn"
                type="button"
                onClick={() => void viewDoc('evidence.md')}
              >
                evidence.md
              </button>
              {card.threadId && (
                <button
                  className="sd-btn"
                  type="button"
                  onClick={() => onOpenThread(card.threadId!)}
                >
                  {t(language, '执行线程', 'Worker thread')}
                </button>
              )}
            </div>
            {doc && (
              <details open key={doc.name}>
                <summary>{doc.name}</summary>
                <MpMarkdown text={doc.content} />
              </details>
            )}
          </details>
          {!!evidence?.reports.length &&
            evidence.files.some(file => file.mediaType === 'image/png') && (
              <details>
                <summary>{t(language, '视觉证据', 'Visual evidence')}</summary>
                <div className="quality-acceptance-actions">
                  {evidence.files
                    .filter(file => file.mediaType === 'image/png')
                    .map((file, index) => (
                      <button
                        className="sd-btn"
                        key={file.index}
                        type="button"
                        onClick={() => void viewGallery(index)}
                      >
                        {file.name}
                      </button>
                    ))}
                </div>
              </details>
            )}
          {(card.history.length > 0 || card.attempts.length > 1) && (
            <details>
              <summary>{t(language, '验收历史', 'Acceptance history')}</summary>
              <ul>
                {card.attempts.map(attempt => (
                  <li key={attempt.id}>
                    <code>{attempt.revision.slice(0, 12)}</code> ·{' '}
                    {attempt.decision} · {attempt.finishedAt}{' '}
                    <button
                      className="sd-btn"
                      type="button"
                      onClick={() => void viewAttempt(attempt.id)}
                    >
                      {t(language, '查看记录', 'View report')}
                    </button>
                  </li>
                ))}
              </ul>
              <ul>
                {card.history.map(item => (
                  <li key={item.evidenceId}>
                    {item.action === 'approve'
                      ? t(language, '已批准', 'Approved')
                      : t(language, '已退回', 'Returned')}{' '}
                    · {item.at} {item.note}
                    {item.allowance && (
                      <p>
                        {t(language, '授权依据', 'Authorization reference')} ·{' '}
                        {item.allowance.note}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {canReturn && (
            <div className="quality-acceptance-actions">
              {ready && !returning && (
                <button
                  className="sd-btn is-primary"
                  type="button"
                  disabled={!ready || busy}
                  onClick={() => void act('approve')}
                >
                  {busy
                    ? t(language, '正在保存验收决定…', 'Saving decision…')
                    : t(language, '批准交付', 'Approve delivery')}
                </button>
              )}
              <button
                className="sd-btn"
                type="button"
                disabled={busy}
                onClick={() => {
                  setReturning(value => !value);
                  setSelected(new Map());
                  setFeedback('');
                  setExtend(false);
                  setAuthorization('');
                }}
              >
                {returning
                  ? t(language, '取消退回', 'Cancel')
                  : t(language, '退回修改', 'Return for changes')}
              </button>
            </div>
          )}
          {returning && canReturn && (
            <form
              className="acceptance-return"
              onSubmit={event => {
                event.preventDefault();
                void act('return');
              }}
            >
              {options.length > 0 && (
                <>
                  <p>
                    {t(
                      language,
                      '每张受影响的任务卡选一项，记录复现步骤和实际结果。退回会保留原回执，修订仍受原预算限制。',
                      'Select one criterion per affected task. Describe the steps and actual result. Existing evidence and budget limits are preserved.',
                    )}
                  </p>
                  {options.map(c => {
                    const checked = selected.has(c.id);
                    const disabled =
                      !checked &&
                      options.some(
                        other =>
                          other.taskId === c.taskId && selected.has(other.id),
                      );
                    return (
                      <div className="acceptance-return-item" key={c.id}>
                        <label>
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={disabled || busy}
                            onChange={event => {
                              const next = new Map(selected);
                              if (event.target.checked) next.set(c.id, '');
                              else next.delete(c.id);
                              setSelected(next);
                              setExtend(false);
                            }}
                          />
                          <strong>
                            {c.id} · {c.taskId}
                          </strong>
                          <span title={c.condition}>{c.condition}</span>
                        </label>
                        {checked && (
                          <textarea
                            required
                            maxLength={1000}
                            aria-label={
                              c.id +
                              ' ' +
                              t(
                                language,
                                '复现步骤与实际结果',
                                'Steps and actual result',
                              )
                            }
                            placeholder={t(
                              language,
                              '复现步骤与实际结果',
                              'Steps and actual result',
                            )}
                            value={selected.get(c.id)}
                            onChange={event =>
                              setSelected(
                                new Map(selected).set(c.id, event.target.value),
                              )
                            }
                          />
                        )}
                      </div>
                    );
                  })}
                </>
              )}
              {ready && !selected.size && (
                <label>
                  {t(language, '修改意见', 'Requested changes')}
                  <textarea
                    value={feedback}
                    onChange={event => setFeedback(event.target.value)}
                    maxLength={1000}
                    required
                  />
                </label>
              )}
              {canExtend && offer && (
                <div className="acceptance-bounded-return">
                  <label>
                    <input
                      type="checkbox"
                      checked={extend}
                      disabled={busy}
                      onChange={event => setExtend(event.target.checked)}
                    />
                    <strong>
                      {t(
                        language,
                        '单次返工与复验授权',
                        'One-time repair and verification allowance',
                      )}
                    </strong>
                  </label>
                  <p>
                    {scoped
                      ? t(
                          language,
                          '仅对下列已达上限的原卡各增加一次单文件派工，失败即停。两卡集成后只在原 Run 对新候选追加一次系统审校和一次系统测试。',
                          'One additional single-file dispatch for each listed capped task. Stop on failure. Only the revised candidate receives one review and one system test on the same run.',
                        )
                      : t(
                          language,
                          '仅使用所选原卡各一次已有派工。全部修订集成后，原 Run 仅对新候选追加系统审校和系统测试各一次。',
                          'Use one remaining dispatch per selected task. Once all repairs are integrated, add one review and one system test for the new candidate on this run.',
                        )}
                  </p>
                  {nodes.map(n => (
                    <div key={n.dispatchId}>
                      {n.code} · {n.dispatchId}
                      {n.restriction && (
                        <>
                          {' '}
                          · {n.restriction.attempt - 1} →{' '}
                          {n.restriction.attempt} · {n.restriction.file} ·{' '}
                          {n.restriction.lane === 'acceptance'
                            ? t(language, '只追加测试', 'Append tests only')
                            : t(language, '只修实现', 'Implementation only')}
                        </>
                      )}
                      {n.extraNodeRepair &&
                        t(
                          language,
                          ' · 节点返工追加一次',
                          ' · one extra node repair',
                        )}
                    </div>
                  ))}
                  <div>
                    {card.runId} · {offer.reviewDispatchId} ·{' '}
                    {offer.systemDispatchId}
                  </div>
                  {extend && (
                    <label>
                      {t(language, '授权依据', 'Authorization reference')}
                      <textarea
                        required
                        maxLength={500}
                        disabled={busy}
                        value={authorization}
                        onChange={e => setAuthorization(e.target.value)}
                      />
                    </label>
                  )}
                </div>
              )}
              {returnLength > 4000 && (
                <p role="alert">
                  {t(
                    language,
                    '合计最多 4000 字。',
                    'Limit the total to 4,000 characters.',
                  )}
                </p>
              )}
              <button
                className="sd-btn"
                type="submit"
                disabled={
                  busy ||
                  returnLength > 4000 ||
                  (!!scoped && selected.size > 0 && (!canExtend || !extend)) ||
                  (extend && (!canExtend || !authorization.trim())) ||
                  (selected.size
                    ? observations.some(o => !o.observation.trim())
                    : !ready || !feedback.trim())
                }
              >
                {extend
                  ? t(
                      language,
                      '按上述范围授权一次并退回',
                      'Authorize once and return',
                    )
                  : t(language, '提交修改意见', 'Submit feedback')}
              </button>
            </form>
          )}
          {error && <p role="alert">{error}</p>}
          {gallery?.evidenceId === evidence?.id && gallery && (
            <ImageCarouselLightbox
              images={gallery.images}
              activeIndex={gallery.index}
              onChangeIndex={index => setGallery({...gallery, index})}
              onClose={() => setGallery(null)}
              onCopy={
                window.harnessless?.copyQualityEvidenceImage
                  ? () => {
                      const index = evidence?.files.filter(
                        file => file.mediaType === 'image/png',
                      )[gallery.index]?.index;
                      if (index === undefined) return;
                      void window.harnessless!.copyQualityEvidenceImage!({
                        sessionId,
                        evidenceId: gallery.evidenceId,
                        index,
                      }).catch(error => {
                        setGallery(null);
                        setError(
                          error instanceof Error
                            ? error.message
                            : String(error),
                        );
                      });
                    }
                  : undefined
              }
              onSave={image => {
                const link = document.createElement('a');
                link.href = image.src;
                link.download = image.fileName ?? 'acceptance.png';
                link.click();
              }}
              language={language}
            />
          )}
        </>
      )}
    </section>
  );
}
