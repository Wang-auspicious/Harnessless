import type {ReactElement} from 'react';
import {RecoverableErrorBoundary} from './components/v4/RecoverableErrorBoundary.tsx';
import {ForgeStudioApp} from './views/ForgeStudioApp.tsx';
import './styles/theme.css';

export function App(): ReactElement {
  return (
    <RecoverableErrorBoundary boundaryId="app-root">
      <ForgeStudioApp />
    </RecoverableErrorBoundary>
  );
}
