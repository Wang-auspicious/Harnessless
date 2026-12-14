import {useCallback, useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {MessageSquareText, X} from 'lucide-react';
import {ClaudeTooltip} from '../ClaudeUiPrimitives.tsx';
import type {ReviewDecisionCard} from '../../../../../shared/doc-review-annotations.ts';
import {v4Fetch} from '../../../api/v4-client.ts';
import {sessionStore} from '../../../store/session-store.ts';
import {t, type StudioLang} from '../studioLocale.ts';
import './review-decision.css';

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
  useEffect(() => setNote(''), [active?.key, card?.revision]);
  const item = active?.item;
  const tr = (zh: string, en: string) => t(language, zh, en);
  const labels = {
    agree: tr('同意关闭', 'Agree to close'),
    revise: tr('需修订', 'Revise'),
    disagree: tr('反对关闭', 'Oppose closure'),
  };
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
      if (res.status === 'frozen')
        setMessage(
          card.changeId + tr(' · 规格已冻结', ' · Specification frozen'),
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
                        onClick={() => setSelected(e.key)}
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
                        <span>{e.item?.claim || e.card.changeId}</span>
                      </button>
                    ))}
                  </div>
                </div>
                {card ? (
                  <div className="review-decision-detail" key={active?.key}>
                    <div className="review-decision-row">
                      <strong>{card.changeId}</strong>
                      {item && (
                        <button
                          type="button"
                          className="cds-btn is-sm"
                          disabled={disabled}
                          onClick={() => void submit('review')}
                        >
                          {disabled
                            ? tr('处理中…', 'Working…')
                            : tr('让 Bot 复审并继续冻结', 'Recheck and freeze')}
                        </button>
                      )}
                    </div>
                    {item && (
                      <>
                        <div className="review-decision-evidence" key={item.id}>
                          <div>
                            <small>
                              {item.severity.toUpperCase()} · {item.filePath} #L
                              {item.lineStart} · {item.raisedByName}
                            </small>
                            <div>{item.claim}</div>
                          </div>
                          {item.proposedFix && <div>{item.proposedFix}</div>}
                          {item.votes.map(v => (
                            <div key={v.role}>
                              <strong>
                                {v.actorName} · {labels[v.stance]}
                              </strong>{' '}
                              {v.note}{' '}
                              {v.quote && (
                                <details>
                                  <summary>
                                    {tr('查看原文', 'Show quote')}
                                  </summary>
                                  <small>「{v.quote}」</small>
                                </details>
                              )}
                            </div>
                          ))}
                          {item.missingReviewers.length > 0 && (
                            <small>
                              {tr(
                                '尚缺有效复审意见 · ',
                                'Awaiting verified votes · ',
                              )}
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
                          {!item.needsDecision && (
                            <small>
                              {item.votes.some(v => v.stance === 'revise')
                                ? tr(
                                    '仍需修订，修改后可重新复审。',
                                    'Revise before rechecking.',
                                  )
                                : tr(
                                    '评审 Bot 会逐条核查并登记意见，一致确认已解决后自动关闭。',
                                    'Reviewers verify each annotation and close it on consensus.',
                                  )}
                            </small>
                          )}
                        </div>
                        {item.needsDecision && (
                          <>
                            <input
                              className="sd-input"
                              aria-label={tr('决议说明', 'Decision note')}
                              placeholder={tr(
                                '填写拍板理由后可关闭批注，单独表态不会关闭',
                                'Explain a final decision. Voting alone leaves the note open.',
                              )}
                              value={note}
                              disabled={disabled}
                              onChange={e => setNote(e.target.value)}
                            />
                            <div className="review-decision-row">
                              {Object.entries(labels).map(([action, label]) => (
                                <button
                                  type="button"
                                  className="cds-btn is-sm"
                                  key={action}
                                  disabled={disabled}
                                  onClick={() => void submit(action)}
                                >
                                  {label}
                                </button>
                              ))}
                              <button
                                type="button"
                                className="cds-btn is-sm"
                                disabled={disabled || !note.trim()}
                                onClick={() => void submit('rejected')}
                              >
                                {tr('驳回并关闭', 'Dismiss claim')}
                              </button>
                              <button
                                type="button"
                                className="cds-btn is-sm is-primary"
                                disabled={disabled || !note.trim()}
                                onClick={() => void submit('resolved')}
                              >
                                {tr(
                                  '确认解决并继续冻结',
                                  'Resolve and continue',
                                )}
                              </button>
                            </div>
                          </>
                        )}
                      </>
                    )}
                    {card.signoff && (
                      <>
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
