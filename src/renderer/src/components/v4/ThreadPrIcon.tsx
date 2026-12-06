import type {MouseEvent, ReactElement} from 'react';
import type {
  ThreadPullRequestMeta,
  ThreadPullRequestState,
} from '../../../../shared/swarm-types.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

function prGlyphName(state: ThreadPullRequestState) {
  switch (state) {
    case 'merged':
      return 'GitMergedSimple' as const;
    case 'draft':
      return 'GitPullRequestDraft' as const;
    case 'queued':
      return 'GitMergeQueue' as const;
    case 'closed':
      return 'GitPullRequestClosed' as const;
    default:
      return 'GitPullRequest' as const;
  }
}

function prStateLabel(
  state: ThreadPullRequestState,
  language: StudioLang,
): string {
  switch (state) {
    case 'merged':
      return t(language, '已合并', 'Merged');
    case 'draft':
      return t(language, '草稿', 'Draft');
    case 'queued':
      return t(language, '合并队列中', 'Merge queue');
    case 'closed':
      return t(language, '已关闭', 'Closed');
    default:
      return t(language, '开放中', 'Open');
  }
}

export function ThreadPrIcon({
  pr,
  language = 'zh-CN',
  onOpen,
  size = 'xs',
}: {
  readonly pr: ThreadPullRequestMeta;
  readonly language?: StudioLang;
  readonly onOpen?: (pr: ThreadPullRequestMeta) => void;
  readonly size?: 'xs' | 'small';
}): ReactElement {
  const title = `PR #${pr.number}${pr.title ? ` · ${pr.title}` : ''} (${prStateLabel(pr.state, language)})`;
  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onOpen?.(pr);
  };
  if (onOpen) {
    return (
      <button
        type="button"
        className={`cds-pr-icon-btn is-${pr.state}`}
        data-testid="thread-pr-icon"
        data-pr-state={pr.state}
        title={title}
        aria-label={title}
        onClick={handleClick}
      >
        <CdsIcon name={prGlyphName(pr.state)} size={size} />
      </button>
    );
  }
  return (
    <span
      className={`cds-pr-icon is-${pr.state}`}
      data-testid="thread-pr-icon"
      data-pr-state={pr.state}
      title={title}
      aria-label={title}
    >
      <CdsIcon name={prGlyphName(pr.state)} size={size} />
    </span>
  );
}
