import {forgeApi} from '../../api/client.ts';
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {openWorkspaceFile} from './workspace-file-navigation.ts';
import {ClaudeFileIcon} from './ClaudeFileIcon.tsx';
import type {PostAttachment} from '../../api/v4-types.ts';
import type {ConversationFileTarget} from '../../../../shared/conversation-files.ts';
import {
  artifactUrl,
  patchStats,
} from '../../../../shared/conversation-files.ts';
import {v4Api} from '../../api/v4-client.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import './conversation-files.css';

export interface FileReceipt {
  id: string;
  title: string;
  kind: 'published' | 'opened' | 'html' | 'text' | 'file';
  name: string;
  content?: string;
  path?: string;
  url?: string;
  patch?: string;
  added?: number;
  removed?: number;
}
export function fileReceipt(att: PostAttachment): FileReceipt | null {
  const publication = att.publication;
  const page = artifactUrl(publication?.url);
  const safeUrl = (raw?: string) => {
    try {
      const url = new URL(raw ?? '');
      return ['https:', 'http:'].includes(url.protocol) ? url.href : undefined;
    } catch {
      return undefined;
    }
  };
  if (
    publication &&
    page &&
    typeof publication.toolCallId === 'string' &&
    publication.toolCallId.trim() &&
    typeof publication.title === 'string' &&
    (publication.path === undefined || typeof publication.path === 'string')
  ) {
    return {
      id: page.id,
      kind: 'published',
      title: publication.title || att.title,
      name:
        publication.path?.replaceAll('\\', '/').split('/').pop() ||
        att.fileName ||
        att.title,
      url: page.url,
      path: publication.path,
      content: att.htmlContent ?? att.markdownContent,
      patch: publication.patch,
      added: publication.added,
      removed: publication.removed,
    };
  }
  if (
    att.kind === 'html_mockup' &&
    typeof att.htmlContent === 'string' &&
    att.htmlContent.length
  )
    return {
      id: att.id,
      kind: 'html',
      title: att.title,
      name: att.fileName || att.title,
      content: att.htmlContent,
    };
  if (
    (att.kind === 'markdown_doc' || att.kind === 'file') &&
    typeof att.markdownContent === 'string' &&
    att.markdownContent.length
  )
    return {
      id: att.id,
      kind: 'text',
      name: att.fileName || att.title,
      title: att.title,
      content: att.markdownContent,
    };
  const attachmentUrl = safeUrl(att.url ?? publication?.url);
  if (att.kind === 'file' && attachmentUrl)
    return {
      id: att.id,
      kind: 'file',
      name: att.fileName || att.title,
      title: att.title,
      url: attachmentUrl,
    };
  return null;
}

type SaveAttachment = (text: string) => Promise<void>;
interface FileContext {
  receipts: Map<string, FileReceipt>;
  resolve: (
    paths: string[],
  ) => Promise<Record<string, ConversationFileTarget | null>>;
  openFile: (target: ConversationFileTarget) => void;
  openReceipt: (item: FileReceipt, save?: SaveAttachment) => void;
  language: StudioLang;
}
const FileContext = createContext<FileContext | null>(null);
export const useConversationFiles = () => useContext(FileContext);

