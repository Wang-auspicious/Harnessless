export interface NativeHistoryCapabilities {
  readonly rewind: boolean;
  readonly fork: boolean;
  readonly steer: boolean;
}

export function getNativeCliHistoryCapabilities(
  cliId?: string | null,
): NativeHistoryCapabilities {
  const normalized = (cliId ?? '').trim().toLowerCase();
  if (normalized === 'pi') {
    return {rewind: true, fork: true, steer: true};
  }
  if (normalized === 'codex') {
    return {rewind: true, fork: true, steer: true};
  }
  if (normalized === 'claude' || normalized === 'claude-code') {
    return {rewind: true, fork: true, steer: false};
  }
  return {rewind: false, fork: false, steer: false};
}

export function inferCliIdFromModelLabel(
  modelLabel?: string | null,
): 'pi' | 'codex' | 'claude' | null {
  const raw = (modelLabel ?? '').trim().toLowerCase();
  if (!raw) return null;
  if (
    raw === 'pi' ||
    raw.startsWith('pi ') ||
    raw.startsWith('pi·') ||
    raw.startsWith('pi:')
  ) {
    return 'pi';
  }
  if (
    raw === 'codex' ||
    raw.startsWith('codex ') ||
    raw.startsWith('codex·') ||
    raw.startsWith('codex:')
  ) {
    return 'codex';
  }
  if (
    raw === 'claude' ||
    raw === 'claude-code' ||
    raw.startsWith('claude ') ||
    raw.startsWith('claude·') ||
    raw.startsWith('claude:') ||
    raw.startsWith('claude-code')
  ) {
    return 'claude';
  }
  return null;
}

export function inferCliHistoryCapabilitiesFromLabel(
  modelLabel?: string | null,
): NativeHistoryCapabilities {
  const cliId = inferCliIdFromModelLabel(modelLabel);
  if (!cliId) {
    return {rewind: true, fork: true, steer: false};
  }
  return getNativeCliHistoryCapabilities(cliId);
}
