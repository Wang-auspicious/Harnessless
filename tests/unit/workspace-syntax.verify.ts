import assert from 'node:assert/strict';
import {once} from 'node:events';
import {test} from 'node:test';
import {Worker} from 'node:worker_threads';
import {workspaceSyntax} from '../../src/renderer/src/components/v4/workspace-syntax.ts';
import themes from '../../src/renderer/src/components/v4/assets/claude-shell-themes.json' with {type: 'json'};

const assets = new URL('../../src/renderer/public/', import.meta.url).href;
const browserWorker = new URL(
  '../../src/renderer/src/components/v4/assets/claude-highlight.worker.js',
  import.meta.url,
).href;

test('workspace source uses the bundled Shiki worker and offline language registrations', async t => {
  // Keep the browser worker and its grammar engine intact under Node's message transport.
  const bridge = `
    import {parentPort, workerData} from 'node:worker_threads';
    globalThis.self = globalThis;
    self.name = '';
    self.postMessage = data => parentPort.postMessage(data);
    self.addEventListener = (_, handler) => parentPort.on('message', data => handler({data}));
    await import(workerData);
  `;
  const worker = new Worker(
    new URL('data:text/javascript,' + encodeURIComponent(bridge)),
    {workerData: browserWorker},
  );
  t.after(() => worker.terminate());
  const [boot] = await once(worker, 'message');
  assert.equal(boot.kind, 'ready');
  for (const [path, source] of [
    ['scripts/check.ps1', 'param([string]$Name)'],
    ['infra/services.yaml', 'web: "ready"'],
    ['win\\src\\main.cpp', 'constexpr int result = 42;'],
    ['CMakeLists.txt', 'set(RESULT "ready")'],
    ['.zshrc', 'echo "ready"'],
  ] as const) {
    const syntax = await workspaceSyntax(path, assets);
    assert.ok(syntax, path);
    const result = once(worker, 'message');
    const theme = themes[0]!;
    worker.postMessage({
      id: 1,
      text: source,
      lang: syntax.lang,
      theme: theme.name,
      themeRegistration: theme,
      langRegistration: syntax.registration,
    });
    const [reply] = await result;
    assert.equal(reply.error, undefined, path);
    const tokens: {content: string; color?: string}[] = reply.tokens.flat();
    assert.equal(tokens.map(token => token.content).join(''), source, path);
    assert.ok(new Set(tokens.map(token => token.color)).size > 1, path);
  }
  assert.equal(
    await workspaceSyntax('example.unknown-workspace-suffix', assets),
    undefined,
  );
  assert.equal(await workspaceSyntax('hello.ada', assets), undefined);
});
