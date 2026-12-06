import type {ConversationActivity} from './v4-types.ts';

export type ToolActivityEntry = Extract<ConversationActivity, {kind: 'tool'}>;

export interface ToolBatchGroup {
  readonly firstId: string;
  readonly entries: readonly ToolActivityEntry[];
}

export interface ToolBatchCall {
  readonly name: string;
  readonly summary: string;
  readonly ok: boolean;
  readonly input?: string;
}

const GROUP_LIMIT = 16;

export function toolBatchGroups(
  activity: readonly ConversationActivity[],
): ToolBatchGroup[] {
  const groups: ToolBatchGroup[] = [];
  let open: ToolActivityEntry[] | undefined;
  for (const entry of activity) {
    if (entry.kind !== 'tool') {
      open = undefined;
      continue;
    }
    if (!open) {
      open = [];
      groups.push({firstId: entry.id, entries: open});
    }
    open.push(entry);
  }
  return groups.slice(0, GROUP_LIMIT);
}

export function withBatchLabels(
  activity: readonly ConversationActivity[],
  labels: ReadonlyMap<string, string>,
): ConversationActivity[] {
  return activity.map(entry =>
    entry.kind === 'tool' && labels.has(entry.id)
      ? {...entry, batchLabel: labels.get(entry.id)}
      : entry,
  );
}

export function normalizeToolBatchLabel(raw: string): string | undefined {
  const line = raw
    .split(/\r?\n/)
    .map(part => part.trim())
    .find(Boolean);
  if (!line) return undefined;
  const cleaned = line
    .replace(/^(?:label|标签)\s*[:：]\s*/i, '')
    .replace(/[.。]+$/u, '')
    .replace(/^[`"'“‘「『]+|[`"'”’」』]+$/gu, '')
    .trim();
  if (!cleaned) return undefined;
  return cleaned.length > 60 ? `${cleaned.slice(0, 59)}…` : cleaned;
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function toolBatchLabelPrompt(input: {
  readonly calls: readonly ToolBatchCall[];
  readonly intent: string;
  readonly isEn: boolean;
}): {systemPrompt: string; userPrompt: string} {
  const systemPrompt = input.isEn
    ? `Write a short summary label describing what these tool calls accomplished. It appears as a single-line row in the chat and truncates around 30 characters, so think git-commit-subject, not sentence.

Keep the verb in past tense and the most distinctive noun. Drop articles, connectors, and long location context first. Output only the label.

Examples:
- Searched in auth/
- Fixed NPE in UserService
- Created signup endpoint
- Read config.json
- Ran failing tests`
    : `为这一组工具调用写一个简短标签，概括它们完成了什么。它显示为聊天里的单行标题，约 20 个字以内，像提交信息而不是句子。动词用过去式（读取、修改、搜索、运行、获取），保留最有辨识度的名词，去掉多余修饰词和长路径前缀。只输出标签本身。

示例：
- 读取 config.json
- 修复 UserService 的空指针
- 新增注册接口
- 搜索 auth 目录
- 运行失败的测试`;
  const calls = input.calls
    .map(
      call =>
        `Tool: ${clip(call.name, 80)}\nResult: ${call.ok ? 'ok' : 'failed'} — ${clip(call.summary, 300)}${call.input ? `\nInput: ${clip(call.input, 300)}` : ''}`,
    )
    .join('\n\n');
  const intent = clip(input.intent, 200);
  const userPrompt = `${intent ? `${input.isEn ? "User's request" : '用户请求'}: ${intent}\n\n` : ''}${input.isEn ? 'Tools completed' : '已完成的工具调用'}:\n\n${calls}\n\n${input.isEn ? 'Label:' : '标签：'}`;
  return {systemPrompt, userPrompt};
}
