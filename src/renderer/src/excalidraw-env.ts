// Must be imported before @excalidraw/excalidraw so asset resolution uses bundled offline fonts.
(globalThis as {EXCALIDRAW_ASSET_PATH?: string}).EXCALIDRAW_ASSET_PATH =
  './excalidraw-assets/';

if (typeof window !== 'undefined') {
  // Excalidraw 0.18 appends https://esm.sh fallback URLs into FontFace sources even when
  // EXCALIDRAW_ASSET_PATH resolves local offline fonts, triggering strict CSP font-src errors.
  const NativeFontFace = globalThis.FontFace;
  if (typeof NativeFontFace === 'function') {
    const WrappedFontFace = function FontFace(
      family: string,
      source: string | BufferSource,
      descriptors?: FontFaceDescriptors,
    ): FontFace {
      const sanitizedSource =
        typeof source === 'string' && source.includes('https://esm.sh/')
          ? source
              .split(',')
              .map(part => part.trim())
              .filter(part => !part.includes('https://esm.sh/'))
              .join(', ') || source
          : source;
      return new NativeFontFace(family, sanitizedSource, descriptors);
    };
    WrappedFontFace.prototype = NativeFontFace.prototype;
    globalThis.FontFace = WrappedFontFace as unknown as typeof FontFace;
  }

  // Map deprecated 'unload' listener registrations to 'pagehide' to satisfy Permissions-Policy.
  const nativeAddListener = window.addEventListener.bind(window);
  const nativeRemoveListener = window.removeEventListener.bind(window);
  window.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) => {
    if (!listener) return;
    nativeAddListener(type === 'unload' ? 'pagehide' : type, listener, options);
  }) as typeof window.addEventListener;
  window.removeEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions,
  ) => {
    if (!listener) return;
    nativeRemoveListener(
      type === 'unload' ? 'pagehide' : type,
      listener,
      options,
    );
  }) as typeof window.removeEventListener;
}
