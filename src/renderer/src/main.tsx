import './excalidraw-env.ts';
import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {App} from './App.tsx';

const previousNamespace = window.harnessless?.storageNamespace;
if (previousNamespace && previousNamespace !== 'harnessless') {
  for (const storageName of ['localStorage', 'sessionStorage'] as const) {
    try {
      const storage = window[storageName];
      const prefix = previousNamespace + '.';
      for (const key of Object.keys(storage).filter(key =>
        key.startsWith(prefix),
      )) {
        const next = 'harnessless.' + key.slice(prefix.length);
        const value = storage.getItem(key);
        if (value !== null && storage.getItem(next) === null)
          storage.setItem(next, value);
      }
    } catch {
      /* The app also supports storage-disabled windows. */
    }
  }
}
const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