export function ConversationFiles({
  sessionId,
  threadId,
  attachments,
  language,
  children,
}: {
  sessionId?: string;
  threadId?: string;
  attachments: readonly PostAttachment[];
  language: StudioLang;
  children: ReactNode;
}) {
  const receipts = useMemo(
    () =>
      new Map(
        attachments.flatMap(att => {
          const rec = fileReceipt(att);
          return rec
            ? [
                [rec.id, rec],
                [att.id, rec],
              ]
            : [];
        }) as [string, FileReceipt][],
      ),
    [attachments],
  );
  const references = useRef(
    new Map<string, {target: ConversationFileTarget | null; checked: number}>(),
  );
  const resolve = useCallback(
    async (paths: string[]) => {
      const result: Record<string, ConversationFileTarget | null> = {};
      if (!sessionId) return result;
      const missing: string[] = [];
      for (const path of new Set(paths)) {
        const old = references.current.get(path);
        if (old && Date.now() - old.checked < (old.target ? 30000 : 800))
          result[path] = old.target;
        else missing.push(path);
      }
      const batches = await Promise.all(
        Array.from({length: Math.ceil(missing.length / 64)}, (_, i) =>
          v4Api.resolveConversationFiles(
            sessionId,
            missing.slice(i * 64, i * 64 + 64),
            threadId,
          ),
        ),
      );
      for (const batch of batches)
        for (const [path, target] of Object.entries(batch)) {
          result[path] = target;
          references.current.set(path, {target, checked: Date.now()});
        }
      return result;
    },
    [sessionId, threadId],
  );
  const openFile = useCallback(
    (target: ConversationFileTarget) => {
      if (sessionId) openWorkspaceFile({sessionId, threadId, ...target});
    },
    [sessionId, threadId],
  );
  const openReceipt = useCallback(
    (item: FileReceipt, save?: SaveAttachment) => {
      if (item.url) {
        void forgeApi.openExternal(item.url);
      } else if (item.path) {
        openFile({path: item.path});
      } else if (sessionId && item.content !== undefined) {
        openWorkspaceFile({
          sessionId,
          threadId,
          path: item.name,
          attachment: {
            id: item.id,
            content: item.content,
            format: item.kind === 'html' ? 'html' : 'text',
            save,
          },
        });
      }
    },
    [sessionId, threadId, openFile],
  );
  const ctx = useMemo(
    () => ({resolve, openFile, openReceipt, receipts, language}),
    [resolve, openFile, openReceipt, receipts, language],
  );
  return <FileContext.Provider value={ctx}>{children}</FileContext.Provider>;
}

export function DiffStat({added, removed}: {added?: number; removed?: number}) {
  return (
    <span dir="ltr" className="conversation-diff-stat">
      {typeof added === 'number' && <span className="is-add">+{added}</span>}
      {typeof removed === 'number' && (
        <span className="is-del">
          {'\u2212'}
          {removed}
        </span>
      )}
    </span>
  );
}
export function EditFileSummary({
  path,
  added,
  removed,
}: {
  path: string;
  added?: number;
  removed?: number;
}) {
  return (
    <>
      <span className="conversation-edit-name" title={path}>
        {path.replaceAll('\\', '/').split('/').pop()}
      </span>
      <DiffStat added={added} removed={removed} />
    </>
  );
}
export interface TurnEdit {
  path: string;
  patch?: string;
  added?: number;
  removed?: number;
  created?: boolean;
  overwrite?: boolean;
  runId?: string;
  bare: boolean;
}

function turnEdits(edits: readonly TurnEdit[]) {
  const files = new Map<string, TurnEdit>();
  for (const edit of edits) {
    const path = edit.path.replaceAll('\\', '/');
    const previous = files.get(path);
    const counts = edit.patch ? patchStats(edit.patch) : undefined;
    const added = edit.added ?? counts?.added;
    const removed = edit.removed ?? counts?.removed;
    if (!previous || edit.overwrite) {
      files.set(path, {
        ...edit,
        path,
        added,
        removed,
        created: previous?.created ?? edit.created,
      });
    } else {
      files.set(path, {
        ...previous,
        added:
          previous.added !== undefined && added !== undefined
            ? previous.added + added
            : undefined,
        removed:
          previous.removed !== undefined && removed !== undefined
            ? previous.removed + removed
            : undefined,
        patch:
          [previous.patch, edit.patch].filter(Boolean).join('\n') || undefined,
      });
    }
  }
  return [...files.values()];
}

