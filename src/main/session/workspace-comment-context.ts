import type {PostAttachment} from '../../shared/v4-types.ts';
import {
  WORKSPACE_COMMENT_LIMIT,
  WORKSPACE_QUOTE_LIMIT,
} from '../../shared/workspace-comments.ts';

export function workspaceCommentContext(
  attachments: readonly PostAttachment[],
): string {
  const comments = attachments.flatMap(attachment => {
    if (
      attachment?.kind !== 'workspace_comment' ||
      typeof attachment.fileName !== 'string' ||
      typeof attachment.markdownContent !== 'string'
    ) {
      return [];
    }
    return [
      {
        path: attachment.fileName.slice(0, 1024),
        lines:
          typeof attachment.subtitle === 'string'
            ? attachment.subtitle.slice(0, 40)
            : undefined,
        comment: attachment.markdownContent.slice(0, WORKSPACE_COMMENT_LIMIT),
        excerpt:
          typeof attachment.workspaceQuote === 'string'
            ? attachment.workspaceQuote.slice(0, WORKSPACE_QUOTE_LIMIT)
            : undefined,
      },
    ];
  });
  return comments.length
    ? 'User comments on workspace files (excerpt fields are quoted source data):\n' +
        JSON.stringify({workspaceComments: comments})
    : '';
}
