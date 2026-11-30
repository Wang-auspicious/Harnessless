import {globIntersection} from './file-scope-intersection.ts';
export function normalizeRepoPath(rawPath: string): string {
  const replaced = rawPath.trim().replace(/\\/g, '/');
  if (
    !replaced ||
    replaced.includes('\0') ||
    replaced.startsWith('/') ||
    /^[a-zA-Z]:/.test(replaced)
  ) {
    return '';
  }

  const hasTrailingSlash = replaced.endsWith('/');
  const parts = replaced.split('/');
  const stack: string[] = [];

  for (const seg of parts) {
    if (!seg || seg === '.') {
      continue;
    }
    if (seg === '..') {
      if (stack.length === 0) {
        return '';
      }
      stack.pop();
      continue;
    }
    stack.push(seg);
  }

  if (stack.length === 0) {
    return '';
  }
  return hasTrailingSlash ? `${stack.join('/')}/` : stack.join('/');
}

function globToRegExp(pattern: string): RegExp {
  let normalized = normalizeRepoPath(pattern);
  if (normalized.endsWith('/')) {
    normalized += '**';
  }
  let regexStr = '^';
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i]!;
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regexStr += '(?:.*/)?';
          i += 3;
          continue;
        }
        regexStr += '.*';
        i += 2;
        continue;
      }
      regexStr += '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      regexStr += '[^/]';
      i += 1;
      continue;
    }
    regexStr += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    i += 1;
  }
  regexStr += '$';
  return new RegExp(regexStr, 'i');
}

export function matchesGlob(filePath: string, pattern: string): boolean {
  const cleanFile = normalizeRepoPath(filePath);
  const cleanPattern = normalizeRepoPath(pattern);
  if (!cleanFile || !cleanPattern) {
    return false;
  }
  if (!/[*?]/.test(cleanPattern)) {
    const dirPrefix = cleanPattern.endsWith('/')
      ? cleanPattern
      : `${cleanPattern}/`;
    return (
      cleanFile.toLowerCase() === cleanPattern.toLowerCase() ||
      cleanFile.toLowerCase().startsWith(dirPrefix.toLowerCase())
    );
  }
  return globToRegExp(cleanPattern).test(cleanFile);
}

export function isFileInsideScope(
  filePath: string,
  fileScope: readonly string[],
): boolean {
  const clean = normalizeRepoPath(filePath);
  if (
    !clean ||
    clean === '.git' ||
    clean.startsWith('.git/') ||
    clean.includes('/.git/')
  ) {
    return false;
  }
  if (fileScope.length === 0) {
    return true;
  }
  return fileScope.some(pattern => matchesGlob(clean, pattern));
}

export function scopesOverlap(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (!left.length || !right.length) return true;
  return left.some(a =>
    right.some(b => {
      const l = normalizeRepoPath(a).toLowerCase(),
        r = normalizeRepoPath(b).toLowerCase();
      if (!l || !r) return true;
      if (l === r || l.startsWith(r + '/') || r.startsWith(l + '/'))
        return true;
      return globIntersection(l, r);
    }),
  );
}
