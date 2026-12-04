import {Activity, Suspense, useState, type ReactElement} from 'react';
import {
  PaneLoadingFallback,
  RecoverableErrorBoundary,
} from './components/v4/RecoverableErrorBoundary.tsx';
import {lazyWithRetry} from './lib/lazy-with-retry.ts';
import {ForgeStudioApp} from './views/ForgeStudioApp.tsx';
import './styles/theme.css';

const LegacyHarnesslessApp = lazyWithRetry(
  () => import('./LegacyHarnesslessApp.tsx'),
  {reloadKey: 'LegacyHarnesslessApp'},
);

export function App(): ReactElement {
  const [expertMode, setExpertMode] = useState(false);

  return (
    <>
      <Activity mode={expertMode ? 'hidden' : 'visible'}>
        <RecoverableErrorBoundary boundaryId="app-root">
          <ForgeStudioApp onSwitchToLegacy={() => setExpertMode(true)} />
        </RecoverableErrorBoundary>
      </Activity>
      {expertMode && (
        <div
          className="legacy-harnessless-shell"
          style={{position: 'relative', width: '100vw', height: '100vh'}}
        >
          <button
            type="button"
            onClick={() => setExpertMode(false)}
            style={{
              position: 'fixed',
              right: 16,
              bottom: 16,
              zIndex: 9999,
              padding: '6px 12px',
              borderRadius: 999,
              border: '1px solid rgba(20, 20, 19, 0.2)',
              background: '#141413',
              color: '#FFFFFF',
              fontSize: 12,
              fontWeight: 600,
              boxShadow: '0 4px 14px rgba(0, 0, 0, 0.16)',
              cursor: 'pointer',
            }}
          >
            返回 SDLC-Studio v4
          </button>
          <RecoverableErrorBoundary boundaryId="legacy-app">
            <Suspense fallback={<PaneLoadingFallback label="加载工作台…" />}>
              <LegacyHarnesslessApp />
            </Suspense>
          </RecoverableErrorBoundary>
        </div>
      )}
    </>
  );
}
