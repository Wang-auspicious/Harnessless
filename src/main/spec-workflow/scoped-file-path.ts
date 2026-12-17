export function isChangePackagePath(file: string, changeId: string): boolean {
  return file
    .toLowerCase()
    .startsWith('docs/changes/' + changeId.toLowerCase() + '/');
}

export function isSafeRelativeFilePath(path: string): boolean {
  return (
    path.length > 0 &&
    path.length <= 200 &&
    !path.includes('\\') &&
    path
      .split('/')
      .every(
        segment =>
          segment &&
          segment !== '.' &&
          segment !== '..' &&
          segment.toLowerCase() !== '.git' &&
          !/^[\s.]$|[\s.]$|^[\s]|[<>:"|?*]/.test(segment) &&
          !Array.from(segment).some(char => char.charCodeAt(0) < 32) &&
          !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment),
      )
  );
}
