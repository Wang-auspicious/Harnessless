import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {join} from 'node:path';
import {ForgeError} from '../../shared/errors.ts';
import {resolveCustomSpecRoot} from './brownfield-onboarder.ts';

export interface SpecCompactionResult {
  readonly changeId: string;
  readonly compactedCapabilities: readonly string[];
  readonly updatedContextPath: string;
  readonly archivedChangePath: string;
}

function mergeDeltaIntoCanonical(
  existingCanonical: string,
  deltaMarkdown: string,
  changeId: string,
): string {
  const stamp = new Date().toISOString().slice(0, 10);
  const cleanDelta = deltaMarkdown
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
    .trim();
  if (!existingCanonical.trim()) {
    return `${cleanDelta}\n\n<!-- compacted-from: ${changeId} @ ${stamp} -->\n`;
  }
  return [
    existingCanonical.trimEnd(),
    '',
    '---',
    `<!-- compacted-from: ${changeId} @ ${stamp} -->`,
    cleanDelta,
    '',
  ].join('\n');
}

export function compactAndArchiveSpecChange(input: {
  readonly workspacePath: string;
  readonly changeId: string;
}): SpecCompactionResult {
  const specRoot = resolveCustomSpecRoot(input.workspacePath);
  const changeDir = join(
    input.workspacePath,
    specRoot,
    'changes',
    input.changeId,
  );
  if (!existsSync(changeDir)) {
    throw new ForgeError(
      'NOT_FOUND',
      `Change directory not found: ${specRoot}/changes/${input.changeId}`,
      404,
    );
  }

  const deltaSpecsRoot = join(changeDir, 'specs');
  const canonicalSpecsRoot = join(input.workspacePath, specRoot, 'specs');
  const compactedCapabilities: string[] = [];

  if (existsSync(deltaSpecsRoot)) {
    mkdirSync(canonicalSpecsRoot, {recursive: true});
    for (const entry of readdirSync(deltaSpecsRoot, {withFileTypes: true})) {
      if (!entry.isDirectory()) continue;
      const deltaFile = join(deltaSpecsRoot, entry.name, 'spec.md');
      if (!existsSync(deltaFile)) continue;
      const capDir = join(canonicalSpecsRoot, entry.name);
      mkdirSync(capDir, {recursive: true});
      const canonicalFile = join(capDir, 'spec.md');
      const existing = existsSync(canonicalFile)
        ? readFileSync(canonicalFile, 'utf8')
        : '';
      const deltaText = readFileSync(deltaFile, 'utf8');
      const merged = mergeDeltaIntoCanonical(
        existing,
        deltaText,
        input.changeId,
      );
      const tmp = `${canonicalFile}.tmp-${process.pid}-${Date.now()}`;
      writeFileSync(tmp, merged, 'utf8');
      renameSync(tmp, canonicalFile);
      compactedCapabilities.push(entry.name);
    }
  }

  // Refresh CONTEXT.md canonical specs pointer index
  const contextPath = join(input.workspacePath, specRoot, 'CONTEXT.md');
  const canonicalLinks = existsSync(canonicalSpecsRoot)
    ? readdirSync(canonicalSpecsRoot, {withFileTypes: true})
        .filter(
          e =>
            e.isDirectory() &&
            existsSync(join(canonicalSpecsRoot, e.name, 'spec.md')),
        )
        .map(e => `\`${specRoot}/specs/${e.name}/spec.md\``)
    : [];
  const existingContext = existsSync(contextPath)
    ? readFileSync(contextPath, 'utf8')
    : '# Context Index\n';
  const pointerLine = `- Canonical specs: ${canonicalLinks.join(', ') || '(none)'}`;
  const updatedContext = existingContext.includes('- Canonical specs:')
    ? existingContext.replace(/^- Canonical specs:.*$/m, pointerLine)
    : `${existingContext.trimEnd()}\n${pointerLine}\n`;
  writeFileSync(contextPath, updatedContext, 'utf8');

  // Move completed change folder into archive/<YYYY-MM-DD>-<change-id>/
  const archiveDir = join(input.workspacePath, specRoot, 'archive');
  mkdirSync(archiveDir, {recursive: true});
  const datePrefix = new Date().toISOString().slice(0, 10);
  const targetArchive = join(archiveDir, `${datePrefix}-${input.changeId}`);
  if (existsSync(targetArchive)) {
    rmSync(targetArchive, {recursive: true, force: true});
  }
  try {
    renameSync(changeDir, targetArchive);
  } catch {
    cpSync(changeDir, targetArchive, {recursive: true});
    rmSync(changeDir, {recursive: true, force: true});
  }

  return {
    changeId: input.changeId,
    compactedCapabilities,
    updatedContextPath: contextPath,
    archivedChangePath: targetArchive,
  };
}
