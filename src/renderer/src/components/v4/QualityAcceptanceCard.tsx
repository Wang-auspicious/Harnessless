import {useCallback, useEffect, useState} from 'react';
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
  const label = (key: string) => t(language, budgetLabels[key] ?? key, key);
  async function grant() {
    if (busy || done || !window.harnessless?.grantRecovery) return;
    setBusy(true);
    try {
      const {notified} = await window.harnessless.grantRecovery({
        ...r,
        note: note.trim(),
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
        <span>{label(r.limit)}</span>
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
        {r.limit === 'TASK_LIMIT'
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
          {[r.workflowId, r.runId, r.taskId, r.threadId, r.dispatchId]
            .filter(Boolean)
            .join('\n')}
        </pre>
      </details>
      {r.threadId && !done && (
        <label>
          {t(
            language,
            '给开发 Bot 的续修说明（可选）',
            'Repair notes for the developer (optional)',
          )}
          <textarea
            rows={3}
            value={note}
            maxLength={400}
            disabled={busy}
            placeholder={t(
              language,
              '补充本次失败的复现步骤或诊断结果，原授权范围不变。',
              'Share reproduction steps or findings for this attempt. The authorized scope stays the same.',
            )}
            onChange={event => setNote(event.target.value)}
          />
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="quality-acceptance-actions">
        <button
          type="button"
          className="sd-btn"
          disabled={!window.harnessless?.grantRecovery || busy || done}
          onClick={() => void grant()}
        >
          {done
            ? t(language, '已追加', 'Granted')
            : r.limit === 'TASK_LIMIT'
              ? t(language, '仅授权第 11 次派工', 'Allow dispatch 11 only')
              : t(language, '授权一次并继续', 'Allow one attempt and resume')}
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
  const refresh = useCallback(async () => {
    try {
      const data = await v4Fetch<{
        cards: Acceptance[];
        requests?: RecoveryRequest[];
        usage?: ProjectNativeUsage;
      }>(root + (showUsage ? '?usage=1' : ''));
      setUsage(data.usage);
      setCards(data.cards);
      setRequests(
        (data.requests ?? []).filter(item => item.sessionId === sessionId),
      );
      setError('');
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  }, [root, sessionId, showUsage]);
  useEffect(() => {
    void refresh();
    const clock = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 15_000);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(clock);
      window.removeEventListener('focus', refresh);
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
            key={request.dispatchId}
            request={request}
            language={language}
            refresh={refresh}
          />
        ))}
      {primaryCards.map(card => (
        <AcceptanceCard
          key={card.taskId}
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
                  key={card.taskId}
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
  const [returning, setReturning] = useState(false);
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
  const ready =
    !historyReport &&
    card.status === 'REVIEW_REQUIRED' &&
    Boolean(window.harnessless?.resolveQualityAcceptance);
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
    if (!ready || !evidence || !window.harnessless?.resolveQualityAcceptance)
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
      });
      setReturning(false);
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
          {verified.length > 0 && (
            <span>
              {t(
                language,
                `${verified.length} 项已核销`,
                `${verified.length} verified`,
              )}
            </span>
          )}
          {collapsed && cases.length > 0 && !open.length && (
            <span>
              {cases.filter(c => c.status === 'passed').length}/{cases.length}{' '}
              {t(language, '项通过', 'passed')}
            </span>
          )}
        </div>
        <div className="quality-acceptance-header-right">
          {(!open.length || card.status !== 'BLOCKED') && (
            <span role="status">
              {t(language, ...statusLabels[card.status])}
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
          {!historyReport && card.pendingNodes?.length ? (
            <p>
              {t(
                language,
                '等待当前候选的任务测试通过',
                'Waiting for task tests to pass',
              )}{' '}
              · {card.pendingNodes.join(', ')}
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
                      <span>{budgetText(stage.budget.used, language)}</span>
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
                  </li>
                ))}
              </ul>
            </details>
          )}
          {ready && (
            <div className="quality-acceptance-actions">
              <button
                className="sd-btn is-primary"
                type="button"
                disabled={!ready || busy}
                onClick={() => void act('approve')}
              >
                {t(language, '批准交付', 'Approve delivery')}
              </button>
              <button
                className="sd-btn"
                type="button"
                disabled={!ready || busy}
                onClick={() => setReturning(value => !value)}
              >
                {t(language, '退回修改', 'Return for changes')}
              </button>
            </div>
          )}
          {returning && ready && (
            <form
              onSubmit={event => {
                event.preventDefault();
                void act('return');
              }}
            >
              <label>
                {t(language, '修改意见', 'Requested changes')}
                <textarea
                  value={feedback}
                  onChange={event => setFeedback(event.target.value)}
                  maxLength={1000}
                  required
                />
              </label>
              <button
                className="sd-btn"
                type="submit"
                disabled={busy || !feedback.trim()}
              >
                {t(language, '提交修改意见', 'Submit feedback')}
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
