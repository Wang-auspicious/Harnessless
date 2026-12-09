export function formatSessionId(suffix: string): string {
  return `session-${suffix}`;
}

export function formatProjectSessionId(uuid: string): string {
  return `project-chat-${uuid}`;
}

export function formatForkSessionId(uuid: string, isBotInbox: boolean): string {
  return `${isBotInbox ? 'inbox-fork' : 'fork'}-${uuid}`;
}

export function isForkSessionId(id: string): boolean {
  return (
    id.startsWith('fork-') ||
    id.startsWith('inbox-fork-') ||
    id.startsWith('v4fork-')
  );
}

export function isProjectSessionId(id: string): boolean {
  return id.startsWith('project-chat-') || id.startsWith('v4project-');
}
