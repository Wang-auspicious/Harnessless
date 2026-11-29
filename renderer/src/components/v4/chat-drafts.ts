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
