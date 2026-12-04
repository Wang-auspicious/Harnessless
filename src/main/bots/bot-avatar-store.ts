import {createHash, randomUUID} from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {join, resolve} from 'node:path';
import {
  BOT_AVATAR_FILE,
  BOT_AVATAR_SIZE,
  MAX_BOT_AVATAR_BYTES,
  MAX_BOT_AVATAR_SIZE,
} from '../../shared/bot-system.ts';
import {ForgeError} from '../../shared/errors.ts';

const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const PREV_AVATAR_FILE = 'avatar.prev.png';

export interface StoredAvatarMetadata {
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
  readonly sha256: string;
  readonly revision: number;
  readonly epoch: string;
}

export function validateAvatarPngBuffer(buf: Buffer): {
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
} {
  if (!Buffer.isBuffer(buf) || buf.length < 24) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Avatar PNG payload is empty or truncated',
      400,
    );
  }
  if (buf.length > MAX_BOT_AVATAR_BYTES) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `Avatar image must be ${Math.round(MAX_BOT_AVATAR_BYTES / (1024 * 1024))} MB or smaller`,
      400,
    );
  }
  if (!buf.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Avatar payload must be a valid PNG image',
      400,
    );
  }
  const ihdrType = buf.subarray(12, 16).toString('ascii');
  if (ihdrType !== 'IHDR') {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'PNG file missing IHDR chunk',
      400,
    );
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (
    width !== height ||
    width < BOT_AVATAR_SIZE ||
    width > MAX_BOT_AVATAR_SIZE
  ) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `Avatar PNG must be square between ${BOT_AVATAR_SIZE}px and ${MAX_BOT_AVATAR_SIZE}px (got ${width}x${height})`,
      400,
    );
  }
  return {width, height, bytes: buf.length};
}

function assertSafeTargetFile(botDir: string, fileName: string): string {
  const dir = resolve(botDir);
  const target = resolve(dir, fileName);
  if (target !== join(dir, fileName)) {
    throw new ForgeError('FORBIDDEN_PATH', 'Unsafe avatar file path', 403);
  }
  if (existsSync(target) && lstatSync(target).isSymbolicLink()) {
    throw new ForgeError(
      'FORBIDDEN_PATH',
      'Refusing to follow symlinked avatar file',
      403,
    );
  }
  return target;
}

export function decodeBase64Png(rawBase64: string): Buffer {
  const trimmed = rawBase64.trim();
  const commaIdx = trimmed.indexOf('base64,');
  const payload =
    trimmed.startsWith('data:') && commaIdx !== -1
      ? trimmed.slice(commaIdx + 'base64,'.length)
      : trimmed;
  if (!payload) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Missing base64 PNG image data',
      400,
    );
  }
  return Buffer.from(payload, 'base64');
}

export function saveUploadedAvatarPng(input: {
  readonly botDir: string;
  readonly pngBase64: string;
  readonly currentRevision: number;
  readonly currentEpoch: string | null | undefined;
  readonly expectedRevision?: number;
  readonly expectedEpoch?: string | null;
}): StoredAvatarMetadata {
  if (
    input.expectedRevision !== undefined &&
    input.expectedRevision !== input.currentRevision
  ) {
    throw new ForgeError(
      'CONFLICT',
      'Bot avatar changed concurrently; reload before uploading again',
      409,
    );
  }
  if (
    input.expectedEpoch !== undefined &&
    (input.expectedEpoch ?? null) !== (input.currentEpoch ?? null)
  ) {
    throw new ForgeError(
      'CONFLICT',
      'Bot avatar epoch mismatch; reload before uploading again',
      409,
    );
  }

  const buf = decodeBase64Png(input.pngBase64);
  const {width, height, bytes} = validateAvatarPngBuffer(buf);
  mkdirSync(input.botDir, {recursive: true});

  const target = assertSafeTargetFile(input.botDir, BOT_AVATAR_FILE);
  const prevTarget = assertSafeTargetFile(input.botDir, PREV_AVATAR_FILE);
  if (existsSync(target)) {
    writeFileSync(prevTarget, readFileSync(target));
  }

  const tmp = join(input.botDir, `${BOT_AVATAR_FILE}.${randomUUID()}.tmp`);
  writeFileSync(tmp, buf);
  renameSync(tmp, target);

  const sha256 = createHash('sha256').update(buf).digest('hex');
  return {
    width,
    height,
    bytes,
    sha256,
    revision: input.currentRevision + 1,
    epoch: input.currentEpoch ?? randomUUID().slice(0, 8),
  };
}

export function readUploadedAvatarPng(botDir: string): {
  readonly base64: string;
  readonly dataUrl: string;
  readonly bytes: number;
} | null {
  const target = assertSafeTargetFile(botDir, BOT_AVATAR_FILE);
  if (!existsSync(target)) return null;
  const buf = readFileSync(target);
  const base64 = buf.toString('base64');
  return {
    base64,
    dataUrl: `data:image/png;base64,${base64}`,
    bytes: buf.length,
  };
}

export function revertUploadedAvatarPng(botDir: string): boolean {
  const target = assertSafeTargetFile(botDir, BOT_AVATAR_FILE);
  const prevTarget = assertSafeTargetFile(botDir, PREV_AVATAR_FILE);
  if (!existsSync(prevTarget)) {
    if (existsSync(target)) {
      unlinkSync(target);
    }
    return false;
  }
  writeFileSync(target, readFileSync(prevTarget));
  unlinkSync(prevTarget);
  return true;
}

export function clearUploadedAvatarPng(botDir: string): void {
  for (const name of [BOT_AVATAR_FILE, PREV_AVATAR_FILE]) {
    const target = assertSafeTargetFile(botDir, name);
    if (existsSync(target)) {
      unlinkSync(target);
    }
  }
}
