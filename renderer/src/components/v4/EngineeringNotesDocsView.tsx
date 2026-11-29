import {QuickChatToolbarSlot} from './QuickChatToolbarSlot.tsx';
import {useEffect, useMemo, useState, type ReactElement} from 'react';
import type {
  NoteKind,
  WorkspaceNoteRecord,
} from '../../../../src/shared/workspace-suite-types.ts';
import {
  createNote,
  deleteNote,
  fetchNotes,
  updateNote,
} from '../../api/workspace-suite-client.ts';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface EngineeringNotesDocsViewProps {
  readonly onQuickChatRecordChange?: (
    record: {readonly id: string; readonly title: string} | null,
  ) => void;
  readonly mode: 'notes' | 'documents';
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly onBackToChat: () => void;
  readonly noteId?: string;
  readonly onOpenMeeting?: (id: string) => void;
}

const NOTE_TABS: readonly {
  readonly id: 'all' | NoteKind;
  readonly zh: string;
  readonly en: string;
}[] = [
  {id: 'all', zh: '全部', en: 'All'},
  {id: 'manual', zh: '手动笔记', en: 'Manual'},
  {id: 'ai_spec', zh: 'AI 规格', en: 'AI Spec'},
  {id: 'meeting_minutes', zh: '会议纪要', en: 'Meeting Minutes'},
  {id: 'adr', zh: '决策 ADR', en: 'ADR'},
  {id: 'document', zh: '正式文档', en: 'Documents'},
];

