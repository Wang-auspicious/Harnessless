import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, sep } from 'node:path';
import { generateQuestions, submitAnswer, summarizeResults, createRetryExercise } from './math.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/src/math.mjs', ['src/math.mjs', 'text/javascript; charset=utf-8']],
  ['/src/storage.mjs', ['src/storage.mjs', 'text/javascript; charset=utf-8']],
  ['/src/style.css', ['src/style.css', 'text/css; charset=utf-8']],
]);

export function createAppServer() {
  return createServer(async (request, response) => {
    let pathname;
    try {
      pathname = new URL(request.url, 'http://localhost').pathname;
    } catch {
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('Bad request');
      return;
    }
    const resource = staticFiles.get(pathname);
    if (!resource) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('未找到页面');
      return;
    }
    const [relativePath, contentType] = resource;
    const file = resolve(root, relativePath);
    const boundary = `${root}${sep}`;
    if (file !== resolve(root, 'index.html') && !file.startsWith(boundary)) {
      response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end('Forbidden');
      return;
    }
    try {
      const body = await readFile(file);
      response.writeHead(200, { 'content-type': contentType, 'cache-control': 'no-store' });
      response.end(body);
    } catch {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('未找到页面');
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createAppServer();
  server.listen(Number(process.env.PORT) || 3000, '127.0.0.1', () => console.log(`练习应用已启动：http://127.0.0.1:${server.address().port}`));
}

// Expose the already integrated maths API to the page without a build step.
export { generateQuestions, submitAnswer, summarizeResults, createRetryExercise };
