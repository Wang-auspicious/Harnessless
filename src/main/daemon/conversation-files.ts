import {open, realpath, stat} from 'node:fs/promises';
import {isAbsolute, relative, resolve, sep} from 'node:path';
import {fileTarget} from '../../shared/conversation-files.ts';
import {ForgeError} from '../../shared/errors.ts';

export async function resolveConversationFile(root: string, raw: string) {
  if (!root || !isAbsolute(root)) return null;
  const ref = fileTarget(raw);
  if (!ref) return null;
  const directory = await realpath(root).catch(() => null);
  if (!directory) return null;
  const candidate = resolve(directory, ref.path);
  const inside = (p: string) => {
    const rel = relative(directory, p);
    return (
      rel !== '' &&
      rel !== '..' &&
      !rel.startsWith('..' + sep) &&
      !isAbsolute(rel)
    );
  };
  if (!inside(candidate)) return null;
  const canonical = await realpath(candidate).catch(() => null);
  if (!canonical || !inside(canonical)) return null;
  const info = await stat(canonical).catch(() => null);
  if (!info?.isFile()) return null;
  return {
    file: canonical,
    ref: {...ref, path: relative(directory, canonical).split(sep).join('/')},
  };
}

export async function conversationFileContent(root: string, raw: string) {
  const result = await resolveConversationFile(root, raw);
  if (!result)
    throw new ForgeError('NOT_FOUND', '找不到当前工作区中的文件。', 404);
  const file = await open(result.file, 'r');
  try {
    const size = (await file.stat()).size;
    const limit = 4 * 1024 * 1024;
    if (size > limit)
      throw new ForgeError(
        'VALIDATION_ERROR',
        '文件超过 4 MiB，无法在会话中预览。',
        400,
      );
    const bytes = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const {bytesRead} = await file.read(bytes, offset, size - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (bytes.subarray(0, offset).includes(0))
      throw new ForgeError(
        'VALIDATION_ERROR',
        '此文件是二进制文件，无法预览源码。',
        400,
      );
    return {
      path: result.ref.path,
      content: bytes.subarray(0, offset).toString('utf8'),
    };
  } finally {
    await file.close();
  }
}
