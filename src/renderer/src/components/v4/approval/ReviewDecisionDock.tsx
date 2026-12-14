import {useCallback, useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {MessageSquareText, X} from 'lucide-react';
import {MpMarkdown} from '../MpMarkdown.tsx';
import {ClaudeTooltip} from '../ClaudeUiPrimitives.tsx';
import type {ReviewDecisionCard} from '../../../../../shared/doc-review-annotations.ts';
import {v4Fetch} from '../../../api/v4-client.ts';
import {sessionStore} from '../../../store/session-store.ts';
import {t, type StudioLang} from '../studioLocale.ts';
import './review-decision.css';

type ReviewNote = ReviewDecisionCard['annotations'][number];

function reviewText(text: string) {
  return text
    .trim()
    .replace(
      /^(?:(?:\[(?:veto|blocking|advisory|warning|critical|info)\]|(?:veto|blocking|advisory)\s*[:：])\s*)+/i,
      '',
    )
    .replace(/^\[[^\]\n]+#L\d+(?:-L?\d+)?\]\s*/, '');
}

function reviewSummary(item: ReviewNote) {
  const lines = reviewText(item.claim).split(/\s+[|｜]\s+/);
  const claim = lines.shift() ?? '';
  const reference = claim.search(/[：:]\s*`[^`]+(?:#L\d+|\.\w+\/?)`/);
  const observation = reference > 0 ? claim.slice(0, reference) : claim;
  const evidence = reference > 0 ? claim.slice(reference + 1).trim() : '';
  const impact = lines.length >= 2 ? lines.shift() : undefined;
  const remedy = [
    ...new Set([...lines, item.proposedFix].map(reviewText).filter(Boolean)),
  ].join('\n\n');
  const options = remedy.match(
    /^二选一[：:]\s*(.+?)[，,；;]\s*或(?:者)?(.+?)(?:[，,；;]\s*(二者.+))?$/s,
  );
  const suggestion = options
    ? [
        '1. ' + options[1],
        '2. ' + options[2],
        options[3] ? '\n' + options[3] : '',
      ].join('\n')
    : remedy;
  const headline =
    observation
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*/g, '')
      .split(/[。；\n]/)[0] || observation;
  return {observation, evidence, impact, suggestion, headline};
}

type Reply = {cards: ReviewDecisionCard[]; status?: string};
export function ReviewDecisionDock({
  sessionId,
  language,
}: {
  sessionId: string;
  language: StudioLang;
}) {
  const [cards, setCards] = useState<ReviewDecisionCard[]>([]);
  const [selected, setSelected] = useState('');
  const [note, setNote] = useState('');
  const [action, setAction] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const version = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const path =
    '/api/v4/sessions/' + encodeURIComponent(sessionId) + '/review-decisions';
  const load = useCallback(async () => {
    const current = ++version.current;
    try {
      const res = await v4Fetch<Reply>(path);
      if (current === version.current) setCards(res.cards);
    } catch (error) {
      if (current === version.current) setMessage(String(error));
    }
  }, [path]);
  useEffect(() => {
    void load();
    const unsubscribe = sessionStore.subscribeRawEvents(event => {
      if (String(event.type) === 'v4.spec_workflow.updated') void load();
    });
    return () => {
      ++version.current;
      unsubscribe();
    };
  }, [load]);
  const entries = cards.flatMap<{
    card: ReviewDecisionCard;
    item?: ReviewDecisionCard['annotations'][number];
    key: string;
  }>(card =>
    card.annotations.length
      ? card.annotations.map(item => ({
          card,
          item,
          key: card.workflowId + '/' + item.id,
        }))
      : [{card, item: undefined, key: card.workflowId}],
  );
  const needsAction = (entry: (typeof entries)[number]) =>
    entry.card.signoff || Boolean(entry.item?.needsDecision);
  const decisions = entries.filter(needsAction).length;
  const search = query.trim().toLowerCase();
  const matches = entries
    .filter(
      ({card, item}) =>
        !search ||
        [
          card.changeId,
          item?.id,
          item?.claim,
          item?.filePath,
          item?.raisedByName,
        ].some(field => field?.toLowerCase().includes(search)),
    )
    .sort((a, b) => Number(needsAction(b)) - Number(needsAction(a)));
  const active = matches.find(e => e.key === selected) ?? matches[0];
  const card = active?.card;
  useEffect(() => {
    setNote('');
    setAction('');
  }, [active?.key, card?.revision]);
  const item = active?.item;
  const tr = (zh: string, en: string) => t(language, zh, en);
  const labels = {
    agree: tr('同意关闭', 'Agree to close'),
    revise: tr('需修订', 'Revise'),
    disagree: tr('反对关闭', 'Oppose closure'),
  };
  const summary = item && reviewSummary(item);
  const closing = action === 'resolved' || action === 'rejected';
  const title = tr('规格评审', 'Spec review');
  const count = decisions
    ? tr(`${decisions} 条待确认`, `${decisions} pending`)
    : tr(`${entries.length} 条批注`, `${entries.length} notes`);
  const disabled = busy || card?.reviewing;
  async function submit(action: string) {
    if (!card || disabled) return;
    setBusy(true);
    setMessage('');
    try {
      const res = await v4Fetch<Reply>(path, {
        method: 'POST',
        body: {
          workflowId: card.workflowId,
          revision: card.revision,
          annotationId: item?.id,
          action,
          note,
        },
      });
      ++version.current;
      setCards(res.cards);
      setNote('');
      setAction('');
      if (res.status === 'frozen')
        setMessage(
          card.changeId + tr(' · 规格已冻结', ' · Specification frozen'),
        );
      else if (action in labels && res.cards.length)
        setMessage(
          tr(
            '意见已记录。这条批注仍然开放。',
            'Opinion saved. The note remains open.',
          ),
        );
      else if (!res.cards.length)
        setMessage(
          tr(
            '批注已处理，尚未冻结。请检查评审结果与未决问题。',
            'Annotations processed. Check outstanding review issues before freezing.',
          ),
        );
    } catch (error) {
      setMessage(String(error));
      await load();
    } finally {
      setBusy(false);
    }
  }
  if (!entries.length && !message && !busy) return null;
  return (
    <>
      <button
        type="button"
        className="cds-crumb-btn review-decision-trigger"
        data-testid="review-decision-dock"
        aria-haspopup="dialog"
        onClick={() => {
          dialog.current?.showModal();
          dialog.current
            ?.querySelector<HTMLInputElement>('input[type="search"]')
            ?.focus();
        }}
      >
        <MessageSquareText size={14} aria-hidden />
        <span aria-live="polite">
          {title}
          {entries.length ? ' · ' + count : ''}
        </span>
      </button>
      {createPortal(
        <dialog
          ref={dialog}
          className="review-decision-dialog"
          aria-label={title}
          onKeyDown={event => {
            event.stopPropagation();
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.close();
            }
          }}
          onClose={() => {
            setQuery('');
            setAction('');
            setNote('');
            if (!entries.length) setMessage('');
          }}
          onClick={event => {
            if (event.target === event.currentTarget) dialog.current?.close();
          }}
        >
          <div className="review-decision-panel">
            <div className="review-decision-heading">
              <strong>{title}</strong>
              {entries.length > 0 && (
                <span>
                  {tr(`${entries.length} 项未处理`, `${entries.length} open`)}
                  {decisions > 0 && ' · ' + count}
                </span>
              )}
              <ClaudeTooltip title={tr('关闭', 'Close')} align="end">
                <button
                  type="button"
                  className="cds-btn is-sm"
                  aria-label={tr('关闭', 'Close')}
                  onClick={() => dialog.current?.close()}
                >
                  <X size={16} aria-hidden />
                </button>
              </ClaudeTooltip>
            </div>
            {message && (
              <div className="review-decision-message" role="status">
                {message}
              </div>
            )}
            {entries.length > 0 && (
              <div className="review-decision-content">
                <div className="review-decision-list">
                  <input
                    type="search"
                    className="sd-input"
                    aria-label={tr('搜索批注', 'Search notes')}
                    placeholder={tr('搜索批注或文件', 'Search notes or files')}
                    value={query}
                    onChange={event => setQuery(event.target.value)}
                    disabled={busy}
                  />
                  <div className="review-decision-results">
                    {matches.map(e => (
                      <button
                        key={e.key}
                        type="button"
                        aria-current={active?.key === e.key}
                        disabled={busy}
                        onClick={() => {
                          setSelected(e.key);
                          setMessage('');
                        }}
                      >
                        <small>
                          {needsAction(e) && (
                            <strong>{tr('待确认', 'Pending')} · </strong>
                          )}
                          {e.item
                            ? e.item.filePath.split(/[\\/]/).pop() +
                              ' · L' +
                              e.item.lineStart
                            : tr('确认冻结', 'Confirm freeze')}
                        </small>
                        <span>
                          {e.item
                            ? reviewSummary(e.item).headline
                            : e.card.changeId}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
                {card ? (
                  <div className="review-decision-detail" key={active?.key}>
                    {item && summary && (
                      <>
                        <div className="review-decision-evidence" key={item.id}>
                          <header>
                            <small>
                              {item.raisedByName} ·{' '}
                              {item.filePath.split(/[\\/]/).pop()} ·{' '}
                              {tr(
                                '第 ' + item.lineStart + ' 行',
                                'Line ' + item.lineStart,
                              )}
                            </small>
                            <h3>
                              {item.needsDecision
                                ? tr('需要你决定', 'Your decision is needed')
                                : item.votes.some(v => v.stance === 'revise')
                                  ? tr('需要修改', 'Revision requested')
                                  : tr('待复核', 'Awaiting review')}
                            </h3>
                          </header>
                          <MpMarkdown text={summary.observation} />
                          {summary.impact && (
                            <section>
                              <h4>{tr('影响', 'Impact')}</h4>
                              <MpMarkdown text={summary.impact} />
                            </section>
                          )}
                          {summary.suggestion && (
                            <section>
                              <h4>{tr('处理建议', 'Suggested action')}</h4>
                              <MpMarkdown text={summary.suggestion} />
                            </section>
                          )}
                          <details className="review-decision-history">
                            <summary>
                              {tr(
                                '来源和评审记录',
                                'Source and review history',
                              )}
                            </summary>
                            <small>
                              {card.changeId}
                              <br />
                              {item.filePath} · {item.lineStart}
                              {item.lineEnd > item.lineStart &&
                                '–' + item.lineEnd}
                            </small>
                            {summary.evidence && (
                              <MpMarkdown text={summary.evidence} />
                            )}
                            {item.votes.map(v => (
                              <div key={v.role}>
                                <strong>
                                  {v.actorName} · {labels[v.stance]}
                                </strong>{' '}
                                {v.note && (
                                  <MpMarkdown text={reviewText(v.note)} />
                                )}{' '}
                                {v.quote && (
                                  <details>
                                    <summary>
                                      {tr('查看原文', 'Show quote')}
                                    </summary>
                                    <small>「{reviewText(v.quote)}」</small>
                                  </details>
                                )}
                              </div>
                            ))}
                            {item.missingReviewers.length > 0 && (
                              <small>
                                {tr('待复核 · ', 'Awaiting verified votes · ')}
                                {item.missingReviewers
                                  .map(
                                    r =>
                                      ({
                                        pm: 'PM',
                                        architect: tr('架构', 'Architecture'),
                                        critic: tr('独立审校', 'Critic'),
                                        qa: 'QA',
                                        human: 'Human',
                                        chief: 'Chief',
                                      })[r],
                                  )
                                  .join(' / ')}
                              </small>
                            )}
                          </details>
                        </div>
                        <footer className="review-decision-actions">
                          {item.needsDecision ? (
                            <>
                              {action && action !== 'review' && (
                                <textarea
                                  className="sd-input"
                                  aria-label={tr('决议说明', 'Decision note')}
                                  placeholder={
                                    closing
                                      ? tr(
                                          '说明处理理由，提交后将关闭这条批注',
                                          'A reason is required to close this note',
                                        )
                                      : tr(
                                          '补充意见（选填），提交后保留批注',
                                          'Optional comment. The note will stay open.',
                                        )
                                  }
                                  value={note}
                                  disabled={disabled}
                                  rows={2}
                                  onChange={e => setNote(e.target.value)}
                                />
                              )}
                              <div className="review-decision-row">
                                <select
                                  className="sd-input"
                                  aria-label={tr('处理方式', 'Action')}
                                  disabled={disabled}
                                  value={action}
                                  onChange={e => setAction(e.target.value)}
                                >
                                  <option value="" disabled>
                                    {tr('选择处理方式', 'Choose an action')}
                                  </option>
                                  <optgroup label={tr('保留批注', 'Keep open')}>
                                    {Object.entries(labels).map(
                                      ([value, label]) => (
                                        <option key={value} value={value}>
                                          {label}
                                        </option>
                                      ),
                                    )}
                                  </optgroup>
                                  <optgroup
                                    label={tr('关闭批注', 'Close note')}
                                  >
                                    <option value="resolved">
                                      {tr('问题已解决', 'Issue resolved')}
                                    </option>
                                    <option value="rejected">
                                      {tr('驳回这条意见', 'Dismiss this note')}
                                    </option>
                                  </optgroup>
                                  <option value="review">
                                    {tr(
                                      '让 Bot 复审全部批注',
                                      'Recheck all notes',
                                    )}
                                  </option>
                                </select>
                                <button
                                  type="button"
                                  className="cds-btn is-sm is-primary"
                                  disabled={
                                    disabled ||
                                    !action ||
                                    (closing && !note.trim())
                                  }
                                  onClick={() => void submit(action)}
                                >
                                  {disabled
                                    ? tr('处理中…', 'Working…')
                                    : closing
                                      ? tr('确认关闭', 'Confirm closure')
                                      : action === 'review'
                                        ? tr(
                                            '复审并继续冻结',
                                            'Recheck and resume freeze',
                                          )
                                        : tr('提交意见', 'Submit opinion')}
                                </button>
                              </div>
                            </>
                          ) : (
                            <div className="review-decision-row">
                              <small>
                                {tr(
                                  '修改后可复审全部批注。',
                                  'Recheck all notes after revision.',
                                )}
                              </small>
                              <button
                                type="button"
                                className="cds-btn is-sm"
                                disabled={disabled}
                                onClick={() => void submit('review')}
                              >
                                {disabled
                                  ? tr('处理中…', 'Working…')
                                  : tr(
                                      '复审并继续冻结',
                                      'Recheck and resume freeze',
                                    )}
                              </button>
                            </div>
                          )}
                        </footer>
                      </>
                    )}
                    {card.signoff && (
                      <>
                        <strong>{card.changeId}</strong>
                        <p>
                          {tr(
                            '评审已通过，等待你确认冻结这份规格。',
                            'Review passed. Confirm to freeze this specification.',
                          )}
                        </p>
                        <button
                          type="button"
                          className="cds-btn is-sm is-primary"
                          disabled={disabled}
                          onClick={() => void submit('signoff')}
                        >
                          {tr('同意并确认冻结', 'Approve and freeze')}
                        </button>
                      </>
                    )}
                  </div>
                ) : (
                  <p className="review-decision-empty">
                    {tr('没有匹配的批注', 'No matching notes')}
                  </p>
                )}
              </div>
            )}
          </div>
        </dialog>,
        document.body,
      )}
    </>
  );
}
