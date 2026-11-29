import {useEffect, useState, type ReactElement} from 'react';
import {isConfiguredVerifyCommand} from '../../../../src/shared/repository-verification.ts';
import type {
  ProjectVerificationConfig,
  VerifiedTaskCandidate,
} from '../../../../src/shared/v4-types.ts';
import {v4Api, V4ApiError} from '../../api/v4-client.ts';
import {t, type StudioLang} from './studioLocale.ts';

export function ProjectVerificationEditor({
  sessionId,
  language,
  candidate,
}: {
  readonly sessionId: string;
  readonly language: StudioLang;
  readonly candidate?: VerifiedTaskCandidate;
}): ReactElement {
  const [configuration, setConfiguration] =
    useState<ProjectVerificationConfig | null>(null);
  const [conflict, setConflict] = useState<ProjectVerificationConfig | null>(
    null,
  );
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void v4Api.getProjectVerification(sessionId).then(
      result => {
        if (!current) return;
        setConfiguration(result);
        setDraft(result.command);
        setError('');
      },
      cause => {
        if (current)
          setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
    return () => {
      current = false;
    };
  }, [sessionId, loadAttempt]);

  const save = async () => {
    if (!configuration || saving || conflict || !draft.trim()) return;
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      const result = await v4Api.saveProjectVerification(sessionId, {
        repositoryId: configuration.repositoryId,
        expectedRevision: configuration.revision,
        command: draft.trim(),
      });
      setConfiguration(result);
      setDraft(result.command);
      setSaved(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      if (cause instanceof V4ApiError && cause.status === 409) {
        const current = await v4Api
          .getProjectVerification(sessionId)
          .catch(() => null);
        if (
          current &&
          (current.revision !== configuration.revision ||
            current.repositoryId !== configuration.repositoryId)
        )
          setConflict(current);
      }
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="sd-card" data-testid="project-verification-command">
      <div className="sd-card-head">
        <span>
          {t(language, '工程验收命令', 'Project verification command')}
        </span>
      </div>
      <div className="sd-card-body">
        {error && <p role="alert">{error}</p>}
        {!configuration ? (
          error ? (
            <button
              type="button"
              className="sd-btn"
              onClick={() => setLoadAttempt(attempt => attempt + 1)}
            >
              {t(language, '重新加载', 'Reload')}
            </button>
          ) : (
            <p role="status">
              {t(
                language,
                '正在读取仓库登记配置…',
                'Loading repository setting…',
              )}
            </p>
          )
        ) : (
          <form
            onSubmit={event => {
              event.preventDefault();
              void save();
            }}
          >
            <p>
              {configuration.repositoryName} ·{' '}
              {t(language, '当前登记', 'Registered')}{' '}
              <code data-testid="project-verification-current">
                {configuration.command}
              </code>
            </p>
            {!isConfiguredVerifyCommand(configuration.command) ? (
              <p>
                {t(
                  language,
                  '尚未登记实际的测试或构建命令。',
                  'This repository still needs a test or build command.',
                )}
              </p>
            ) : candidate &&
              (candidate.verifyCommand !== configuration.command ||
                (candidate.verifyCommandRevision ?? 0) !==
                  configuration.revision) ? (
              <p role="status">
                {t(
                  language,
                  '候选的验收命令版本已过时，请重新验收后再交付。',
                  'The candidate was verified against an older setting. Verify it again before delivery.',
                )}
              </p>
            ) : null}
            <label>
              <span>{t(language, '验收命令', 'Verification command')}</span>
              <input
                className="sd-input"
                style={{width: '100%'}}
                data-testid="project-verification-input"
                value={draft}
                maxLength={512}
                disabled={saving}
                onChange={event => {
                  setDraft(event.target.value);
                  setSaved(false);
                }}
              />
            </label>
            <p>
              {t(
                language,
                '命令从仓库根运行，多个步骤用 && 串联。保存只更新配置。',
                'Commands run from the repository root. Join steps with &&. Saving updates the setting.',
              )}
            </p>
            {conflict && (
              <div role="status">
                <p>
                  {t(language, '另一窗口已保存', 'Another window saved')}{' '}
                  <code>{conflict.command}</code>
                </p>
                <button
                  type="button"
                  className="sd-btn"
                  onClick={() => {
                    setConfiguration(conflict);
                    setConflict(null);
                    setError('');
                  }}
                >
                  {t(
                    language,
                    '载入新版本，保留草稿',
                    'Load revision and keep draft',
                  )}
                </button>
              </div>
            )}
            {configuration.suggestions.length > 0 && (
              <ul>
                {configuration.suggestions.map(suggestion => (
                  <li key={suggestion.command}>
                    <code>{suggestion.command}</code> ·{' '}
                    {suggestion.manifests.join(', ')}{' '}
                    <button
                      type="button"
                      className="sd-btn"
                      disabled={saving}
                      onClick={() => {
                        setDraft(suggestion.command);
                        setSaved(false);
                      }}
                    >
                      {t(language, '采用建议', 'Use suggestion')}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <button
              className="sd-btn is-primary"
              data-testid="project-verification-save"
              disabled={
                saving ||
                Boolean(conflict) ||
                !draft.trim() ||
                draft.trim() === configuration.command
              }
              type="submit"
            >
              {t(language, '保存验收命令', 'Save verification command')}
            </button>
            {saved && (
              <span role="status"> {t(language, '已保存', 'Saved')}</span>
            )}
          </form>
        )}
      </div>
    </section>
  );
}
