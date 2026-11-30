export function nodeExecutable(): string {
  return process.versions.electron ? 'node' : process.execPath;
}
