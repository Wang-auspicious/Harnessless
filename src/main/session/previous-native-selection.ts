import type {ForgeStore} from '../persistence/database.ts';
import {
  directoryIdentity,
  matchesProject,
  type ProjectIdentity,
} from '../persistence/project-identity.ts';
import type {ConversationRunOptions} from '../../shared/v4-types.ts';

export function previousNativeSelection(
  store: ForgeStore,
  sessionId: string,
  channelId: string,
) {
  if (
    !store.db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_native_bindings'",
      )
      .get()
  )
    return;
  const session = store.v4.getSession(sessionId);
  const repo = session?.repoId ? store.getRepository(session.repoId) : null;
  if (!repo || session?.sessionKind !== 'workspace') return;
  const identity = directoryIdentity(session.workspacePath);
  if (
    !identity ||
    identity.root !== directoryIdentity(repo.localPath)?.root ||
    !matchesProject(
      identity,
      store.getMeta<ProjectIdentity>('repository-identity:' + repo.id) ??
        undefined,
      repo.createdAt,
    )
  )
    return;
  const row = store.db
    .prepare(
      `SELECT b.cli_id,b.model,o.options_json
    FROM session_native_bindings b JOIN v4_collab_posts p ON p.session_id=b.session_id AND p.channel_id=b.channel_id
    JOIN v4_post_run_options o ON o.post_id=p.id WHERE b.session_id=? AND b.channel_id=? AND b.workspace_key IS NOT NULL
    AND p.author_kind='human' AND json_valid(o.options_json) AND (json_extract(o.options_json,'$.cliId') IS NOT NULL OR json_extract(o.options_json,'$.providerId') IS NOT NULL) ORDER BY p.created_at DESC,p.rowid DESC LIMIT 1`,
    )
    .get(sessionId, channelId);
  if (!row) return;
  const run = JSON.parse(String(row.options_json)) as ConversationRunOptions;
  if (
    !run.cliId ||
    run.providerId ||
    !run.model ||
    run.mode === 'local' ||
    run.cliId !== row.cli_id ||
    run.model !== row.model
  )
    return;
  return {cliId: run.cliId, model: run.model, thinkingLevel: run.thinkingLevel};
}
