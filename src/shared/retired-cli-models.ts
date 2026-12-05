// This provider still advertises beam-free in some local Pi catalogs after returning HTTP 410.
export function isRetiredPiModel(id: string | undefined): boolean {
  return id === 'opencode-go/beam-free';
}

export function isModelDeprecatedError(message: string): boolean {
  return /^410\b.*"type"\s*:\s*"ModelDeprecated"/s.test(message.trim());
}
