import {randomUUID} from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join} from 'node:path';
import type {PreferenceCalibrationRecord} from '../../shared/foundation-signals.ts';
import {ForgeError} from '../../shared/errors.ts';
import {resolveCustomSpecRoot} from '../spec-workflow/brownfield-onboarder.ts';

const PROTECTED_SECTION = '## 已核验的人类偏好与决策';

export function calibrateBotPreference(input: {
  readonly botDirectory: string;
  readonly botId: string;
  readonly mode: 'ab_choice' | 'rating_1_4';
  readonly prompt: string;
  readonly chosenLabel: string;
  readonly rating?: number;
  readonly distilledRule: string;
  readonly projectWorkspacePath?: string;
}): PreferenceCalibrationRecord {
  const rule = input.distilledRule.trim();
  if (!rule) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Preference calibration requires a distilled verifiable rule.',
    );
  }
  if (
    input.mode === 'rating_1_4' &&
    (typeof input.rating !== 'number' || input.rating < 1 || input.rating > 4)
  ) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Micro-feedback rating must be between 1 and 4.',
    );
  }

  const id = `CAL-${randomUUID().slice(0, 8)}`;
  const recordedAt = new Date().toISOString();
  const memoryPath = join(input.botDirectory, 'MEMORY.md');
  mkdirSync(dirname(memoryPath), {recursive: true});

  const existing = existsSync(memoryPath)
    ? readFileSync(memoryPath, 'utf8')
    : `# MEMORY\n\n## 置顶工程事实\n\n${PROTECTED_SECTION}\n`;
  const scoreTag =
    input.mode === 'rating_1_4'
      ? `score=${input.rating}/4`
      : `choice=${input.chosenLabel.trim()}`;
  const entryLine = `- [${recordedAt.slice(0, 10)} · ${id} · ${scoreTag}] ${rule}（触发：${input.prompt.trim().slice(0, 80)}）`;

  if (existing.includes(PROTECTED_SECTION)) {
    const next = existing.trimEnd() + `\n${entryLine}\n`;
    writeFileSync(memoryPath, next, 'utf8');
  } else {
    const next = `${existing.trimEnd()}\n\n${PROTECTED_SECTION}\n${entryLine}\n`;
    writeFileSync(memoryPath, next, 'utf8');
  }

  let decisionsFilePath: string | undefined;
  if (input.projectWorkspacePath?.trim()) {
    const specRoot = resolveCustomSpecRoot(input.projectWorkspacePath);
    decisionsFilePath = join(
      input.projectWorkspacePath,
      specRoot,
      'DECISIONS.md',
    );
    mkdirSync(dirname(decisionsFilePath), {recursive: true});
    if (!existsSync(decisionsFilePath)) {
      writeFileSync(
        decisionsFilePath,
        '# Architecture Decisions (Append-Only ADR)\n\n',
        'utf8',
      );
    }
    const adrBlock = [
      '',
      `## ADR-${id} (${recordedAt.slice(0, 10)} · Human Calibration)`,
      `- **Bot**: \`${input.botId}\``,
      `- **Signal**: ${input.prompt.trim()}`,
      `- **Selection**: ${input.chosenLabel.trim()}${input.rating ? ` (${input.rating}/4)` : ''}`,
      `- **Enforced Rule**: ${rule}`,
      '',
    ].join('\n');
    appendFileSync(decisionsFilePath, adrBlock, 'utf8');
  }

  return {
    id,
    botId: input.botId,
    mode: input.mode,
    prompt: input.prompt.trim(),
    chosenLabel: input.chosenLabel.trim(),
    ...(input.rating !== undefined ? {rating: input.rating} : {}),
    distilledRule: rule,
    memoryFilePath: memoryPath,
    ...(decisionsFilePath ? {decisionsFilePath} : {}),
    recordedAt,
  };
}
