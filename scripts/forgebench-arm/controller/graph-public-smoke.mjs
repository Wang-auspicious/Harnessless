import process from 'node:process';
import {Buffer} from 'node:buffer';
import {URL} from 'node:url';
import fs from 'node:fs';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';
const [root, manifestFile, smokeFile, resultFile, screen] =
  process.argv.slice(2);
const {findChromiumBinary, launchHeadlessChrome, CdpClient, waitForCondition} =
  await import(
    pathToFileURL(join(root, 'scripts', 'verify-ui-probe.mjs')).href
  );
const {verifyGraphPage} = await import(pathToFileURL(smokeFile).href);
const fixture = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
const origin = 'http://a0-graph-fixture.invalid';
const temp = fs.mkdtempSync(resolve('browser-state-'));
let chrome, cdp;
const errors = [];
let blocked = 0;
let passed = false,
  reason = '',
  measured = null;
try {
  chrome = await launchHeadlessChrome(findChromiumBinary(), temp);
  cdp = new CdpClient(chrome.wsUrl);
  await cdp.connect();
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  cdp.on('Runtime.exceptionThrown', ({exceptionDetails: d}) =>
    errors.push(String(d.exception?.description ?? d.text).slice(0, 300)),
  );
  const extensions = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.json': 'application/json',
    '.png': 'image/png',
    '.woff2': 'font/woff2',
    '.ico': 'image/x-icon',
    '.webp': 'image/webp',
  };
  await cdp.send('Fetch.enable', {patterns: [{urlPattern: '*'}]});
  cdp.on('Fetch.requestPaused', async e => {
    try {
      const u = new URL(e.request.url);
      if (u.origin !== origin) {
        blocked++;
        await cdp.send('Fetch.failRequest', {
          requestId: e.requestId,
          errorReason: 'BlockedByClient',
        });
        return;
      }
      let p = decodeURIComponent(u.pathname);
      if (p === '/') p = '/index.html';
      const entry = fixture.files[p];
      const type =
        Object.entries(extensions).find(([ext]) => p.endsWith(ext))?.[1] ??
        'application/octet-stream';
      const content = entry
        ? fs.readFileSync(join(fixture.blobs, entry))
        : Buffer.from('');
      const csp =
        "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-same-origin allow-scripts allow-downloads";
      await cdp.send('Fetch.fulfillRequest', {
        requestId: e.requestId,
        responseCode: entry ? 200 : 404,
        responseHeaders: [
          {name: 'Content-Type', value: type},
          {name: 'Content-Security-Policy', value: csp},
        ],
        body: content.toString('base64'),
      });
    } catch (error) {
      errors.push(String(error.message ?? error).slice(0, 250));
    }
  });
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send('Page.navigate', {url: origin + '/'});
  await waitForCondition(
    cdp,
    'GraphLens source editor',
    'Boolean(document.querySelector("[data-testid=source-editor]"))',
    15000,
  );
  measured = await cdp.evaluate('(' + verifyGraphPage.toString() + ')()');
  passed = true;
} catch (e) {
  reason = String(e.message ?? e).slice(0, 400);
} finally {
  if (cdp)
    try {
      const s = await cdp.send('Page.captureScreenshot', {format: 'png'});
      fs.writeFileSync(screen, Buffer.from(s.data, 'base64'));
    } catch (error) {
      errors.push(String(error.message ?? error).slice(0, 250));
    }
  cdp?.close();
  chrome?.proc.kill();
  try {
    fs.rmSync(temp, {
      recursive: true,
      force: true,
      maxRetries: 8,
      retryDelay: 220,
    });
  } catch (error) {
    errors.push(String(error.message ?? error).slice(0, 250));
  }
}
fs.writeFileSync(
  resultFile,
  JSON.stringify(
    {
      passed,
      reason,
      measured,
      pageErrors: errors,
      outboundBlocked: blocked,
      viewport: [1440, 900],
    },
    null,
    2,
  ),
);
if (!passed || errors.length) process.exitCode = 1;
