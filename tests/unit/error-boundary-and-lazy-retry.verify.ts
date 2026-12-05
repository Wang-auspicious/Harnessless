import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {
  isKnownDynamicImportFailure,
  isLazyChunkLoadError,
  LazyChunkLoadError,
  lazyWithRetry,
  resetLazyChunkReloadGuardForTest,
} from '../../src/renderer/src/lib/lazy-with-retry.ts';

test('dynamic import failure detector classifies chunk and syntax load errors accurately', () => {
  assert.equal(
    isKnownDynamicImportFailure(
      new TypeError(
        'Failed to fetch dynamically imported module: ./RightWorkspacePane.js',
      ),
    ),
    true,
  );
  assert.equal(
    isKnownDynamicImportFailure(new SyntaxError("Unexpected token '<'")),
    true,
  );
  const chunkErr = new Error('Loading chunk 42 failed');
  chunkErr.name = 'ChunkLoadError';
  assert.equal(isKnownDynamicImportFailure(chunkErr), true);
  assert.equal(
    isKnownDynamicImportFailure(new Error('ordinary runtime bug')),
    false,
  );

  const wrapped = new LazyChunkLoadError(chunkErr, 'RightWorkspacePane');
  assert.equal(isLazyChunkLoadError(wrapped), true);
  assert.equal(wrapped.reloadKey, 'RightWorkspacePane');
});

test('lazyWithRetry recovers from transient dynamic import failure without reloading', async () => {
  resetLazyChunkReloadGuardForTest();
  let calls = 0;
  const LazyComp = lazyWithRetry(
    async () => {
      calls += 1;
      if (calls === 1) {
        throw new TypeError(
          'Failed to fetch dynamically imported module: ./Flow.js',
        );
      }
      return {default: () => null};
    },
    {retries: 2, baseDelayMs: 20, reloadKey: 'FlowTest'},
  );
  // Invoke React.lazy's internal payload initializer directly to verify retry behavior.
  const payload = LazyComp as unknown as {
    _payload: unknown;
    _init: (p: unknown) => unknown;
  };
  try {
    payload._init(payload._payload);
  } catch (promiseOrErr) {
    if (promiseOrErr instanceof Promise) {
      await promiseOrErr;
    }
  }
  assert.equal(calls, 2);
});

test('no raw React.lazy calls remain in renderer views and primary panes are error-bounded', () => {
  const checkedFiles = [
    'src/renderer/src/App.tsx',
    'src/renderer/src/views/ForgeStudioApp.tsx',
    'src/renderer/src/components/v4/RightWorkspacePane.tsx',
    'src/renderer/src/components/v4/DeliveryHistoryPane.tsx',
    'src/renderer/src/components/v4/EngineeringWhiteboardsView.tsx',
    'src/renderer/src/components/v4/TwinGraphView.tsx',
  ];
  for (const rel of checkedFiles) {
    const src = readFileSync(join(process.cwd(), rel), 'utf8');
    assert.equal(
      /\blazy\s*\(/.test(src),
      false,
      `${rel} must use lazyWithRetry instead of raw React.lazy`,
    );
  }
  const appSrc = readFileSync(
    join(process.cwd(), 'src/renderer/src/App.tsx'),
    'utf8',
  );
  const studioSrc = readFileSync(
    join(process.cwd(), 'src/renderer/src/views/ForgeStudioApp.tsx'),
    'utf8',
  );
  const rightSrc = readFileSync(
    join(
      process.cwd(),
      'src/renderer/src/components/v4/RightWorkspacePane.tsx',
    ),
    'utf8',
  );
  assert.match(appSrc, /RecoverableErrorBoundary/);
  assert.match(studioSrc, /boundaryId="workspace-main"/);
  assert.match(studioSrc, /boundaryId="right-workspace-pane"/);
  assert.match(rightSrc, /boundaryId=\{`right-pane-\$\{activeTab\}`\}/);
});
