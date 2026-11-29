import {useRef, useState, type ReactElement} from 'react';
import type {
  ChangePacketRecord,
  DecisionLedgerItem,
} from '../../../../src/shared/command-types.ts';
import type {SuperAgentAttentionItem} from '../../../../src/shared/twin-checkpoint-types.ts';
import type {CollabPostRecord} from '../../api/v4-types.ts';
import {v4Api, V4ApiError} from '../../api/v4-client.ts';
import {t, type StudioLang} from './studioLocale.ts';

export function FormalDecisionList({
  items,
  language,
  onOpen,
}: {
  items: readonly SuperAgentAttentionItem[];
  language: StudioLang;
  onOpen: (item: SuperAgentAttentionItem) => void;
}): ReactElement | null {
  if (!items.length) return null;
  return (
    <section className="suite-card" data-testid="formal-decision-list">
      <strong>
        {t(language, '规格冻结待决定', 'Spec freeze decisions')} ({items.length}
        )
      </strong>
      {items.map(item => (
        <button
          key={item.id}
          type="button"
          className="cds-btn is-sm"
          data-testid={`formal-decision-open-${item.decision?.id}`}
          onClick={() => onOpen(item)}
        >
          {item.workflowTitle} · {item.question}
        </button>
      ))}
    </section>
  );
}

export function FormalDecisionAnswer({
  initial,
  language,
  onClose,
  onChange,
}: {
  initial: DecisionLedgerItem;
  language: StudioLang;
  onClose: () => void;
  onChange: (decision: DecisionLedgerItem) => Promise<void>;
}): ReactElement {
  const [decision, setDecision] = useState(initial);
  const [chosen, setChosen] = useState('');
  const [rationale, setRationale] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const running = useRef(false);
  const attempt = useRef<{signature: string; key: string} | null>(null);
  const selected = decision.options.find(
    option => option.id === decision.chosenOptionId,
  );

  async function answer(): Promise<void> {
    if (!chosen || decision.status !== 'open' || running.current) return;
    running.current = true;
    setPending(true);
    setError('');
    const signature = JSON.stringify([decision.revision, chosen, rationale]);
    if (attempt.current?.signature !== signature)
      attempt.current = {signature, key: crypto.randomUUID()};
    try {
      await v4Api.dispatchCommand(decision.sessionId, {
        commandId: 'decision.item.resolve',
        args: {decisionId: decision.id, chosenOptionId: chosen, rationale},
        expectedRevision: decision.revision,
        idempotencyKey: attempt.current.key,
      });
    } catch (reason) {
      setError(
        reason instanceof V4ApiError && reason.status === 409
          ? t(
              language,
              '决定已更新。已载入当前结果，你的输入仍在。',
              'This decision changed. The latest result is shown, and your draft is preserved.',
            )
          : reason instanceof Error
            ? reason.message
            : String(reason),
      );
    } finally {
      try {
        const latest = (
          await v4Api.listDecisions(decision.sessionId, decision.packetId)
        ).decisions.find(item => item.id === decision.id);
        if (latest) setDecision(latest);
        await onChange(latest ?? decision);
      } catch (reason) {
        setError(
          current =>
            current ||
            (reason instanceof Error ? reason.message : String(reason)),
        );
      } finally {
        running.current = false;
        setPending(false);
      }
    }
  }

  return (
    <section
      className="suite-card"
      data-testid="formal-decision-answer"
      data-decision-id={decision.id}
    >
      <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
        <strong>{decision.question}</strong>
        <button className="cds-btn is-sm" type="button" onClick={onClose}>
          {t(language, '关闭', 'Close')}
        </button>
      </div>
      {!decision.source?.channelId ? (
        <p>
          {t(
            language,
            '原帖不可用。当前打开的是该决定所属项目。',
            'Source post unavailable. The owning project is open.',
          )}
        </p>
      ) : null}
      {decision.status !== 'open' ? (
        <p data-testid="formal-decision-result">
          {decision.decidedBy} · {selected?.label ?? decision.status}
          {decision.rationale ? ` · ${decision.rationale}` : ''}
        </p>
      ) : null}
      <form
        style={{display: 'grid', gap: 6}}
        onSubmit={event => {
          event.preventDefault();
          void answer();
        }}
      >
        <fieldset
          disabled={decision.status !== 'open'}
          style={{display: 'grid', gap: 6}}
        >
          <legend>{t(language, '决定选项', 'Decision options')}</legend>
          {decision.options.map(option => (
            <label key={option.id}>
              <input
                type="radio"
                name={decision.id}
                value={option.id}
                checked={chosen === option.id}
                onChange={() => setChosen(option.id)}
              />{' '}
              {option.label}
              {option.tradeoff ? ` · ${option.tradeoff}` : ''}
            </label>
          ))}
        </fieldset>
        <label>
          {t(language, '理由', 'Rationale')}
          <textarea
            className="suite-textarea"
            rows={2}
            maxLength={2000}
            value={rationale}
            readOnly={decision.status !== 'open'}
            onChange={event => setRationale(event.currentTarget.value)}
          />
        </label>
        {error ? <p role="alert">{error}</p> : null}
        {decision.status === 'open' ? (
          <button
            className="cds-btn is-sm is-primary"
            type="submit"
            disabled={pending || !chosen}
          >
            {t(language, '提交决定', 'Submit decision')}
          </button>
        ) : null}
      </form>
    </section>
  );
}

