import {useEffect, useState} from 'react';
import {t, type StudioLang} from '../studioLocale.ts';

export function ProjectPermissionMenu({
  sessionId,
  language,
}: {
  sessionId: string;
  language: StudioLang;
}) {
  const [expanded, setExpanded] = useState(false);
  const [state, setState] = useState<{
    identityKey: string;
    root: string;
    expiresAt: number | null;
  }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const api = window.harnessless?.projectPermission;
  useEffect(() => {
    if (!expanded || !api) return;
    let live = true;
    api(sessionId, 'view').then(
      value => {
        if (live) setState(value);
      },
      cause => {
        if (live) setError(String(cause));
      },
    );
    return () => {
      live = false;
    };
  }, [api, expanded, sessionId]);
  if (!api) return null;
  const active = !!state?.expiresAt && state.expiresAt > Date.now();
  return (
    <>
      <button
        type="button"
        className="mp-session-menu-row"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {t(language, '项目授权', 'Project permission')}
      </button>
      {expanded && (
        <div className="px-3 py-2 text-xs">
          <p>{state?.root}</p>
          <p>
            {t(
              language,
              '许可范围为本项目的项目摘要、草稿状态、已建草稿查询、线程与工作报告、收件和规划派工和无工具的 Bot 讨论。',
              'Covers project summaries, draft status and lookup, threads, reports, mailbox reads and queued planning assignments and tool-free Bot discussions.',
            )}
          </p>
          {active && (
            <p>
              {t(language, '到期时间', 'Expires')}{' '}
              {new Date(state!.expiresAt!).toLocaleString()}
            </p>
          )}
          {state && (
            <button
              type="button"
              className="mp-session-menu-row"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError('');
                try {
                  setState(
                    await api(
                      sessionId,
                      active ? 'revoke' : 'grant',
                      state.identityKey,
                    ),
                  );
                } catch (e) {
                  setError(String(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {active
                ? t(language, '撤销项目授权', 'Revoke permission')
                : t(language, '授权 24 小时', 'Allow for 24 hours')}
            </button>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      )}
    </>
  );
}
