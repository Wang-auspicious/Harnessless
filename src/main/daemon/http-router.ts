/**
 * Authenticated loopback HTTP and multiplexed SSE server.
 * Protects all endpoints with a CSPRNG Bearer token and forwards `/api/v4/*`
 * and `/api/sessions/*` requests to the v4 handler.
 */

import {randomBytes, randomInt, timingSafeEqual} from 'node:crypto';
import {once} from 'node:events';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type {ForgeSseEvent} from '../../shared/api.ts';
import {waitForCleanup} from '../../shared/cleanup-deadline.ts';
import {ForgeError} from '../../shared/errors.ts';
import {
  MAX_REQUEST_BODY_BYTES,
  requestBodyTooLarge,
} from '../../shared/request-limits.ts';
import type {V4SseEvent} from '../../shared/v4-types.ts';
import type {MasterAgentEngine} from '../bots/master-agent.ts';
import type {ForgeStore} from '../persistence/database.ts';
import {assertBenchmarkRestRoute} from '../providers/benchmark-model-lock.ts';
import {handleV4Route} from './v4-routes.ts';
import {YjsCollabHub} from './yjs-collab-hub.ts';

export class ForgeHttpServer {
  readonly sessionToken: string;
  private readonly desktopApprovalTransport: boolean;
  private server: Server | null = null;
  private port = 0;
  private readonly sseClients = new Set<ServerResponse>();
  private readonly activeRequests = new Set<Promise<void>>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private readonly master?: MasterAgentEngine;
  private readonly yjsHub: YjsCollabHub;

  constructor(deps: {
    readonly store: ForgeStore;
    readonly master?: MasterAgentEngine;
    readonly sessionToken?: string;
    readonly desktopApprovalTransport?: boolean;
  }) {
    this.desktopApprovalTransport = deps.desktopApprovalTransport === true;
    this.sessionToken = deps.sessionToken ?? randomBytes(32).toString('hex');
    this.master = deps.master;
    const collab = this.master?.collab;
    this.yjsHub = new YjsCollabHub(
      deps.store.db,
      collab ? id => collab.getCollabDoc(id) : undefined,
    );
    if (collab) {
      collab.reflectDocumentChange = (session, block, markdown) =>
        this.yjsHub.prepareChange(session, block)(markdown);
      collab.startDocumentEdit = (...args) =>
        this.yjsHub.beginAgentEdit(...args);
    }
  }

  get apiBaseUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    if (this.server) {
      return;
    }
    this.server = createServer((req, res) => {
      const handling = this.handleRequest(req, res);
      this.activeRequests.add(handling);
      const finish = (): void => {
        this.activeRequests.delete(handling);
      };
      void handling.then(finish, finish);
    });
    this.server.on('upgrade', (req, socket, head) => {
      let parsed: URL;
      try {
        parsed = new URL(req.url ?? '/', `http://127.0.0.1:${this.port || 80}`);
      } catch {
        socket.destroy();
        return;
      }
      const yjsMatch = /^\/ws\/yjs\/([^/?]+)$/.exec(parsed.pathname);
      if (!yjsMatch) {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      if (!this.isAuthenticated(req, parsed)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      const roomKey = decodeURIComponent(yjsMatch[1]!);
      try {
        this.yjsHub.handleUpgrade(req, socket, head, roomKey);
      } catch {
        socket.destroy();
      }
    });
    for (let attempt = 0; ; attempt++) {
      const port = randomInt(49152, 65536);
      try {
        const listening = once(this.server, 'listening');
        this.server.listen(port, '127.0.0.1');
        await listening;
        this.port = port;
        break;
      } catch (error) {
        if (
          attempt >= 11 ||
          !['EADDRINUSE', 'EACCES'].includes(
            (error as NodeJS.ErrnoException).code || '',
          )
        )
          throw error;
      }
    }

    this.heartbeatTimer = setInterval(() => {
      for (const client of [...this.sseClients]) {
        this.writeSseFrame(client, ': heartbeat\n\n');
      }
    }, 15_000);
    this.heartbeatTimer.unref();
  }

  async stop(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const client of [...this.sseClients]) {
      this.sseClients.delete(client);
      if (!client.destroyed && !client.writableEnded) {
        try {
          client.end();
        } catch {
          client.destroy();
        }
      }
    }
    this.sseClients.clear();
    this.yjsHub.close();
    if (!this.server) {
      return;
    }
    const srv = this.server;
    this.server = null;
    await waitForCleanup(
      new Promise<void>(resolve => {
        srv.close(() => resolve());
        srv.closeAllConnections?.();
      }),
      2_000,
    );
    await Promise.allSettled([...this.activeRequests]);
  }

