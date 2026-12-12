import type {
  ChatReasoningEffort,
  ConversationRunOptions,
} from '../../../../shared/v4-types.ts';
import type {PostAttachment} from '../../api/v4-types.ts';

/** The destination and normalized payload are bound on the first send attempt. */
export interface ChannelSendIntent {
  readonly id: string;
  destination?: {readonly sessionId: string; readonly channelId?: string};
  payload?: {
    readonly thinkingLevel?: ChatReasoningEffort;
    readonly composerRun?: ConversationRunOptions;
    readonly content: string;
    readonly attachments?: readonly PostAttachment[];
  };
}

interface ChatDraft {
  readonly text: string;
  readonly attachments: readonly PostAttachment[];
  readonly intent?: ChannelSendIntent;
}

interface ComposerDraft extends ChatDraft {
  readonly previousDrafts: readonly ChatDraft[];
  readonly sendError?: string;
  readonly readingAttachments?: number;
  readonly sending?: ChatDraft;
  readonly recoveryLimited?: boolean;
}

interface ChatLocation {
  readonly sessionId: string | null;
  readonly channel: string;
}

const emptyDraft: ComposerDraft = {
  text: '',
  attachments: [],
  previousDrafts: [],
};
const RECOVERY_BYTES = 1024 * 1024;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;
}

function readAttachments(
  value: unknown,
): readonly PostAttachment[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: PostAttachment[] = [];
  for (const entry of value) {
    const attachment = record(entry);
    if (
      !attachment ||
      typeof attachment.id !== 'string' ||
      typeof attachment.title !== 'string'
    )
      return undefined;
    const {id, kind, title} = attachment;
    if (
      kind !== 'image' &&
      kind !== 'video' &&
      kind !== 'file' &&
      kind !== 'workspace_comment' &&
      kind !== 'link_preview' &&
      kind !== 'html_mockup'
    )
      return undefined;
    const optionalText = (name: string): string | undefined => {
      const value = attachment[name];
      return typeof value === 'string' ? value : undefined;
    };
    result.push({
      id,
      kind,
      title,
      subtitle: optionalText('subtitle'),
      fileName: optionalText('fileName'),
      mimeType: optionalText('mimeType'),
      fileSizeBytes:
        typeof attachment.fileSizeBytes === 'number'
          ? attachment.fileSizeBytes
          : undefined,
      url: optionalText('url'),
      markdownContent: optionalText('markdownContent'),
      workspaceQuote: optionalText('workspaceQuote'),
      htmlContent: optionalText('htmlContent'),
      domain: optionalText('domain'),
    });
  }
  return result;
}

function readIntent(
  value: unknown,
  owner: string | null,
): ChannelSendIntent | undefined {
  const intent = record(value);
  if (
    !intent ||
    typeof intent.id !== 'string' ||
    !/^[a-z0-9][a-z0-9_-]{7,79}$/i.test(intent.id)
  )
    return undefined;
  const payload = record(intent.payload);
  const destination = record(intent.destination);
  const attachments =
    payload?.attachments === undefined
      ? undefined
      : readAttachments(payload.attachments);
  if (
    (payload?.attachments !== undefined && !attachments) ||
    (payload && typeof payload.content !== 'string')
  )
    return undefined;
  if (
    destination &&
    (typeof destination.sessionId !== 'string' ||
      destination.sessionId !== owner ||
      (destination.channelId !== undefined &&
        typeof destination.channelId !== 'string'))
  )
    return undefined;
  return {
    id: intent.id,
    destination:
      destination && typeof destination.sessionId === 'string'
        ? {
            sessionId: destination.sessionId,
            channelId:
              typeof destination.channelId === 'string'
                ? destination.channelId
                : undefined,
          }
        : undefined,
    payload:
      payload && typeof payload.content === 'string'
        ? {
            content: payload.content,
            attachments,
            ...(payload.thinkingLevel
              ? {thinkingLevel: payload.thinkingLevel as ChatReasoningEffort}
              : {}),
            ...(record(payload.composerRun)
              ? {
                  composerRun: record(
                    payload.composerRun,
                  ) as ConversationRunOptions,
                }
              : {}),
          }
        : undefined,
  };
}

function readDraft(
  value: unknown,
  owner: string | null,
): ChatDraft | undefined {
  const draft = record(value);
  if (!draft || typeof draft.text !== 'string') return undefined;
  const attachments = readAttachments(draft.attachments);
  if (!attachments) return undefined;
  const intent = readIntent(draft.intent, owner);
  if (draft.intent && !intent) return undefined;
  return {text: draft.text, attachments, intent};
}

function hasContent(draft: ChatDraft): boolean {
  return Boolean(draft.text || draft.attachments.length);
}