export function FormalDecisionCreate({
  sessionId,
  posts,
  language,
  onChange,
}: {
  sessionId: string;
  posts: readonly CollabPostRecord[];
  language: StudioLang;
  onChange: () => Promise<void>;
}): ReactElement | null {
  const [packets, setPackets] = useState<readonly ChangePacketRecord[] | null>(
    null,
  );
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  const candidates = posts
    .filter(post => post.authorKind === 'human' || post.authorKind === 'agent')
    .slice(-20)
    .reverse();
  if (!candidates.length) return null;

  async function begin(): Promise<void> {
    setOpen(true);
    setError('');
    try {
      setPackets(
        (await v4Api.listPackets(sessionId)).packets.filter(
          packet =>
            packet.stage !== 'spec_frozen' && packet.stage !== 'handoff',
        ),
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function save(data: FormData): Promise<void> {
    const source = candidates.find(post => post.id === data.get('source'));
    const question = String(data.get('question') ?? '').trim();
    const first = String(data.get('first') ?? '').trim();
    const second = String(data.get('second') ?? '').trim();
    const chosenPacket = String(data.get('packet') ?? '');
    if (
      !source ||
      question.length < 4 ||
      !first ||
      !second ||
      first === second ||
      running.current
    ) {
      setError(
        t(
          language,
          '请选择一条原帖并填写两个不同的选项。',
          'Select a source post and enter two different options.',
        ),
      );
      return;
    }
    running.current = true;
    setPending(true);
    setError('');
    try {
      const packetId = chosenPacket || `formal-${source.id}`;
      if (
        !chosenPacket &&
        !(await v4Api.listPackets(sessionId)).packets.some(
          packet => packet.id === packetId,
        )
      ) {
        await v4Api.dispatchCommand(sessionId, {
          commandId: 'packet.create',
          args: {
            packetId,
            title: question.slice(0, 100),
            rawIntent: question,
            originMode: 'brownfield',
            estimatedModulesTouched: 1,
          },
          idempotencyKey: `formal-packet:${source.id}`,
        });
      }
      await v4Api.dispatchCommand(sessionId, {
        commandId: 'decision.item.open',
        args: {
          packetId,
          sourcePostId: source.id,
          sourceChannelId: source.channelId,
          choiceKey: 'spec-freeze',
          question,
          reversibility: 'one_way_door',
          options: [
            {id: 'first', label: first},
            {id: 'second', label: second},
          ],
          recommendedOptionId: String(data.get('recommendation') ?? 'first'),
        },
      });
      setOpen(false);
      await onChange();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      running.current = false;
      setPending(false);
    }
  }

  if (!open)
    return (
      <button
        type="button"
        className="cds-btn is-sm"
        data-testid="formal-decision-create"
        onClick={() => void begin()}
      >
        {t(language, '登记冻结待决事项', 'Add a spec freeze decision')}
      </button>
    );

  return (
    <form
      className="suite-card"
      style={{display: 'grid', gap: 6}}
      onSubmit={event => {
        event.preventDefault();
        void save(new FormData(event.currentTarget));
      }}
    >
      <label>
        {t(language, '原帖', 'Source post')}
        <select className="suite-select" name="source" required defaultValue="">
          <option value="" disabled>
            {t(language, '选择一条项目消息', 'Choose a project post')}
          </option>
          {candidates.map(post => (
            <option key={post.id} value={post.id}>
              {post.authorName} · {post.content.slice(0, 90)}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t(language, '变更包', 'Change packet')}
        <select className="suite-select" name="packet">
          <option value="">
            {t(
              language,
              '为此决定建立变更包',
              'Create a change packet for this decision',
            )}
          </option>
          {(packets ?? []).map(packet => (
            <option value={packet.id} key={packet.id}>
              {packet.title}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t(language, '待决定的问题', 'Decision question')}
        <input
          className="suite-input"
          name="question"
          required
          minLength={4}
          maxLength={1000}
        />
      </label>
      <label>
        {t(language, '选项一', 'First option')}
        <input className="suite-input" name="first" required maxLength={200} />
      </label>
      <label>
        {t(language, '选项二', 'Second option')}
        <input className="suite-input" name="second" required maxLength={200} />
      </label>
      <label>
        {t(language, '推荐选项', 'Recommended option')}
        <select className="suite-select" name="recommendation">
          <option value="first">{t(language, '选项一', 'First option')}</option>
          <option value="second">
            {t(language, '选项二', 'Second option')}
          </option>
        </select>
      </label>
      {error ? <p role="alert">{error}</p> : null}
      <div>
        <button
          type="submit"
          className="cds-btn is-sm is-primary"
          disabled={pending || !packets}
        >
          {t(language, '登记待决事项', 'Record decision')}
        </button>
        <button
          type="button"
          className="cds-btn is-sm"
          disabled={pending}
          onClick={() => setOpen(false)}
        >
          {t(language, '取消', 'Cancel')}
        </button>
      </div>
    </form>
  );
}
