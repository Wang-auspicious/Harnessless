import {randomBytes} from 'node:crypto';
import {locateSection, markdownNodes, seedDocument} from './doc-agent-edit.ts';
import {ForgeError} from '../../shared/errors.ts';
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

import {
  parsePeerPresence,
  type YjsPeerPresence,
} from '../../shared/doc-presence.ts';
export type {YjsPeerPresence} from '../../shared/doc-presence.ts';

interface RoomState {
  readonly roomKey: string;
  readonly ydoc: Y.Doc;
  readonly clients: Set<WebSocket>;
  readonly peers: Map<WebSocket, YjsPeerPresence>;
  readonly agents: Map<number, YjsPeerPresence>;
  readonly agentTimers: Map<number, NodeJS.Timeout>;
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

function participantColor(room: RoomState, requested: string): string {
  const inUse = new Set(
    [...room.peers.values(), ...room.agents.values()].map(p =>
      p.color.toLowerCase(),
    ),
  );
  return (
    [
      requested,
      '#155bc0',
      '#a93263',
      '#08785c',
      '#935b0c',
      '#664abb',
      '#006d77',
      '#8f4024',
      '#3f6584',
    ].find(c => !inUse.has(c.toLowerCase())) ?? requested
  );
}

export class YjsCollabHub {
  private readonly db: DatabaseSync;
  private readonly wss: WebSocketServer;
  private readonly rooms = new Map<string, RoomState>();

  constructor(
    db: DatabaseSync,
    privateSnapshot?: (room: string) => Parameters<typeof seedDocument>[1],
  ) {
    this.snapshot = privateSnapshot;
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

  private readonly snapshot?: (
    room: string,
  ) => Parameters<typeof seedDocument>[1];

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
      agents: new Map(),
      agentTimers: new Map(),
      persistTimer: null,
      dirty: false,
    };
    if (this.snapshot && !Y.decodeStateVector(Y.encodeStateVector(ydoc)).size) {
      seedDocument(ydoc, this.snapshot(roomKey));
      this.schedulePersist(state);
    }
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
      room.dirty = false;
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

  private safeSend(room: RoomState, client: WebSocket, payload: string): void {
    if (client.readyState !== WebSocket.OPEN) return;
    try {
      client.send(payload);
    } catch {
      room.clients.delete(client);
      room.peers.delete(client);
    }
  }

  private broadcastPeers(room: RoomState): void {
    const payload = JSON.stringify({
      type: 'peers',
      peers: [...room.peers.values(), ...room.agents.values()],
    });
    for (const client of [...room.clients]) {
      this.safeSend(room, client, payload);
    }
  }

  beginAgentEdit(
    sessionId: string,
    blockId: string,
    name: string,
    color: string,
    quote?: string,
  ) {
    const room = this.getOrCreateRoom(sessionId);
    const section = locateSection(room.ydoc, blockId);
    const id = randomBytes(4).readUInt32BE();
    const plainText = (line: Y.XmlText): string =>
      line
        .toDelta()
        .map((op: {insert: unknown}) =>
          typeof op.insert === 'string' ? op.insert : '\uFFFC',
        )
        .join('');
    const text =
      section?.lines.find(line => quote && plainText(line).includes(quote)) ??
      section?.lines[0];
    if (text) {
      const match = quote ? plainText(text).indexOf(quote) : -1;
      const at = Math.max(0, match);
      const anchor = Y.relativePositionToJSON(
        Y.createRelativePositionFromTypeIndex(text, at),
      );
      const head = Y.relativePositionToJSON(
        Y.createRelativePositionFromTypeIndex(
          text,
          at + (quote && match >= 0 ? quote.length : 0),
        ),
      );
      room.agents.set(id, {
        clientId: 'agent-' + id,
        name: name + ' · 处理批注',
        color: participantColor(
          room,
          /^#[\da-f]{6}$/i.test(color) ? color : '#08785c',
        ),
        section: blockId,
        selection: {id, clock: 1, cursor: {anchor, head}},
      });
      this.broadcastPeers(room);
      const refresh = setInterval(() => {
        const peer = room.agents.get(id);
        if (!peer?.selection) return;
        room.agents.set(id, {
          ...peer,
          selection: {...peer.selection, clock: peer.selection.clock + 1},
        });
        this.broadcastPeers(room);
      }, 12_000);
      refresh.unref();
      room.agentTimers.set(id, refresh);
    }
    return {
      apply: this.prepareChange(sessionId, blockId),
      finish: () => {
        clearInterval(room.agentTimers.get(id));
        room.agentTimers.delete(id);
        if (room.agents.delete(id)) this.broadcastPeers(room);
      },
    };
  }

  prepareChange(sessionId: string, blockId: string) {
    const room = this.getOrCreateRoom(sessionId);
    const section = locateSection(room.ydoc, blockId);
    return (markdown: string) => {
      const current = locateSection(room.ydoc, blockId);
      if (!current && !section) return;
      if (!current || !section || current.signature !== section.signature)
        throw new ForgeError(
          'CONFLICT',
          '此段在 Agent 处理期间已被编辑，原文已保留。',
          409,
        );
      const vector = Y.encodeStateVector(room.ydoc);
      const nodes = markdownNodes(markdown);
      room.ydoc.transact(() => {
        if (current.count)
          current.fragment.delete(current.start, current.count);
        current.fragment.insert(current.start, nodes);
      });
      const updateB64 = Buffer.from(
        Y.encodeStateAsUpdate(room.ydoc, vector),
      ).toString('base64');
      for (const client of room.clients)
        if (client.readyState === WebSocket.OPEN)
          client.send(JSON.stringify({type: 'yjs-update', updateB64}));
      this.schedulePersist(room);
    };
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
            seedOwner: room.clients.values().next().value === ws,
            vector: Buffer.from(Y.encodeStateVector(room.ydoc)).toString(
              'base64',
            ),
            updateB64: stateUpdate,
            peers: [...room.peers.values(), ...room.agents.values()],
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
          const peer = parsePeerPresence(msg.peer);
          if (
            !peer ||
            [...room.peers.entries()].some(
              ([socket, p]) =>
                socket !== ws &&
                (p.clientId === peer.clientId ||
                  (p.selection && p.selection.id === peer.selection?.id)),
            )
          )
            return;
          const old = room.peers.get(ws);
          if (
            old?.selection &&
            (old.selection.id !== peer.selection?.id ||
              old.selection.clock > (peer.selection?.clock ?? 0))
          )
            return;
          room.peers.set(ws, {
            ...peer,
            color: old?.color ?? participantColor(room, peer.color),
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
            for (const other of [...room.clients]) {
              if (other !== ws) {
                this.safeSend(room, other, fanout);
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
      for (const timer of room.agentTimers.values()) clearInterval(timer);
      room.agentTimers.clear();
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
