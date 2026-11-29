import type {PostAttachment} from '../../api/v4-types.ts';

/** The destination and normalized payload are bound on the first send attempt. */
export interface ChannelSendIntent {
  readonly id: string;
  destination?: {readonly sessionId: string; readonly channelId?: string};
  payload?: {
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
}

class DraftBuffer {
  private value: ComposerDraft = {
    text: '',
    attachments: [],
    previousDrafts: [],
  };
  private listeners = new Set<() => void>();

  read = (): ComposerDraft => this.value;

  update = (change: (current: ComposerDraft) => ComposerDraft): void => {
    this.value = change(this.value);
    for (const notify of this.listeners) notify();
  };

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
      buffer = new DraftBuffer();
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
  }
}
