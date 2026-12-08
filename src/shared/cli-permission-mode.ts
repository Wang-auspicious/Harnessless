export type CliPermissionMode = 'ask' | 'accept-edits' | 'auto' | 'full-access';

export const DEFAULT_CLI_PERMISSION_MODE: CliPermissionMode = 'full-access';

/** Picker order: least to most access. */
export const CLI_PERMISSION_MODES = [
  'ask',
  'accept-edits',
  'auto',
  'full-access',
] as const satisfies readonly CliPermissionMode[];

export const CLI_PERMISSION_MODE_ICON_NAMES = {
  ask: 'Hand',
  'accept-edits': 'FilePenLine',
  auto: 'ShieldCheck',
  'full-access': 'ShieldAlert',
} as const satisfies Record<CliPermissionMode, string>;

export type CliPermissionModeIconName =
  (typeof CLI_PERMISSION_MODE_ICON_NAMES)[CliPermissionMode];

export function isCliPermissionMode(
  value: unknown,
): value is CliPermissionMode {
  return CLI_PERMISSION_MODES.some(mode => mode === value);
}

/**
 * Invalid or unknown permission values fail safe to `'ask'`, never escalating
 * privileges implicitly.
 */
export function normalizeCliPermissionMode(value: unknown): CliPermissionMode {
  return isCliPermissionMode(value) ? value : 'ask';
}

/**
 * New sessions default to `DEFAULT_CLI_PERMISSION_MODE` (`'full-access'`) when
 * no mode was provided; any provided non-null invalid value fails safe to `'ask'`.
 */
export function resolveSessionCliPermissionMode(
  value: unknown,
): CliPermissionMode {
  if (value === undefined || value === null || value === '') {
    return DEFAULT_CLI_PERMISSION_MODE;
  }
  return normalizeCliPermissionMode(value);
}
