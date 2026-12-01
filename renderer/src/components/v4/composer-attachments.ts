import type {PostAttachment} from '../../api/v4-types.ts';

const ATTACHMENT_BUDGET_BYTES = 1_500_000;
const MAX_IMAGE_EDGE = 1600;
const MAX_TEXT_LENGTH = 16_000;

export function exceedsAttachmentBudget(
  attachments: readonly PostAttachment[],
): boolean {
  // Count the UTF-8 JSON sent over HTTP, including Base64 and JSON escaping.
  return (
    new TextEncoder().encode(JSON.stringify(attachments)).byteLength >
    ATTACHMENT_BUDGET_BYTES
  );
}

function base64ExceedsBudget(blob: Blob): boolean {
  return 4 * Math.ceil(blob.size / 3) > ATTACHMENT_BUDGET_BYTES;
}

function readFile(blob: Blob, asText = false): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('FileReader returned no text result'));
    };
    reader.onerror = () =>
      reject(reader.error ?? new Error('File read failed'));
    reader.onabort = () => reject(new Error('File read was aborted'));
    if (asText) reader.readAsText(blob);
    else reader.readAsDataURL(blob);
  });
}

async function resizeImage(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const longestEdge = Math.max(image.naturalWidth, image.naturalHeight);
    if (longestEdge <= MAX_IMAGE_EDGE && !base64ExceedsBudget(file))
      return file;

    const scale = Math.min(1, MAX_IMAGE_EDGE / longestEdge);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d', {alpha: false});
    if (!context) throw new Error('Image canvas is unavailable');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        blob => {
          if (blob?.type === 'image/jpeg') resolve(blob);
          else reject(new Error('JPEG encoding failed'));
        },
        'image/jpeg',
        0.82,
      );
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function readComposerAttachment(
  file: File,
  truncatedLabel: string,
): Promise<PostAttachment | undefined> {
  const kind = file.type.startsWith('image/')
    ? 'image'
    : file.type.startsWith('video/')
      ? 'video'
      : 'file';
  const isText =
    kind === 'file' &&
    (file.type.startsWith('text/') ||
      /\.(md|txt|json|ts|tsx|js|jsx|go|py|yaml|yml|toml|csv|css|html)$/i.test(
        file.name,
      ));
  const attachment: PostAttachment = {
    id: `att-${kind}-${crypto.randomUUID()}`,
    kind,
    title: file.name,
    fileName: file.name,
    mimeType: file.type || 'application/octet-stream',
    fileSizeBytes: file.size,
  };

  if (isText) {
    // Read enough bytes for the excerpt and a lookahead, even for multibyte text.
    const prefix = file.slice(0, (MAX_TEXT_LENGTH + 2) * 4);
    const text = await readFile(prefix, true);
    const truncated = text.length > MAX_TEXT_LENGTH || prefix.size < file.size;
    const marker = `\n\n[${truncatedLabel}]`;
    const excerpt = text
      .slice(0, MAX_TEXT_LENGTH - marker.length)
      .replace(/[\uD800-\uDBFF]$/u, '');
    return {
      ...attachment,
      subtitle: truncated ? truncatedLabel : undefined,
      markdownContent: truncated ? excerpt + marker : text,
    };
  }

  const blob = kind === 'image' ? await resizeImage(file) : file;
  if (base64ExceedsBudget(blob)) return undefined;
  return {
    ...attachment,
    fileName:
      blob === file ? file.name : `${file.name.replace(/\.[^.]+$/, '')}.jpg`,
    mimeType: blob.type || 'application/octet-stream',
    fileSizeBytes: blob.size,
    url: await readFile(blob),
  };
}
