import {readFileSync, realpathSync, statSync} from 'node:fs';
import {isAbsolute, join, relative, resolve, sep} from 'node:path';
import {homedir} from 'node:os';
import {providerRecord} from '../../shared/native-provider-prompt.ts';
import {sniffImageMime} from '../media/local-media-store.ts';

export interface NativeProviderImage {
  readonly url: string;
  readonly alt?: string;
}

export const MAX_NATIVE_IMAGE_BYTES = 8 * 1024 * 1024;

export function nativeImageFromBytes(
  bytes: Buffer,
  mime?: string,
  alt?: string,
): NativeProviderImage | undefined {
  if (bytes.length > MAX_NATIVE_IMAGE_BYTES) return undefined;
  const actual = sniffImageMime(bytes);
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
    value.length > Math.ceil(MAX_NATIVE_IMAGE_BYTES / 3) * 4 + 64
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
    ? nativeImageFromBytes(bytes, mime ?? prefix?.[1], alt)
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
    return stat.isFile() && stat.size <= MAX_NATIVE_IMAGE_BYTES
      ? nativeImageFromBytes(readFileSync(target))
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
  codexHome?: string,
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
            codexHome?.trim() ||
              process.env['CODEX_HOME']?.trim() ||
              join(homedir(), '.codex'),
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
