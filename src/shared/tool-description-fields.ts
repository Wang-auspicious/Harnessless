export const TOOL_DESCRIPTION_PROPERTY: Readonly<Record<string, unknown>> = {
  type: 'string',
  description:
    'Clear, concise description of what this call does in active voice (match user language, e.g. "运行单元测试验证权限" or "Run unit tests for permissions").',
};

export function withToolDescriptionSchema(
  schema: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  if (schema.type !== 'object') {
    return {...schema};
  }
  const existingProps =
    schema.properties &&
    typeof schema.properties === 'object' &&
    !Array.isArray(schema.properties)
      ? (schema.properties as Record<string, unknown>)
      : {};
  if (Object.hasOwn(existingProps, 'description')) {
    return {...schema};
  }
  return {
    ...schema,
    properties: {
      ...existingProps,
      description: TOOL_DESCRIPTION_PROPERTY,
    },
  };
}

export function extractToolCommand(
  args: Readonly<Record<string, unknown>> | undefined,
): string | undefined {
  if (!args) return undefined;
  for (const key of ['command', 'cmd', 'CommandLine', 'script'] as const) {
    const val = args[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

export function extractToolDescription(
  args: Readonly<Record<string, unknown>> | undefined,
): string | undefined {
  if (!args) return undefined;
  const rawCommand = extractToolCommand(args);
  for (const key of ['description', 'toolSummary', 'summary'] as const) {
    const val = args[key];
    if (typeof val !== 'string') continue;
    const singleLine = val.replace(/\s+/g, ' ').trim();
    if (!singleLine) continue;
    if (rawCommand && singleLine === rawCommand.replace(/\s+/g, ' ').trim()) {
      continue;
    }
    if (/^[{[]/.test(singleLine) && /[}\]]$/.test(singleLine)) {
      continue;
    }
    return singleLine.length > 140
      ? `${singleLine.slice(0, 139)}…`
      : singleLine;
  }
  return undefined;
}

const COMPACT_JOURNAL_INPUT_KEYS = [
  'description',
  'toolSummary',
  'summary',
  'command',
  'cmd',
  'CommandLine',
  'file_path',
  'filePath',
  'path',
  'start',
  'lines',
  'contains',
  'pattern',
  'query',
  'url',
  'title',
  'name',
  'subject',
  'question',
  'action',
  'changeId',
  'workflowId',
  'reviewStage',
  'repoId',
  'projectPath',
  'threadId',
  'taskId',
  'botId',
  'targetBotId',
  'groupId',
  'to',
  'from',
  'cliId',
  'model',
  'thinkingLevel',
  'replyMode',
  'waitForReply',
  'waitForReplies',
  'message',
  'initialMessage',
  'goal',
  'instruction',
  'body',
  'memberBotIds',
  'artifacts',
  'mode',
  'view',
  'run_in_background',
] as const;

const LONG_TEXT_INPUT_KEYS = new Set<string>([
  'message',
  'initialMessage',
  'goal',
  'instruction',
  'body',
]);

export function compactToolInputForJournal(
  args: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> | undefined {
  if (!args) return undefined;
  const out: Record<string, unknown> = {};
  for (const key of COMPACT_JOURNAL_INPUT_KEYS) {
    const val = args[key];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (!trimmed) continue;
      if (LONG_TEXT_INPUT_KEYS.has(key)) {
        out[key] = trimmed.slice(0, 4000);
      } else if (key === 'command' || key === 'cmd' || key === 'CommandLine') {
        out[key] = trimmed.slice(0, 1200);
      } else {
        out[key] = trimmed.slice(0, 240);
      }
    } else if (typeof val === 'boolean' || typeof val === 'number') {
      out[key] = val;
    } else if (Array.isArray(val) && key === 'lines') {
      const lines = val
        .filter(n => Number.isSafeInteger(n) && n > 0)
        .slice(0, 64);
      if (lines.length) out[key] = lines;
    } else if (
      Array.isArray(val) &&
      (key === 'memberBotIds' || key === 'artifacts' || key === 'contains')
    ) {
      const members = val
        .filter(
          (item): item is string =>
            typeof item === 'string' && item.trim().length > 0,
        )
        .slice(0, 16)
        .map(item => item.trim());
      if (members.length > 0) out[key] = members;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function stripInjectedDescriptionArg(
  declaredSchema: Readonly<Record<string, unknown>> | undefined,
  args: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  if (!Object.hasOwn(args, 'description')) {
    return {...args};
  }
  const props =
    declaredSchema?.properties &&
    typeof declaredSchema.properties === 'object' &&
    !Array.isArray(declaredSchema.properties)
      ? (declaredSchema.properties as Record<string, unknown>)
      : undefined;
  if (props && Object.hasOwn(props, 'description')) {
    return {...args};
  }
  const rest = {...args};
  delete rest.description;
  return rest;
}