function TurnEditsCard({
  edits,
  publication,
}: {
  edits: readonly TurnEdit[];
  publication?: FileReceipt;
}) {
  const ctx = useConversationFiles();
  const [expanded, setExpanded] = useState(false);
  if (!ctx || !edits.length) return null;
  const files = turnEdits(edits);
  const editRuns = new Set(edits.map((edit, index) => edit.runId ?? index));
  if (
    !publication &&
    files.length === 1 &&
    editRuns.size === 1 &&
    edits[0]!.bare
  )
    return null;
  const created = files.filter(file => file.created).length;
  const changed = created > 0 && created < files.length;
  const verb = changed
    ? t(ctx.language, '变更了', 'Changed')
    : created
      ? t(ctx.language, '创建了', 'Created')
      : t(ctx.language, '编辑了', 'Edited');
  const title =
    ctx.language === 'en'
      ? verb + (files.length === 1 ? ' a file' : ' ' + files.length + ' files')
      : verb + ' ' + files.length + ' 个文件';
  return (
    <section
      className="conversation-receipt"
      data-testid="conversation-file-receipt"
      data-receipt-kind={publication ? 'published' : 'edits'}
    >
      {publication ? (
        <header>
          <span className="conversation-publication-title">
            <CdsIcon name="Artifacts" size="sm" />
            {publication.title}
            <small>{t(ctx.language, '产物', 'Artifact')}</small>
          </span>
          <button
            type="button"
            className="conversation-receipt-open"
            onClick={() => ctx.openReceipt(publication)}
          >
            {t(ctx.language, '打开', 'Open')}
          </button>
        </header>
      ) : files.length > 1 ? (
        <header>{title}</header>
      ) : null}
      {(expanded ? files : files.slice(0, 2)).map(file => (
        <button
          type="button"
          key={file.path}
          title={file.path}
          className="conversation-receipt-file"
          onClick={() => ctx.openFile({path: file.path})}
        >
          <ClaudeFileIcon path={file.path} size={16} />
          <span>{file.path.split('/').at(-1)}</span>
          <DiffStat added={file.added} removed={file.removed} />
          <CdsIcon name="CaretRight" size="xs" />
        </button>
      ))}
      {files.length > 2 && (
        <button
          type="button"
          className="conversation-receipt-more"
          data-testid="turn-output-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded(value => !value)}
        >
          <span>
            {expanded
              ? t(ctx.language, '收起', 'Show less')
              : t(ctx.language, '显示更多', 'Show more')}
          </span>
          <CdsIcon name={expanded ? 'CaretUp' : 'CaretDown'} size="xs" />
        </button>
      )}
    </section>
  );
}

export function ConversationFileReceipts({
  attachments,
  publications = attachments,
  edits = [],
  settled = true,
  save,
}: {
  attachments: readonly PostAttachment[];
  publications?: readonly PostAttachment[];
  edits?: readonly TurnEdit[];
  settled?: boolean;
  save?: (id: string, text: string) => Promise<void>;
}) {
  const ctx = useConversationFiles();
  if (!ctx) return null;
  const files = attachments.flatMap(att => {
    const item = fileReceipt(att);
    return item && item.kind !== 'published' ? [{att, item}] : [];
  });
  const page =
    publications
      .map(fileReceipt)
      .reverse()
      .find(item => item?.kind === 'published') ?? undefined;
  return (
    <>
      {files.length > 0 && (
        <div className="conversation-attachments">
          {files.map(({att, item}) => (
            <button
              type="button"
              key={att.id}
              className="conversation-attachment-link"
              onClick={() =>
                ctx.openReceipt(
                  item,
                  save && item.kind === 'html'
                    ? text => save(att.id, text)
                    : undefined,
                )
              }
            >
              <ClaudeFileIcon path={item.name} size={16} />
              <span>{item.name}</span>
            </button>
          ))}
        </div>
      )}
      {settled && <TurnEditsCard edits={edits} publication={page} />}
    </>
  );
}

export function ArtifactReferenceCard({
  id,
  receipt,
}: {
  id?: string;
  receipt?: FileReceipt;
}) {
  const ctx = useConversationFiles();
  const rec = receipt ?? (id ? ctx?.receipts.get(id) : undefined);
  if (!ctx || !rec || (rec.kind !== 'published' && rec.kind !== 'opened'))
    return null;
  return (
    <button
      type="button"
      className="conversation-artifact-card"
      aria-label={t(
        ctx.language,
        '打开产物 ' + rec.title,
        'Open artifact ' + rec.title,
      )}
      onClick={() => ctx.openReceipt(rec)}
    >
      <CdsIcon name="Artifacts" size="sm" />
      <span>{rec.title}</span>
      <small>
        {rec.kind === 'opened'
          ? t(ctx.language, '已打开', 'Opened')
          : t(ctx.language, '已发布', 'Published')}
      </small>
      <CdsIcon name="CaretRight" size="xs" />
    </button>
  );
}
