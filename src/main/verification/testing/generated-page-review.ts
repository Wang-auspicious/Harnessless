import {createRequire} from 'node:module';
import {extname} from 'node:path';
import type {Browser, Route} from 'playwright';
import {BrowserArtifacts} from './executor.ts';
import {readBuildInput} from '../../spec-workflow/local-task-files.ts';
import {findChromiumBinary} from '../sandbox/chromium.ts';

const ORIGIN = 'https://preview.invalid';
const VIEWPORTS = [
  {width: 1440, height: 900, mobile: false},
  {width: 390, height: 844, mobile: true},
];
const CONTENT_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.htm', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json'],
  ['.svg', 'image/svg+xml'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.avif', 'image/avif'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.csv', 'text/csv'],
  ['.tsv', 'text/tab-separated-values'],
]);

async function serveInput(
  route: Route,
  root: string,
  inputs: ReadonlySet<string>,
  errors: string[],
  site?: string,
) {
  const request = route.request();
  const url = new URL(request.url());
  const reject = (path?: string) => {
    const kind = request.resourceType();
    if ((kind === 'script' || kind === 'stylesheet') && errors.length < 3)
      errors.push(
        'Missing or unauthorized ' +
          kind +
          (path ? ': ' + path.slice(-180) : ''),
      );
    return path ? route.fulfill({status: 404}) : route.abort();
  };
  if (url.origin !== ORIGIN || request.method() !== 'GET') return reject();
  let path: string;
  try {
    path = decodeURIComponent(url.pathname.slice(1));
  } catch {
    return reject();
  }
  const contentType = CONTENT_TYPES.get(extname(path).toLowerCase());
  if (!contentType || !inputs.has(path)) return reject(path);
  const body = readBuildInput(root, path, site);
  if (!body) return reject(path);
  return route.fulfill({contentType, body});
}

async function inspectPage(
  browser: Browser,
  root: string,
  inputs: ReadonlySet<string>,
  file: string,
  viewport: (typeof VIEWPORTS)[number],
  remaining: () => number,
  site?: string,
) {
  const {width, height, mobile} = viewport;
  const context = await browser.newContext({
    viewport: {width, height},
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: 'block',
    offline: true,
    acceptDownloads: false,
  });
  const errors: string[] = [];
  try {
    await context.route('**/*', async route => {
      try {
        await serveInput(route, root, inputs, errors, site);
      } catch {
        if (errors.length < 3)
          errors.push('Could not load an authorized preview resource.');
        await route.abort().catch(() => undefined);
      }
    });
    await context.routeWebSocket(/.*/, socket => socket.close());
    context.on('page', popup => {
      if (context.pages().length > 1) void popup.close().catch(() => undefined);
    });
    const page = await context.newPage();
    page.on('pageerror', error => {
      if (errors.length < 3) errors.push(error.message.slice(0, 300));
    });
    const url =
      ORIGIN + '/' + file.split('/').map(encodeURIComponent).join('/');
    const response = await page.goto(url, {
      waitUntil: 'load',
      timeout: remaining(),
    });
    if (!response?.ok()) throw Error('Unable to load the registered page.');
    const bytes = await page.screenshot({type: 'png', timeout: remaining()});
    if (errors.length) throw Error(errors.join(' | '));
    return bytes;
  } catch (error) {
    throw Error(file + ' (' + width + 'px): ' + String(error).slice(0, 1000));
  } finally {
    await context.close();
  }
}

export async function reviewGeneratedPages(
  root: string,
  inputs: ReadonlySet<string>,
  pages: readonly string[],
  deadline: number,
  site?: string,
) {
  const remaining = () => {
    const ms = deadline - Date.now();
    if (ms <= 0) throw Error('Browser check timed out.');
    return Math.min(ms, 15000);
  };
  const {chromium} = createRequire(import.meta.url)(
    'playwright',
  ) as typeof import('playwright');
  const browser = await chromium.launch({
    executablePath: findChromiumBinary(),
    chromiumSandbox: true,
    headless: true,
    timeout: remaining(),
    args: [
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    ],
  });
  const images = new BrowserArtifacts();
  try {
    for (const [index, file] of pages.entries()) {
      for (const viewport of VIEWPORTS) {
        const bytes = await inspectPage(
          browser,
          root,
          inputs,
          file,
          viewport,
          remaining,
          site,
        );
        images.add(
          'page-' + (index + 1) + '-' + viewport.width + '.png',
          'image/png',
          bytes,
        );
      }
    }
    return images.files;
  } finally {
    await browser.close();
  }
}
