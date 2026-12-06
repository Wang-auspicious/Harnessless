import {randomUUID} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {basename, join, resolve} from 'node:path';

export interface StoredMediaEntry {
  readonly id: string;
  readonly url: string;
  readonly filePath: string;
  readonly mimeType: string;
  readonly fileName: string;
  readonly fileSizeBytes: number;
}

export interface ResolvedInputImage {
  readonly id: string;
  readonly filePath: string;
  readonly mimeType: string;
  readonly fileName: string;
}

const MAX_MEDIA_BYTES = 12 * 1024 * 1024;
const MEDIA_ID_RE = /^[a-f0-9-]{12,64}$/i;
const MEDIA_URL_RE = /^\/api\/v4\/media\/([a-f0-9-]{12,64})$/i;

const MIME_TO_EXT: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const EXT_TO_MIME: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

export function sniffImageMime(bytes: Buffer): string | undefined {
  if (bytes.length < 12) return undefined;
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    return 'image/png';
  }
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) {
    return 'image/jpeg';
  }
  if (
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  const gif = bytes.subarray(0, 6).toString('ascii');
  if (gif === 'GIF87a' || gif === 'GIF89a') {
    return 'image/gif';
  }
  return undefined;
}

export function extractMediaIdFromUrl(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  const trimmed = url.trim();
  const match = MEDIA_URL_RE.exec(trimmed);
  return match?.[1];
}

function sanitizeFileName(raw: string | undefined, ext: string): string {
  const cleaned = basename(raw?.trim() || `image.${ext}`)
    .replace(/[\0\r\n<>:"/\\|?*]+/g, '_')
    .slice(0, 120);
  return cleaned || `image.${ext}`;
}

export function decodeBase64Image(
  rawData: string,
): {readonly bytes: Buffer; readonly mimeType: string} | undefined {
  const trimmed = rawData.trim();
  const prefix = /^data:(image\/(?:png|jpeg|jpg|gif|webp));base64,/i.exec(
    trimmed,
  );
  const payload = (prefix ? trimmed.slice(prefix[0].length) : trimmed).replace(
    /\s+/g,
    '',
  );
  if (!payload || payload.length > Math.ceil(MAX_MEDIA_BYTES / 3) * 4 + 64) {
    return undefined;
  }
  if (!/^[A-Za-z0-9+/]+=*$/.test(payload)) {
    return undefined;
  }
  const bytes = Buffer.from(payload, 'base64');
  if (bytes.length === 0 || bytes.length > MAX_MEDIA_BYTES) {
    return undefined;
  }
  const mimeType = sniffImageMime(bytes);
  if (!mimeType) return undefined;
  return {bytes, mimeType};
}

export class LocalMediaStore {
  private readonly mediaDir: string;

  constructor(dataDir: string) {
    this.mediaDir = resolve(dataDir, 'media');
  }

  private ensureDir(): void {
    if (!existsSync(this.mediaDir)) {
      mkdirSync(this.mediaDir, {recursive: true});
    }
  }

  saveBuffer(bytes: Buffer, fileName?: string): StoredMediaEntry {
    if (bytes.length === 0 || bytes.length > MAX_MEDIA_BYTES) {
      throw new Error('Image payload exceeds allowed size (12 MiB max).');
    }
    const mimeType = sniffImageMime(bytes);
    if (!mimeType) {
      throw new Error('Unsupported or invalid image binary format.');
    }
    const ext = MIME_TO_EXT[mimeType] ?? 'png';
    const id = randomUUID().toLowerCase();
    this.ensureDir();
    const filePath = join(this.mediaDir, `${id}.${ext}`);
    writeFileSync(filePath, bytes);
    const safeName = sanitizeFileName(fileName, ext);
    return {
      id,
      url: `/api/v4/media/${id}`,
      filePath,
      mimeType,
      fileName: safeName,
      fileSizeBytes: bytes.length,
    };
  }

  saveBase64(data: string, fileName?: string): StoredMediaEntry {
    const decoded = decodeBase64Image(data);
    if (!decoded) {
      throw new Error('Invalid or unsupported base64 image payload.');
    }
    return this.saveBuffer(decoded.bytes, fileName);
  }

  resolveById(rawId: string): {
    readonly id: string;
    readonly filePath: string;
    readonly mimeType: string;
    readonly size: number;
  } | null {
    const id = rawId.trim().toLowerCase();
    if (!MEDIA_ID_RE.test(id)) return null;
    for (const [ext, mimeType] of Object.entries(EXT_TO_MIME)) {
      const candidate = join(this.mediaDir, `${id}.${ext}`);
      if (!existsSync(candidate)) continue;
      const stat = statSync(candidate);
      if (stat.isFile() && stat.size > 0 && stat.size <= MAX_MEDIA_BYTES) {
        return {id, filePath: candidate, mimeType, size: stat.size};
      }
    }
    return null;
  }

  readMediaBytes(
    rawId: string,
  ): {readonly bytes: Buffer; readonly mimeType: string} | null {
    const found = this.resolveById(rawId);
    if (!found) return null;
    return {bytes: readFileSync(found.filePath), mimeType: found.mimeType};
  }

  /**
   * Resolves a PostAttachment image (mediaId, `/api/v4/media/<id>`, or inline data URL)
   * into a verified on-disk image file that native CLIs can read directly.
   */
  resolveAttachmentImage(attachment: {
    readonly id?: string;
    readonly mediaId?: string;
    readonly url?: string;
    readonly fileName?: string;
    readonly title?: string;
  }): ResolvedInputImage | null {
    const candidateId =
      (typeof attachment.mediaId === 'string' &&
      MEDIA_ID_RE.test(attachment.mediaId)
        ? attachment.mediaId
        : undefined) ?? extractMediaIdFromUrl(attachment.url);

    if (candidateId) {
      const existing = this.resolveById(candidateId);
      if (existing) {
        const ext = MIME_TO_EXT[existing.mimeType] ?? 'png';
        return {
          id: existing.id,
          filePath: existing.filePath,
          mimeType: existing.mimeType,
          fileName: sanitizeFileName(
            attachment.fileName ?? attachment.title,
            ext,
          ),
        };
      }
    }

    if (
      typeof attachment.url === 'string' &&
      attachment.url.startsWith('data:image/')
    ) {
      const decoded = decodeBase64Image(attachment.url);
      if (decoded) {
        const saved = this.saveBuffer(
          decoded.bytes,
          attachment.fileName ?? attachment.title,
        );
        return {
          id: saved.id,
          filePath: saved.filePath,
          mimeType: saved.mimeType,
          fileName: saved.fileName,
        };
      }
    }

    return null;
  }
}
