import type {
  ConversationPlanItem,
  PostAttachment,
} from '../../shared/v4-types.ts';

export function readTracePlan(attachment: {
  readonly traceMode?: unknown;
  readonly traceStatus?: unknown;
  readonly traceSteps?: unknown;
}): ConversationPlanItem[] | null {
  if (attachment.traceMode !== 'plan' || !Array.isArray(attachment.traceSteps))
    return null;
  return attachment.traceSteps.flatMap(step => {
    if (typeof step?.label !== 'string' || !step.label.trim()) return [];
    const status =
      step.status === 'done'
        ? 'completed'
        : step.status === 'running'
          ? 'in_progress'
          : 'pending';
    return [{content: step.label, status}];
  });
}

/** A plan update is a full snapshot. An empty array explicitly clears it. */
export function readProviderPlan(
  value: unknown,
): ConversationPlanItem[] | null {
  if (!Array.isArray(value)) return null;
  const items: ConversationPlanItem[] = [];
  for (const step of value) {
    if (!step || typeof step !== 'object') return null;
    const content = step.content ?? step.step ?? step.text;
    if (typeof content !== 'string' || !content.trim()) return null;
    const status =
      step.status === 'inProgress'
        ? 'in_progress'
        : (step.status ??
          (typeof step.completed === 'boolean'
            ? step.completed
              ? 'completed'
              : 'pending'
            : null));
    if (
      status !== 'pending' &&
      status !== 'in_progress' &&
      status !== 'completed'
    )
      return null;
    items.push({content: content.trim(), status});
  }
  return items;
}

interface PlanToolCall {
  name: 'TodoWrite' | 'TaskCreate' | 'TaskUpdate';
  input: Record<string, unknown>;
  receipt?: 'accepted' | 'rejected';
  taskId?: string;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

// Claude streams tool input before the corresponding result. A rejected call must not
// leave a completed check, even when parallel tool results arrive in a different order.
export class ClaudePlanStream {
  private readonly calls = new Map<string, PlanToolCall>();
  private last?: string;

  observe(event: Record<string, unknown>): ConversationPlanItem[] | null {
    const blocks = asObject(event.message)?.content;
    if (event.parent_tool_use_id || !Array.isArray(blocks)) return null;
    let changed = false;
    for (const block of blocks) {
      if (block?.type === 'tool_use' && event.type === 'assistant') {
        const name = block.name,
          input = asObject(block.input);
        if (
          (name !== 'TodoWrite' &&
            name !== 'TaskCreate' &&
            name !== 'TaskUpdate') ||
          typeof block.id !== 'string' ||
          !input ||
          this.calls.has(block.id)
        )
          continue;
        this.calls.set(block.id, {name, input});
        changed = true;
      } else if (block?.type === 'tool_result' && event.type === 'user') {
        const call = this.calls.get(block.tool_use_id);
        if (!call || call.receipt) continue;
        const meta = asObject(event.tool_use_result ?? event.toolUseResult);
        call.receipt =
          block.is_error || block.cancelled || meta?.success === false
            ? 'rejected'
            : 'accepted';
        const id = asObject(meta?.task)?.id ?? meta?.taskId;
        const content = Array.isArray(block.content)
          ? block.content
              .map((part: unknown) => asObject(part)?.text ?? '')
              .join(' ')
          : block.content;
        call.taskId =
          typeof id === 'string'
            ? id
            : typeof content === 'string'
              ? /Task #(\d+) created\b/i.exec(content)?.[1]
              : undefined;
        changed = true;
      }
    }
    if (!changed) return null;
    const steps = new Map<string, ConversationPlanItem>();
    let wroteSnapshot = false;
    for (const [callId, {name, input, receipt, taskId}] of this.calls) {
      if (receipt === 'rejected') continue;
      if (name === 'TodoWrite') {
        const plan = readProviderPlan(input.todos);
        if (!plan) continue;
        const before = new Map(steps);
        const todos = Array.isArray(input.todos) ? input.todos : [];
        wroteSnapshot = true;
        steps.clear();
        plan.forEach((item, n) => {
          const id =
            typeof todos[n]?.id === 'string' ? todos[n].id : 'todo-' + n;
          const prior = before.get(id);
          steps.set(
            id,
            item.status === 'completed' && !receipt
              ? {...item, status: prior?.status ?? 'pending'}
              : item,
          );
        });
      } else if (name === 'TaskCreate') {
        if (typeof input.subject === 'string' && input.subject.trim()) {
          steps.set(taskId ?? callId, {
            content: input.subject,
            status: 'pending',
          });
        }
      } else {
        const id = input.taskId ?? input.id ?? input.task_id;
        if (typeof id !== 'string') continue;
        if (input.status === 'deleted') {
          if (receipt === 'accepted') steps.delete(id);
          continue;
        }
        const prior = steps.get(id);
        if (
          !prior &&
          typeof input.subject !== 'string' &&
          receipt !== 'accepted'
        )
          continue;
        const status =
          input.status === 'pending' ||
          input.status === 'in_progress' ||
          (input.status === 'completed' && receipt === 'accepted')
            ? input.status
            : (prior?.status ?? 'pending');
        steps.set(id, {
          content:
            typeof input.subject === 'string'
              ? input.subject
              : (prior?.content ?? 'Task #' + id.slice(0, 64)),
          status,
        });
      }
    }
    const result = [...steps.values()];
    if (!result.length && this.last === undefined && !wroteSnapshot)
      return null;
    const signature = JSON.stringify(result);
    if (signature === this.last) return null;
    this.last = signature;
    return result;
  }
}

export function planAttachment(
  id: string,
  items: readonly ConversationPlanItem[],
): PostAttachment {
  return {
    id,
    kind: 'tool_trace',
    title: 'Plan',
    traceMode: 'plan',
    traceStatus: items.every(item => item.status === 'completed')
      ? 'done'
      : 'running',
    traceSteps: items.map((item, i) => ({
      id: id + '-' + i,
      label: item.content,
      status:
        item.status === 'completed'
          ? 'done'
          : item.status === 'in_progress'
            ? 'running'
            : 'pending',
    })),
  };
}
