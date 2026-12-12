import {useCallback, useEffect, useRef, useState} from 'react';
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
  const active =
    entries.find(e => e.key === selected) ??
    entries.find(e => e.item?.needsDecision) ??
    entries[0];
  const card = active?.card;
  useEffect(() => setNote(''), [active?.key, card?.revision]);
  const item = active?.item;
  const tr = (zh: string, en: string) => t(language, zh, en);
  const labels = {
    agree: tr('同意关闭', 'Agree to close'),
    revise: tr('需修订', 'Revise'),
    disagree: tr('反对关闭', 'Oppose closure'),
  };
  const decisions = card?.annotations.filter(a => a.needsDecision).length ?? 0;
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
  if (!card && !message && !busy) return null;
  return (
    <section
      data-testid="review-decision-dock"
      className="review-decision-dock"
    >
      {message && (
        <div className="review-decision-row" role="status">
          {message}
          <button
            className="cds-btn is-sm"
            type="button"
            onClick={() => setMessage('')}
          >
            {tr('关闭', 'Dismiss')}
          </button>
        </div>
      )}
      {card && (
        <>
          <div className="review-decision-row">
            <strong>
              {card.signoff
                ? tr('规格待确认', 'Sign-off')
                : tr('规格批注', 'Review notes')}{' '}
              · {card.changeId}
            </strong>
            {item && (
              <span>
                {card.annotations.length} {tr('条未关闭', 'open')}
                {decisions > 0 &&
                  ' · ' + decisions + tr(' 条需拍板', ' decisions')}
              </span>
            )}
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
          {entries.length > 1 && (
            <select
              className="sd-input"
              aria-label={tr('选择批注', 'Select annotation')}
              value={active?.key}
              disabled={busy}
              onChange={e => {
                setSelected(e.target.value);
                setNote('');
              }}
            >
              {entries.map(e => (
                <option value={e.key} key={e.key}>
                  {e.card.changeId} ·{' '}
                  {e.item
                    ? (e.item.needsDecision
                        ? tr('待拍板 · ', 'Decision · ')
                        : '') +
                      e.item.id +
                      ' · ' +
                      e.item.claim.slice(0, 56)
                    : tr('确认冻结', 'Confirm freeze')}
                </option>
              ))}
            </select>
          )}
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
                        <summary>{tr('查看原文', 'Show quote')}</summary>
                        <small>「{v.quote}」</small>
                      </details>
                    )}
                  </div>
                ))}
                {item.missingReviewers.length > 0 && (
                  <small>
                    {tr('尚缺有效复审意见 · ', 'Awaiting verified votes · ')}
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
                      {tr('确认解决并继续冻结', 'Resolve and continue')}
                    </button>
                  </div>
                </>
              )}
            </>
          )}
          {card.signoff && (
            <button
              type="button"
              className="cds-btn is-sm is-primary"
              disabled={disabled}
              onClick={() => void submit('signoff')}
            >
              {tr('同意并确认冻结', 'Approve and freeze')}
            </button>
          )}
        </>
      )}
    </section>
  );
}
