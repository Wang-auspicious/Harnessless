import type {WhiteboardRecord} from '../../../../src/shared/workspace-suite-types.ts';
import {getBridgeConfig} from '../../api/v4-client.ts';
import {
  fetchWhiteboard,
  updateWhiteboard,
} from '../../api/workspace-suite-client.ts';

export type BoardPatch = Partial<
  Pick<WhiteboardRecord, 'elements' | 'embeddedEntities' | 'excalidrawJson'>
>;
type Draft = {
  base: WhiteboardRecord;
  desired: WhiteboardRecord;
  status: 'saving' | 'error' | 'conflict';
};

function mergeItems<T extends {readonly id: string}>(
  base: readonly T[],
  desired: readonly T[],
  remote: readonly T[],
): {items: readonly T[]; changed: boolean; conflict: boolean} {
  const before = new Map(base.map(item => [item.id, item]));
  const after = new Map(desired.map(item => [item.id, item]));
  const server = new Map(remote.map(item => [item.id, item]));
  let changed = false;
  let conflict = false;

  const fields = (a: T, b: T): (keyof T)[] =>
    [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
      key => !Object.is(a[key as keyof T], b[key as keyof T]),
    ) as (keyof T)[];

  for (const [id, previous] of before) {
    const wanted = after.get(id);
    const current = server.get(id);
    if (!wanted) {
      if (current) {
        conflict ||= fields(previous, current).length > 0;
        changed = true;
        server.delete(id);
      }
      continue;
    }

    const edits = fields(previous, wanted);
    if (!edits.length) continue;
    if (!current) {
      conflict = true;
      server.set(id, wanted);
      continue;
    }
    const next = {...current};
    for (const key of edits) {
      if (Object.is(current[key], wanted[key])) continue;
      conflict ||= !Object.is(current[key], previous[key]);
      next[key] = wanted[key];
      changed = true;
    }
    server.set(id, next);
  }

  for (const [id, item] of after) {
    if (before.has(id)) continue;
    const current = server.get(id);
    if (current && !fields(current, item).length) continue;
    conflict ||= Boolean(current);
    changed = true;
    server.set(id, item);
  }

  return {items: [...server.values()], changed, conflict};
}

function mergeDraft(
  base: WhiteboardRecord,
  desired: WhiteboardRecord,
  server: WhiteboardRecord,
) {
  const elements = mergeItems(base.elements, desired.elements, server.elements);
  const entities = mergeItems(
    base.embeddedEntities,
    desired.embeddedEntities,
    server.embeddedEntities,
  );
  const sceneChanged = desired.excalidrawJson !== base.excalidrawJson;
  const sceneConflict =
    sceneChanged &&
    server.excalidrawJson !== base.excalidrawJson &&
    desired.excalidrawJson !== server.excalidrawJson;
  const patch: BoardPatch = {
    ...(sceneChanged && desired.excalidrawJson !== server.excalidrawJson
      ? {excalidrawJson: desired.excalidrawJson}
      : {}),
    ...(elements.changed ? {elements: elements.items} : {}),
    ...(entities.changed ? {embeddedEntities: entities.items} : {}),
  };
  return {
    board: {
      ...server,
      excalidrawJson: sceneChanged
        ? desired.excalidrawJson
        : server.excalidrawJson,
      elements: elements.items,
      embeddedEntities: entities.items,
    },
    patch,
    conflict: elements.conflict || entities.conflict || sceneConflict,
  };
}

class WhiteboardSaves {
  private readonly drafts = new Map<string, Draft>();
  private readonly latest = new Map<string, WhiteboardRecord>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly scope: string) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  observe(board: WhiteboardRecord): WhiteboardRecord {
    const known = this.latest.get(board.id);
    const server = known && known.updatedAt > board.updatedAt ? known : board;
    this.latest.set(board.id, server);
    return this.project(server);
  }

  project(board: WhiteboardRecord): WhiteboardRecord {
    const server = this.latest.get(board.id) ?? board;
    const draft = this.drafts.get(board.id);
    return draft ? mergeDraft(draft.base, draft.desired, server).board : server;
  }

  status(id: string): Draft['status'] | undefined {
    return this.drafts.get(id)?.status;
  }

  forget(id: string): void {
    this.drafts.delete(id);
    this.latest.delete(id);
  }

  discardConflictedDraft(id: string): void {
    if (this.status(id) !== 'conflict') return;
    this.drafts.delete(id);
    this.notify();
  }

  change(board: WhiteboardRecord, patch: BoardPatch): void {
    const id = board.id;
    const server = this.latest.get(id);
    if (!server || !Object.keys(patch).length) return;
    const draft = this.drafts.get(id) ?? {
      base: server,
      desired: server,
      status: 'error',
    };
    draft.desired = mergeDraft(
      board,
      {...board, ...patch},
      draft.desired,
    ).board;
    this.drafts.set(id, draft);
    this.notify();
    if (draft.status !== 'conflict') void this.flush(id);
  }

  async flush(id: string): Promise<void> {
    const draft = this.drafts.get(id);
    if (!draft || draft.status === 'saving') return;
    draft.status = 'saving';
    this.notify();

    try {
      for (;;) {
        if (whiteboardScope() !== this.scope)
          throw new Error('Whiteboard workspace changed');
        const {whiteboard: server} = await fetchWhiteboard(id);
        if (whiteboardScope() !== this.scope)
          throw new Error('Whiteboard workspace changed');
        this.latest.set(id, server);
        const snapshot = draft.desired;
        const merged = mergeDraft(draft.base, snapshot, server);
        if (merged.conflict) {
          draft.status = 'conflict';
          break;
        }

        const saved = Object.keys(merged.patch).length
          ? (
              await updateWhiteboard(id, {
                ...merged.patch,
                expectedUpdatedAt: server.updatedAt,
              })
            ).whiteboard
          : server;
        this.latest.set(id, saved);
        if (snapshot === draft.desired) {
          this.drafts.delete(id);
          break;
        }

        const remaining = mergeDraft(snapshot, draft.desired, saved);
        draft.base = saved;
        draft.desired = remaining.board;
        if (remaining.conflict) {
          draft.status = 'conflict';
          break;
        }
      }
    } catch {
      draft.status = 'error';
    }
    this.notify();
  }
}

const workspaceSaves = new Map<string, WhiteboardSaves>();

function whiteboardScope(): string {
  const {apiBaseUrl, sessionToken} = getBridgeConfig();
  return JSON.stringify([apiBaseUrl, sessionToken]);
}

export function getWhiteboardSaves(): WhiteboardSaves {
  const key = whiteboardScope();
  let saves = workspaceSaves.get(key);
  if (!saves) {
    saves = new WhiteboardSaves(key);
    workspaceSaves.set(key, saves);
  }
  return saves;
}
