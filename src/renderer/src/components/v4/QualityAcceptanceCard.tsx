import {useCallback, useEffect, useState} from 'react';
import type {
  QualityAcceptanceCard as Acceptance,
  QualityExecution,
  QualityFinding,
  RepairOwner,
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
  REVIEW_REQUIRED: ['等待人工验收', 'Ready for human acceptance'],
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
  review: ['独立审查', 'Review'],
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

export function ProjectAcceptanceCards({
  sessionId,
  language,
  onOpenThread,
}: {
  readonly sessionId: string;
  readonly language: StudioLang;
  readonly onOpenThread: (id: string) => void;
}) {
  const root = `/api/v4/sessions/${encodeURIComponent(sessionId)}/quality-acceptance`;
  const [cards, setCards] = useState<readonly Acceptance[]>([]);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    try {
      setCards((await v4Fetch<{cards: Acceptance[]}>(root)).cards);
      setError('');
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  }, [root]);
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
  if (!cards.length && !error) return null;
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
                    ? t(language, '人工', 'Human review')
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
            (evidence.files.some(file => file.mediaType === 'image/png') ? (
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
            ) : (
              <p>
                {card.visualNotApplicable ||
                  t(language, '暂无候选截图', 'No candidate screenshots')}
              </p>
            ))}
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
                {t(language, '确认验收及交付', 'Approve delivery')}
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
