import {lazy, type LazyExoticComponent} from 'react';

type AnyComponent = Parameters<typeof lazy>[0] extends () => Promise<{
  default: infer C;
}>
  ? C
  : never;
type LazyFactory<T extends AnyComponent> = () => Promise<{default: T}>;

export interface LazyWithRetryOptions {
  readonly retries?: number;
  readonly baseDelayMs?: number;
  readonly reloadKey?: string;
}

export class LazyChunkLoadError extends Error {
  readonly reloadKey: string;

  constructor(cause: unknown, reloadKey = 'unknown') {
    super('Lazy chunk load failed after retry and reload recovery');
    this.name = 'LazyChunkLoadError';
    this.reloadKey = reloadKey;
    (this as {cause?: unknown}).cause = cause;
  }
}

export function isLazyChunkLoadError(
  error: unknown,
): error is LazyChunkLoadError {
  return error instanceof LazyChunkLoadError;
}

const RELOAD_GUARD_KEY = 'harnessless:lazy-chunk-reload-attempted';
const FALLBACK_DOC_TOKEN = `doc-${Math.random().toString(36).slice(2)}`;
const DEFAULT_RETRIES = 2;
const DEFAULT_BASE_DELAY_MS = 250;
const MAX_RELOAD_REQUESTS_PER_DOC = 1;

let reloadRequestsThisDoc = 0;

export function resetLazyChunkReloadGuardForTest(): void {
  reloadRequestsThisDoc = 0;
  try {
    window.sessionStorage.removeItem(RELOAD_GUARD_KEY);
  } catch {
    // Ignore unavailable storage.
  }
}

function currentDocumentToken(): string {
  const origin =
    typeof performance === 'undefined' ? Number.NaN : performance.timeOrigin;
  return Number.isFinite(origin) && origin > 0
    ? String(origin)
    : FALLBACK_DOC_TOKEN;
}

function canAttemptReload(): boolean {
  if (
    typeof window === 'undefined' ||
    reloadRequestsThisDoc >= MAX_RELOAD_REQUESTS_PER_DOC
  ) {
    return false;
  }
  try {
    const stored = window.sessionStorage.getItem(RELOAD_GUARD_KEY);
    if (stored === null) return true;
    // Different document token means we already reloaded once for this session.
    return false;
  } catch {
    return false;
  }
}

function markReloadAttempted(): boolean {
  try {
    window.sessionStorage.setItem(RELOAD_GUARD_KEY, currentDocumentToken());
    return true;
  } catch {
    return false;
  }
}

function clearReloadGuard(): void {
  try {
    window.sessionStorage.removeItem(RELOAD_GUARD_KEY);
  } catch {
    // Best-effort cleanup.
  }
}

export function isKnownDynamicImportFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'ChunkLoadError' || error.name === 'SyntaxError') {
    return true;
  }
  const msg = error.message.toLowerCase();
  return (
    msg.includes('failed to fetch dynamically imported module') ||
    msg.includes('importing a module script failed') ||
    msg.includes('error loading dynamically imported module') ||
    msg.includes('loading chunk') ||
    msg.includes('loading css chunk') ||
    msg.includes('unable to preload css')
  );
}

const wait = (ms: number): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, ms);
  });

export function lazyWithRetry<T extends AnyComponent>(
  factory: LazyFactory<T>,
  options?: LazyWithRetryOptions,
): LazyExoticComponent<T> {
  const retries = Math.max(0, options?.retries ?? DEFAULT_RETRIES);
  const baseDelayMs = Math.max(
    20,
    options?.baseDelayMs ?? DEFAULT_BASE_DELAY_MS,
  );
  const reloadKey = options?.reloadKey ?? 'unknown';

  return lazy<T>(async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        const mod = await factory();
        clearReloadGuard();
        return mod;
      } catch (error) {
        lastError = error;
        if (!isKnownDynamicImportFailure(error)) {
          throw error;
        }
        if (attempt < retries) {
          await wait(baseDelayMs * Math.pow(2, attempt));
        }
      }
    }

    if (
      isKnownDynamicImportFailure(lastError) &&
      canAttemptReload() &&
      markReloadAttempted()
    ) {
      reloadRequestsThisDoc += 1;
      try {
        window.location.reload();
        // Keep Suspense pending briefly while reload tears down the document.
        await wait(1500);
      } catch {
        // Fall through to contained error boundary if reload is blocked.
      }
    }

    throw isKnownDynamicImportFailure(lastError)
      ? new LazyChunkLoadError(lastError, reloadKey)
      : lastError;
  });
}
