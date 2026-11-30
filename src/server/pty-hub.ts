/**
 * Real Native PTY Terminal Hub (`@lydell/node-pty` + WebSocket Multiplexer).
 *
 * Spawns genuine ConPTY (Windows) / PTY (POSIX) child processes for any
 * detected official local CLI (`agy`, `codex`, `pi`, `claude`, `gemini`, or
 * local shell) and streams raw ANSI output/input to xterm.js tabs in real time.
 */

import {randomUUID} from 'node:crypto';
import {nodeExecutable} from '../sandbox/node-host.ts';
import type {IncomingMessage} from 'node:http';
import type {Duplex} from 'node:stream';
import {WebSocketServer, type WebSocket} from 'ws';
import {
  buildInteractivePtySpec,
  type LocalCliId,
} from '../engines/local-cli-discovery.ts';

interface NodePtyProcess {
  readonly pid: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  onData(listener: (data: string) => void): {dispose(): void};
  onExit(listener: (ev: {exitCode: number; signal?: number}) => void): {
    dispose(): void;
  };
}

interface NodePtyModule {
  spawn(
    file: string,
    args: string[],
    options: {
      name?: string;
      cols?: number;
      rows?: number;
      cwd?: string;
      env?: Record<string, string | undefined>;
      useConpty?: boolean;
      useConptyDll?: boolean;
    },
  ): NodePtyProcess;
}

export interface PtyTerminalRecord {
  readonly id: string;
  readonly cliId: LocalCliId | 'shell';
  readonly title: string;
  readonly model: string;
  readonly command: string;
  readonly cwd: string;
  readonly sessionId: string | null;
  readonly threadId: string | null;
  readonly status: 'running' | 'exited';
  readonly exitCode: number | null;
  readonly pid: number;
  readonly readOnly?: boolean;
  readonly createdAt: string;
}

interface InternalPtySession {
  record: PtyTerminalRecord;
  pty: NodePtyProcess;
  scrollback: string;
  pendingOut: string;
  flushTimer: ReturnType<typeof setTimeout> | null;
  readonly clients: Set<WebSocket>;
}

const MAX_SCROLLBACK_CHARS = 128_000;
const OUTPUT_COALESCE_MS = 8;

function flushTerminalOutput(entry: InternalPtySession): void {
  if (entry.flushTimer) clearTimeout(entry.flushTimer);
  entry.flushTimer = null;
  if (!entry.pendingOut) return;
  const payload = JSON.stringify({type: 'data', data: entry.pendingOut});
  entry.pendingOut = '';
  for (const ws of entry.clients) {
    if (ws.readyState === ws.OPEN) ws.send(payload);
  }
}

function spawnNativePty(
  ptyMod: NodePtyModule,
  file: string,
  args: string[],
  baseOpts: {
    name: string;
    cols: number;
    rows: number;
    cwd: string;
    env: Record<string, string | undefined>;
  },
  dedicatedThread = false,
): NodePtyProcess {
  if (process.platform !== 'win32') {
    return ptyMod.spawn(file, args, baseOpts);
  }
  // Dedicated threads can close silently. System ConPTY releases its output
  // worker without requiring one more chunk of output after termination.
  if (dedicatedThread)
    return ptyMod.spawn(file, args, {
      ...baseOpts,
      useConpty: true,
      useConptyDll: false,
    });
  // Orca native-pty-spawn pattern: prefer bundled ConPTY DLL for smooth Windows
  // rendering without WinPTY console flashes, falling back to system ConPTY.
  try {
    return ptyMod.spawn(file, args, {
      ...baseOpts,
      useConpty: true,
      useConptyDll: true,
    });
  } catch {
    return ptyMod.spawn(file, args, {
      ...baseOpts,
      useConpty: true,
      useConptyDll: false,
    });
  }
}

let cachedPtyMod: NodePtyModule | null | undefined;
async function loadNodePty(): Promise<NodePtyModule | null> {
  if (cachedPtyMod !== undefined) return cachedPtyMod;
  try {
    const mod = (await import('@lydell/node-pty')) as unknown as {
      default?: NodePtyModule;
      spawn?: NodePtyModule['spawn'];
    };
    const resolved =
      typeof mod.spawn === 'function'
        ? (mod as unknown as NodePtyModule)
        : (mod.default ?? null);
    cachedPtyMod = resolved;
    return resolved;
  } catch {
    cachedPtyMod = null;
    return null;
  }
}

export class PtyTerminalHub {
  private readonly wss = new WebSocketServer({noServer: true});
  private readonly sessions = new Map<string, InternalPtySession>();

  listTerminals(): readonly PtyTerminalRecord[] {
    return Array.from(this.sessions.values()).map(s => s.record);
  }

  getTerminal(id: string): PtyTerminalRecord | null {
    return this.sessions.get(id)?.record ?? null;
  }

  async createTerminal(input: {
    readonly cliId: LocalCliId | 'shell';
    readonly title?: string;
    readonly model?: string;
    readonly initialPrompt?: string;
    readonly cwd?: string;
    readonly sessionId?: string | null;
    readonly threadId?: string | null;
    readonly cols?: number;
    readonly rows?: number;
  }): Promise<PtyTerminalRecord> {
    return this.openTerminal(input);
  }

  createThreadTerminal(input: {
    title: string;
    cwd: string;
    sessionId: string;
    threadId: string;
  }) {
    return this.openTerminal({...input, cliId: 'shell'}, undefined, true);
  }

  /** A benchmark monitor has no interpreter or model behind terminal input. */
  async createThreadMonitor(input: {
    title: string;
    cwd: string;
    sessionId: string;
    threadId: string;
    logPath: string;
  }) {
    return this.openTerminal({...input, cliId: 'shell'}, input.logPath, true);
  }