export function EngineeringNotesDocsView({
  mode,
  language,
  theme,
  onBackToChat,
  noteId,
  onOpenMeeting,
  onQuickChatRecordChange,
}: EngineeringNotesDocsViewProps): ReactElement {
  const [notes, setNotes] = useState<WorkspaceNoteRecord[]>([]);
  const [activeKind, setActiveKind] = useState<'all' | NoteKind>(
    mode === 'documents' ? 'document' : 'all',
  );
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(noteId ?? null);
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setActiveKind(mode === 'documents' ? 'document' : 'all');
  }, [mode]);

  const loadNotes = async (selectId?: string): Promise<void> => {
    const res = await fetchNotes({
      kind: activeKind === 'all' ? undefined : activeKind,
      q: query.trim() || undefined,
    });
    setNotes(res.notes);
    const next = selectId ?? selectedId ?? res.notes[0]?.id ?? null;
    const found =
      res.notes.find(n => n.id === next) ??
      (next === noteId ? null : res.notes[0]) ??
      null;
    if (found) {
      setSelectedId(found.id);
      setEditTitle(found.title);
      setEditContent(found.contentMarkdown);
    } else {
      setSelectedId(null);
      setEditTitle('');
      setEditContent('');
    }
  };

  useEffect(() => {
    void loadNotes();
  }, [activeKind, query]);

  const selectedNote = useMemo(
    () => notes.find(n => n.id === selectedId) ?? null,
    [notes, selectedId],
  );
  useEffect(() => {
    onQuickChatRecordChange?.(selectedNote);
    return () => onQuickChatRecordChange?.(null);
  }, [onQuickChatRecordChange, selectedNote]);

  const handleSelect = (n: WorkspaceNoteRecord): void => {
    setSelectedId(n.id);
    setEditTitle(n.title);
    setEditContent(n.contentMarkdown);
  };

  const handleCreate = async (): Promise<void> => {
    const isDoc = mode === 'documents' || activeKind === 'document';
    const res = await createNote({
      title: isDoc
        ? t(language, '新建工程规格文档', 'Untitled Engineering Spec Document')
        : t(language, '新建工程笔记', 'Untitled Engineering Note'),
      kind: isDoc ? 'document' : activeKind === 'all' ? 'manual' : activeKind,
      docFormat: isDoc ? 'spec' : 'markdown',
      contentMarkdown:
        '# Summary\n\n- Context:\n- Decision:\n- Verification:\n',
      authorName: 'Engineer',
      vendorBrand: 'human',
      tags: isDoc ? ['Spec'] : ['Note'],
    });
    await loadNotes(res.note.id);
  };

  const handleSave = async (): Promise<void> => {
    if (!selectedNote) return;
    setSaving(true);
    try {
      const res = await updateNote(selectedNote.id, {
        title: editTitle.trim() || selectedNote.title,
        contentMarkdown: editContent,
      });
      setNotes(prev => prev.map(n => (n.id === res.note.id ? res.note : n)));
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePin = async (): Promise<void> => {
    if (!selectedNote) return;
    const res = await updateNote(selectedNote.id, {
      pinned: !selectedNote.pinned,
    });
    setNotes(prev => prev.map(n => (n.id === res.note.id ? res.note : n)));
  };

  const handleDelete = async (): Promise<void> => {
    if (!selectedNote) return;
    await deleteNote(selectedNote.id);
    await loadNotes();
  };

  return (
    <section className="suite-page" data-testid={`engineering-${mode}-view`}>
      <header className="suite-header">
        <div style={{display: 'flex', alignItems: 'center', gap: 10}}>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={onBackToChat}
          >
            <CdsIcon name="ArrowLeft" size="xs" />
            <span>{t(language, '主对话', 'Agents')}</span>
          </button>
          <strong style={{fontSize: 15}}>
            {mode === 'documents'
              ? t(language, '工程文档库 Documents', 'Engineering Documents')
              : t(language, '结构化笔记与 ADR 库', 'Engineering Notes & ADRs')}
          </strong>
        </div>

        <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
          <QuickChatToolbarSlot />
          <input
            type="search"
            className="suite-input"
            placeholder={t(
              language,
              '全文检索标题、内容或标签…',
              'Search titles, content, tags…',
            )}
            value={query}
            onChange={e => setQuery(e.target.value)}
            style={{width: 220}}
          />
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            data-testid="notes-new-btn"
            onClick={() => void handleCreate()}
          >
            +{' '}
            {mode === 'documents'
              ? t(language, '新建文档', 'New Document')
              : t(language, '新建笔记', 'New Note')}
          </button>
        </div>
      </header>

      <div className="suite-subbar">
        <div style={{display: 'flex', gap: 4, flexWrap: 'wrap'}}>
          {NOTE_TABS.map(tab => (
            <button
              key={tab.id}
              type="button"
              className={`suite-tab-btn ${activeKind === tab.id ? 'is-active' : ''}`}
              onClick={() => setActiveKind(tab.id)}
            >
              {language === 'zh-CN' ? tab.zh : tab.en}
            </button>
          ))}
        </div>
        <span style={{fontSize: 11.5, color: 'var(--cds-ink-muted)'}}>
          {notes.length} {t(language, '条持久化记录', 'persisted records')}
        </span>
      </div>

      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'grid',
          gridTemplateColumns: '310px minmax(0, 1fr)',
        }}
      >
        {/* List */}
        <aside
          style={{
            borderRight: '1px solid var(--cds-hairline)',
            background: 'var(--cds-surface-0)',
            overflowY: 'auto',
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 7,
          }}
        >
          {notes.map(n => {
            const active = n.id === selectedId;
            return (
              <button
                key={n.id}
                type="button"
                onClick={() => handleSelect(n)}
                className="suite-card"
                style={{
                  padding: '10px 12px',
                  textAlign: 'left',
                  cursor: 'pointer',
                  borderColor: active
                    ? 'var(--cds-accent)'
                    : 'var(--cds-hairline)',
                  background: active ? 'var(--cds-surface-1)' : 'transparent',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                  }}
                >
                  <span className="suite-pill" style={{fontSize: 10}}>
                    {n.pinned ? '📌 ' : ''}
                    {n.kind}
                  </span>
                  <span
                    style={{
                      fontSize: 10.5,
                      color: 'var(--cds-ink-muted)',
                      fontFamily: 'var(--mp-font-mono)',
                    }}
                  >
                    {n.fileSizeLabel}
                  </span>
                </div>
                <div
                  style={{
                    fontSize: 12.6,
                    fontWeight: 600,
                    marginTop: 5,
                    lineHeight: 1.35,
                  }}
                >
                  {n.title}
                </div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    marginTop: 6,
                    fontSize: 11,
                    color: 'var(--cds-ink-muted)',
                  }}
                >
                  <AgentBrandIcon
                    kernelId={normalizeVendorBrand(n.vendorBrand)}
                    theme={theme}
                    size={13}
                  />
                  <span>{n.authorName}</span>
                  <span>·</span>
                  <span>{n.workflowLabel}</span>
                </div>
              </button>
            );
          })}
        </aside>

        {/* Markdown Editor */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
            background: 'var(--cds-surface-1)',
          }}
        >
          {selectedNote ? (
            <>
              <div
                style={{
                  padding: '12px 20px',
                  borderBottom: '1px solid var(--cds-hairline)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <input
                  type="text"
                  value={editTitle}
                  onChange={e => setEditTitle(e.target.value)}
                  style={{
                    flex: 1,
                    border: 0,
                    background: 'transparent',
                    fontSize: 16,
                    fontWeight: 650,
                    color: 'var(--cds-ink)',
                    outline: 'none',
                  }}
                />
                <div style={{display: 'flex', gap: 6}}>
                  {selectedNote.meetingId && onOpenMeeting ? (
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      data-testid="note-source-meeting"
                      onClick={() => onOpenMeeting(selectedNote.meetingId!)}
                    >
                      {t(language, '打开来源会议', 'Open source meeting')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="cds-btn is-sm"
                    onClick={() => void handleTogglePin()}
                  >
                    {selectedNote.pinned
                      ? t(language, '取消置顶', 'Unpin')
                      : t(language, '置顶', 'Pin')}
                  </button>
                  <button
                    type="button"
                    className="cds-btn is-sm is-primary"
                    disabled={saving}
                    onClick={() => void handleSave()}
                  >
                    {saving
                      ? t(language, '保存中…', 'Saving…')
                      : t(language, '保存', 'Save')}
                  </button>
                  <button
                    type="button"
                    className="cds-btn is-sm is-danger"
                    onClick={() => void handleDelete()}
                  >
                    {t(language, '删除', 'Delete')}
                  </button>
                </div>
              </div>

              <div
                style={{
                  padding: '8px 20px',
                  borderBottom: '1px solid var(--cds-hairline)',
                  background: 'var(--cds-surface-0)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  flexWrap: 'wrap',
                  fontSize: 11.5,
                  color: 'var(--cds-ink-muted)',
                }}
              >
                <AgentBrandIcon
                  kernelId={normalizeVendorBrand(selectedNote.vendorBrand)}
                  theme={theme}
                  size={14}
                />
                <span>{selectedNote.authorName}</span>
                <span>·</span>
                <span>{selectedNote.workflowLabel}</span>
                {selectedNote.tags.map(tag => (
                  <span key={tag} className="suite-pill">
                    #{tag}
                  </span>
                ))}
              </div>

              <textarea
                value={editContent}
                onChange={e => setEditContent(e.target.value)}
                onBlur={() => void handleSave()}
                style={{
                  flex: 1,
                  width: '100%',
                  border: 0,
                  resize: 'none',
                  padding: '18px 22px',
                  background: 'var(--cds-surface-1)',
                  color: 'var(--cds-ink)',
                  fontSize: 13.5,
                  lineHeight: 1.7,
                  fontFamily: 'var(--mp-font-mono)',
                  outline: 'none',
                }}
              />
            </>
          ) : (
            <div
              style={{
                flex: 1,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--cds-ink-muted)',
              }}
            >
              {t(
                language,
                '选择或新建一篇工程笔记 / 规格文档',
                'Select or create a note or document.',
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
