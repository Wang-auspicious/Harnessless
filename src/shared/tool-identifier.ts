export function toolIdentifier(name: string): string {
  const first =
    name
      .trim()
      .split(/[\s·(]/u)[0]
      ?.toLowerCase() ?? '';
  return first.split(/__|\./).at(-1) ?? first;
}

export function isPublicTool(name: string) {
  return toolIdentifier(name) !== 'protocol';
}
