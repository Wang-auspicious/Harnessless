import {open} from 'node:fs/promises';

export const DEFAULT_TAIL_CHUNK_BYTES = 64 * 1024;
export const DEFAULT_MAX_RECORD_BYTES = 2 * 1024 * 1024;

export interface BoundedTranscriptTailOptions {
  readonly limit: number;
  readonly endOffset?: number;
  readonly includeTrailingIncompleteLine?: boolean;
  readonly chunkBytes?: number;
  readonly maxRecordBytes?: number;
}

export interface BoundedJsonlTailResult<T = Record<string, unknown>> {
  readonly records: readonly T[];
  readonly consumedTo: number;
  readonly beforeOffset: number;
  readonly hasMore: boolean;
  readonly malformedCount: number;
  readonly oversizedCount: number;
}

/**
 * Reads the trailing `limit` JSONL records from a potentially huge native CLI transcript
 * without loading the entire file into memory. Skips incomplete trailing lines by default
 * and drops malformed or oversized single lines while preserving accurate pagination offsets.
 */
export async function readBoundedJsonlTail<T = Record<string, unknown>>(
  filePath: string,
  options: BoundedTranscriptTailOptions,
): Promise<BoundedJsonlTailResult<T>> {
  const limit = Math.max(1, options.limit);
  const chunkSize = Math.max(
    256,
    options.chunkBytes ?? DEFAULT_TAIL_CHUNK_BYTES,
  );
  const maxRecordBytes = Math.max(
    1024,
    options.maxRecordBytes ?? DEFAULT_MAX_RECORD_BYTES,
  );

  const handle = await open(filePath, 'r');
  try {
    const st = await handle.stat();
    const end = Math.min(st.size, options.endOffset ?? st.size);
    if (end <= 0) {
      return {
        records: [],
        consumedTo: 0,
        beforeOffset: 0,
        hasMore: false,
        malformedCount: 0,
        oversizedCount: 0,
      };
    }

    const newestFirst: Array<{
      readonly record: T;
      readonly startOffset: number;
    }> = [];
    let malformedCount = 0;
    let oversizedCount = 0;
    let cursor = end;
    let consumedTo = end;
    let atVeryEnd = true;
    let carry: Buffer = Buffer.alloc(0);
    let carryOversized = false;

    const processLine = (
      lineBuf: Buffer,
      startOffset: number,
      isTrailing: boolean,
    ) => {
      if (isTrailing && !options.includeTrailingIncompleteLine) {
        consumedTo = startOffset;
        return;
      }
      if (carryOversized || lineBuf.length > maxRecordBytes) {
        oversizedCount += 1;
        return;
      }
      const text = lineBuf.toString('utf8').replace(/\r$/, '').trim();
      if (!text) return;
      try {
        const parsed = JSON.parse(text) as T;
        newestFirst.push({record: parsed, startOffset});
      } catch {
        malformedCount += 1;
      }
    };

    while (cursor > 0 && newestFirst.length <= limit) {
      const readLen = Math.min(chunkSize, cursor);
      const chunkStart = cursor - readLen;
      const buf = Buffer.allocUnsafe(readLen);
      const {bytesRead} = await handle.read(buf, 0, readLen, chunkStart);
      if (bytesRead <= 0) break;
      const slice = bytesRead === readLen ? buf : buf.subarray(0, bytesRead);

      let lineEndInSlice = slice.length;
      for (let i = slice.length - 1; i >= 0; i -= 1) {
        if (slice[i] !== 0x0a) continue;
        const segment = slice.subarray(i + 1, lineEndInSlice);
        const lineStartOffset = chunkStart + i + 1;
        const isTrailing = atVeryEnd;
        atVeryEnd = false;

        const totalLen = segment.length + carry.length;
        if (carryOversized || totalLen > maxRecordBytes) {
          if (!isTrailing || options.includeTrailingIncompleteLine) {
            oversizedCount += 1;
          } else {
            consumedTo = lineStartOffset;
          }
        } else {
          const full =
            carry.length > 0 ? Buffer.concat([segment, carry]) : segment;
          processLine(full, lineStartOffset, isTrailing);
        }

        carry = Buffer.alloc(0);
        carryOversized = false;
        lineEndInSlice = i;
        if (newestFirst.length > limit) break;
      }

      if (newestFirst.length <= limit && lineEndInSlice > 0) {
        const prefix = slice.subarray(0, lineEndInSlice);
        if (carryOversized || prefix.length + carry.length > maxRecordBytes) {
          carry = Buffer.alloc(0);
          carryOversized = true;
        } else {
          carry =
            carry.length > 0
              ? Buffer.concat([prefix, carry])
              : Buffer.from(prefix);
        }
      }
      cursor = chunkStart;
    }

    if (
      cursor === 0 &&
      newestFirst.length <= limit &&
      (carry.length > 0 || carryOversized)
    ) {
      const isTrailing = atVeryEnd;
      processLine(carry, 0, isTrailing);
    }

    const hasMore = newestFirst.length > limit || cursor > 0;
    const kept = newestFirst.slice(0, limit).reverse();
    const beforeOffset = kept.length > 0 ? kept[0]!.startOffset : 0;

    return {
      records: kept.map(item => item.record),
      consumedTo,
      beforeOffset,
      hasMore,
      malformedCount,
      oversizedCount,
    };
  } finally {
    await handle.close();
  }
}
