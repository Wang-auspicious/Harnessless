import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {
  createServer as createHttpServer,
  type Server as HttpServer,
} from 'node:http';
import {
  createServer as createNetServer,
  createConnection,
  type AddressInfo,
  type Server as NetServer,
  type Socket,
} from 'node:net';

export type LoopbackFaultMode =
  'none' | 'http_503' | 'timeout_delay' | 'malformed_json';

export interface LoopbackCapturedEvent {
  readonly id: string;
  readonly protocol: 'http_webhook' | 'smtp' | 'websocket';
  readonly summary: string;
  readonly detail: Readonly<Record<string, unknown>>;
  readonly faultApplied: LoopbackFaultMode;
  readonly receivedAt: string;
}

export interface LoopbackSinkStatus {
  readonly running: boolean;
  readonly faultMode: LoopbackFaultMode;
  readonly httpWebhookUrl: string | null;
  readonly smtpEndpoint: string | null;
  readonly websocketUrl: string | null;
  readonly captures: readonly LoopbackCapturedEvent[];
}

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeWsTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  }
  const header = Buffer.alloc(4);
  header[0] = 0x81;
  header[1] = 126;
  header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

function decodeWsClientFrame(buf: Buffer): string | null {
  if (buf.length < 2) return null;
  const opcode = buf[0]! & 0x0f;
  if (opcode !== 0x1) return null;
  const masked = (buf[1]! & 0x80) !== 0;
  let len = buf[1]! & 0x7f;
  let offset = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    offset = 4;
  } else if (len === 127) {
    return null;
  }
  let maskKey: Buffer | null = null;
  if (masked) {
    if (buf.length < offset + 4) return null;
    maskKey = buf.subarray(offset, offset + 4);
    offset += 4;
  }
  if (buf.length < offset + len) return null;
  const payload = Buffer.from(buf.subarray(offset, offset + len));
  if (maskKey) {
    for (let i = 0; i < payload.length; i++) {
      payload[i] = payload[i]! ^ maskKey[i % 4]!;
    }
  }
  return payload.toString('utf8');
}

export class ProtocolLoopbackSinkHub {
  private httpServer: HttpServer | null = null;
  private smtpServer: NetServer | null = null;
  private wsServer: HttpServer | null = null;
  private httpPort: number | null = null;
  private smtpPort: number | null = null;
  private wsPort: number | null = null;
  private faultMode: LoopbackFaultMode = 'none';
  private faultDelayMs = 350;
  private captures: LoopbackCapturedEvent[] = [];
  private readonly openSockets = new Set<Socket>();

  private pushCapture(event: LoopbackCapturedEvent): void {
    this.captures = [event, ...this.captures].slice(0, 60);
  }

  setFaultMode(mode: LoopbackFaultMode, delayMs?: number): LoopbackSinkStatus {
    this.faultMode = mode;
    if (typeof delayMs === 'number' && delayMs >= 20 && delayMs <= 10_000) {
      this.faultDelayMs = delayMs;
    }
    return this.status();
  }

  clearCaptures(): LoopbackSinkStatus {
    this.captures = [];
    return this.status();
  }

  status(): LoopbackSinkStatus {
    const running = Boolean(
      this.httpServer && this.smtpServer && this.wsServer,
    );
    return {
      running,
      faultMode: this.faultMode,
      httpWebhookUrl: this.httpPort
        ? `http://127.0.0.1:${this.httpPort}/webhook`
        : null,
      smtpEndpoint: this.smtpPort ? `127.0.0.1:${this.smtpPort}` : null,
      websocketUrl: this.wsPort ? `ws://127.0.0.1:${this.wsPort}/ws` : null,
      captures: this.captures,
    };
  }

  async start(): Promise<LoopbackSinkStatus> {
    if (this.httpServer && this.smtpServer && this.wsServer) {
      return this.status();
    }

    // 1. Local HTTP Webhook Sink + Fault Injector
    this.httpServer = createHttpServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', c => chunks.push(Buffer.from(c)));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const activeFault = this.faultMode;
        const respond = () => {
          let statusCode = 200;
          let responseBody = JSON.stringify({ok: true, captured: true});
          if (activeFault === 'http_503') {
            statusCode = 503;
            responseBody = JSON.stringify({
              error: 'Injected HTTP 503 Service Unavailable',
            });
          } else if (activeFault === 'malformed_json') {
            statusCode = 200;
            responseBody = '{"truncated": true, "bad_json": [';
          }
          this.pushCapture({
            id: `CAP-${randomUUID().slice(0, 8)}`,
            protocol: 'http_webhook',
            summary: `${req.method ?? 'POST'} ${req.url ?? '/'} -> HTTP ${statusCode}`,
            detail: {
              method: req.method ?? 'POST',
              path: req.url ?? '/',
              bodyPreview: rawBody.slice(0, 500),
              respondedStatus: statusCode,
            },
            faultApplied: activeFault,
            receivedAt: new Date().toISOString(),
          });
          res.writeHead(statusCode, {
            'Content-Type': 'application/json',
            Connection: 'close',
          });
          res.end(responseBody);
        };
        if (activeFault === 'timeout_delay') {
          setTimeout(respond, this.faultDelayMs);
        } else {
          respond();
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      this.httpServer!.once('error', reject);
      this.httpServer!.listen(0, '127.0.0.1', () => resolve());
    });
    this.httpPort = (this.httpServer.address() as AddressInfo).port;