function draftSize(item: ChatDraft): number {
  const attachments = [
    ...item.attachments,
    ...(item.intent?.payload?.attachments ?? []),
  ];
  return (
    item.text.length +
    (item.intent?.payload?.content.length ?? 0) +
    attachments.reduce(
      (sum, attachment) =>
        sum +
        Object.values(attachment).reduce<number>(
          (total, value) =>
            total + (typeof value === 'string' ? value.length : 0),
          0,
        ),
      0,
    )
  );
}

function preservePrevious(
  current: ComposerDraft,
  previous: ChatDraft,
): ComposerDraft {
  if (!hasContent(previous)) return current;
  return hasContent(current)
    ? {...current, previousDrafts: [...current.previousDrafts, previous]}
    : {...current, ...previous};
}

class DraftBuffer {
  private listeners = new Set<() => void>();
  readonly restoredRequests = new Map<string, string>();
  private value: ComposerDraft;
  private readonly changed: () => void;

  constructor(value: ComposerDraft, changed: () => void) {
    this.value = value;
    this.changed = changed;
    if (value.sending)
      this.value = preservePrevious(
        {...value, sending: undefined},
        value.sending,
      );
    for (const draft of [this.value, ...this.value.previousDrafts]) {
      if (draft.intent?.destination)
        this.restoredRequests.set(
          draft.intent.id,
          draft.intent.destination.sessionId,
        );
    }
  }

  read = (): ComposerDraft => this.value;

  update = (change: (current: ComposerDraft) => ComposerDraft): void => {
    const next = change(this.value);
    if (next === this.value) return;
    this.value = next;
    this.changed();
    this.notify();
  };

  private notify(): void {
    for (const notify of this.listeners) notify();
  }

  markRecoveryLimited(): void {
    if (this.value.recoveryLimited) return;
    this.value = {...this.value, recoveryLimited: true};
    this.notify();
  }

  clearReceived(requestId: string): void {
    this.restoredRequests.delete(requestId);
    this.update(draft => ({
      ...draft,
      ...(draft.intent?.id === requestId
        ? {text: '', attachments: [], intent: undefined, sendError: undefined}
        : {}),
      previousDrafts: draft.previousDrafts.filter(
        item => item.intent?.id !== requestId,
      ),
    }));
  }

  subscribe = (notify: () => void): (() => void) => {
    this.listeners.add(notify);
    return () => this.listeners.delete(notify);
  };
}

/** Drafts live in this window, including while another page is open. */
export class ChatDrafts {
  private buffers = new Map<string, DraftBuffer>();
  private readonly pending = new Map<string | null, symbol>();
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private location: ChatLocation | undefined;
  private readonly storage?: {readonly data: Storage; readonly key: string};

  constructor(storage?: {readonly data: Storage; readonly key: string}) {
    this.storage = storage;
    try {
      const raw = storage?.data.getItem(storage.key);
      if (!raw || raw.length * 2 > RECOVERY_BYTES) return;
      const snapshot = record(JSON.parse(raw));
      const location = record(snapshot?.location);
      if (
        location &&
        (location.sessionId === null ||
          typeof location.sessionId === 'string') &&
        typeof location.channel === 'string'
      ) {
        this.location = {
          sessionId: location.sessionId,
          channel: location.channel,
        };
      }
      if (!Array.isArray(snapshot?.drafts)) return;
      for (const value of snapshot.drafts) {
        const entry = record(value);
        if (
          !entry ||
          (entry.sessionId !== null && typeof entry.sessionId !== 'string') ||
          typeof entry.channel !== 'string'
        )
          continue;
        const {sessionId, channel} = entry;
        const stored = record(entry.draft);
        const current = readDraft(stored, sessionId);
        if (!current || !Array.isArray(stored?.previousDrafts)) continue;
        const previousDrafts = stored.previousDrafts.flatMap(
          item => readDraft(item, sessionId) ?? [],
        );
        const draft = {
          ...current,
          previousDrafts,
          sending: readDraft(stored.sending, sessionId),
          recoveryLimited: stored.recoveryLimited === true,
          sendError:
            typeof stored.sendError === 'string' ? stored.sendError : undefined,
        };
        this.buffers.set(
          JSON.stringify([sessionId, channel]),
          new DraftBuffer(draft, this.schedule),
        );
      }
    } catch {
      // A denied or malformed browser store never stops editing.
    }
  }

  getLocation(): ChatLocation | undefined {
    return this.location;
  }

  selectLocation(location: ChatLocation | undefined): void {
    this.location = location;
    this.schedule();
  }

  private schedule = (): void => {
    if (!this.storage) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(this.flush, 250);
  };

