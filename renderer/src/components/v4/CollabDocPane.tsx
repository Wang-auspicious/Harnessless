import {useEffect, useMemo, useRef, useState, type ReactElement} from 'react';
import {EditorContent, useEditor} from '@tiptap/react';
import Collaboration, {isChangeOrigin} from '@tiptap/extension-collaboration';
import Highlight from '@tiptap/extension-highlight';
import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import {Table, TableCell, TableHeader, TableRow} from '@tiptap/extension-table';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import TextAlign from '@tiptap/extension-text-align';
import {
  Color,
  FontFamily,
  FontSize,
  LineHeight,
  TextStyle,
} from '@tiptap/extension-text-style';
import StarterKit from '@tiptap/starter-kit';
import * as Y from 'yjs';
import {Awareness} from 'y-protocols/awareness';
import type {YjsPeerPresence} from '../../../../src/shared/doc-presence.ts';
import {
  participantColors,
  presenceExtension,
  syncDocumentPeers,
} from './documentPresence.ts';
import './document-presence.css';
import {getBridgeConfig, v4Api} from '../../api/v4-client.ts';
import type {
  AgentPersonaRecord,
  CollabDocSnapshot,
  DocBlockComment,
  SpecIRContract,
} from '../../api/v4-types.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {
  CommentHighlight,
  ParagraphIndent,
  SectionHeading,
  SuggestingTracker,
  SuggestionDelete,
  SuggestionInsert,
  collabDocToGoogleDocsHtml,
  extractSectionsFromHtml,
  listTrackedSuggestions,
  resolveTrackedSuggestion,
  triggerFileDownload,
} from './googleDocsExtensions.ts';
import {
  localizeAgentName,
  localizeDocTitle,
  localizeSectionTitle,
  t,
  type StudioLang,
} from './studioLocale.ts';

type DocMode = 'editing' | 'suggesting' | 'viewing';
type MenuId =
  | 'file'
  | 'edit'
  | 'view'
  | 'insert'
  | 'format'
  | 'tools'
  | 'extensions'
  | 'help'
  | null;

interface ExtraTabItem {
  readonly id: string;
  readonly title: string;
  readonly html: string;
}

interface OutlineHeading {
  readonly level: number;
  readonly text: string;
  readonly index: number;
  readonly blockId?: string | null;
}

type RemotePeer = YjsPeerPresence;

interface SelectionPopoverState {
  readonly blockId: string;
  readonly anchorQuote: string;
  readonly includeSuggestion: boolean;
}

export interface CollabDocPaneProps {
  readonly doc: CollabDocSnapshot | undefined;
  readonly specIR: SpecIRContract;
  readonly agents: readonly AgentPersonaRecord[];
  readonly focusedBlockId?: string | null;
  readonly language?: StudioLang;
  readonly busy: boolean;
  readonly onSaveBlock: (blockId: string, markdown: string) => Promise<void>;
  readonly onAddComment: (
    blockId: string,
    input: {
      readonly text: string;
      readonly anchorQuote?: string;
      readonly suggestedReplacement?: string;
      readonly queuedForSteering?: boolean;
    },
  ) => Promise<void>;
  readonly onUpdateComment?: (
    blockId: string,
    commentId: string,
    action:
      'resolve' | 'reopen' | 'accept' | 'dismiss' | 'reply' | 'toggle_queue',
    replyText?: string,
  ) => Promise<void>;
  readonly onApplyQueuedComments?: (
    prompt?: string,
    commentIds?: readonly string[],
  ) => Promise<void>;
  readonly onRunNestedCouncil?: (focusBlockId?: string) => Promise<void>;
  readonly onCompileSpec: () => Promise<void>;
  readonly onOpenBoard: () => void;
  readonly onOpenTasks?: () => void;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

const TEXT_SWATCHES = [
  '#1F1F1F',
  '#1A73E8',
  '#188038',
  '#D93025',
  '#9334E6',
  '#E37400',
  '#5F6368',
] as const;

const HIGHLIGHT_SWATCHES = [
  '#FEF08A',
  '#DCFCE7',
  '#DBEAFE',
  '#FCE7F3',
  '#FED7AA',
  'transparent',
] as const;

const FONT_CHOICES = [
  {label: 'Anthropic Sans', value: 'Anthropic Sans, system-ui, sans-serif'},
  {label: 'Anthropic Serif', value: 'Anthropic Serif, Georgia, serif'},
  {label: 'Arial', value: 'Arial, Helvetica, sans-serif'},
  {label: 'Georgia', value: 'Georgia, serif'},
  {label: 'Mono', value: 'Anthropic Mono, ui-monospace, monospace'},
] as const;

export function CollabDocPane({
  doc,
  specIR,
  agents,
  focusedBlockId,
  language = 'zh-CN',
  busy,
  onSaveBlock,
  onAddComment,
  onUpdateComment,
  onApplyQueuedComments,
  onRunNestedCouncil,
  onCompileSpec,
  onOpenBoard,
  onOpenTasks,
}: CollabDocPaneProps): ReactElement {
  const sessionId = doc?.sessionId ?? 'no-session';

  const [docMode, setDocMode] = useState<DocMode>('editing');
  const [isExpanded, setIsExpanded] = useState(false);
  const [showLeftRail, setShowLeftRail] = useState(false);
  const [showRightMargin, setShowRightMargin] = useState(false);
  const [showRuler, setShowRuler] = useState(true);
  const [showPlanDrawer, setShowPlanDrawer] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showWordCountModal, setShowWordCountModal] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [openMenu, setOpenMenu] = useState<MenuId>(null);
  const [colorPickerKind, setColorPickerKind] = useState<
    'text' | 'highlight' | null
  >(null);

  const [zoomPct, setZoomPct] = useState<number>(100);
  const [fontSizePt, setFontSizePt] = useState<number>(11);
  const [marginPx, setMarginPx] = useState<number>(56);
  const [titleDraft, setTitleDraft] = useState<string>('');
  const [activeTabId, setActiveTabId] = useState<string>('tab-main');
  const [extraTabs, setExtraTabs] = useState<ExtraTabItem[]>([]);

  const [localWsUrl, setLocalWsUrl] = useState<string>('');
  const [cloudWsUrl, setCloudWsUrl] = useState<string>(() => {
    try {
      return window.localStorage.getItem('gdocs:cloudWsUrl:v1') ?? '';
    } catch {
      return '';
    }
  });
  const [cloudUrlDraft, setCloudUrlDraft] = useState(cloudWsUrl);
  const [wsStatus, setWsStatus] = useState<'connecting' | 'live' | 'offline'>(
    'offline',
  );
  const [remotePeers, setRemotePeers] = useState<readonly RemotePeer[]>([]);

