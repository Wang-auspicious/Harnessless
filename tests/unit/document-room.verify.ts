import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {WebSocket} from 'ws';
import * as Y from 'yjs';
import {YjsCollabHub} from '../../src/main/daemon/yjs-collab-hub.ts';
import {
  locateSection,
  markdownNodes,
} from '../../src/main/daemon/doc-agent-edit.ts';

test('协作文档的 Markdown 导入保留链接、勾选状态和正文顺序', () => {
  const doc = new Y.Doc(),
    fragment = doc.getXmlFragment('default');
  fragment.insert(
    0,
    markdownNodes(
      '[接口规范](https://example.com/spec)\n\n- [x] 冻结接口\n- [ ] 发布\n- 只读说明',
    ),
  );
  const [p, tasks, list] = fragment.toArray() as Y.XmlElement[];
  assert.equal(
    (p!.get(0) as Y.XmlText).toDelta()[0].attributes.link.href,
    'https://example.com/spec',
  );
  assert.equal(tasks!.nodeName, 'taskList');
  assert.equal((tasks!.get(0) as Y.XmlElement).getAttribute('checked'), true);
  assert.equal((tasks!.get(1) as Y.XmlElement).getAttribute('checked'), false);
  assert.equal(list!.nodeName, 'bulletList');
  doc.destroy();
});

test('同段交叉修订保留先写内容，另一段独立落笔；服务重启只恢复正文', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'document-persistence-'));
  const file = join(temp, 'editor.sqlite');
  const snapshot = {
    title: '发布规格',
    blocks: [
      {id: 'release', title: '发布日期', markdown: '先核对 **日期**。'},
      {id: 'owner', title: '值班人', markdown: '待确认。'},
    ],
  };
  let db = new DatabaseSync(file);
  let hub = new YjsCollabHub(db, () => snapshot);
  const server = createServer();
  const sockets = new Set<WebSocket>();
  server.on('upgrade', (req, socket, head) =>
    hub.handleUpgrade(req, socket, head, 'room'),
  );
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const connect = async () => {
      const socket = new WebSocket('ws://127.0.0.1:' + address.port);
      sockets.add(socket);
      const [frame] = await once(socket, 'message');
      return JSON.parse(String(frame));
    };
    const first = hub.beginAgentEdit(
      'room',
      'release',
      '审校者',
      '#155bc0',
      '日期',
    );
    const second = hub.beginAgentEdit(
      'room',
      'release',
      '审校者',
      '#155bc0',
      '日期',
    );
    const other = hub.beginAgentEdit('room', 'owner', '工程师', '#935b0c');
    const initial = await connect();
    assert.equal(initial.peers.length, 3);
    assert.equal(
      new Set(initial.peers.map((p: {clientId: string}) => p.clientId)).size,
      3,
    );
    assert.equal(
      new Set(initial.peers.map((p: {color: string}) => p.color)).size,
      3,
    );
    const source = new Y.Doc();
    Y.applyUpdate(source, Buffer.from(initial.updateB64, 'base64'));
    const cursor = initial.peers[0].selection.cursor;
    const index = (p: Parameters<typeof Y.createRelativePositionFromJSON>[0]) =>
      Y.createAbsolutePositionFromRelativePosition(
        Y.createRelativePositionFromJSON(p),
        source,
      )?.index;
    assert.equal(index(cursor.anchor), 4);
    assert.equal(index(cursor.head), 6);
    source.destroy();
    first.apply('定在 **周二**。');
    first.finish();
    assert.throws(() => second.apply('定在周一。'), /此段/);
    second.finish();
    other.apply('陈工值班。');
    other.finish();
    hub.close();
    db.close();
    db = new DatabaseSync(file);
    hub = new YjsCollabHub(db, () => {
      throw Error('已有正文不能再次播种');
    });
    const restarted = await connect();
    assert.deepEqual(restarted.peers, []);
    const restored = new Y.Doc();
    Y.applyUpdate(restored, Buffer.from(restarted.updateB64, 'base64'));
    assert.match(locateSection(restored, 'release')?.signature ?? '', /周二/);
    assert.match(locateSection(restored, 'owner')?.signature ?? '', /陈工值班/);
    restored.destroy();
  } finally {
    for (const socket of sockets) socket.terminate();
    hub.close();
    db.close();
    await new Promise<void>(done => server.close(() => done()));
    rmSync(temp, {recursive: true, force: true});
  }
});