  flush = (): void => {
    clearTimeout(this.timer);
    if (!this.storage) return;
    const drafts: string[] = [];
    const header = JSON.stringify({location: this.location}).slice(0, -1);
    let remaining = RECOVERY_BYTES / 2 - header.length - 20;
    const selected = JSON.stringify([
      this.location?.sessionId,
      this.location?.channel,
    ]);
    const candidates = [...this.buffers.entries()].reverse();
    const active = candidates.findIndex(([key]) => key === selected);
    if (active > 0) candidates.unshift(...candidates.splice(active, 1));
    for (const [key, buffer] of candidates) {
      const [sessionId, channel]: unknown[] = JSON.parse(key);
      const draft = buffer.read();
      if (
        !hasContent(draft) &&
        !draft.previousDrafts.length &&
        !draft.sending &&
        !draft.recoveryLimited
      )
        continue;
      // Avoid encoding large data URLs that cannot fit even before JSON escaping.
      const payloads = [
        draft,
        ...draft.previousDrafts,
        ...(draft.sending ? [draft.sending] : []),
      ];
      const size = payloads.reduce(
        (length, item) => length + draftSize(item),
        0,
      );
      let saved =
        size <= remaining ? JSON.stringify({sessionId, channel, draft}) : '';
      if (!saved || saved.length >= remaining) {
        buffer.markRecoveryLimited();
        saved =
          draftSize(draft) <= remaining
            ? JSON.stringify({
                sessionId,
                channel,
                draft: {
                  text: draft.text,
                  attachments: draft.attachments,
                  intent: draft.intent,
                  previousDrafts: [],
                  recoveryLimited: true,
                },
              })
            : '';
        if (!saved || saved.length >= remaining) {
          saved = JSON.stringify({
            sessionId,
            channel,
            draft: {
              text:
                !draft.intent && draft.text.length < remaining
                  ? draft.text
                  : '',
              attachments: [],
              previousDrafts: [],
              recoveryLimited: true,
            },
          });
        }
      }
      if (saved.length >= remaining) continue;
      drafts.push(saved);
      remaining -= saved.length + 1;
    }
    try {
      const snapshot =
        drafts.length || this.location
          ? `{${header.slice(1)}${header.length > 1 ? ',' : ''}"drafts":[${drafts.join(',')}]}`
          : '';
      if (snapshot) this.storage.data.setItem(this.storage.key, snapshot);
      else this.storage.data.removeItem(this.storage.key);
    } catch {
      for (const buffer of this.buffers.values())
        if (hasContent(buffer.read()) || buffer.read().sending)
          buffer.markRecoveryLimited();
      try {
        this.storage.data.removeItem(this.storage.key);
      } catch {
        /* unavailable */
      }
    }
  };

  isPending(sessionId: string | null): boolean {
    return this.pending.has(sessionId);
  }

  subscribeToPending = (notify: () => void): (() => void) => {
    this.listeners.add(notify);
    return () => this.listeners.delete(notify);
  };

  beginSend(sessionId: string | null) {
    if (this.pending.has(sessionId)) return null;
    const token = Symbol();
    let owner = sessionId;
    const notify = () => {
      for (const listener of this.listeners) listener();
    };
    this.pending.set(owner, token);
    notify();
    return {
      transfer: (target: string) => {
        if (this.pending.get(owner) !== token) return false;
        if (target === owner) return true;
        if (this.pending.has(target)) return false;
        this.pending.delete(owner);
        owner = target;
        this.pending.set(owner, token);
        notify();
        return true;
      },
      release: () => {
        if (this.pending.get(owner) !== token) return;
        this.pending.delete(owner);
        notify();
      },
    };
  }

  forChannel(sessionId: string | null, channel: string): DraftBuffer {
    const key = JSON.stringify([sessionId, channel]);
    let buffer = this.buffers.get(key);
    if (!buffer) {
      buffer = new DraftBuffer(emptyDraft, this.schedule);
      this.buffers.set(key, buffer);
    }
    return buffer;
  }

  openFirstConversation(
    fromChannel: string,
    sessionId: string,
    channel: string,
  ): void {
    const oldKey = JSON.stringify([null, fromChannel]);
    const home = this.buffers.get(oldKey);
    if (!home) return;
    const destination = JSON.stringify([sessionId, channel]);
    const existing = this.buffers.get(destination)?.read();
    if (existing) {
      const saved = [...existing.previousDrafts];
      if (existing.text || existing.attachments.length) {
        saved.push({
          text: existing.text,
          attachments: existing.attachments,
          intent: existing.intent,
        });
      }
      if (saved.length)
        home.update(draft => ({
          ...draft,
          previousDrafts: [...draft.previousDrafts, ...saved],
        }));
    }
    this.buffers.set(destination, home);
    this.buffers.delete(oldKey);
    this.schedule();
  }
}
