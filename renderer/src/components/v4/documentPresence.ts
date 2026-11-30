import * as encoding from 'lib0/encoding';
import {Extension} from '@tiptap/core';
import {yCursorPlugin} from '@tiptap/y-tiptap';
import {
  Awareness,
  applyAwarenessUpdate,
  removeAwarenessStates,
} from 'y-protocols/awareness';
import type {YjsPeerPresence} from '../../../../src/shared/doc-presence.ts';

export const participantColors = [
  '#155bc0',
  '#a93263',
  '#08785c',
  '#935b0c',
  '#664abb',
];

export function presenceExtension(awareness: Awareness) {
  return Extension.create({
    name: 'liveDocumentParticipants',
    addProseMirrorPlugins() {
      return [
        yCursorPlugin(awareness, {
          awarenessStateFilter: (local, other, state) =>
            local !== other && !!state.cursor,
          cursorBuilder: (user, clientId) => {
            const caret = document.createElement('span');
            caret.className = 'doc-live-caret';
            caret.dataset.participant = String(clientId);
            caret.contentEditable = 'false';
            caret.style.setProperty('--participant-color', user.color);
            const label = document.createElement('span');
            label.className = 'doc-live-caret-label';
            label.textContent = user.name;
            caret.append(label);
            return caret;
          },
          selectionBuilder: user => ({
            class: 'doc-live-selection',
            style: 'background-color:' + user.color + '36',
          }),
        }),
      ];
    },
  });
}

export function syncDocumentPeers(
  awareness: Awareness,
  peers: readonly YjsPeerPresence[],
) {
  const online = new Set<number>();
  for (const p of peers) {
    if (!p.selection || p.selection.id === awareness.clientID) continue;
    const {id, clock, cursor} = p.selection;
    online.add(id);
    const buf = encoding.createEncoder();
    encoding.writeVarUint(buf, 1);
    encoding.writeVarUint(buf, id);
    encoding.writeVarUint(buf, clock);
    encoding.writeVarString(
      buf,
      JSON.stringify({user: {name: p.name, color: p.color}, cursor}),
    );
    applyAwarenessUpdate(awareness, encoding.toUint8Array(buf), 'network');
  }
  const gone = [...awareness.getStates().keys()].filter(
    id => id !== awareness.clientID && !online.has(id),
  );
  if (gone.length) removeAwarenessStates(awareness, gone, 'network');
}
