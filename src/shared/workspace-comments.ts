export interface WorkspaceComment {
  readonly id: string;
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly quote: string;
  readonly body: string;
  readonly updatedAt: string;
}

export type WorkspaceCommentInput = Pick<
  WorkspaceComment,
  'id' | 'startLine' | 'endLine' | 'quote' | 'body'
>;

export const WORKSPACE_COMMENT_LIMIT = 2000;
export const WORKSPACE_QUOTE_LIMIT = 8000;

export function workspaceLineQuote(
  content: string | readonly string[],
  startLine: number,
  endLine: number,
): string | undefined {
  const lines =
    typeof content === 'string' ? content.split(/\r\n?|\n/) : content;
  if (startLine < 1 || endLine < startLine || endLine > lines.length) {
    return undefined;
  }
  return lines.slice(startLine - 1, endLine).join('\n');
}

export function workspaceLineLocation(start: number, end: number): string {
  return start === end ? `L${start}` : `L${start}–L${end}`;
}