  const [selectionPopover, setSelectionPopover] =
    useState<SelectionPopoverState | null>(null);
  const [popoverCommentText, setPopoverCommentText] = useState('');
  const [popoverSuggestionText, setPopoverSuggestionText] = useState('');
  const [popoverQueued, setPopoverQueued] = useState(true);
  const [replyOpenId, setReplyOpenId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [showResolvedByBlock, setShowResolvedByBlock] = useState<
    Record<string, boolean>
  >({});
  const [editorTick, setEditorTick] = useState(0);

  const docModeRef = useRef<DocMode>(docMode);
  docModeRef.current = docMode;
  const languageRef = useRef<StudioLang>(language);
  languageRef.current = language;
  const docRef = useRef<CollabDocSnapshot | undefined>(doc);
  docRef.current = doc;
  const lastRevisionRef = useRef<number>(doc?.revision ?? 0);
  const saveDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seededInitialRef = useRef(false);
  const activeTabRef = useRef(activeTabId);
  activeTabRef.current = activeTabId;
  const extraTabsRef = useRef(extraTabs);
  extraTabsRef.current = extraTabs;

  const ydoc = useMemo(() => {
    seededInitialRef.current = false;
    return new Y.Doc();
  }, [sessionId, activeTabId]);

  useEffect(() => {
    return () => {
      ydoc.destroy();
    };
  }, [ydoc]);

  const awareness = useMemo(() => new Awareness(ydoc), [ydoc]);
  const [displayName, setDisplayName] = useState(
    () => window.localStorage.getItem('gdocs:participant') || '',
  );
  const localName =
    displayName.trim() ||
    t(language, '协作者', 'Collaborator') +
      ' ' +
      ydoc.clientID.toString(36).slice(-4);
  useEffect(() => {
    awareness.setLocalStateField('user', {
      name: localName,
      color: participantColors[ydoc.clientID % participantColors.length],
    });
    return () => {
      awareness.setLocalStateField('cursor', null);
    };
  }, [awareness, localName, ydoc]);
  useEffect(() => () => awareness.destroy(), [awareness]);
  // Sync display title from doc unless edited manually
  useEffect(() => {
    if (doc) {
      setTitleDraft(localizeDocTitle(doc.title, language));
    }
  }, [doc, language]);

  // Load saved extra tabs per session
  useEffect(() => {
    setActiveTabId('tab-main');
    try {
      const raw = window.localStorage.getItem(`gdocs:tabs:v1:${sessionId}`);
      if (raw) {
        const parsed = JSON.parse(raw) as ExtraTabItem[];
        if (Array.isArray(parsed)) {
          setExtraTabs(parsed);
          return;
        }
      }
    } catch {
      // Ignore storage read failure
    }
    setExtraTabs([]);
  }, [sessionId]);

  // Close menus on outside click
  const shellRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const onDocDown = (ev: MouseEvent): void => {
      if (!shellRef.current?.contains(ev.target as Node)) {
        setOpenMenu(null);
        setColorPickerKind(null);
      }
    };
    window.addEventListener('mousedown', onDocDown);
    return () => window.removeEventListener('mousedown', onDocDown);
  }, []);

  // Build Tiptap WYSIWYG Editor bound to Y.Doc
  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          heading: false,
          undoRedo: false,
        }),
        SectionHeading.configure({levels: [1, 2, 3]}),
        ParagraphIndent,
        TextStyle,
        FontFamily,
        FontSize,
        LineHeight,
        Color,
        Highlight.configure({multicolor: true}),
        TextAlign.configure({types: ['heading', 'paragraph']}),
        Image.configure({allowBase64: true}),
        Table.configure({resizable: false}),
        TableRow,
        TableHeader,
        TableCell,
        TaskList,
        TaskItem.configure({nested: true}),
        Placeholder.configure({
          placeholder: t(
            language,
            '在此直接编辑 Google Docs 协作设计文档…',
            'Type directly in the collaborative Google Docs Design Doc…',
          ),
        }),
        CommentHighlight,
        SuggestionInsert,
        SuggestionDelete,
        SuggestingTracker.configure({
          isSuggesting: () => docModeRef.current === 'suggesting',
          getAuthor: () =>
            languageRef.current === 'en' ? 'You (Eng Lead)' : '你 (研发负责人)',
        }),
        presenceExtension(awareness),
        Collaboration.configure({
          document: ydoc,
          field: 'default',
        }),
      ],
      editable: docMode !== 'viewing',
      onBlur: () => awareness.setLocalStateField('cursor', null),
      onUpdate: ({editor: ed, transaction}) => {
        setEditorTick(x => x + 1);
        if (isChangeOrigin(transaction)) return;
        const curDoc = docRef.current;
        if (!curDoc || activeTabRef.current !== 'tab-main') {
          if (activeTabRef.current !== 'tab-main') {
            const html = ed.getHTML();
            setExtraTabs(prev => {
              const next = prev.map(tb =>
                tb.id === activeTabRef.current ? {...tb, html} : tb,
              );
              try {
                window.localStorage.setItem(
                  `gdocs:tabs:v1:${curDoc?.sessionId ?? 'no-session'}`,
                  JSON.stringify(next),
                );
              } catch {
                // ignore
              }
              return next;
            });
          }
          return;
        }
        if (saveDebounceRef.current) {
          clearTimeout(saveDebounceRef.current);
        }
        saveDebounceRef.current = setTimeout(() => {
          const latest = docRef.current;
          if (!latest || ed.isDestroyed) return;
          const html = ed.getHTML();
          const sectionMap = extractSectionsFromHtml(html, latest);
          for (const blk of latest.blocks) {
            const nextMd = sectionMap.get(blk.id);
            if (
              typeof nextMd === 'string' &&
              nextMd.trim() !== blk.markdown.trim()
            ) {
              void onSaveBlock(blk.id, nextMd);
            }
          }
        }, 900);
      },
      onSelectionUpdate: () => {
        setEditorTick(x => x + 1);
      },
    },
    [ydoc],
  );

  // Sync editability cleanly when mode switches
  useEffect(() => {
    if (editor && !editor.isDestroyed) {
      editor.setEditable(docMode !== 'viewing');
      if (docMode === 'viewing') awareness.setLocalStateField('cursor', null);
    }
  }, [editor, docMode, awareness]);

  // Connect live Yjs CRDT WebSocket (Local/LAN room OR custom Cloud WSS endpoint)
  useEffect(() => {
    if (!doc || !editor || editor.isDestroyed) return;
    if (activeTabId !== 'tab-main') {
      const extra = extraTabsRef.current.find(t => t.id === activeTabId);
      if (extra) editor.commands.setContent(extra.html, {emitUpdate: false});
      return;
    }
    let disposed = false;
    let ws: WebSocket | null = null;
    const clientId = String(ydoc.clientID);
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let retries = 0;
    const publishPresence = () => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const local = awareness.getLocalState();
      if (!local?.user) return;
      ws.send(
        JSON.stringify({
          type: 'awareness',
          peer: {
            clientId,
            name: local.user.name,
            color: local.user.color,
            selection: {
              id: awareness.clientID,
              clock: awareness.meta.get(awareness.clientID)?.clock || 0,
              cursor:
                docModeRef.current === 'viewing'
                  ? null
                  : (local.cursor ?? null),
            },
          },
        }),
      );
    };
    const onAwareness = ({
      added,
      updated,
      removed,
    }: {
      added: number[];
      updated: number[];
      removed: number[];
    }) => {
      if ([...added, ...updated, ...removed].includes(awareness.clientID))
        publishPresence();
    };
    const clearCursor = () => awareness.setLocalStateField('cursor', null);
    const visibilityChanged = () => {
      if (document.hidden) clearCursor();
    };
    window.addEventListener('blur', clearCursor);
    document.addEventListener('visibilitychange', visibilityChanged);
    awareness.on('update', onAwareness);
    const peersChanged = (peers: readonly RemotePeer[]) => {
      setRemotePeers(peers);
      syncDocumentPeers(awareness, peers);
    };
    const seedFromSnapshotIfEmpty = (): void => {
      if (seededInitialRef.current || disposed || !editor || editor.isDestroyed)
        return;
      const frag = ydoc.getXmlFragment('default');
      seededInitialRef.current = true;
      if (frag.length === 0) {
        const html = collabDocToGoogleDocsHtml(doc, languageRef.current);
        editor.commands.setContent(html, {emitUpdate: false});
        lastRevisionRef.current = doc.revision;
      }
    };

    const onLocalYUpdate = (update: Uint8Array, origin: unknown): void => {
      if (origin === 'remote' || !ws || ws.readyState !== WebSocket.OPEN) {
        return;
      }
      ws.send(
        JSON.stringify({
          type: 'yjs-update',
          updateB64: bytesToBase64(update),
        }),
      );
    };
    ydoc.on('update', onLocalYUpdate);

    const connect = () =>
      void v4Api
        .getCollabDocSyncInfo(doc.sessionId)
        .then(info => {
          if (disposed) return;
          setLocalWsUrl(info.localWsUrl);
          const cfg = getBridgeConfig();
          const targetWsBase = cloudWsUrl.trim() || info.localWsUrl;
          const sep = targetWsBase.includes('?') ? '&' : '?';
          const fullWsUrl =
            targetWsBase === info.localWsUrl
              ? `${targetWsBase}${sep}token=${encodeURIComponent(cfg.sessionToken)}`
              : targetWsBase;
          setWsStatus('connecting');
          ws = new WebSocket(fullWsUrl);

          ws.addEventListener('open', () => {
            if (disposed) return;
            setWsStatus('live');
            retries = 0;
            publishPresence();
          });

          ws.addEventListener('message', ev => {
            if (disposed) return;
            let msg: {
              readonly type?: string;
              readonly updateB64?: string;
              readonly peers?: readonly RemotePeer[];
              readonly seedOwner?: boolean;
              readonly vector?: string;
            };
            try {
              msg = JSON.parse(String(ev.data)) as typeof msg;
            } catch {
              return;
            }
            if (msg.type === 'sync-state') {
              if (msg.updateB64) {
                try {
                  Y.applyUpdate(ydoc, base64ToBytes(msg.updateB64), 'remote');
                } catch {
                  // ignore malformed snapshot
                }
              }
              if (Array.isArray(msg.peers)) {
                peersChanged(msg.peers);
              }
              if (msg.seedOwner !== false) seedFromSnapshotIfEmpty();
              if (msg.vector && ws?.readyState === WebSocket.OPEN) {
                const pending = Y.encodeStateAsUpdate(
                  ydoc,
                  base64ToBytes(msg.vector),
                );
                if (pending.length > 2)
                  ws.send(
                    JSON.stringify({
                      type: 'yjs-update',
                      updateB64: bytesToBase64(pending),
                    }),
                  );
              }
            } else if (msg.type === 'yjs-update' && msg.updateB64) {
              try {
                Y.applyUpdate(ydoc, base64ToBytes(msg.updateB64), 'remote');
              } catch {
                // ignore incremental error
              }
            } else if (msg.type === 'peers' && Array.isArray(msg.peers)) {
              peersChanged(msg.peers);
            }
          });

          ws.addEventListener('close', () => {
            if (disposed) return;
            setWsStatus('offline');
            peersChanged([]);
            reconnect = setTimeout(
              connect,
              Math.min(8000, 300 * 2 ** Math.min(5, retries++)),
            );
          });
          ws.addEventListener('error', () => {
            if (!disposed) setWsStatus('offline');
          });
        })
        .catch(() => {
          if (!disposed) setWsStatus('offline');
          if (!disposed)
            reconnect = setTimeout(
              connect,
              Math.min(8000, 300 * 2 ** Math.min(5, retries++)),
            );
        });

    connect();
    return () => {
      disposed = true;
      clearTimeout(reconnect);
      awareness.off('update', onAwareness);
      window.removeEventListener('blur', clearCursor);
      document.removeEventListener('visibilitychange', visibilityChanged);
      peersChanged([]);
      ydoc.off('update', onLocalYUpdate);
      if (ws && ws.readyState < WebSocket.CLOSING) {
        ws.close();
      }
    };
  }, [doc?.sessionId, editor, ydoc, cloudWsUrl, awareness, activeTabId]);

  // Reflect backend-driven Design Doc revisions (e.g. Council/Accept/Apply-Comments) when not typing
  useEffect(() => {
    if (!doc || !editor || editor.isDestroyed || activeTabId !== 'tab-main')
      return;
    if (
      seededInitialRef.current &&
      doc.revision > lastRevisionRef.current &&
      !editor.isFocused &&
      wsStatus !== 'live'
    ) {
      lastRevisionRef.current = doc.revision;
      editor.commands.setContent(collabDocToGoogleDocsHtml(doc, language), {
        emitUpdate: false,
      });
    } else if (doc.revision > lastRevisionRef.current) {
      lastRevisionRef.current = doc.revision;
    }
  }, [doc, editor, language, activeTabId, wsStatus]);

  // Focus specific block heading on jump
  useEffect(() => {
    if (!focusedBlockId) return;
    setActiveTabId('tab-main');
    setTimeout(() => {
      const target = shellRef.current?.querySelector(
        `[data-block-id="${focusedBlockId}"]`,
      );
      target?.scrollIntoView({behavior: 'smooth', block: 'center'});
    }, 60);
  }, [focusedBlockId]);

  // Extract live Heading Outline directly from Tiptap document
  const outlineHeadings = useMemo<readonly OutlineHeading[]>(() => {
    void editorTick;
    if (!editor) return [];
    const items: OutlineHeading[] = [];
    let idx = 0;
    editor.state.doc.descendants(node => {
      if (node.type.name === 'heading') {
        const text = node.textContent.trim();
        if (text) {
          items.push({
            level: Number(node.attrs['level'] ?? 2),
            text,
            index: idx,
            blockId: (node.attrs['blockId'] as string | null) ?? null,
          });
        }
        idx += 1;
      }
    });
    return items;
  }, [editor, editorTick]);

  // Tracked changes (Suggesting mode inserts/deletes) inside Tiptap
  const trackedSuggestions = useMemo(() => {
    void editorTick;
    return listTrackedSuggestions(editor);
  }, [editor, editorTick]);

  // Word & character counts
  const docStats = useMemo(() => {
    void editorTick;
    const text = editor?.getText() ?? '';
    const trimmed = text.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    return {
      words,
      chars: trimmed.length,
    };
  }, [editor, editorTick]);

  const totalOpenComments = useMemo(
    () =>
      doc?.blocks.reduce(
        (sum, blk) =>
          sum +
          blk.comments.filter(c => (c.status ?? 'open') === 'open').length,
        0,
      ) ?? 0,
    [doc],
  );

  const totalQueuedComments = useMemo(
    () =>
      doc?.blocks.reduce(
        (sum, blk) =>
          sum +
          blk.comments.filter(
            c =>
              (c.status ?? 'open') === 'open' && c.queuedForSteering !== false,
          ).length,
        0,
      ) ?? 0,
    [doc],
  );

  const diagnostics = specIR.compileDiagnostics ?? [];
  const compiledClean = diagnostics.length === 0 && specIR.modules.length > 0;

  if (!doc) {
    return (
      <div className="sd-pane" data-testid="v4-collab-doc-pane">
        <p className="mp-inspector-empty">
          {t(
            language,
            '创建或打开会话后，即可在此使用实时多人 Google Docs 编辑器共编 Design Doc 并锁定 Spec IR。',
            'Open or start a session to co-edit the live Google Docs Design Doc and lock Spec IR.',
          )}
        </p>
      </div>
    );
  }

  const detectBlockIdAtSelection = (): string => {
    if (!editor) return doc.blocks[0]?.id ?? 'blk-overview';
    const {from} = editor.state.selection;
    let foundBlockId: string | null = null;
    editor.state.doc.descendants((node, pos) => {
      if (
        pos <= from &&
        node.type.name === 'heading' &&
        typeof node.attrs['blockId'] === 'string'
      ) {
        foundBlockId = node.attrs['blockId'] as string;
      }
    });
    return foundBlockId ?? doc.blocks[0]?.id ?? 'blk-overview';
  };

  const openSelectionCommentPopover = (
    preferSuggestion = docMode === 'suggesting',
  ): void => {
    let quote = '';
    if (editor) {
      const {from, to} = editor.state.selection;
      if (to > from) {
        quote = editor.state.doc
          .textBetween(from, to, ' ')
          .trim()
          .slice(0, 160);
      }
    }
    const blockId = detectBlockIdAtSelection();
    if (!quote) {
      const fallbackBlk =
        doc.blocks.find(b => b.id === blockId) ?? doc.blocks[0];
      quote =
        fallbackBlk?.markdown
          .split(/\r?\n/)
          .map(s => s.replace(/^[-*#\s`]+/, '').trim())
          .find(Boolean)
          ?.slice(0, 80) ?? '';
    }
    setSelectionPopover({
      blockId,
      anchorQuote: quote,
      includeSuggestion: preferSuggestion,
    });
    setPopoverCommentText('');
    setPopoverSuggestionText('');
    setPopoverQueued(true);
  };

  const submitPopover = async (): Promise<void> => {
    if (!selectionPopover || !popoverCommentText.trim()) return;
    const cid = `cmt-${Date.now().toString(36)}`;
    if (editor && !editor.state.selection.empty) {
      editor.chain().focus().setCommentHighlight(cid).run();
    }
    await onAddComment(selectionPopover.blockId, {
      text: popoverCommentText.trim(),
      anchorQuote: selectionPopover.anchorQuote.trim() || undefined,
      suggestedReplacement:
        selectionPopover.includeSuggestion && popoverSuggestionText.trim()
          ? popoverSuggestionText.trim()
          : undefined,
      queuedForSteering: popoverQueued,
    });
    setSelectionPopover(null);
    setPopoverCommentText('');
    setPopoverSuggestionText('');
    setShowRightMargin(true);
  };

  const switchDocTab = (nextId: string): void => {
    if (nextId !== activeTabId) setActiveTabId(nextId);
  };

  const createNewDocTab = (): void => {
    const id = `tab-${Date.now().toString(36)}`;
    setExtraTabs(prev => {
      const idx = prev.length + 2;
      const title = t(language, `标签页 ${idx}`, `Tab ${idx}`);
      const html = `<h1>${title}</h1><p>${t(language, '在此补充附注、接口草案或会议纪要。', 'Add supporting notes, API drafts, or meeting minutes here.')}</p>`;
      const next = [...prev, {id, title, html}];
      try {
        window.localStorage.setItem(
          `gdocs:tabs:v1:${sessionId}`,
          JSON.stringify(next),
        );
      } catch {
        // Ignore storage write failure
      }
      return next;
    });
    setActiveTabId(id);
    setShowLeftRail(true);
  };

  const scrollToHeadingIndex = (headingIndex: number): void => {
    const els = shellRef.current?.querySelectorAll(
      '.gdocs-page-sheet .ProseMirror h1, .gdocs-page-sheet .ProseMirror h2, .gdocs-page-sheet .ProseMirror h3',
    );
    const target = els?.[headingIndex];
    target?.scrollIntoView({behavior: 'smooth', block: 'center'});
  };

  const handleRulerDrag = (side: 'left' | 'right'): void => {
    const onMove = (e: MouseEvent): void => {
      setMarginPx(prev => {
        const delta = side === 'left' ? e.movementX : -e.movementX;
        return Math.max(24, Math.min(112, prev + delta));
      });
    };
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const renderCommentStatusLabel = (
    status?: DocBlockComment['status'],
  ): string => {
    switch (status ?? 'open') {
      case 'accepted':
        return t(language, '已采纳', 'Accepted');
      case 'resolved':
        return t(language, '已解决', 'Resolved');
      case 'dismissed':
        return t(language, '已忽略', 'Dismissed');
      default:
        return t(language, '待处理', 'Open');
    }
  };

  const exportMarkdown = (): void => {
    const md = doc.blocks
      .map(
        b =>
          `## ${localizeSectionTitle(b.sectionKey, b.title, language)}\n\n${b.markdown}`,
      )
      .join('\n\n');
    triggerFileDownload(
      `${titleDraft || 'design-doc'}.md`,
      `# ${titleDraft}\n\n${md}\n`,
      'text/markdown;charset=utf-8',
    );
  };

  const exportWordDoc = (): void => {
    const bodyHtml =
      editor?.getHTML() ?? collabDocToGoogleDocsHtml(doc, language);
    const docHtml = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8"><title>${titleDraft}</title></head><body>${bodyHtml}</body></html>`;
    triggerFileDownload(
      `${titleDraft || 'design-doc'}.doc`,
      docHtml,
      'application/msword;charset=utf-8',
    );
  };

  const exportCleanHtml = (): void => {
    const bodyHtml =
      editor?.getHTML() ?? collabDocToGoogleDocsHtml(doc, language);
    const full = `<!doctype html><html><head><meta charset="utf-8"><title>${titleDraft}</title><style>body{font-family:Arial,sans-serif;max-width:816px;margin:40px auto;line-height:1.6;padding:0 24px;}</style></head><body>${bodyHtml}</body></html>`;
    triggerFileDownload(
      `${titleDraft || 'design-doc'}.html`,
      full,
      'text/html;charset=utf-8',
    );
  };

  const activeBlockStyleValue = editor?.isActive('heading', {level: 1})
    ? 'h1'
    : editor?.isActive('heading', {level: 2})
      ? 'h2'
      : editor?.isActive('heading', {level: 3})
        ? 'h3'
        : 'p';

  const applyBlockStyle = (val: string): void => {
    if (!editor) return;
    if (val === 'h1') editor.chain().focus().toggleHeading({level: 1}).run();
    else if (val === 'h2')
      editor.chain().focus().toggleHeading({level: 2}).run();
    else if (val === 'h3')
      editor.chain().focus().toggleHeading({level: 3}).run();
    else editor.chain().focus().setParagraph().run();
  };

  const stageClasses = [
    'gdocs-stage',
    showLeftRail ? 'has-left' : '',
    showRightMargin ? 'has-right' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className="sd-pane"
      style={{padding: 0, height: '100%'}}
      data-testid="v4-collab-doc-pane"
    >
      <div
        ref={shellRef}
        className={`gdocs-shell ${isExpanded ? 'is-expanded' : ''}`}
        data-testid="v4-gdoc-canvas"
      >
        {/* Top Google Docs Chrome: Icon, Inline Title, Sync Chip, Menu Bar, Right Actions */}
        <header className="gdocs-topbar">
          <div className="gdocs-topbar-left">
            <span className="gdocs-brand-mark" aria-hidden="true">
              <svg width="28" height="28" viewBox="0 0 28 28" fill="none">
                <rect
                  x="4"
                  y="2"
                  width="20"
                  height="24"
                  rx="3"
                  fill="#2684FC"
                />
                <path d="M18 2L24 8H18V2Z" fill="#0066DA" />
                <rect
                  x="8"
                  y="12"
                  width="12"
                  height="1.8"
                  rx="0.9"
                  fill="#FFFFFF"
                />
                <rect
                  x="8"
                  y="16"
                  width="12"
                  height="1.8"
                  rx="0.9"
                  fill="#FFFFFF"
                />
                <rect
                  x="8"
                  y="20"
                  width="8"
                  height="1.8"
                  rx="0.9"
                  fill="#FFFFFF"
                />
              </svg>
            </span>

            <div className="gdocs-title-group">
              <div className="gdocs-title-row">
                <input
                  type="text"
                  className="gdocs-title-input"
                  value={titleDraft}
                  onChange={e => setTitleDraft(e.target.value)}
                  aria-label={t(language, '文档标题', 'Document title')}
                />
                <span className="gdocs-sync-chip">
                  <span
                    className={`gdocs-sync-dot ${wsStatus === 'live' ? 'is-live' : ''}`}
                  />
                  <span>
                    {wsStatus === 'live'
                      ? `${t(language, '实时协作', 'Live')} (${remotePeers.length})`
                      : `Rev ${doc.revision}`}
                  </span>
                </span>
              </div>

              {/* Google Docs Menu Bar: File | Edit | View | Insert | Format | Tools | Extensions | Help */}
              <nav
                className="gdocs-menubar"
                data-testid="gdocs-menubar"
                aria-label={t(language, '文档菜单栏', 'Document menu bar')}
              >
                {(
                  [
                    ['file', t(language, '文件', 'File')],
                    ['edit', t(language, '编辑', 'Edit')],
                    ['view', t(language, '视图', 'View')],
                    ['insert', t(language, '插入', 'Insert')],
                    ['format', t(language, '格式', 'Format')],
                    ['tools', t(language, '工具', 'Tools')],
                    ['extensions', t(language, '扩展', 'Extensions')],
                    ['help', t(language, '帮助', 'Help')],
                  ] as const
                ).map(([mId, mLabel]) => (
                  <div key={mId} className="gdocs-menu-wrap">
                    <button
                      type="button"
                      className={`gdocs-menu-trigger ${openMenu === mId ? 'is-open' : ''}`}
                      onClick={() =>
                        setOpenMenu(prev => (prev === mId ? null : mId))
                      }
                    >
                      {mLabel}
                    </button>

                    {openMenu === mId ? (
                      <div className="gdocs-menu-dropdown" role="menu">
                        {mId === 'file' ? (
                          <>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                createNewDocTab();
                                setOpenMenu(null);
                              }}
                            >
                              <span>
                                {t(
                                  language,
                                  '新建文档标签页',
                                  'New document tab',
                                )}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                setShowShareModal(true);
                                setOpenMenu(null);
                              }}
                            >
                              <span>
                                {t(
                                  language,
                                  '共享与云端协同…',
                                  'Share & Cloud Yjs…',
                                )}
                              </span>
                            </button>
                            <div className="gdocs-menu-sep" />
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                exportWordDoc();
                                setOpenMenu(null);
                              }}
                            >
                              <span>
                                {t(
                                  language,
                                  '导出 Microsoft Word (.doc)',
                                  'Download Microsoft Word (.doc)',
                                )}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                exportMarkdown();
                                setOpenMenu(null);
                              }}
                            >
                              <span>
                                {t(
                                  language,
                                  '导出 Markdown (.md)',
                                  'Download Markdown (.md)',
                                )}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                exportCleanHtml();
                                setOpenMenu(null);
                              }}
                            >
                              <span>
                                {t(
                                  language,
                                  '导出网页 (.html)',
                                  'Download HTML (.html)',
                                )}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                setOpenMenu(null);
                                window.print();
                              }}
                            >
                              <span>
                                {t(
                                  language,
                                  '打印 / 另存 PDF',
                                  'Print / Save PDF',
                                )}
                              </span>
                            </button>
                          </>
                        ) : null}

                        {mId === 'edit' ? (
                          <>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                editor?.chain().focus().undo().run();
                                setOpenMenu(null);
                              }}
                            >
                              <span>{t(language, '撤销', 'Undo')}</span>
                              <kbd>Ctrl+Z</kbd>
                            </button>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                editor?.chain().focus().redo().run();
                                setOpenMenu(null);
                              }}
                            >
                              <span>{t(language, '重做', 'Redo')}</span>
                              <kbd>Ctrl+Y</kbd>
                            </button>
                            <div className="gdocs-menu-sep" />
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                setFindOpen(true);
                                setOpenMenu(null);
                              }}
                            >
                              <span>
                                {t(language, '查找文本', 'Find in document')}
                              </span>
                            </button>
                          </>
                        ) : null}

                        {mId === 'view' ? (
                          <>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                setShowLeftRail(p => !p);
                                setOpenMenu(null);
                              }}
                            >
                              <span>
                                {t(
                                  language,
                                  '显示文档大纲与标签页',
                                  'Document tabs & outline',
                                )}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                setShowRuler(p => !p);
                                setOpenMenu(null);
                              }}
                            >
                              <span>
                                {t(language, '显示标尺', 'Show ruler')}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                setShowRightMargin(p => !p);
                                setOpenMenu(null);
                              }}
                            >
                              <span>
                                {t(
                                  language,
                                  '显示批注侧栏',
                                  'Show comments margin',
                                )}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                setIsExpanded(p => !p);
                                setOpenMenu(null);
                              }}
                            >
                              <span>
                                {t(
                                  language,
                                  '全屏工作区',
                                  'Fullscreen workspace',
                                )}
                              </span>
                            </button>
                          </>
                        ) : null}

                        {mId === 'insert' ? (
                          <>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                editor
                                  ?.chain()
                                  .focus()
                                  .insertTable({
                                    rows: 3,
                                    cols: 3,
                                    withHeaderRow: true,
                                  })
                                  .run();
                                setOpenMenu(null);
                              }}
                            >
                              <span>
                                {t(language, '插入表格 (3×3)', 'Table (3×3)')}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                editor?.chain().focus().toggleTaskList().run();
                                setOpenMenu(null);
                              }}
                            >
                              <span>
                                {t(language, '任务清单', 'Checklist')}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                editor?.chain().focus().toggleCodeBlock().run();
                                setOpenMenu(null);
                              }}
                            >
                              <span>{t(language, '代码块', 'Code block')}</span>
                            </button>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                editor
                                  ?.chain()
                                  .focus()
                                  .setHorizontalRule()
                                  .run();
                                setOpenMenu(null);
                              }}
                            >
                              <span>
                                {t(language, '分隔线', 'Horizontal line')}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                setOpenMenu(null);
                                openSelectionCommentPopover();
                              }}
                            >
                              <span>
                                {t(language, '添加锚点批注', 'Comment')}
                              </span>
                            </button>
                          </>
                        ) : null}

                        {mId === 'format' ? (
                          <>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                editor?.chain().focus().toggleBold().run();
                                setOpenMenu(null);
                              }}
                            >
                              <span>{t(language, '加粗', 'Bold')}</span>
                            </button>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                editor?.chain().focus().toggleItalic().run();
                                setOpenMenu(null);
                              }}
                            >
                              <span>{t(language, '斜体', 'Italic')}</span>
                            </button>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                editor?.chain().focus().toggleUnderline().run();
                                setOpenMenu(null);
                              }}
                            >
                              <span>{t(language, '下划线', 'Underline')}</span>
                            </button>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                editor
                                  ?.chain()
                                  .focus()
                                  .unsetAllMarks()
                                  .clearNodes()
                                  .run();
                                setOpenMenu(null);
                              }}
                            >
                              <span>
                                {t(language, '清除格式', 'Clear formatting')}
                              </span>
                            </button>
                          </>
                        ) : null}

                        {mId === 'tools' ? (
                          <>
                            {onRunNestedCouncil ? (
                              <button
                                type="button"
                                className="gdocs-menu-item"
                                onClick={() => {
                                  setOpenMenu(null);
                                  void onRunNestedCouncil();
                                }}
                              >
                                <span>
                                  {t(
                                    language,
                                    '召唤专家审校短会',
                                    'Run Review Council',
                                  )}
                                </span>
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                setShowWordCountModal(true);
                                setOpenMenu(null);
                              }}
                            >
                              <span>
                                {t(language, '字数统计', 'Word count')}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                setShowPlanDrawer(p => !p);
                                setOpenMenu(null);
                              }}
                            >
                              <span>
                                {t(
                                  language,
                                  '查看 Spec IR 契约',
                                  'Inspect Spec IR Plan',
                                )}
                              </span>
                            </button>
                          </>
                        ) : null}

                        {mId === 'extensions' ? (
                          <>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                setShowShareModal(true);
                                setOpenMenu(null);
                              }}
                            >
                              <span>
                                {t(
                                  language,
                                  '连接云端 Yjs 协同房间…',
                                  'Connect Cloud Yjs Relay…',
                                )}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="gdocs-menu-item"
                              onClick={() => {
                                setOpenMenu(null);
                                onOpenBoard();
                              }}
                            >
                              <span>
                                {t(
                                  language,
                                  '打开架构白板 →',
                                  'Open Architecture Board →',
                                )}
                              </span>
                            </button>
                          </>
                        ) : null}

                        {mId === 'help' ? (
                          <div
                            style={{
                              padding: '6px 8px',
                              fontSize: 11.5,
                              color: 'var(--gd-ink-muted)',
                            }}
                          >
                            {t(
                              language,
                              '选中文本点击「批注」可添加到对话队列；切换到「建议」模式可实时记录绿色插入与红色删除修订。',
                              'Select text and click Comment to queue steering notes; switch to Suggesting mode for tracked green/red edits.',
                            )}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ))}
              </nav>
            </div>
          </div>

          <div className="gdocs-topbar-right">
            <button
              type="button"
              className={`gdocs-icon-btn ${showRightMargin ? 'is-on' : ''}`}
              data-testid="gdocs-comments-toggle"
              title={t(language, '打开批注侧栏', 'Open comments margin')}
              onClick={() => setShowRightMargin(p => !p)}
            >
              <CdsIcon name="Chat" size="xs" />
              {totalOpenComments > 0 ? <span>{totalOpenComments}</span> : null}
            </button>

            {onRunNestedCouncil ? (
              <button
                type="button"
                className="gdocs-icon-btn"
                disabled={busy}
                data-testid="gdoc-council-review-btn"
                title={t(
                  language,
                  '召唤后台专家评审会议 (周明 / 林舟 / 顾审)',
                  'Run specialist review meeting (Maya / Leo / Sora)',
                )}
                onClick={() =>
                  void onRunNestedCouncil().then(() => setShowRightMargin(true))
                }
              >
                <CdsIcon name="Agent" size="xs" />
                <span>{t(language, '短会审校', 'Council')}</span>
              </button>
            ) : null}

            <button
              type="button"
              className="gdocs-share-pill"
              data-testid="gdocs-share-btn"
              onClick={() => setShowShareModal(true)}
            >
              <CdsIcon name="Globe" size="xs" />
              <span>{t(language, '共享', 'Share')}</span>
            </button>

            <button
              type="button"
              className="gdocs-lock-pill"
              disabled={busy}
              data-testid="v4-compile-spec-btn"
              onClick={() =>
                void onCompileSpec().then(() => setShowPlanDrawer(true))
              }
            >
              <CdsIcon name="Check" size="xs" />
              <span>{t(language, '锁定计划', 'Approve & Lock')}</span>
            </button>

            <button
              type="button"
              className={`gdocs-icon-btn ${showHistory ? 'is-on' : ''}`}
              title={t(language, '版本历史', 'Version history')}
              onClick={() => {
                setShowHistory(p => !p);
                setShowPlanDrawer(false);
              }}
            >
              <CdsIcon name="Clock" size="xs" />
            </button>

            <button
              type="button"
              className={`gdocs-icon-btn ${isExpanded ? 'is-on' : ''}`}
              data-testid="gdocs-expand-btn"
              title={
                isExpanded
                  ? t(language, '退出全屏', 'Collapse Docs view')
                  : t(
                      language,
                      '全屏展开 Google Docs',
                      'Expand full Google Docs view',
                    )
              }
              onClick={() => {
                setIsExpanded(prev => {
                  const next = !prev;
                  if (next) setShowLeftRail(true);
                  return next;
                });
              }}
            >
              <CdsIcon name={isExpanded ? 'Minimize' : 'Maximize'} size="xs" />
            </button>
          </div>
        </header>

        {/* Rounded Pill Formatting Toolbar */}
        <div className="gdocs-toolbar-wrap">
          <div
            className="gdocs-toolbar-pill"
            data-testid="gdocs-toolbar"
            role="toolbar"
            aria-label={t(language, '格式工具栏', 'Formatting toolbar')}
          >
            <button
              type="button"
              className={`gdocs-tbtn ${findOpen ? 'is-active' : ''}`}
              title={t(language, '查找', 'Find')}
              onClick={() => setFindOpen(p => !p)}
            >
              <CdsIcon name="Search" size="xs" />
            </button>
            <button
              type="button"
              className="gdocs-tbtn"
              title={t(language, '撤销', 'Undo')}
              onClick={() => editor?.chain().focus().undo().run()}
            >
              ↶
            </button>
            <button
              type="button"
              className="gdocs-tbtn"
              title={t(language, '重做', 'Redo')}
              onClick={() => editor?.chain().focus().redo().run()}
            >
              ↷
            </button>
            <button
              type="button"
              className="gdocs-tbtn"
              title={t(language, '打印 / PDF', 'Print / PDF')}
              onClick={() => window.print()}
            >
              ⎙
            </button>

            <span className="gdocs-tsep" />

            <select
              className="gdocs-tselect"
              aria-label="Zoom"
              value={zoomPct}
              onChange={e => setZoomPct(Number(e.target.value))}
            >
              {[90, 100, 110, 125].map(z => (
                <option key={z} value={z}>
                  {z}%
                </option>
              ))}
            </select>

            <select
              className="gdocs-tselect"
              aria-label={t(language, '段落样式', 'Text style')}
              value={activeBlockStyleValue}
              onChange={e => applyBlockStyle(e.target.value)}
            >
              <option value="p">{t(language, '正文', 'Normal text')}</option>
              <option value="h1">{t(language, '标题', 'Title')}</option>
              <option value="h2">{t(language, '标题 1', 'Heading 1')}</option>
              <option value="h3">{t(language, '标题 2', 'Heading 2')}</option>
            </select>

            <select
              className="gdocs-tselect"
              aria-label={t(language, '字体', 'Font family')}
              defaultValue={FONT_CHOICES[0].value}
              onChange={e =>
                editor?.chain().focus().setFontFamily(e.target.value).run()
              }
            >
              {FONT_CHOICES.map(f => (
                <option key={f.label} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>

            <span className="gdocs-tsep" />

            <button
              type="button"
              className="gdocs-tbtn"
              title={t(language, '减小字号', 'Decrease font size')}
              onClick={() => {
                const next = Math.max(8, fontSizePt - 1);
                setFontSizePt(next);
                editor?.chain().focus().setFontSize(`${next}pt`).run();
              }}
            >
              −
            </button>
            <span className="gdocs-size-box">{fontSizePt}</span>
            <button
              type="button"
              className="gdocs-tbtn"
              title={t(language, '增大字号', 'Increase font size')}
              onClick={() => {
                const next = Math.min(32, fontSizePt + 1);
                setFontSizePt(next);
                editor?.chain().focus().setFontSize(`${next}pt`).run();
              }}
            >
              +
            </button>

            <span className="gdocs-tsep" />

            <button
              type="button"
              className={`gdocs-tbtn ${editor?.isActive('bold') ? 'is-active' : ''}`}
              title={t(language, '加粗', 'Bold')}
              onClick={() => editor?.chain().focus().toggleBold().run()}
            >
              <strong>B</strong>
            </button>
            <button
              type="button"
              className={`gdocs-tbtn ${editor?.isActive('italic') ? 'is-active' : ''}`}
              title={t(language, '斜体', 'Italic')}
              onClick={() => editor?.chain().focus().toggleItalic().run()}
            >
              <em>I</em>
            </button>
            <button
              type="button"
              className={`gdocs-tbtn ${editor?.isActive('underline') ? 'is-active' : ''}`}
              title={t(language, '下划线', 'Underline')}
              onClick={() => editor?.chain().focus().toggleUnderline().run()}
            >
              <u>U</u>
            </button>
            <button
              type="button"
              className={`gdocs-tbtn ${editor?.isActive('strike') ? 'is-active' : ''}`}
              title={t(language, '删除线', 'Strikethrough')}
              onClick={() => editor?.chain().focus().toggleStrike().run()}
            >
              <s>S</s>
            </button>

            <div className="gdocs-menu-wrap">
              <button
                type="button"
                className="gdocs-tbtn"
                title={t(language, '文字颜色', 'Text color')}
                onClick={() =>
                  setColorPickerKind(p => (p === 'text' ? null : 'text'))
                }
              >
                <span style={{borderBottom: '2px solid #1A73E8'}}>A</span>
              </button>
              {colorPickerKind === 'text' ? (
                <div
                  className="gdocs-menu-dropdown"
                  style={{
                    flexDirection: 'row',
                    minWidth: 'auto',
                    gap: 4,
                    padding: 6,
                  }}
                >
                  {TEXT_SWATCHES.map(hex => (
                    <button
                      key={hex}
                      type="button"
                      aria-label={hex}
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        border: '1px solid var(--gd-border)',
                        background: hex,
                        cursor: 'pointer',
                      }}
                      onClick={() => {
                        editor?.chain().focus().setColor(hex).run();
                        setColorPickerKind(null);
                      }}
                    />
                  ))}
                </div>
              ) : null}
            </div>

            <div className="gdocs-menu-wrap">
              <button
                type="button"
                className="gdocs-tbtn"
                title={t(language, '高亮荧光笔', 'Highlight color')}
                onClick={() =>
                  setColorPickerKind(p =>
                    p === 'highlight' ? null : 'highlight',
                  )
                }
              >
                🖍
              </button>
              {colorPickerKind === 'highlight' ? (
                <div
                  className="gdocs-menu-dropdown"
                  style={{
                    flexDirection: 'row',
                    minWidth: 'auto',
                    gap: 4,
                    padding: 6,
                  }}
                >
                  {HIGHLIGHT_SWATCHES.map(hex => (
                    <button
                      key={hex}
                      type="button"
                      aria-label={hex}
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        border: '1px solid var(--gd-border)',
                        background: hex === 'transparent' ? '#fff' : hex,
                        cursor: 'pointer',
                      }}
                      onClick={() => {
                        if (hex === 'transparent') {
                          editor?.chain().focus().unsetHighlight().run();
                        } else {
                          editor
                            ?.chain()
                            .focus()
                            .toggleHighlight({color: hex})
                            .run();
                        }
                        setColorPickerKind(null);
                      }}
                    />
                  ))}
                </div>
              ) : null}
            </div>

            <span className="gdocs-tsep" />

            <button
              type="button"
              className="gdocs-tbtn"
              data-testid="gdoc-add-comment-active"
              title={t(language, '添加锚点批注', 'Add anchored comment')}
              onClick={() =>
                openSelectionCommentPopover(docMode === 'suggesting')
              }
            >
              💬
            </button>
            <button
              type="button"
              className="gdocs-tbtn"
              title={t(language, '插入表格 3×3', 'Insert 3×3 table')}
              onClick={() =>
                editor
                  ?.chain()
                  .focus()
                  .insertTable({rows: 3, cols: 3, withHeaderRow: true})
                  .run()
              }
            >
              ⊞
            </button>
            <button
              type="button"
              className={`gdocs-tbtn ${editor?.isActive('taskList') ? 'is-active' : ''}`}
              title={t(language, '任务清单', 'Checklist')}
              onClick={() => editor?.chain().focus().toggleTaskList().run()}
            >
              ☑
            </button>
            <button
              type="button"
              className={`gdocs-tbtn ${editor?.isActive('bulletList') ? 'is-active' : ''}`}
              title={t(language, '项目符号列表', 'Bulleted list')}
              onClick={() => editor?.chain().focus().toggleBulletList().run()}
            >
              •≡
            </button>
            <button
              type="button"
              className={`gdocs-tbtn ${editor?.isActive('orderedList') ? 'is-active' : ''}`}
              title={t(language, '编号列表', 'Numbered list')}
              onClick={() => editor?.chain().focus().toggleOrderedList().run()}
            >
              1≡
            </button>
            <button
              type="button"
              className="gdocs-tbtn"
              title={t(language, '减少缩进', 'Decrease indent')}
              onClick={() => editor?.chain().focus().outdentParagraph().run()}
            >
              ⇤
            </button>
            <button
              type="button"
              className="gdocs-tbtn"
              title={t(language, '增加缩进', 'Increase indent')}
              onClick={() => editor?.chain().focus().indentParagraph().run()}
            >
              ⇥
            </button>

            <select
              className="gdocs-tselect"
              aria-label={t(language, '对齐方式', 'Alignment')}
              defaultValue="left"
              onChange={e =>
                editor?.chain().focus().setTextAlign(e.target.value).run()
              }
            >
              <option value="left">{t(language, '左对齐', 'Left')}</option>
              <option value="center">{t(language, '居中', 'Center')}</option>
              <option value="right">{t(language, '右对齐', 'Right')}</option>
            </select>

            <select
              className="gdocs-tselect"
              aria-label={t(language, '行距', 'Line spacing')}
              defaultValue="1.5"
              onChange={e =>
                editor?.chain().focus().setLineHeight(e.target.value).run()
              }
            >
              <option value="1.15">1.15</option>
              <option value="1.5">1.5</option>
              <option value="2.0">2.0</option>
            </select>

            {/* Editing / Suggesting / Viewing Switch */}
            <div
              className="gdocs-mode-switch"
              data-testid="gdoc-mode-switch"
              role="group"
              aria-label={t(language, '编辑模式', 'Document mode')}
            >
              {(
                [
                  ['editing', t(language, '编辑', 'Editing')],
                  ['suggesting', t(language, '建议', 'Suggesting')],
                  ['viewing', t(language, '阅读', 'Viewing')],
                ] as const
              ).map(([mId, mLabel]) => (
                <button
                  key={mId}
                  type="button"
                  className={`gdocs-mode-btn ${docMode === mId ? 'is-on' : ''}`}
                  data-testid={`gdoc-mode-${mId}`}
                  onClick={() => setDocMode(mId)}
                >
                  {mLabel}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Optional Find Bar */}
        {findOpen ? (
          <div className="gdocs-find-bar">
            <span>{t(language, '查找：', 'Find:')}</span>
            <input
              type="search"
              className="sd-input"
              style={{width: 220, height: 24, fontSize: 12}}
              value={findQuery}
              onChange={e => setFindQuery(e.target.value)}
              placeholder={t(language, '输入关键词…', 'Search document text…')}
            />
            <span style={{color: 'var(--gd-ink-muted)'}}>
              {findQuery.trim() && editor
                ? `${
                    editor
                      .getText()
                      .toLowerCase()
                      .split(findQuery.trim().toLowerCase()).length - 1
                  } ${t(language, '处匹配', 'matches')}`
                : null}
            </span>
            <button
              type="button"
              className="sd-btn"
              style={{height: 22, fontSize: 11, marginLeft: 'auto'}}
              onClick={() => setFindOpen(false)}
            >
              <CdsIcon name="X" size="xs" />
            </button>
          </div>
        ) : null}

        {/* Google Docs Inch Ruler */}
        {showRuler ? (
          <div className="gdocs-ruler-h" data-testid="gdocs-ruler">
            <div className="gdocs-ruler-track">
              <div
                className="gdocs-ruler-handle"
                style={{left: Math.max(4, marginPx - 5)}}
                title={t(language, '拖动调整左边距', 'Drag left margin')}
                onMouseDown={() => handleRulerDrag('left')}
              />
              {[0, 1, 2, 3, 4, 5, 6, 7].map(inch => (
                <span key={inch} className="gdocs-ruler-tick">
                  {inch === 0 ? '' : inch}
                </span>
              ))}
              <div
                className="gdocs-ruler-handle"
                style={{right: Math.max(4, marginPx - 5)}}
                title={t(language, '拖动调整右边距', 'Drag right margin')}
                onMouseDown={() => handleRulerDrag('right')}
              />
            </div>
          </div>
        ) : null}

        {/* Compiled Plan & Spec IR Summary Drawer */}
        {showPlanDrawer ? (
          <div
            className="gdoc-plan-drawer"
            data-testid="gdoc-plan-drawer"
            style={{margin: '8px 12px 0', maxHeight: 240, overflow: 'auto'}}
          >
            <div className="sd-doc-section-head">
              <strong>
                {t(
                  language,
                  `已编译 Spec IR 执行计划 · Rev ${specIR.revision}`,
                  `Compiled Implementation Plan & Spec IR · Rev ${specIR.revision}`,
                )}
              </strong>
              <div className="sd-toolbar-row">
                <button
                  type="button"
                  className="sd-btn"
                  style={{height: 22, fontSize: 11}}
                  onClick={onOpenBoard}
                >
                  {t(language, '架构白板 →', 'Architecture Board →')}
                </button>
                {onOpenTasks ? (
                  <button
                    type="button"
                    className="sd-btn is-primary"
                    style={{height: 22, fontSize: 11}}
                    onClick={onOpenTasks}
                  >
                    {t(language, '任务波次 →', 'Task Waves →')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="sd-btn"
                  style={{height: 22, fontSize: 11}}
                  onClick={() => setShowPlanDrawer(false)}
                >
                  <CdsIcon name="X" size="xs" />
                </button>
              </div>
            </div>
            <div>
              <strong>
                {t(language, '目标 / 非目标：', 'Goals / Non-Goals:')} (
                {specIR.goals.length} / {specIR.nonGoals.length}) ·{' '}
                {t(language, '模块：', 'Modules:')} ({specIR.modules.length})
              </strong>
              <ul style={{margin: '4px 0 0 18px', fontSize: 12}}>
                {specIR.goals.map((g, i) => (
                  <li key={`g-${i}`}>{g}</li>
                ))}
                {specIR.nonGoals.map((ng, i) => (
                  <li key={`ng-${i}`} style={{color: 'var(--gd-ink-muted)'}}>
                    {t(language, '非目标：', 'Non-goal: ')}
                    {ng}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}

        {/* Version History View */}
        {showHistory ? (
          <div
            style={{
              margin: '8px 12px 0',
              maxHeight: 220,
              overflow: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            {doc.revisions.length === 0 ? (
              <p className="mp-inspector-empty">
                {t(language, '暂无修订历史。', 'No revision history yet.')}
              </p>
            ) : (
              doc.revisions.map(rev => (
                <div key={rev.id} className="sd-card">
                  <div className="sd-card-head">
                    <strong>
                      Rev {rev.revision} ·{' '}
                      {localizeAgentName(
                        {id: rev.authorId, displayName: rev.authorName},
                        language,
                      )}{' '}
                      · {rev.blockTitle}
                    </strong>
                    <span className="sd-pill">{rev.diffSummary}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        ) : null}

        {/* 3-Column Stage: Left Document Tabs + Outline | Paper Sheet | Right Comments Margin */}
        <div className={stageClasses}>
          {showLeftRail ? (
            <aside className="gdocs-left-rail" data-testid="gdocs-tabs-outline">
              <div className="gdocs-left-head">
                <span>{t(language, '文档标签页', 'Document tabs')}</span>
                <button
                  type="button"
                  className="gdocs-tbtn"
                  data-testid="gdocs-add-tab-btn"
                  title={t(language, '新建标签页', 'New tab')}
                  onClick={createNewDocTab}
                >
                  +
                </button>
              </div>

              <button
                type="button"
                className={`gdocs-tab-pill ${activeTabId === 'tab-main' ? 'is-active' : ''}`}
                onClick={() => switchDocTab('tab-main')}
              >
                <span>📄 {t(language, 'Design Doc 主文档', 'Design Doc')}</span>
              </button>

              {extraTabs.map(tb => (
                <button
                  key={tb.id}
                  type="button"
                  className={`gdocs-tab-pill ${activeTabId === tb.id ? 'is-active' : ''}`}
                  onClick={() => switchDocTab(tb.id)}
                >
                  <span>📄 {tb.title}</span>
                </button>
              ))}

              <div className="gdocs-left-head" style={{marginTop: 6}}>
                <span>{t(language, '实时大纲', 'Outline')}</span>
              </div>
              {outlineHeadings.map((h, i) => (
                <button
                  key={`${h.index}-${i}`}
                  type="button"
                  className={`gdocs-outline-link is-lvl-${h.level}`}
                  onClick={() => scrollToHeadingIndex(h.index)}
                >
                  <span
                    style={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {h.text}
                  </span>
                </button>
              ))}
            </aside>
          ) : null}

          <div className="gdocs-desk">
            <div
              className="gdocs-page-sheet"
              data-testid="gdocs-tiptap-editor"
              style={{
                padding: `${Math.round(marginPx * 0.72)}px ${marginPx}px`,
                transform:
                  zoomPct !== 100 ? `scale(${zoomPct / 100})` : undefined,
                transformOrigin: 'top center',
              }}
            >
              <EditorContent editor={editor} />
            </div>

            {/* Anchored Selection Comment & Suggestion Popover */}
            {selectionPopover ? (
              <div
                className="gdocs-floating-popover"
                data-testid="gdoc-selection-popover"
              >
                {selectionPopover.anchorQuote ? (
                  <div style={{fontSize: 11.5}}>
                    <span style={{color: 'var(--gd-ink-muted)'}}>
                      {t(language, '锚点引用：', 'Anchored quote: ')}
                    </span>
                    <mark className="gdocs-comment-mark">
                      {selectionPopover.anchorQuote}
                    </mark>
                  </div>
                ) : null}
                <input
                  type="text"
                  className="sd-input"
                  style={{height: 28, fontSize: 12}}
                  value={popoverCommentText}
                  onChange={e => setPopoverCommentText(e.target.value)}
                  placeholder={t(
                    language,
                    `输入审阅批注，或 @${agents[1]?.handle ?? 'pm'} / @architect…`,
                    `Add comment or @${agents[1]?.handle ?? 'pm'} / @architect…`,
                  )}
                  data-testid="gdoc-comment-input"
                  autoFocus
                  onKeyDown={e => {
                    if (e.key === 'Escape') setSelectionPopover(null);
                    else if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void submitPopover();
                    }
                  }}
                />
                {selectionPopover.includeSuggestion ? (
                  <textarea
                    className="sd-doc-editor"
                    style={{minHeight: 50, fontSize: 11.5}}
                    value={popoverSuggestionText}
                    onChange={e => setPopoverSuggestionText(e.target.value)}
                    placeholder={t(
                      language,
                      '建议改写文本（点击 Accept 直接替换为正式段落）…',
                      'Suggested replacement text (applied directly on Accept)…',
                    )}
                  />
                ) : null}
                <div className="sd-doc-section-head">
                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      fontSize: 11.5,
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={popoverQueued}
                      onChange={e => setPopoverQueued(e.target.checked)}
                    />
                    <span>
                      {t(
                        language,
                        '加入主对话批注队列',
                        'Queue in steering chat',
                      )}
                    </span>
                  </label>
                  <div className="sd-toolbar-row">
                    <button
                      type="button"
                      className="sd-btn"
                      style={{height: 24, fontSize: 11}}
                      onClick={() => setSelectionPopover(null)}
                    >
                      {t(language, '取消', 'Cancel')}
                    </button>
                    <button
                      type="button"
                      className="sd-btn is-primary"
                      style={{height: 24, fontSize: 11}}
                      disabled={busy || !popoverCommentText.trim()}
                      data-testid="gdoc-submit-comment-btn"
                      onClick={() => void submitPopover()}
                    >
                      {t(language, '添加批注', 'Add Comment')}
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          {showRightMargin ? (
            <aside className="gdocs-right-margin">
              <div className="gdocs-left-head" style={{padding: 0}}>
                <span>
                  {t(language, '批注与修订建议', 'Comments & Suggestions')}
                </span>
                {totalQueuedComments > 0 && onApplyQueuedComments ? (
                  <button
                    type="button"
                    className="sd-btn is-primary"
                    style={{height: 21, fontSize: 10.5, padding: '0 7px'}}
                    disabled={busy}
                    onClick={() => void onApplyQueuedComments()}
                  >
                    {t(
                      language,
                      `合入 (${totalQueuedComments})`,
                      `Apply (${totalQueuedComments})`,
                    )}
                  </button>
                ) : null}
              </div>

              {/* Live Suggesting-Mode Inline Track Changes */}
              {trackedSuggestions.map(sug => (
                <div key={sug.id} className="gdoc-comment-card">
                  <div className="gdoc-comment-head">
                    <strong>{sug.author}</strong>
                    <div className="sd-toolbar-row">
                      <button
                        type="button"
                        className="sd-btn is-primary"
                        style={{height: 20, fontSize: 10, padding: '0 6px'}}
                        onClick={() =>
                          resolveTrackedSuggestion(editor, sug.id, 'accept')
                        }
                      >
                        ✓ {t(language, '采纳', 'Accept')}
                      </button>
                      <button
                        type="button"
                        className="sd-btn"
                        style={{height: 20, fontSize: 10, padding: '0 6px'}}
                        onClick={() =>
                          resolveTrackedSuggestion(editor, sug.id, 'reject')
                        }
                      >
                        ✕ {t(language, '拒绝', 'Reject')}
                      </button>
                    </div>
                  </div>
                  {sug.insertedText ? (
                    <div style={{fontSize: 11.5}}>
                      <ins className="gdocs-sug-insert">{sug.insertedText}</ins>
                    </div>
                  ) : null}
                  {sug.deletedText ? (
                    <div style={{fontSize: 11.5}}>
                      <del className="gdocs-sug-delete">{sug.deletedText}</del>
                    </div>
                  ) : null}
                </div>
              ))}

              {/* Backend Anchored Comment Cards per Section */}
              {doc.blocks.map(block => {
                const openComments = block.comments.filter(
                  c => (c.status ?? 'open') === 'open',
                );
                const closedComments = block.comments.filter(
                  c => (c.status ?? 'open') !== 'open',
                );
                if (openComments.length === 0 && closedComments.length === 0) {
                  return null;
                }
                const showClosed = Boolean(showResolvedByBlock[block.id]);
                const visibleList = showClosed
                  ? [...openComments, ...closedComments]
                  : openComments;

                return (
                  <div
                    key={block.id}
                    style={{display: 'flex', flexDirection: 'column', gap: 6}}
                  >
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 600,
                        color: 'var(--gd-ink-muted)',
                      }}
                    >
                      {localizeSectionTitle(
                        block.sectionKey,
                        block.title,
                        language,
                      )}
                    </span>
                    {visibleList.map(c => {
                      const status = c.status ?? 'open';
                      const isClosed = status !== 'open';
                      return (
                        <div
                          key={c.id}
                          data-testid="gdoc-comment-card"
                          className={`gdoc-comment-card is-${status}`}
                        >
                          <div className="gdoc-comment-head">
                            <div className="sd-toolbar-row">
                              <strong>
                                {localizeAgentName(
                                  {displayName: c.authorName},
                                  language,
                                )}
                              </strong>
                              <span
                                className="sd-pill"
                                style={{height: 16, fontSize: 10}}
                              >
                                {renderCommentStatusLabel(status)}
                              </span>
                            </div>
                            {onUpdateComment ? (
                              <div className="sd-toolbar-row">
                                {!isClosed && c.suggestedReplacement ? (
                                  <button
                                    type="button"
                                    className="gdoc-comment-icon-btn is-accept"
                                    disabled={busy}
                                    data-testid="gdoc-comment-accept-btn"
                                    title={t(
                                      language,
                                      '采纳建议',
                                      'Accept suggestion',
                                    )}
                                    onClick={() =>
                                      void onUpdateComment(
                                        block.id,
                                        c.id,
                                        'accept',
                                      )
                                    }
                                  >
                                    <CdsIcon name="Check" size="xs" />
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className="gdoc-comment-icon-btn"
                                    disabled={busy}
                                    data-testid="gdoc-comment-resolve-btn"
                                    title={
                                      isClosed
                                        ? t(language, '重开', 'Reopen')
                                        : t(language, '标记解决', 'Resolve')
                                    }
                                    onClick={() =>
                                      void onUpdateComment(
                                        block.id,
                                        c.id,
                                        isClosed ? 'reopen' : 'resolve',
                                      )
                                    }
                                  >
                                    <CdsIcon name="Check" size="xs" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="gdoc-comment-text-btn"
                                  onClick={() => {
                                    setReplyOpenId(prev =>
                                      prev === c.id ? null : c.id,
                                    );
                                    setReplyDraft('');
                                  }}
                                >
                                  {t(language, '回复', 'Reply')}
                                </button>
                              </div>
                            ) : null}
                          </div>

                          {c.anchorQuote ? (
                            <blockquote className="gdoc-comment-quote">
                              {c.anchorQuote.replace(/^#{1,6}\s+/, '')}
                            </blockquote>
                          ) : null}

                          <div className="gdoc-comment-body">{c.text}</div>

                          {c.suggestedReplacement ? (
                            <div className="gdoc-suggestion-box">
                              {c.suggestedReplacement.replace(
                                /^#{1,6}\s+/gm,
                                '',
                              )}
                            </div>
                          ) : null}

                          {c.replies && c.replies.length > 0 ? (
                            <div className="gdoc-comment-replies">
                              {c.replies.map(rep => (
                                <div key={rep.id}>
                                  <strong>
                                    {localizeAgentName(
                                      {displayName: rep.authorName},
                                      language,
                                    )}
                                    :
                                  </strong>{' '}
                                  <span>{rep.text}</span>
                                </div>
                              ))}
                            </div>
                          ) : null}

                          {replyOpenId === c.id && onUpdateComment ? (
                            <div
                              className="sd-toolbar-row"
                              style={{marginTop: 2}}
                            >
                              <input
                                type="text"
                                className="sd-input"
                                style={{flex: 1, height: 22, fontSize: 11}}
                                value={replyDraft}
                                onChange={e => setReplyDraft(e.target.value)}
                                placeholder={t(language, '回复…', 'Reply…')}
                                onKeyDown={e => {
                                  if (e.key === 'Enter' && replyDraft.trim()) {
                                    const txt = replyDraft.trim();
                                    setReplyDraft('');
                                    setReplyOpenId(null);
                                    void onUpdateComment(
                                      block.id,
                                      c.id,
                                      'reply',
                                      txt,
                                    );
                                  }
                                }}
                              />
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                    {closedComments.length > 0 ? (
                      <button
                        type="button"
                        className="sd-btn"
                        style={{
                          alignSelf: 'flex-start',
                          height: 20,
                          fontSize: 10.5,
                        }}
                        onClick={() =>
                          setShowResolvedByBlock(prev => ({
                            ...prev,
                            [block.id]: !prev[block.id],
                          }))
                        }
                      >
                        {showClosed
                          ? t(
                              language,
                              `收起已解决 (${closedComments.length})`,
                              `Hide resolved (${closedComments.length})`,
                            )
                          : t(
                              language,
                              `显示 ${closedComments.length} 条已解决`,
                              `Show ${closedComments.length} resolved`,
                            )}
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </aside>
          ) : null}
        </div>

        {/* Bottom Status Bar */}
        <footer className="gdocs-statusbar">
          <div className="sd-toolbar-row">
            <button
              type="button"
              className="sd-btn"
              style={{height: 20, fontSize: 10.5, padding: '0 6px'}}
              onClick={() => setShowLeftRail(p => !p)}
            >
              {showLeftRail
                ? t(language, '隐藏大纲', 'Hide outline')
                : t(language, '显示大纲', 'Show outline')}
            </button>
            <span>
              {docStats.words} {t(language, '词', 'words')} · {docStats.chars}{' '}
              {t(language, '字符', 'chars')}
            </span>
            <span
              style={{
                color: compiledClean ? '#188038' : 'var(--gd-ink-muted)',
              }}
            >
              {compiledClean
                ? t(language, 'Spec IR 就绪', 'Spec IR Ready')
                : t(
                    language,
                    `${diagnostics.length} 项校验提示`,
                    `${diagnostics.length} diagnostics`,
                  )}
            </span>
          </div>
          <div className="sd-toolbar-row">
            {remotePeers.map(c => (
              <span
                key={c.clientId}
                style={{fontSize: 10.5, color: 'var(--gd-ink-muted)'}}
                title={c.name}
              >
                <span aria-hidden="true" style={{color: c.color}}>
                  ●
                </span>{' '}
                {c.name}
              </span>
            ))}
          </div>
        </footer>

        {/* Share & Cloud Yjs Room Modal */}
        {showShareModal ? (
          <div
            className="gdocs-modal-backdrop"
            onClick={() => setShowShareModal(false)}
          >
            <div
              className="gdocs-modal-card"
              data-testid="gdocs-share-modal"
              onClick={e => e.stopPropagation()}
            >
              <div className="sd-doc-section-head">
                <strong style={{fontSize: 15}}>
                  {t(
                    language,
                    `共享 "${titleDraft}" & 云端 Yjs 协同`,
                    `Share "${titleDraft}" & Cloud Yjs Sync`,
                  )}
                </strong>
                <button
                  type="button"
                  className="sd-btn"
                  onClick={() => setShowShareModal(false)}
                >
                  <CdsIcon name="X" size="xs" />
                </button>
              </div>

              <div style={{fontSize: 12, color: 'var(--gd-ink-muted)'}}>
                {t(
                  language,
                  '本地与局域网多个客户端 / Agent 会通过 Yjs CRDT WebSocket 实时同步编辑，亦可填入任意公网云端 Yjs / Hocuspocus 中继地址实现跨地域云端协同。',
                  'Co-authors sync live via Yjs CRDT WebSockets locally or across any cloud Hocuspocus / Yjs relay server (wss://).',
                )}
              </div>

              <label
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  fontSize: 12,
                }}
              >
                <strong>
                  {t(
                    language,
                    '本机 Yjs WebSocket 端点',
                    'Local Yjs WebSocket Room',
                  )}
                </strong>
                <input
                  type="text"
                  readOnly
                  className="sd-input"
                  value={localWsUrl || `ws://127.0.0.1/ws/yjs/${doc.sessionId}`}
                />
              </label>

              <label
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  fontSize: 12,
                }}
              >
                <strong>
                  {t(
                    language,
                    '云端协同 WebSocket 地址（可选，留空用本机房）',
                    'Cloud Yjs / Hocuspocus Relay URL (optional)',
                  )}
                </strong>
                <input
                  type="url"
                  className="sd-input"
                  value={cloudUrlDraft}
                  onChange={e => setCloudUrlDraft(e.target.value)}
                  placeholder="wss://collab.example.com/yjs/my-design-doc"
                />
              </label>

              <label className="sd-doc-participant-name">
                {t(language, '我的协作显示名', 'My display name')}
                <input
                  maxLength={64}
                  value={displayName}
                  placeholder={localName}
                  onChange={event => {
                    setDisplayName(event.target.value);
                    window.localStorage.setItem(
                      'gdocs:participant',
                      event.target.value,
                    );
                  }}
                />
              </label>
              <div className="sd-doc-section-head">
                <span className="sd-pill">
                  {t(language, '当前连接节点：', 'Connected peers:')}{' '}
                  {remotePeers.length}
                </span>
                <div className="sd-toolbar-row">
                  <button
                    type="button"
                    className="sd-btn"
                    onClick={() => {
                      setCloudUrlDraft('');
                      setCloudWsUrl('');
                      try {
                        window.localStorage.removeItem('gdocs:cloudWsUrl:v1');
                      } catch {
                        // ignore
                      }
                      setShowShareModal(false);
                    }}
                  >
                    {t(language, '切回本机房', 'Use Local Room')}
                  </button>
                  <button
                    type="button"
                    className="sd-btn is-primary"
                    onClick={() => {
                      const clean = cloudUrlDraft.trim();
                      setCloudWsUrl(clean);
                      try {
                        if (clean) {
                          window.localStorage.setItem(
                            'gdocs:cloudWsUrl:v1',
                            clean,
                          );
                        } else {
                          window.localStorage.removeItem('gdocs:cloudWsUrl:v1');
                        }
                      } catch {
                        // ignore
                      }
                      setShowShareModal(false);
                    }}
                  >
                    {t(language, '保存并重连', 'Save & Connect')}
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {/* Word Count Modal */}
        {showWordCountModal ? (
          <div
            className="gdocs-modal-backdrop"
            onClick={() => setShowWordCountModal(false)}
          >
            <div
              className="gdocs-modal-card"
              onClick={e => e.stopPropagation()}
            >
              <strong style={{fontSize: 15}}>
                {t(language, '字数统计', 'Word count')}
              </strong>
              <div style={{fontSize: 13, lineHeight: '22px'}}>
                <div>
                  {t(language, '词数：', 'Words:')}{' '}
                  <strong>{docStats.words}</strong>
                </div>
                <div>
                  {t(language, '字符数：', 'Characters:')}{' '}
                  <strong>{docStats.chars}</strong>
                </div>
                <div>
                  {t(language, '段落大纲数：', 'Headings:')}{' '}
                  <strong>{outlineHeadings.length}</strong>
                </div>
              </div>
              <button
                type="button"
                className="sd-btn is-primary"
                style={{alignSelf: 'flex-end'}}
                onClick={() => setShowWordCountModal(false)}
              >
                {t(language, '确定', 'OK')}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
