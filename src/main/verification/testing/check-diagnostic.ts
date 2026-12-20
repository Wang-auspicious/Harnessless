interface CheckOutput {
  readonly stdout?: unknown;
  readonly stderr?: unknown;
}

export function checkExcerpt(value: string, limit: number) {
  const output = value.trim();
  if (output.length <= limit) return output;
  const failure = output.match(/^\s*at .+(?::\d+){2}\b.*$/m)?.[0]?.trim();
  const separator = failure
    ? '\n…\n' + failure.slice(-Math.floor(limit / 4)) + '\n…\n'
    : '\n…\n';
  const margin = Math.floor((limit - separator.length) / 2);
  return output.slice(0, margin) + separator + output.slice(-margin);
}

export function checkDiagnostic(result: CheckOutput, limit = 1500) {
  const streams = new Set<string>();
  for (const message of [result.stderr, result.stdout]) {
    if (typeof message === 'string' && message.trim())
      streams.add(message.trim());
  }
  const budget = Math.floor((limit - 1) / Math.max(1, streams.size));
  return Array.from(streams, text => checkExcerpt(text, budget)).join('\n');
}
