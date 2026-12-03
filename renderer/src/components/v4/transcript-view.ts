import {useSyncExternalStore} from 'react';

export type TranscriptView = 'normal' | 'thinking' | 'verbose';
const key = 'harnessless.transcript-view';
const listeners = new Set<() => void>();
let view: TranscriptView = 'normal';
function refresh() {
  try {
    const saved = localStorage.getItem(key);
    view = saved === 'thinking' || saved === 'verbose' ? saved : 'normal';
  } catch {
    /* In-memory settings remain available. */
  }
}
if (typeof window !== 'undefined') {
  refresh();
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) {
      refresh();
      listeners.forEach(fn => fn());
    }
  });
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function useTranscriptView() {
  return useSyncExternalStore(
    subscribe,
    () => view,
    () => 'normal' as const,
  );
}
export function setTranscriptView(next: TranscriptView) {
  view = next;
  try {
    localStorage.setItem(key, next);
  } catch {
    /* Keep the in-memory choice. */
  }
  listeners.forEach(fn => fn());
}
