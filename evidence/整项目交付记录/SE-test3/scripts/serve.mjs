import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname } from 'node:path';

const port = Number(process.env.PORT || 4313);
const files = new Set([
  '/index.html',
  '/src/app.js',
  '/src/calendar.js',
  '/src/db.js',
  '/src/statistics.js',
  '/src/styles.css',
  '/src/tasks.js',
  '/src/transfer.js'
]);
const media = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json'
};

const server = createServer(async (req, res) => {
  const pathname = req.url.split('?')[0];
  const file = pathname === '/' ? '/index.html' : pathname;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  if (!files.has(file)) {
    res.writeHead(file === '/favicon.ico' ? 204 : 404).end();
    return;
  }
  try {
    const bytes = await readFile(new URL('..' + file, import.meta.url));
    res.writeHead(200, {
      'Content-Type': media[extname(file)] + '; charset=utf-8',
      'Content-Length': bytes.length,
      'Cache-Control': 'no-store'
    });
    res.end(req.method === 'HEAD' ? undefined : bytes);
  } catch {
    res.writeHead(500).end('Cannot read site file');
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log('http://127.0.0.1:' + server.address().port + '/');
});
