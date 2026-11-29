/**
 * Real-Time Yjs CRDT WebSocket Collaboration Hub (`ws` + `yjs` + SQLite).
 * Enables local multi-pane/multi-user AND external cloud relay synchronization
 * of Google-Docs collaborative Design Docs with durable SQLite state persistence.
 */

import type {IncomingMessage} from 'node:http';
import type {Duplex} from 'node:stream';
import type {DatabaseSync} from 'node:sqlite';
import {WebSocket, WebSocketServer} from 'ws';
import * as Y from 'yjs';

export interface YjsPeerPresence {
  readonly clientId: string;
  readonly name: string;
  readonly color: string;
  readonly section?: string;
}

interface RoomState {
  readonly roomKey: string;
  readonly ydoc: Y.Doc;
  readonly clients: Set<WebSocket>;
  readonly peers: Map<WebSocket, YjsPeerPresence>;
  persistTimer: NodeJS.Timeout | null;
  dirty: boolean;
}

type InboundMessage =
  | {readonly type: 'yjs-update'; readonly updateB64: string}
  | {readonly type: 'awareness'; readonly peer: YjsPeerPresence}
  | {readonly type: 'ping'};

function nowIso(): string {
  return new Date().toISOString();
}

export class YjsCollabHub {
  private readonly db: DatabaseSync;
  private readonly wss: WebSocketServer;
  private readonly rooms = new Map<string, RoomState>();

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS v4_yjs_docs (
        room_key TEXT PRIMARY KEY,
        state_b64 TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    this.wss = new WebSocketServer({noServer: true});
  }

  private getOrCreateRoom(roomKey: string): RoomState {
    const existing = this.rooms.get(roomKey);
    if (existing) {
      return existing;
    }

    const ydoc = new Y.Doc();
    try {
      const row = this.db
        .prepare('SELECT state_b64 FROM v4_yjs_docs WHERE room_key = ?')
        .get(roomKey) as {readonly state_b64?: unknown} | undefined;
      if (
        row &&
        typeof row.state_b64 === 'string' &&
        row.state_b64.length > 0
      ) {
        const bytes = Buffer.from(row.state_b64, 'base64');
        if (bytes.byteLength > 0) {
          Y.applyUpdate(ydoc, new Uint8Array(bytes));
        }
      }
    } catch {
      // Ignore corrupt/empty snapshot and start fresh Y.Doc.
    }

    const state: RoomState = {
      roomKey,
      ydoc,
      clients: new Set<WebSocket>(),
      peers: new Map<WebSocket, YjsPeerPresence>(),
      persistTimer: null,
      dirty: false,
    };
    this.rooms.set(roomKey, state);
    return state;
  }

  private persistRoomNow(room: RoomState): void {
    if (room.persistTimer) {
      clearTimeout(room.persistTimer);
      room.persistTimer = null;
    }
    if (!room.dirty) {
      return;
    }
    room.dirty = false;
    try {
      const encoded = Buffer.from(Y.encodeStateAsUpdate(room.ydoc)).toString(
        'base64',
      );
      this.db
        .prepare(
          `INSERT INTO v4_yjs_docs (room_key, state_b64, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(room_key) DO UPDATE SET
             state_b64 = excluded.state_b64,
             updated_at = excluded.updated_at`,
        )
        .run(room.roomKey, encoded, nowIso());
    } catch {
      // Non-fatal if DB already closed during shutdown.
    }
  }

  private schedulePersist(room: RoomState): void {
    room.dirty = true;
    if (room.persistTimer) {
      return;
    }
    room.persistTimer = setTimeout(() => {
      this.persistRoomNow(room);
    }, 350);
    room.persistTimer.unref();
  }

  private broadcastPeers(room: RoomState): void {
    const payload = JSON.stringify({
      type: 'peers',
      peers: Array.from(room.peers.values()),
    });
    for (const client of room.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }

  getPeerCount(roomKey: string): number {
    const room = this.rooms.get(roomKey);
    if (!room) {
      return 0;
    }
    let open = 0;
    for (const c of room.clients) {
      if (c.readyState === WebSocket.OPEN) {
        open += 1;
      }
    }
    return open;
  }

  handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    roomKey: string,
  ): void {
    const room = this.getOrCreateRoom(roomKey);
    this.wss.handleUpgrade(req, socket, head, ws => {
      room.clients.add(ws);

      // Push complete Yjs snapshot + current peer list to joining peer.
      const stateUpdate = Buffer.from(
        Y.encodeStateAsUpdate(room.ydoc),
      ).toString('base64');
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'sync-state',
            updateB64: stateUpdate,
            peers: Array.from(room.peers.values()),
          }),
        );
      }

      ws.on('message', rawData => {
        let msg: InboundMessage | null = null;
        try {
          const text =
            typeof rawData === 'string'
              ? rawData
              : Buffer.isBuffer(rawData)
                ? rawData.toString('utf8')
                : Array.isArray(rawData)
                  ? Buffer.concat(rawData).toString('utf8')
                  : Buffer.from(rawData).toString('utf8');
          msg = JSON.parse(text) as InboundMessage;
        } catch {
          return;
        }
        if (!msg || typeof msg !== 'object') {
          return;
        }

        if (msg.type === 'ping') {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({type: 'pong'}));
          }
          return;
        }

        if (msg.type === 'awareness' && msg.peer) {
          room.peers.set(ws, {
            clientId: String(msg.peer.clientId ?? '').slice(0, 64),
            name: String(msg.peer.name ?? 'Collaborator').slice(0, 64),
            color: String(msg.peer.color ?? '#1A73E8').slice(0, 24),
            ...(msg.peer.section
              ? {section: String(msg.peer.section).slice(0, 80)}
              : {}),
          });
          this.broadcastPeers(room);
          return;
        }

        if (
          msg.type === 'yjs-update' &&
          typeof msg.updateB64 === 'string' &&
          msg.updateB64.length > 0
        ) {
          try {
            const bytes = Buffer.from(msg.updateB64, 'base64');
            if (bytes.byteLength === 0) {
              return;
            }
            Y.applyUpdate(room.ydoc, new Uint8Array(bytes), ws);
            this.schedulePersist(room);

            const fanout = JSON.stringify({
              type: 'yjs-update',
              updateB64: msg.updateB64,
            });
            for (const other of room.clients) {
              if (other !== ws && other.readyState === WebSocket.OPEN) {
                other.send(fanout);
              }
            }
          } catch {
            // Ignore malformed incremental binary frame.
          }
        }
      });

      const cleanup = (): void => {
        room.clients.delete(ws);
        if (room.peers.delete(ws)) {
          this.broadcastPeers(room);
        }
        if (room.clients.size === 0) {
          this.persistRoomNow(room);
        }
      };

      ws.on('close', cleanup);
      ws.on('error', cleanup);
    });
  }

  close(): void {
    for (const room of this.rooms.values()) {
      this.persistRoomNow(room);
      for (const client of room.clients) {
        try {
          client.close();
        } catch {
          // Ignore closing errors on shutdown.
        }
      }
      room.clients.clear();
      room.peers.clear();
      room.ydoc.destroy();
    }
    this.rooms.clear();
    try {
      this.wss.close();
    } catch {
      // Ignore wss close errors.
    }
  }
}