  getSseClientCount(): number {
    return this.sseClients.size;
  }

  private detachSseClient(client: ServerResponse): void {
    this.sseClients.delete(client);
  }

  private writeSseFrame(client: ServerResponse, frame: string): boolean {
    if (client.destroyed || client.writableEnded) {
      this.sseClients.delete(client);
      return false;
    }
    try {
      client.write(frame);
      return true;
    } catch {
      this.sseClients.delete(client);
      if (!client.destroyed) {
        client.destroy();
      }
      return false;
    }
  }

  broadcast(event: ForgeSseEvent | V4SseEvent): void {
    if (this.sseClients.size === 0) return;
    const frame = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of [...this.sseClients]) {
      this.writeSseFrame(client, frame);
    }
  }

  private isAuthenticated(req: IncomingMessage, url: URL): boolean {
    const authHeader = req.headers.authorization ?? '';
    const bearer = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const candidate = bearer || (url.searchParams.get('token') ?? '');
    const expectedBuf = Buffer.from(this.sessionToken, 'utf8');
    const actualBuf = Buffer.from(candidate, 'utf8');
    if (expectedBuf.length !== actualBuf.length) {
      return false;
    }
    return timingSafeEqual(expectedBuf, actualBuf);
  }

  private async handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const origin = req.headers.origin;
    if (
      origin &&
      (origin === 'null' ||
        /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(origin))
    ) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, X-Forge-Language',
    );
    res.setHeader(
      'Access-Control-Allow-Methods',
      'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    );

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    let url: URL;
    try {
      url = new URL(req.url ?? '/', `http://127.0.0.1:${this.port || 80}`);
    } catch {
      this.sendJson(res, 400, {
        code: 'VALIDATION_ERROR',
        message: 'Malformed request URL',
      });
      return;
    }
    if (!this.isAuthenticated(req, url)) {
      this.sendJson(res, 401, {
        code: 'UNAUTHORIZED',
        message: 'Valid harnessless Bearer session token required.',
      });
      return;
    }

    try {
      const method = req.method ?? 'GET';
      const path = url.pathname;
      assertBenchmarkRestRoute(method, path, url.searchParams.get('sessionId'));

      if (method === 'GET' && path === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        res.flushHeaders?.();
        const detach = (): void => {
          this.detachSseClient(res);
        };
        req.once('close', detach);
        res.once('close', detach);
        res.once('error', detach);
        this.sseClients.add(res);
        this.writeSseFrame(res, ': connected\n\n');
        return;
      }

      const syncInfoMatch =
        /^\/api\/v4\/sessions\/([^/]+)\/collab\/doc\/sync-info$/.exec(path);
      if (method === 'GET' && syncInfoMatch) {
        const roomKey = decodeURIComponent(syncInfoMatch[1]!);
        this.sendJson(res, 200, {
          roomKey,
          localWsUrl: `ws://127.0.0.1:${this.port}/ws/yjs/${encodeURIComponent(roomKey)}`,
          peerCount: this.yjsHub.getPeerCount(roomKey),
        });
        return;
      }

      if (path.startsWith('/api/v4') || path.startsWith('/api/sessions/')) {
        const handled = await handleV4Route(req, res, url, this.master, {
          readJsonBody: r => this.readJsonBody(r),
          desktopApprovalTransport: this.desktopApprovalTransport,
          sendJson: (r, code, payload) => this.sendJson(r, code, payload),
        });
        if (handled) {
          return;
        }
      }

      this.sendJson(res, 404, {
        code: 'NOT_FOUND',
        message: `Unknown route: ${method} ${path}`,
      });
    } catch (err) {
      if (err instanceof ForgeError) {
        if (err.code === 'PAYLOAD_TOO_LARGE') {
          res.setHeader('Connection', 'close');
        }
        this.sendJson(res, err.status, {
          code: err.code,
          error: err.message,
          message: err.message,
          details: err.details,
        });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.sendJson(res, 500, {
        code: 'INTERNAL_ERROR',
        message,
      });
    }
  }

  private async readJsonBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req.iterator({destroyOnReturn: false})) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_REQUEST_BODY_BYTES) {
        throw requestBodyTooLarge();
      }
      chunks.push(buf);
    }
    const text = Buffer.concat(chunks).toString('utf8').trim();
    if (!text) {
      return {};
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new ForgeError('VALIDATION_ERROR', 'Malformed JSON body', 400);
    }
  }

  private sendJson(
    res: ServerResponse,
    status: number,
    payload: unknown,
  ): void {
    const raw = JSON.stringify(payload);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(raw),
    });
    res.end(raw);
  }
}
