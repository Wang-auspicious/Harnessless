export type WebFetchInput = {readonly url: string; readonly prompt: string};

export function readWebFetchInput(
  name: string,
  value: unknown,
): WebFetchInput | undefined {
  if (!/^WebFetch(?:$|\s)/.test(name) || !value || typeof value !== 'object')
    return;
  const {url, prompt} = value as Record<string, unknown>;
  if (
    typeof url === 'string' &&
    url.trim() &&
    typeof prompt === 'string' &&
    prompt.trim()
  )
    return {url, prompt};
}
