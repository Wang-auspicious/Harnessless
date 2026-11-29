export function isConfiguredVerifyCommand(command: string): boolean {
  const normalized = command.trim().replace(/\s+/g, ' ');
  return normalized !== '' && normalized !== 'git status --short';
}
