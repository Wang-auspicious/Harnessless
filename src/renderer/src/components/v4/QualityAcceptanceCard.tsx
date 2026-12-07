import {useCallback, useEffect, useState} from 'react';
import type {
  QualityAcceptanceCard as Acceptance,
  QualityExecution,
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
  BLOCKED: ['质量门禁阻断', 'Quality gate blocked'],
  NOT_RUN: ['未执行验收', 'Acceptance pending execution'],
  REVIEW_REQUIRED: ['等待人工验收', 'Ready for human acceptance'],
  STALE: ['证据已过期', 'Evidence is stale'],
  APPROVED: ['已批准交付', 'Delivery approved'],
  RETURNED: ['已退回修改', 'Returned for revision'],
};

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
    (card, idx) =>
      idx === 0 ||
      card.status === 'REVIEW_REQUIRED' ||
      card.status === 'FAIL' ||
      card.status === 'BLOCKED',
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
                  `历史验收记录 (${olderCards.length} 条已过期或旧轮次)`,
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
  const defaultCollapsed =
    card.status === 'APPROVED' ||
    card.status === 'RETURNED' ||
    card.status === 'STALE';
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
  const passed = (id: string) =>
    evidence?.reports.some(item => item.report.acceptance[id] === 'passed');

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
          {collapsed ? (
            <code className="quality-acceptance-compact-rev">
              {evidence?.revision.slice(0, 8) || card.changeId} ·{' '}
              {cases.filter(item => item.status === 'passed').length}/
              {cases.length}
            </code>
          ) : null}
        </div>
        <div className="quality-acceptance-header-right">
          <span role="status">{t(language, ...statusLabels[card.status])}</span>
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
                {t(language, '历史执行报告', 'Historical execution report')} ·{' '}
                {historyReport.decision}
              </span>
              <button
                className="sd-btn"
                type="button"
                onClick={() => setHistoryReport(null)}
              >
                {t(language, '回到当前候选', 'Back to current candidate')}
              </button>
            </div>
          )}
          <p>
            <code>{evidence?.revision.slice(0, 12) || card.changeId}</code> ·{' '}
            {t(language, '必需客观 AC', 'Required objective ACs')}{' '}
            {objective.filter(item => passed(item.id)).length}/
            {objective.length} · {t(language, '测试通过', 'Tests passed')}{' '}
            {cases.filter(item => item.status === 'passed').length}/
            {cases.length}
          </p>
          {evidence && <p>{evidence.reason}</p>}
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
                    : passed(item.id)
                      ? 'PASS'
                      : (evidence?.reports
                          .map(suite => suite.report.acceptance[item.id])
                          .find(status => status && status !== 'not_run')
                          ?.toUpperCase() ?? 'NOT_RUN')}
                  {!item.required && ` · ${t(language, '非必需', 'Optional')}`}
                </li>
              ))}
            </ul>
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
          {evidence?.files.some(file => file.mediaType === 'image/png') ? (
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
