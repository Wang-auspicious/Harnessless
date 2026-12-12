import type {DatabaseSync} from 'node:sqlite';
import {ForgeError} from '../../shared/errors.ts';
import {
  WORKSPACE_COMMENT_LIMIT,
  WORKSPACE_QUOTE_LIMIT,
  workspaceLineQuote,
  type WorkspaceComment,
} from '../../shared/workspace-comments.ts';
import {browserFilePreview, workspaceSubpath} from './workspace-browser.ts';

export async function applyWorkspaceCommentRequest({
  db,
  scope,
  sessionId,
  target,
  method,
  url,
  readBody,
}: {
  readonly db: DatabaseSync;
  readonly scope: Parameters<typeof browserFilePreview>[0];
  readonly sessionId: string;
  readonly target: string;
  readonly method: 'GET' | 'POST' | 'DELETE';
  readonly url: URL;
  readonly readBody: () => Promise<unknown>;
}): Promise<readonly WorkspaceComment[] | WorkspaceComment | null> {
  const scopeKey = JSON.stringify([
    scope.root,
    scope.commit ?? '',
    scope.base ?? '',
  ]);
  if (method === 'DELETE') {
    const id = url.searchParams.get('id') ?? '';
    db.prepare(
      'DELETE FROM v4_workspace_comments WHERE session_id=? AND scope_key=? AND path=? AND id=?',
    ).run(sessionId, scopeKey, workspaceSubpath(scope, target), id);
    return null;
  }

  const file = await browserFilePreview(scope, target);
  if (file.kind !== 'text') {
    throw new ForgeError('VALIDATION_ERROR', '此文件不支持文字评论。', 400);
  }

  const keys = [sessionId, scopeKey, file.path];
  if (method === 'GET') {
    return db
      .prepare(
        `SELECT id, path, start_line AS startLine, end_line AS endLine,
              quote, body, updated_at AS updatedAt
         FROM v4_workspace_comments
        WHERE session_id=? AND scope_key=? AND path=?
        ORDER BY start_line, end_line, updated_at, id`,
      )
      .all(...keys)
      .map(row => ({
        id: String(row.id),
        path: String(row.path),
        startLine: Number(row.startLine),
        endLine: Number(row.endLine),
        quote: String(row.quote),
        body: String(row.body),
        updatedAt: String(row.updatedAt),
      }));
  }
  const input = await readBody();
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ForgeError('VALIDATION_ERROR', '评论格式无效。', 400);
  }
  const {id, startLine, endLine, quote, body} = Object.fromEntries(
    Object.entries(input),
  );
  if (
    typeof id !== 'string' ||
    !/^[\da-f-]{36}$/i.test(id) ||
    typeof startLine !== 'number' ||
    !Number.isSafeInteger(startLine) ||
    typeof endLine !== 'number' ||
    !Number.isSafeInteger(endLine) ||
    endLine - startLine >= 100 ||
    typeof quote !== 'string' ||
    quote.length > WORKSPACE_QUOTE_LIMIT ||
    typeof body !== 'string' ||
    !body.trim() ||
    body.trim().length > WORKSPACE_COMMENT_LIMIT
  ) {
    throw new ForgeError('VALIDATION_ERROR', '评论或行范围无效。', 400);
  }
  if (workspaceLineQuote(file.content, startLine, endLine) !== quote) {
    throw new ForgeError('CONFLICT', '原文已变更。刷新后请重新选择行。', 409);
  }
  const comment: WorkspaceComment = {
    id,
    path: file.path,
    startLine,
    endLine,
    quote,
    body: body.trim(),
    updatedAt: new Date().toISOString(),
  };
  db.prepare(
    `INSERT INTO v4_workspace_comments
       (session_id, scope_key, path, id, start_line, end_line, quote, body, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (session_id, scope_key, path, id) DO UPDATE SET
       start_line=excluded.start_line, end_line=excluded.end_line,
       quote=excluded.quote, body=excluded.body, updated_at=excluded.updated_at`,
  ).run(
    ...keys,
    id,
    startLine,
    endLine,
    quote,
    comment.body,
    comment.updatedAt,
  );
  return comment;
}
