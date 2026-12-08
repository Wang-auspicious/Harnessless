import {isCliPermissionMode} from '../../shared/cli-permission-mode.ts';
import type {ConversationRunOptions} from '../../shared/v4-types.ts';
import {ForgeError} from '../../shared/errors.ts';
import {reqString} from '../../shared/validation.ts';

export function parseComposerRun(
  raw: unknown,
): ConversationRunOptions | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new ForgeError('VALIDATION_ERROR', 'Invalid composer settings', 400);
  const input = raw as Record<string, unknown>;
  const options = {} as {
    -readonly [K in keyof ConversationRunOptions]: ConversationRunOptions[K];
  };
  for (const key of ['model', 'providerId'] as const) {
    if (input[key] !== undefined) options[key] = reqString(input, key, 240);
  }
  const {cliId, mode, permissionMode, thinkingLevel} = input;
  if (input.claudeTerminal !== undefined) {
    if (
      input.claudeTerminal !== true ||
      cliId !== 'claude' ||
      input.providerId ||
      mode === 'local'
    )
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Claude terminal requires the native Claude CLI.',
        400,
      );
    options.claudeTerminal = true;
  }
  if (cliId !== undefined) {
    if (
      typeof cliId !== 'string' ||
      ![
        'agy',
        'codex',
        'pi',
        'claude',
        'gemini',
        'cursor',
        'opencode',
        'kimi',
        'hermes',
      ].includes(cliId)
    )
      throw new ForgeError('VALIDATION_ERROR', 'Unknown CLI selection', 400);
    options.cliId = cliId as NonNullable<ConversationRunOptions['cliId']>;
  }
  if (mode !== undefined) {
    if (mode !== 'auto' && mode !== 'live' && mode !== 'local')
      throw new ForgeError('VALIDATION_ERROR', 'Unknown run mode', 400);
    options.mode = mode;
  }
  if (permissionMode !== undefined) {
    if (!isCliPermissionMode(permissionMode))
      throw new ForgeError('VALIDATION_ERROR', 'Unknown permission mode', 400);
    options.permissionMode = permissionMode;
  }
  if (thinkingLevel !== undefined) {
    if (
      thinkingLevel !== 'low' &&
      thinkingLevel !== 'medium' &&
      thinkingLevel !== 'high' &&
      thinkingLevel !== 'xhigh' &&
      thinkingLevel !== 'max'
    )
      throw new ForgeError('VALIDATION_ERROR', 'Invalid reasoning effort', 400);
    options.thinkingLevel = thinkingLevel;
  }
  if (
    (options.cliId && options.providerId) ||
    (options.providerId && !options.model)
  )
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Choose a single model connection',
      400,
    );
  return options;
}
