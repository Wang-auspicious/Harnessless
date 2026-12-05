import {readFileSync, realpathSync, statSync} from 'node:fs';
import {isAbsolute, join, relative, resolve, sep} from 'node:path';
import {homedir} from 'node:os';
import {providerRecord} from '../../shared/native-provider-prompt.ts';

export interface NativeProviderImage {
  readonly url: string;
  readonly alt?: string;
}

const MAX_BYTES = 8 * 1024 * 1024;

function imageMime(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    return 'image/png';
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')))
    return 'image/jpeg';
  if (
    bytes.subarray(0, 4).toString() === 'RIFF' &&
    bytes.subarray(8, 12).toString() === 'WEBP'
  )
    return 'image/webp';
  const gif = bytes.subarray(0, 6).toString();
  if (gif === 'GIF87a' || gif === 'GIF89a') return 'image/gif';
  return undefined;
}

function fromBytes(
  bytes: Buffer,
  mime?: string,
  alt?: string,
): NativeProviderImage | undefined {
  if (bytes.length > MAX_BYTES) return undefined;
  const actual = imageMime(bytes);
  if (!actual || (mime && mime !== actual)) return undefined;
  return {url: 'data:' + actual + ';base64,' + bytes.toString('base64'), alt};
}

export function inlineNativeProviderImage(
  value: unknown,
  mime?: string,
  alt?: string,
): NativeProviderImage | undefined {
  if (
    typeof value !== 'string' ||
    value.length > Math.ceil(MAX_BYTES / 3) * 4 + 64
  )
    return undefined;
  const prefix = /^data:(image\/(?:png|jpeg|gif|webp));base64,/.exec(value);
  if (value.startsWith('data:') && !prefix) return undefined;
  const base64 = (prefix ? value.slice(prefix[0].length) : value).replace(
    /\s/g,
    '',
  );
  if (!base64 || base64.length % 4 || /[^A-Za-z0-9+/=]/.test(base64))
    return undefined;
  const bytes = Buffer.from(base64, 'base64');
  return bytes.toString('base64') === base64
    ? fromBytes(bytes, mime ?? prefix?.[1], alt)
    : undefined;
}

function workspaceImage(
  path: unknown,
  cwd: string,
): NativeProviderImage | undefined {
  if (typeof path !== 'string' || !path.trim()) return undefined;
  try {
    const root = realpathSync(cwd);
    const target = realpathSync(resolve(root, path));
    const rel = relative(root, target);
    if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep))
      return undefined;
    const stat = statSync(target);
    return stat.isFile() && stat.size <= MAX_BYTES
      ? fromBytes(readFileSync(target))
      : undefined;
  } catch {
    return undefined;
  }
}

export function imageFromClaudeBlock(
  value: unknown,
): NativeProviderImage | undefined {
  const block = providerRecord(value);
  if (block.type !== 'image') return undefined;
  const source = providerRecord(block.source);
  if (source.type !== 'base64' || typeof source.media_type !== 'string')
    return undefined;
  return inlineNativeProviderImage(source.data, source.media_type);
}

export function imageFromCodexItem(
  value: unknown,
  cwd?: string,
  generatedDir?: string,
): NativeProviderImage | undefined {
  const item = providerRecord(value);
  switch (item.type) {
    case 'imageView':
    case 'image_view':
      return cwd ? workspaceImage(item.path, cwd) : undefined;
    case 'imageGeneration':
    case 'image_generation':
    case 'image_generation_call':
      if (item.status !== 'completed' || item.failure) return undefined;
      return (
        (cwd
          ? workspaceImage(item.savedPath ?? item.saved_path, cwd)
          : undefined) ??
        (generatedDir && typeof (item.savedPath ?? item.saved_path) === 'string'
          ? workspaceImage(item.savedPath ?? item.saved_path, generatedDir)
          : undefined) ??
        inlineNativeProviderImage(item.result, undefined, 'Generated image')
      );
    case 'input_image':
    case 'output_image':
      return inlineNativeProviderImage(item.image_url);
    default:
      return undefined;
  }
}

export function nativeProviderImages(
  provider: string,
  frame: unknown,
  cwd: string,
  sessionId?: string,
): readonly NativeProviderImage[] {
  const event = providerRecord(frame);
  if (
    provider === 'claude' &&
    (event.type === 'user' || event.type === 'assistant')
  ) {
    const {content} = providerRecord(event.message);
    if (!Array.isArray(content)) return [];
    return content.flatMap(item => {
      const block = providerRecord(item);
      const images =
        block.type === 'tool_result' && Array.isArray(block.content)
          ? block.content
          : [item];
      return images.flatMap(raw => imageFromClaudeBlock(raw) ?? []);
    });
  }
  if (
    provider === 'codex' &&
    (event.type === 'item.completed' || event.type === 'response_item')
  ) {
    const item = event.item ?? event.payload;
    const generatedDir =
      sessionId && /^[a-f0-9-]{36}$/i.test(sessionId)
        ? join(
            process.env['CODEX_HOME'] || join(homedir(), '.codex'),
            'generated_images',
            sessionId,
          )
        : undefined;
    const image = imageFromCodexItem(item, cwd, generatedDir);
    if (image) return [image];
    const {content, role} = providerRecord(item);
    return role === 'assistant' && Array.isArray(content)
      ? content.flatMap(block => imageFromCodexItem(block, cwd) ?? [])
      : [];
  }
  return [];
}
