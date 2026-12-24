import {lstat, open, readdir, realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import {isAbsolute, join, relative} from 'node:path';
import {createInterface} from 'node:readline';
import type {RequirementSpecWorkflow} from '../../shared/spec-workflow.ts';
import type {ForgeStore} from '../persistence/database.ts';
import {sameWorkspacePath} from '../persistence/workspace-path.ts';
import {
  nativeWorkspaceKey,
  sessionWorkflowScope,
} from '../session/workflow-scope.ts';
import {numberedPage} from './codex-review-files.ts';

async function initialRead(
  id: string,
  root: string,
  started: string,
  readAt: string,
  collected: string,
  page: string,
) {
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      id,
    )
  )
    return false;
  const time = new Date(parseInt(id.replaceAll('-', '').slice(0, 12), 16));
  const home = await realpath(
    process.env.CODEX_HOME?.trim() || join(homedir(), '.codex'),
  );
  const folder = join(
    home,
    'sessions',
    String(time.getFullYear()),
    String(time.getMonth() + 1).padStart(2, '0'),
    String(time.getDate()).padStart(2, '0'),
  );
  if (relative(folder, await realpath(folder))) return false;
  const files = (await readdir(folder)).filter(
    name => name.startsWith('rollout-') && name.endsWith('-' + id + '.jsonl'),
  );
  if (files.length !== 1) return false;
  const path = join(folder, files[0]!);
  const stat = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1) return false;
  const file = await open(path, 'r');
  try {
    const current = await file.stat();
    if (
      current.dev !== stat.dev ||
      current.ino !== stat.ino ||
      current.nlink !== 1
    )
      return false;
    const input = file.createReadStream({
      end: 2 * 1024 * 1024 - 1,
      autoClose: false,
    });
    const lines = createInterface({input, crlfDelay: Infinity});
    let first = true;
    let call: string | undefined;
    for await (const line of lines) {
      if (!first && !line.includes('"custom_tool_call')) continue;
      const {timestamp, type, payload: p} = JSON.parse(line);
      if (first) {
        if (
          type !== 'session_meta' ||
          p.id !== id ||
          !isAbsolute(p.cwd) ||
          relative(root, p.cwd)
        )
          return false;
        first = false;
        continue;
      }
      if (
        type !== 'response_item' ||
        !(timestamp >= started && timestamp <= collected)
      )
        continue;
      if (
        p.type === 'custom_tool_call' &&
        p.name === 'exec' &&
        p.status === 'completed' &&
        timestamp <= readAt &&
        typeof p.call_id === 'string' &&
        p.call_id &&
        /tools\.mcp__harnessless__review_read_file\(\s*\{\s*path\s*:\s*["']README\.md["']\s*\}\s*\)/.test(
          p.input,
        )
      ) {
        if (call) return false;
        call = p.call_id;
      }
      if (
        !call ||
        p.type !== 'custom_tool_call_output' ||
        p.call_id !== call ||
        timestamp < readAt
      )
        continue;
      if (!Array.isArray(p.output)) return false;
      for (const item of p.output) {
        if (
          item.type !== 'input_text' ||
          !item.text?.includes('README.md (nextStart: end)')
        )
          continue;
        const result = JSON.parse(item.text);
        const content = result.value?.content;
        if (
          result.status === 'fulfilled' &&
          !result.value.isError &&
          content?.length === 1 &&
          content[0].type === 'text' &&
          content[0].text === page
        )
          return true;
      }
      return false;
    }
    return false;
  } finally {
    await file.close();
  }
}

// Older journals record the host read but keep its numbered result only in the bound native session.
export async function recordedBootstrapReadme(
  store: ForgeStore,
  wf: RequirementSpecWorkflow,
  text: string,
) {
  const source = wf.userInput;
  const request = source?.versions[0];
  const session = source && store.v4.getSession(source.sessionId);
  if (
    !source ||
    !request ||
    !session ||
    session.repoId !== wf.repoId ||
    !sameWorkspacePath(session.workspacePath, wf.workspacePath)
  )
    return false;
  const scope = sessionWorkflowScope(store, session.id);
  if (scope && scope.workflowId !== wf.id) return false;
  const page = numberedPage('README.md', text, 0, {});
  if (!page.startsWith('README.md (nextStart: end)\n')) return false;
  const key = nativeWorkspaceKey(
    session,
    source.channelId,
    wf.workspacePath,
    scope,
    false,
  );
  const rows = store.db
    .prepare(
      `WITH tools AS (
        SELECT created_at,updated_at,json_extract(payload_json,'$.tool') AS tool,
               json_extract(payload_json,'$.input') AS input,json_extract(payload_json,'$.output') AS output
          FROM session_journal_entries
         WHERE session_id=? AND channel_id=? AND turn_id=? AND kind='tool_call'
           AND status='completed' AND superseded_by_attempt_id IS NULL
           AND created_at>=? AND updated_at<=? AND json_extract(payload_json,'$.ok')=1
      )
      SELECT b.provider_session_id AS id,r.created_at AS readAt FROM session_native_bindings b
        JOIN tools r ON r.tool='review_read_file' AND r.input='{"path":"README.md"}'
       WHERE b.session_id=? AND b.channel_id=? AND b.workspace_key=? AND b.cli_id='codex'
         AND (SELECT COUNT(*) FROM session_native_bindings WHERE cli_id='codex' AND provider_session_id=b.provider_session_id)=1
         AND EXISTS(SELECT 1 FROM tools WHERE tool='Bash' AND input='{"command":"git status --short --branch"}'
                     AND output=? AND updated_at<=r.created_at) LIMIT 2`,
    )
    .all(
      session.id,
      source.channelId,
      request.messageId,
      request.receivedAt,
      wf.grounding.collectedAt,
      session.id,
      source.channelId,
      key,
      '## harnessless/bootstrap\n D .gitignore\n?? README.md\n',
    );
  const row = rows[0];
  if (
    rows.length !== 1 ||
    typeof row?.id !== 'string' ||
    typeof row.readAt !== 'string'
  )
    return false;
  return initialRead(
    row.id,
    wf.workspacePath,
    request.receivedAt,
    row.readAt,
    wf.grounding.collectedAt,
    page,
  );
}
