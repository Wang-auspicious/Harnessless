import {useEffect, useState} from 'react';
import type {BotMailboxMessage} from '../../../../../shared/bot-workspace.ts';
import {v4Fetch} from '../../../api/v4-client.ts';
import {t, type StudioLang} from '../studioLocale.ts';

export function BotMailbox({
  botId,
  language,
}: {
  botId: string;
  language: StudioLang;
}) {
  const [messages, setMessages] = useState<BotMailboxMessage[]>([]);
  const [before, setBefore] = useState<number>();
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setMore(false);
    setError('');
    void v4Fetch<{messages: BotMailboxMessage[]; more: boolean}>(
      '/api/v4/bots/' +
        encodeURIComponent(botId) +
        '/mailbox' +
        (before ? '?before=' + before : ''),
    )
      .then(page => {
        if (!current) return;
        setMessages(prior =>
          before ? [...prior, ...page.messages] : page.messages,
        );
        setMore(page.more);
      })
      .catch(err => {
        if (current) setError(String(err));
      });
    return () => {
      current = false;
    };
  }, [botId, before, attempt]);
  if (!error && !messages.length) return null;
  return (
    <details className="bset-mailbox">
      <summary>{t(language, '邮箱', 'Mailbox')}</summary>
      {messages.map(m => (
        <details className="bset-mail-entry" key={m.sequence}>
          <summary>{m.subject}</summary>
          <small>
            {m.type} · {new Date(m.createdAt).toLocaleString(language)}
          </small>
          <p style={{whiteSpace: 'pre-wrap'}}>{m.body}</p>
        </details>
      ))}
      {more && (
        <button onClick={() => setBefore(messages.at(-1)?.sequence)}>
          {t(language, '更早的邮件', 'Earlier messages')}
        </button>
      )}
      {error && (
        <p role="alert">
          {error}{' '}
          <button onClick={() => setAttempt(n => n + 1)}>
            {t(language, '重试', 'Retry')}
          </button>
        </p>
      )}
    </details>
  );
}