    // 2. Local RFC-5321 SMTP Capture Server (zero real external mail sent)
    this.smtpServer = createNetServer((socket: Socket) => {
      this.openSockets.add(socket);
      socket.once('close', () => this.openSockets.delete(socket));
      let mailFrom = '';
      const rcptTo: string[] = [];
      let inData = false;
      let dataBuf = '';
      let lineBuf = '';

      socket.write('220 harnessless-loopback-smtp ESMTP ready\r\n');
      socket.on('data', chunk => {
        const text = chunk.toString('utf8');
        if (inData) {
          dataBuf += text;
          const endIdx = dataBuf.indexOf('\r\n.\r\n');
          if (endIdx >= 0) {
            const payload = dataBuf.slice(0, endIdx);
            const subjectMatch = /^Subject:\s*(.+)$/im.exec(payload);
            this.pushCapture({
              id: `CAP-${randomUUID().slice(0, 8)}`,
              protocol: 'smtp',
              summary: `SMTP ${mailFrom || '<unknown>'} -> ${rcptTo.join(',') || '<none>'}${subjectMatch ? ` (${subjectMatch[1]!.trim()})` : ''}`,
              detail: {
                from: mailFrom,
                to: [...rcptTo],
                subject: subjectMatch ? subjectMatch[1]!.trim() : '',
                bodyPreview: payload.slice(0, 600),
              },
              faultApplied: this.faultMode,
              receivedAt: new Date().toISOString(),
            });
            inData = false;
            dataBuf = '';
            socket.write('250 2.0.0 Ok: captured locally\r\n');
          }
          return;
        }
        lineBuf += text;
        let nl = lineBuf.indexOf('\n');
        while (nl >= 0) {
          const line = lineBuf.slice(0, nl).replace(/\r$/, '');
          lineBuf = lineBuf.slice(nl + 1);
          const upper = line.toUpperCase();
          if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
            socket.write('250-harnessless-loopback-smtp\r\n250 OK\r\n');
          } else if (upper.startsWith('MAIL FROM:')) {
            mailFrom = line.slice(10).trim();
            socket.write('250 2.1.0 Ok\r\n');
          } else if (upper.startsWith('RCPT TO:')) {
            rcptTo.push(line.slice(8).trim());
            socket.write('250 2.1.5 Ok\r\n');
          } else if (upper === 'DATA') {
            inData = true;
            socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
            break;
          } else if (upper === 'QUIT') {
            socket.write('221 2.0.0 Bye\r\n');
            socket.end();
            return;
          } else {
            socket.write('250 Ok\r\n');
          }
          nl = lineBuf.indexOf('\n');
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      this.smtpServer!.once('error', reject);
      this.smtpServer!.listen(0, '127.0.0.1', () => resolve());
    });
    this.smtpPort = (this.smtpServer.address() as AddressInfo).port;

    // 3. Local RFC-6455 WebSocket Recorder
    this.wsServer = createHttpServer((_req, res) => {
      res.writeHead(426, {'Content-Type': 'text/plain'});
      res.end('Upgrade Required');
    });
    this.wsServer.on('upgrade', (req, socket) => {
      const tcpSock = socket as Socket;
      this.openSockets.add(tcpSock);
      tcpSock.once('close', () => this.openSockets.delete(tcpSock));
      const key = req.headers['sec-websocket-key'];
      if (typeof key !== 'string') {
        socket.destroy();
        return;
      }
      const accept = createHash('sha1')
        .update(`${key}${WS_GUID}`)
        .digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      socket.on('data', buf => {
        const msg = decodeWsClientFrame(Buffer.from(buf));
        if (msg === null) return;
        this.pushCapture({
          id: `CAP-${randomUUID().slice(0, 8)}`,
          protocol: 'websocket',
          summary: `WS ${req.url ?? '/ws'} · "${msg.slice(0, 80)}"`,
          detail: {
            path: req.url ?? '/ws',
            payload: msg.slice(0, 600),
          },
          faultApplied: this.faultMode,
          receivedAt: new Date().toISOString(),
        });
        socket.write(encodeWsTextFrame(JSON.stringify({ack: true, echo: msg})));
      });
    });

    await new Promise<void>((resolve, reject) => {
      this.wsServer!.once('error', reject);
      this.wsServer!.listen(0, '127.0.0.1', () => resolve());
    });
    this.wsPort = (this.wsServer.address() as AddressInfo).port;

    return this.status();
  }

  async stop(): Promise<LoopbackSinkStatus> {
    for (const sock of this.openSockets) {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
    }
    this.openSockets.clear();
    const closeServer = (srv: HttpServer | NetServer | null) =>
      srv
        ? new Promise<void>(resolve => {
            try {
              if (
                'closeAllConnections' in srv &&
                typeof srv.closeAllConnections === 'function'
              ) {
                srv.closeAllConnections();
              }
              srv.close(() => resolve());
            } catch {
              resolve();
            }
          })
        : Promise.resolve();
    await Promise.all([
      closeServer(this.httpServer),
      closeServer(this.smtpServer),
      closeServer(this.wsServer),
    ]);
    this.httpServer = null;
    this.smtpServer = null;
    this.wsServer = null;
    this.httpPort = null;
    this.smtpPort = null;
    this.wsPort = null;
    return this.status();
  }

  /**
   * Executes real loopback traffic across all 3 live protocols (HTTP Webhook, SMTP TCP, WebSocket RFC-6455).
   */
  async runSelfTestTraffic(): Promise<{
    readonly httpStatus: number;
    readonly smtpAccepted: boolean;
    readonly wsEchoReceived: boolean;
    readonly status: LoopbackSinkStatus;
  }> {
    if (!this.httpPort || !this.smtpPort || !this.wsPort) {
      await this.start();
    }

    // 1. Real HTTP webhook POST
    const httpRes = await fetch(
      `http://127.0.0.1:${this.httpPort}/webhook/delivery`,
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          event: 'delivery.verified',
          probe: 'hermetic-loopback',
          ts: new Date().toISOString(),
        }),
      },
    );
    const httpStatus = httpRes.status;

    // 2. Real TCP SMTP session
    const smtpAccepted = await new Promise<boolean>((resolve, reject) => {
      const sock = createConnection({host: '127.0.0.1', port: this.smtpPort!});
      let step = 0;
      let accepted = false;
      sock.setTimeout(4_000, () => {
        sock.destroy();
        reject(new Error('SMTP self-test timed out'));
      });
      sock.on('data', chunk => {
        const s = chunk.toString('utf8');
        if (step === 0 && s.startsWith('220')) {
          step = 1;
          sock.write('EHLO test.local\r\n');
        } else if (step === 1 && s.includes('250')) {
          step = 2;
          sock.write('MAIL FROM:<qa@harnessless.local>\r\n');
        } else if (step === 2 && s.startsWith('250')) {
          step = 3;
          sock.write('RCPT TO:<owner@harnessless.local>\r\n');
        } else if (step === 3 && s.startsWith('250')) {
          step = 4;
          sock.write('DATA\r\n');
        } else if (step === 4 && s.startsWith('354')) {
          step = 5;
          sock.write(
            'Subject: Hermetic Acceptance Receipt\r\n\r\nAll probes captured locally.\r\n.\r\n',
          );
        } else if (step === 5 && s.startsWith('250')) {
          accepted = true;
          step = 6;
          sock.write('QUIT\r\n');
        } else if (step === 6 && s.startsWith('221')) {
          sock.end();
          resolve(accepted);
        }
      });
      sock.on('error', reject);
    });

    // 3. Real RFC-6455 WebSocket handshake + masked text frame
    const wsEchoReceived = await new Promise<boolean>((resolve, reject) => {
      const sock = createConnection({host: '127.0.0.1', port: this.wsPort!});
      const wsKey = randomBytes(16).toString('base64');
      let upgraded = false;
      sock.setTimeout(4_000, () => {
        sock.destroy();
        reject(new Error('WebSocket self-test timed out'));
      });
      sock.on('connect', () => {
        sock.write(
          'GET /ws/events HTTP/1.1\r\n' +
            `Host: 127.0.0.1:${this.wsPort}\r\n` +
            'Upgrade: websocket\r\n' +
            'Connection: Upgrade\r\n' +
            `Sec-WebSocket-Key: ${wsKey}\r\n` +
            'Sec-WebSocket-Version: 13\r\n\r\n',
        );
      });
      sock.on('data', chunk => {
        if (
          !upgraded &&
          chunk.toString('utf8').includes('101 Switching Protocols')
        ) {
          upgraded = true;
          const payload = Buffer.from(
            '{"type":"probe.ping","source":"acceptance"}',
            'utf8',
          );
          const mask = randomBytes(4);
          const masked = Buffer.alloc(payload.length);
          for (let i = 0; i < payload.length; i++) {
            masked[i] = payload[i]! ^ mask[i % 4]!;
          }
          sock.write(
            Buffer.concat([
              Buffer.from([0x81, 0x80 | payload.length]),
              mask,
              masked,
            ]),
          );
          return;
        }
        if (upgraded) {
          const text = chunk.toString('utf8');
          sock.destroy();
          resolve(text.includes('ack'));
        }
      });
      sock.on('error', reject);
    });

    return {
      httpStatus,
      smtpAccepted,
      wsEchoReceived,
      status: this.status(),
    };
  }
}
