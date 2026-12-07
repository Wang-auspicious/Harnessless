import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

export interface StructuredReceiptHeader {
  readonly status: 'succeeded' | 'failed' | 'blocked';
  readonly filesTouched: readonly string[];
  readonly commitSha: string | null;
  readonly evidenceRefs: readonly string[];
  readonly openConflict: string | null;
}

export interface ThreeTierWorkerReceipt {
  readonly header: StructuredReceiptHeader;
  readonly naturalSummary: string;
  readonly spilloverLogPath: string | null;
}

const DEFAULT_SUMMARY_MAX_CHARS = 1500;
const SPILLOVER_THRESHOLD_CHARS = 2400;

export function buildThreeTierReceipt(input: {
  readonly workspacePath: string;
  readonly dispatchId: string;
  readonly header: StructuredReceiptHeader;
  readonly summary: string;
  readonly rawOutput?: string;
}): ThreeTierWorkerReceipt {
  const cleanSummary = input.summary.trim().slice(0, DEFAULT_SUMMARY_MAX_CHARS);
  let spilloverLogPath: string | null = null;
  const raw = input.rawOutput?.trim() ?? '';
  if (raw.length > SPILLOVER_THRESHOLD_CHARS) {
    const dir = join(input.workspacePath, 'artifacts');
    mkdirSync(dir, {recursive: true});
    const rel = `artifacts/${input.dispatchId}.log`;
    writeFileSync(join(input.workspacePath, rel), `${raw}\n`, 'utf8');
    spilloverLogPath = rel;
  }
  return {
    header: input.header,
    naturalSummary: cleanSummary,
    spilloverLogPath,
  };
}
