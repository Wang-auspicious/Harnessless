import type {CollabPostRecord, PostAttachment} from '../../api/v4-types.ts';
import type {ConversationActivity} from '../../../../shared/v4-types.ts';
import {
  artifactUrl,
  patchStats,
  readFileChange,
  type ConversationFileChange,
} from '../../../../shared/conversation-files.ts';
import {
  fileReceipt,
  type FileReceipt,
  type TurnEdit,
} from './ConversationFileReceipts.tsx';
import type {StreamToolCallItem} from './ClaudeStreamCards.tsx';

export function artifactToolAttachment(
  raw: unknown,
  callId: string,
): PostAttachment | undefined {
  if (
    !raw ||
    typeof raw !== 'object' ||
    !callId ||
    !('toolCallId' in raw) ||
    raw.toolCallId !== callId ||
    !('url' in raw) ||
    !('title' in raw) ||
    typeof raw.title !== 'string'
  )
    return;
  if (!callId || !('toolCallId' in raw) || raw.toolCallId !== callId) return;
  const page = artifactUrl(raw.url);
  if (!page) return;
  const path =
    'path' in raw && typeof raw.path === 'string' ? raw.path : undefined;
  return {
    id: 'artifact-' + page.id + '-' + callId,
    kind: 'file',
    title: raw.title,
    publication: {
      id: page.id,
      title: raw.title,
      url: page.url,
      toolCallId: callId,
      path,
    },
  };
}

export function receiptForTool(
  published?: PostAttachment,
  opened?: PostAttachment,
): FileReceipt | undefined {
  const source = published ?? opened;
  const receipt = source && fileReceipt(source);
  if (receipt?.kind === 'published')
    return opened ? {...receipt, kind: 'opened'} : receipt;
}

type ToolBlock =
  | {kind: 'tools'; items: StreamToolCallItem[]; label?: string}
  | {kind: 'artifact'; id: string; item: StreamToolCallItem}
  | {kind: 'commentary' | 'summary'; id: string; text: string};

export function toolBlocks(
  items: readonly StreamToolCallItem[],
  activity?: readonly ConversationActivity[],
  summary?: string,
  showThinking = false,
) {
  const blocks: ToolBlock[] = [];
  const byId = new Map(items.map(item => [item.callId ?? item.id, item]));
  function append(item: StreamToolCallItem, label?: string) {
    if (item.artifact) {
      blocks.push({kind: 'artifact', id: item.id, item});
      return;
    }
    const effectiveLabel = label ?? item.batchLabel;
    const last = blocks.at(-1);
    if (
      last?.kind === 'tools' &&
      (!effectiveLabel || !last.label || last.label === effectiveLabel)
    ) {
      if (!last.label && effectiveLabel) last.label = effectiveLabel;
      last.items.push(item);
    } else {
      blocks.push({kind: 'tools', items: [item], label: effectiveLabel});
    }
  }
  if (
    showThinking &&
    summary &&
    !activity?.some(entry => entry.kind === 'summary')
  )
    blocks.push({kind: 'summary', id: 'summary', text: summary});
  for (const entry of activity ?? []) {
    if (entry.kind === 'tool') {
      append(
        byId.get(entry.id) ?? {
          id: entry.id,
          name: entry.tool,
          target: entry.target,
          output: entry.detail,
          state:
            entry.status === 'started'
              ? 'busy'
              : entry.status === 'failed'
                ? 'failed'
                : 'done',
        },
        entry.batchLabel,
      );
      byId.delete(entry.id);
    } else if (entry.kind === 'commentary' || showThinking) blocks.push(entry);
  }
  for (const item of byId.values()) append(item, item.batchLabel);
  return blocks;
}

export interface TurnFiles {
  edits: TurnEdit[];
  publications: PostAttachment[];
}

const scratchpadSuffix =
  '[A-Za-z0-9-]+/[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}/scratchpad(?:/|$)';
const unixScratchpad = new RegExp(
  '^(?:/private)?/tmp/claude-\\d+/' + scratchpadSuffix,
);
const windowsScratchpad = new RegExp(
  '^[A-Z]:/Users/[^/]+/AppData/Local/Temp/claude/' + scratchpadSuffix,
  'i',
);

export function appendToolFiles(
  files: TurnFiles,
  items: readonly StreamToolCallItem[],
) {
  const runId = items[0]?.id;
  for (const item of items) {
    if (item.state !== 'done') continue;
    if (item.publication) files.publications.push(item.publication);
    const change = item.fileChange;
    if (!change) continue;
    files.edits.push({
      path: change.path,
      patch: change.patch,
      added: change.added,
      removed: change.removed,
      created: change.created,
      overwrite: change.operation === 'write' && !change.fromSidecar,
      bare: items.length === 1,
      runId,
    });
  }
}

export function editFromTool(
  name: string,
  data: Record<string, unknown>,
): ConversationFileChange | undefined {
  if (data.staged !== undefined || data.isMemoryPath === true) return;
  let change = readFileChange(data.fileChange);
  const tool = name.toLowerCase();
  if (
    !change &&
    (tool === 'edit' || tool === 'write' || tool === 'multiedit')
  ) {
    const patch =
      typeof data.output === 'string' && patchStats(data.output)
        ? data.output
        : undefined;
    if (
      patch ||
      typeof data.diffAdd === 'number' ||
      typeof data.diffDel === 'number'
    ) {
      change = readFileChange({
        path: data.path,
        patch,
        added: data.diffAdd,
        removed: data.diffDel,
      });
    }
  }
  if (
    !change ||
    (change.patch === undefined &&
      change.added === undefined &&
      change.removed === undefined)
  )
    return;
  const path = change.path.replaceAll('\\', '/');
  if (
    unixScratchpad.test(path) ||
    windowsScratchpad.test(path) ||
    /(?:^|\/)\.claude\/(?:projects\/[^/]+\/memory|agent-memory(?:-local)?\/[^/]+)(?:\/|$)/i.test(
      path,
    )
  )
    return;
  return {
    ...change,
    operation: change.operation ?? (tool === 'write' ? 'write' : 'edit'),
  };
}

export function postTurnTails(
  posts: readonly CollabPostRecord[],
  read: (post: CollabPostRecord) => {
    items: StreamToolCallItem[];
    activity?: readonly ConversationActivity[];
  },
  activeIds: ReadonlySet<string>,
  showThinking: boolean,
) {
  const tails = new Map<string, TurnFiles>();
  let files: TurnFiles = {edits: [], publications: []};
  let last = '';
  let active = false;
  const finish = () => {
    if (last && !active && files.edits.length) tails.set(last, files);
  };
  for (const post of posts) {
    if (post.authorKind === 'human') {
      finish();
      files = {edits: [], publications: []};
      last = '';
      active = activeIds.has(post.id);
      continue;
    }
    if (
      post.attachments.length &&
      post.attachments.every(a => a.traceMode === 'plan') &&
      !post.content.trim()
    )
      continue;
    const {items, activity} = read(post);
    for (const block of toolBlocks(items, activity, undefined, showThinking)) {
      if (block.kind === 'tools') appendToolFiles(files, block.items);
      if (block.kind === 'artifact') appendToolFiles(files, [block.item]);
    }
    if (
      post.content.trim() ||
      post.attachments.some(
        a =>
          fileReceipt(a) ||
          (a.traceMode !== 'plan' && a.traceStatus === 'done'),
      )
    )
      last = post.id;
    if (activeIds.has(post.id)) active = true;
  }
  finish();
  return tails;
}
