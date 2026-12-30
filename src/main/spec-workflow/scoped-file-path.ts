import {isProtectedVerificationPath} from '../verification/write-isolation-and-risk.ts';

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

export function dependencySource(file: string, inputs?: readonly string[]) {
  return (
    isSafeRelativeFilePath(file) &&
    !isProtectedVerificationPath(file) &&
    !/(?:^|\/)\.|(?:secret|credential|private[-_]?key|token|password|(?:^|\/)(?:tests?|fixtures?|evidence|__tests__)(?:\/|$))|\.(?:test|spec)\./i.test(
      file,
    ) &&
    ((inputs?.includes(file) === true &&
      /^[\w-]+\.(?:[cm]?[jt]sx?|html|css)$/.test(file)) ||
      /^(?:index\.html|package\.json|server\.[cm]?js|(?:src|public)\/.+\.(?:[cm]?[jt]sx?|html|css|vue|svelte|py|rs|go|java))$/.test(
        file,
      ))
  );
}
