import {useCallback, useRef, useLayoutEffect} from 'react';

const modes = new Map<string, {rendered: boolean; reveal?: number}>();

export function previewMode(
  key: string,
  initial: boolean,
  line: number | undefined,
  reveal: number | undefined,
) {
  const saved = modes.get(key);
  return line && saved?.reveal !== reveal
    ? false
    : (saved?.rendered ?? (line ? false : initial));
}
export function savePreviewMode(
  key: string,
  rendered: boolean,
  reveal: number | undefined,
) {
  modes.delete(key);
  modes.set(key, {rendered, reveal});
  if (modes.size > 150) modes.delete(modes.keys().next().value!);
}
const positions = new Map<string, {top: number; left: number}>();
export function usePreviewScroll(
  scope: string,
  mode: string,
  kind: string | undefined,
  reveal?: number,
) {
  const element = useRef<HTMLElement | null>(null);
  const ref = useCallback((node: HTMLElement | null) => {
    element.current = node;
  }, []);
  const key = scope + ':' + mode;
  useLayoutEffect(() => {
    const el = element.current;
    if (!el) return;
    const previous = positions.get(key);
    if (previous) {
      el.scrollTop = previous.top;
      el.scrollLeft = previous.left;
    }
    const save = () => {
      positions.delete(key);
      positions.set(key, {top: el.scrollTop, left: el.scrollLeft});
      if (positions.size > 150)
        positions.delete(positions.keys().next().value!);
    };
    el.addEventListener('scroll', save, {passive: true});
    return () => {
      el.removeEventListener('scroll', save);
    };
  }, [key, kind, reveal]);
  return ref;
}
