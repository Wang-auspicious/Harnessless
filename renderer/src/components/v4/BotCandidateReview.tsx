import {useEffect, useRef, useState, type ReactElement} from 'react';
import type {BotCandidateReviewPage} from '../../../../src/shared/swarm-types.ts';
import {V4ApiError, v4Api} from '../../api/v4-client.ts';
import {t, type StudioLang} from './studioLocale.ts';

const diffLineClass = (line: string): string =>
  line.startsWith('@@')
    ? 'is-hunk'
    : line.startsWith('+++') ||
        line.startsWith('---') ||
        line.startsWith('diff ')
      ? 'is-meta'
      : line.startsWith('+')
        ? 'is-add'
        : line.startsWith('-')
          ? 'is-del'
          : '';

function UnifiedDiff({text}: {text: string}): ReactElement {
  const lines = text.split('\n');
  return (
    <pre data-testid="bot-candidate-diff" className="yj-diff-block">
      {lines.map((line, index) => (
        <span
          className={`yj-diff-line ${diffLineClass(line)}`}
          key={`${index}-${line}`}
        >
          {line}
          {index < lines.length - 1 ? '\n' : ''}
        </span>
      ))}
    </pre>
  );
}

export function BotCandidateReview({
  sessionId,
  threadId,
  language,
}: {
  readonly sessionId: string;
  readonly threadId: string;
  readonly language: StudioLang;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState<BotCandidateReviewPage | null>(null);
  const [previous, setPrevious] = useState<readonly number[]>([]);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );

  const load = async (
    query?: {
      readonly commit?: string;
      readonly file?: string;
      readonly offset?: number;
    },
    history: readonly number[] = [],
  ) => {
    const request = ++generation.current;
    setPending(true);
    setError('');
    try {
      const result = await v4Api.getScopedCandidateReview(
        sessionId,
        threadId,
        query,
      );
      if (generation.current !== request) return;
      setPage(result);
      setPrevious(history);
    } catch (cause) {
      if (generation.current !== request) return;
      if (cause instanceof V4ApiError && cause.status === 404) {
        setError(
          t(
            language,
            '该线程暂无待审 Git 候选差异（可能已合并或仅做只读检查）。点击上方「查看线程记录」可查阅完整执行明细。',
            'No pending Git candidate diff for this thread (it may already be applied or read-only). Open the thread transcript to inspect full output.',
          ),
        );
      } else {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (generation.current === request) setPending(false);
    }
  };
  const close = () => {
    generation.current++;
    setOpen(false);
    setPending(false);
    setPage(null);
    setError('');
  };

  if (!open)
    return (
      <button
        type="button"
        className="sd-btn"
        data-testid="bot-candidate-review-toggle"
        onClick={() => {
          setOpen(true);
          void load();
        }}
      >
        {t(language, '审查候选改动', 'Review candidate changes')}
      </button>
    );

  return (
    <section className="sd-card" data-testid="bot-candidate-review">
      <div className="sd-card-head">
        <span>{t(language, '候选改动', 'Candidate changes')}</span>
        <button type="button" className="sd-btn" onClick={close}>
          {t(language, '收起', 'Hide')}
        </button>
      </div>
      <div className="sd-card-body">
        {pending && (
          <p role="status">
            {t(language, '正在读取 Git 差异…', 'Loading Git diff…')}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        {page && (
          <>
            <p>
              {t(
                language,
                '已通过原验收命令',
                'Passed the recorded verification command',
              )}{' '}
              <code>{page.verificationCommand}</code>
            </p>
            {!page.verificationCurrent && (
              <p>
                {t(
                  language,
                  '工程登记的验收命令已更新。此处显示原验收记录。',
                  'The registered verification setting has changed. This is the original result.',
                )}
              </p>
            )}
            <p>
              {page.worktreeState === 'at_base'
                ? t(
                    language,
                    '原工作区仍位于父提交，候选待应用。',
                    'The original checkout is at the parent commit. The candidate is awaiting application.',
                  )
                : page.worktreeState === 'contains_candidate'
                  ? t(
                      language,
                      '原工作区 HEAD 历史中已有此候选。',
                      'The original checkout includes this candidate in its HEAD history.',
                    )
                  : t(
                      language,
                      '原工作区 HEAD 已变更，其历史中没有候选 SHA。',
                      'The original checkout has moved and does not contain this candidate SHA.',
                    )}
            </p>
            <dl>
              <dt>{t(language, '候选提交', 'Candidate commit')}</dt>
              <dd>
                <code
                  style={{overflowWrap: 'anywhere'}}
                  data-testid="bot-candidate-sha"
                >
                  {page.commitSha}
                </code>
              </dd>
              <dt>{t(language, '父提交', 'Parent commit')}</dt>
              <dd>
                <code
                  style={{overflowWrap: 'anywhere'}}
                  data-testid="bot-candidate-parent"
                >
                  {page.parentSha}
                </code>
              </dd>
              <dt>{t(language, '候选分支', 'Candidate branch')}</dt>
              <dd>
                <code style={{overflowWrap: 'anywhere'}}>{page.branch}</code>
              </dd>
            </dl>
            <label>
              {t(language, '已授权改动文件', 'Authorized changed files')}
              <select
                className="sd-input"
                value={page.file}
                disabled={pending}
                onChange={event =>
                  void load({commit: page.commitSha, file: event.target.value})
                }
              >
                {page.changedFiles.map(file => (
                  <option key={file}>{file}</option>
                ))}
              </select>
            </label>
            <UnifiedDiff text={page.patch} />
            {(previous.length > 0 || page.nextOffset !== null) && (
              <div className="sd-toolbar-row">
                <button
                  type="button"
                  className="sd-btn"
                  disabled={pending || previous.length === 0}
                  onClick={() =>
                    void load(
                      {
                        commit: page.commitSha,
                        file: page.file,
                        offset: previous.at(-1),
                      },
                      previous.slice(0, -1),
                    )
                  }
                >
                  {t(language, '上一页', 'Previous page')}
                </button>
                <span>
                  {page.offset + 1}–{page.offset + page.patch.length} /{' '}
                  {page.totalLength}
                </span>
                <button
                  type="button"
                  className="sd-btn"
                  disabled={pending || page.nextOffset === null}
                  onClick={() => {
                    if (page.nextOffset !== null)
                      void load(
                        {
                          commit: page.commitSha,
                          file: page.file,
                          offset: page.nextOffset,
                        },
                        [...previous, page.offset],
                      );
                  }}
                >
                  {t(language, '下一页', 'Next page')}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
