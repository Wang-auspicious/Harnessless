interface MessageBlock {
  type?: string;
  text?: string;
}

interface ProviderEvent {
  type?: string;
  uuid?: string;
  item?: {type?: string; id?: string; text?: string; phase?: string};
  message?: {role?: string; id?: string; content?: MessageBlock[]};
}

/** Public assistant text sent between tool calls, kept separate from the final answer. */
export class ProviderCommentary {
  private serial = 0;
  private pending?: {id: string; text: string};
  private readonly publish?: (id: string, text: string) => void;

  constructor(publish?: (id: string, text: string) => void) {
    this.publish = publish;
  }

  observe(event: ProviderEvent) {
    if (!this.publish) return;
    const {type, item, message} = event;
    if (
      type === 'item.completed' &&
      item?.type === 'agent_message' &&
      typeof item.text === 'string'
    ) {
      const block = {
        id: item.id ?? String(++this.serial),
        text: item.text.trim(),
      };
      this.pending = undefined;
      if (item.phase === 'commentary' && block.text)
        this.publish(block.id, block.text);
      else if (!item.phase) this.pending = block;
      return;
    }
    if (type === 'turn.completed' || type === 'turn.failed') {
      this.pending = undefined;
      return;
    }
    if (
      type === 'item.started' &&
      item?.type &&
      !['agent_message', 'reasoning'].includes(item.type)
    ) {
      if (this.pending?.text) this.publish(this.pending.id, this.pending.text);
      this.pending = undefined;
      return;
    }
    if (
      (type !== 'assistant' && type !== 'message_end') ||
      message?.role !== 'assistant' ||
      !Array.isArray(message.content)
    )
      return;
    const toolIndex = message.content.findIndex(
      block => block?.type === 'tool_use' || block?.type === 'toolCall',
    );
    if (toolIndex < 0) return;
    const text = message.content
      .slice(0, toolIndex)
      .filter(block => block?.type === 'text' && typeof block.text === 'string')
      .map(block => block.text)
      .join('\n\n')
      .trim();
    if (text)
      this.publish(message.id ?? event.uuid ?? String(++this.serial), text);
  }
}