  private async openTerminal(
    input: Parameters<PtyTerminalHub['createTerminal']>[0],
    logPath?: string,
    dedicatedThread = false,
  ): Promise<PtyTerminalRecord> {
    const ptyMod = await loadNodePty();
    if (!ptyMod) {
      throw new Error(
        'Native PTY module (@lydell/node-pty) is unavailable in this environment.',
      );
    }

    const id = `pty-${randomUUID().slice(0, 8)}`;
    const monitor = `const fs=require('node:fs');const fd=fs.openSync(process.argv[1],'r');
      const block=Buffer.alloc(8192);let offset=0;function show(){let n;
        while((n=fs.readSync(fd,block,0,block.length,offset))>0){offset+=n;process.stdout.write(block.subarray(0,n));}}
      show();setInterval(show,250);`;
    const spec = logPath
      ? {
          file: nodeExecutable(),
          args: ['-e', monitor, logPath],
          displayCommand: 'Thread event monitor',
        }
      : buildInteractivePtySpec(input.cliId, {
          model: input.model,
          initialPrompt: input.initialPrompt,
        });
    const cwd = input.cwd || process.cwd();
    const cols = Math.max(40, Math.min(300, input.cols ?? 110));
    const rows = Math.max(12, Math.min(120, input.rows ?? 32));

    const env: Record<string, string | undefined> = {
      ...process.env,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
    };

    const proc = spawnNativePty(
      ptyMod,
      spec.file,
      [...spec.args],
      {
        name: 'xterm-256color',
        cols,
        rows,
        cwd,
        env,
      },
      dedicatedThread,
    );

    const record: PtyTerminalRecord = {
      id,
      cliId: input.cliId,
      title: input.title?.trim() || `${input.cliId}`,
      model: input.model?.trim() || '',
      command: spec.displayCommand,
      cwd,
      sessionId: input.sessionId ?? null,
      threadId: input.threadId ?? null,
      status: 'running',
      exitCode: null,
      pid: proc.pid,
      ...(logPath ? {readOnly: true} : {}),
      createdAt: new Date().toISOString(),
    };

    const entry: InternalPtySession = {
      record,
      pty: proc,
      scrollback: '',
      pendingOut: '',
      flushTimer: null,
      clients: new Set(),
    };
    this.sessions.set(id, entry);

    proc.onData(chunk => {
      const pid = proc.pid;
      if (pid > 0 && pid !== entry.record.pid) {
        entry.record = {...entry.record, pid};
      }
      entry.scrollback += chunk;
      if (entry.scrollback.length > MAX_SCROLLBACK_CHARS) {
        entry.scrollback = entry.scrollback.slice(-MAX_SCROLLBACK_CHARS);
      }
      entry.pendingOut += chunk;
      if (!entry.flushTimer) {
        entry.flushTimer = setTimeout(
          () => flushTerminalOutput(entry),
          OUTPUT_COALESCE_MS,
        );
      }
    });

    proc.onExit(({exitCode}) => {
      flushTerminalOutput(entry);
      entry.record = {
        ...entry.record,
        status: 'exited',
        exitCode,
      };
      const payload = JSON.stringify({type: 'exit', exitCode});
      for (const ws of entry.clients) {
        if (ws.readyState === ws.OPEN) {
          ws.send(payload);
        }
      }
    });

    return record;
  }

  killTerminal(id: string): boolean {
    const entry = this.sessions.get(id);
    if (!entry) return false;
    if (entry.flushTimer) {
      clearTimeout(entry.flushTimer);
      entry.flushTimer = null;
    }
    entry.pendingOut = '';
    try {
      entry.pty.kill();
    } catch {
      // Process may already have exited.
    }
    for (const ws of entry.clients) {
      try {
        ws.close();
      } catch {
        // Ignore.
      }
    }
    entry.clients.clear();
    this.sessions.delete(id);
    return true;
  }

  handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    terminalId: string,
  ): void {
    const entry = this.sessions.get(terminalId);
    if (!entry) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    this.wss.handleUpgrade(req, socket, head, ws => {
      // Flush to existing clients before the new client receives the same bytes in its replay.
      flushTerminalOutput(entry);
      entry.clients.add(ws);
      if (entry.scrollback.length > 0) {
        ws.send(JSON.stringify({type: 'data', data: entry.scrollback}));
      }
      if (entry.record.status === 'exited') {
        ws.send(
          JSON.stringify({type: 'exit', exitCode: entry.record.exitCode ?? 0}),
        );
      }

      ws.on('message', raw => {
        try {
          const msg = JSON.parse(String(raw)) as {
            type?: string;
            data?: string;
            cols?: number;
            rows?: number;
          };
          if (
            !entry.record.readOnly &&
            msg.type === 'input' &&
            typeof msg.data === 'string'
          ) {
            if (entry.record.status === 'running') {
              entry.pty.write(msg.data);
            }
          } else if (
            msg.type === 'resize' &&
            typeof msg.cols === 'number' &&
            typeof msg.rows === 'number'
          ) {
            const cols = Math.max(20, Math.min(300, Math.floor(msg.cols)));
            const rows = Math.max(8, Math.min(120, Math.floor(msg.rows)));
            if (entry.record.status === 'running') {
              entry.pty.resize(cols, rows);
            }
          }
        } catch {
          // Ignore malformed client frames.
        }
      });

      ws.on('close', () => {
        entry.clients.delete(ws);
      });
    });
  }

  close(): void {
    for (const id of Array.from(this.sessions.keys())) {
      this.killTerminal(id);
    }
    this.wss.close();
  }
}
