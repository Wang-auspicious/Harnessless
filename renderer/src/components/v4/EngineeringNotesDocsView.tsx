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
import {v4Fetch} from '../../api/v4-client.ts';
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

interface OpenSpecPackageSummary {
  readonly changeId: string;
  readonly ok: boolean;
  readonly documents: readonly {
    readonly docType: string;
    readonly fileName: string;
    readonly frontmatter: {
      readonly status?: string;
      readonly env?: string;
      readonly spec_version?: string;
    };
  }[];
  readonly taskTree: readonly {
    readonly id: string;
    readonly phase: string;
    readonly title: string;
    readonly done: boolean;
  }[];
  readonly issues: readonly {readonly message: string}[];
}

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
  const [openSpecChanges, setOpenSpecChanges] = useState<
    OpenSpecPackageSummary[]
  >([]);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [verifyFeedback, setVerifyFeedback] = useState<Record<string, string>>(
    {},
  );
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

  useEffect(() => {
    if (mode !== 'documents') return;
    let active = true;
    void v4Fetch<{changes: OpenSpecPackageSummary[]}>(
      '/api/v4/openspec/changes',
    )
      .then(res => {
        if (active) setOpenSpecChanges(res.changes ?? []);
      })
      .catch(() => {
        if (active) setOpenSpecChanges([]);
      });
    return () => {
      active = false;
    };
  }, [mode]);

  const handleRunOpenSpecVerify = async (changeId: string): Promise<void> => {
    setVerifyingId(changeId);
    try {
      const res = await v4Fetch<{
        report: {ok: boolean; feedback?: {summary: string} | null};
      }>(
        `/api/v4/openspec/changes/${encodeURIComponent(changeId)}/verify-runtime`,
        {
          method: 'POST',
          body: {},
        },
      );
      setVerifyFeedback(prev => ({
        ...prev,
        [changeId]: res.report.ok
          ? t(
              language,
              '部署实测验收通过',
              'Deployed runtime verification passed',
            )
          : (res.report.feedback?.summary ??
            t(language, '部署实测失败，已回流诊断', 'Verification failed')),
      }));
    } catch (err) {
      setVerifyFeedback(prev => ({
        ...prev,
        [changeId]: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      setVerifyingId(null);
    }
  };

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

  const [viewMode, setViewMode] = useState<'table' | 'split'>('table');

  const handleDelete = async (): Promise<void> => {
    if (!selectedNote) return;
    await deleteNote(selectedNote.id);
    await loadNotes();
  };

  const countByKind = (kind: string): number =>
    kind === 'all' ? notes.length : notes.filter(n => n.kind === kind).length;

  return (
    <section
      className="suite-page ws-table-page"
      data-testid={`engineering-${mode}-view`}
    >
      <header className="suite-header">
        <div className="ws-page-title-group">
          <button
            type="button"
            className="ws-back-icon-btn"
            title={t(language, '返回主对话', 'Back to Master Agent')}
            onClick={onBackToChat}
          >
            <CdsIcon
              name={mode === 'documents' ? 'FolderOpen' : 'Document'}
              size="small"
            />
          </button>
          <h1>
            {mode === 'documents'
              ? t(language, '规格文档库', 'Documents')
              : t(language, '笔记与 ADR', 'Notes')}
          </h1>
        </div>

        <div className="suite-quick-actions">
          <QuickChatToolbarSlot />
        </div>
      </header>

      <div className="suite-subbar">
        <div className="ws-subbar-tabs">
          {NOTE_TABS.map(tab => (
            <button
              key={tab.id}
              type="button"
              className={`suite-tab-btn ${activeKind === tab.id ? 'is-active' : ''}`}
              onClick={() => setActiveKind(tab.id)}
            >
              <span>{language === 'zh-CN' ? tab.zh : tab.en}</span>
              <span className="ws-tab-count">{countByKind(tab.id)}</span>
            </button>
          ))}
        </div>

        <div className="ws-subbar-right">
          <label className="wb-search ws-subbar-search">
            <CdsIcon name="Search" size="xs" />
            <input
              type="search"
              placeholder={t(
                language,
                mode === 'documents' ? '搜索文档…' : '搜索笔记…',
                mode === 'documents' ? 'Search documents…' : 'Search notes…',
              )}
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </label>
          <div className="ws-seg-toggle" role="group">
            <button
              type="button"
              className={viewMode === 'table' ? 'is-active' : ''}
              title={t(language, '表格视图', 'Table view')}
              onClick={() => setViewMode('table')}
            >
              <CdsIcon name="Tasks" size="xs" />
            </button>
            <button
              type="button"
              className={viewMode === 'split' ? 'is-active' : ''}
              title={t(language, '分栏编辑', 'Split view')}
              onClick={() => setViewMode('split')}
            >
              <CdsIcon name="Document" size="xs" />
            </button>
          </div>
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            data-testid="notes-new-btn"
            onClick={() => {
              setViewMode('split');
              void handleCreate();
            }}
          >
            +{' '}
            {mode === 'documents'
              ? t(language, '新建文档', 'New Document')
              : t(language, '新建笔记', 'New Note')}
          </button>
        </div>
      </div>

      {mode === 'documents' && openSpecChanges.length > 0 ? (
        <section
          className="ws-openspec-section"
          data-testid="openspec-packages-section"
        >
          <div className="ws-openspec-head">
            <h2>
              {t(
                language,
                'OpenSpec 工程规格包（Requirement / Spec / Tasks Tree / Test Env）',
                'OpenSpec Packages (Requirement / Spec / Tasks Tree / Test Env)',
              )}
            </h2>
          </div>
          <div className="ws-openspec-grid">
            {openSpecChanges.map(pkg => {
              const fm = pkg.documents[0]?.frontmatter;
              const doneTasks = pkg.taskTree.filter(tk => tk.done).length;
              return (
                <article key={pkg.changeId} className="ws-openspec-card">
                  <div className="ws-openspec-card-top">
                    <strong>{pkg.changeId}</strong>
                    <span
                      className={`suite-pill ${pkg.ok ? 'is-ok' : 'is-danger'}`}
                    >
                      {pkg.ok
                        ? t(language, '状态一致性通过', 'Pre-flight OK')
                        : t(
                            language,
                            `状态漂移 (${pkg.issues.length})`,
                            `Drift (${pkg.issues.length})`,
                          )}
                    </span>
                  </div>
                  <div className="ws-openspec-meta">
                    {fm?.status ? (
                      <span className="suite-pill">status: {fm.status}</span>
                    ) : null}
                    {fm?.spec_version ? (
                      <span className="suite-pill">{fm.spec_version}</span>
                    ) : null}
                    {fm?.env ? (
                      <span className="suite-pill">env: {fm.env}</span>
                    ) : null}
                  </div>
                  <div className="ws-openspec-docs">
                    {pkg.documents.map(doc => (
                      <div key={doc.fileName} className="ws-openspec-doc-chip">
                        <code>{doc.fileName}</code>
                        <span>{doc.frontmatter.status ?? 'draft'}</span>
                      </div>
                    ))}
                  </div>
                  {pkg.taskTree.length > 0 ? (
                    <div className="ws-openspec-tasks">
                      {pkg.taskTree.slice(0, 4).map(tk => (
                        <div key={tk.id} className="ws-openspec-task-row">
                          <span>{tk.done ? '✓' : '○'}</span>
                          <code>{tk.id}</code>
                          <span>{tk.title}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  <div className="ws-openspec-actions">
                    <span className="ws-subbar-stat">
                      {doneTasks}/{pkg.taskTree.length}{' '}
                      {t(language, '层级任务', 'tasks')}
                      {verifyFeedback[pkg.changeId]
                        ? ` · ${verifyFeedback[pkg.changeId]}`
                        : ''}
                    </span>
                    <button
                      type="button"
                      className="cds-btn is-sm is-primary"
                      disabled={verifyingId === pkg.changeId}
                      onClick={() => void handleRunOpenSpecVerify(pkg.changeId)}
                    >
                      {verifyingId === pkg.changeId
                        ? t(language, '实测运行中…', 'Verifying…')
                        : t(language, '部署实测验收', 'Run E2E Verify')}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      ) : null}

      {viewMode === 'table' ? (
        <div className="ws-sheet-wrap">
          {notes.length === 0 ? (
            <div className="ws-sheet-empty">
              {t(
                language,
                '暂无持久化记录，点击右上角「新建」创建第一篇文档或笔记。',
                'No persisted records yet. Click New to create the first entry.',
              )}
            </div>
          ) : (
            <table className="ws-sheet-table">
              <thead>
                <tr>
                  <th className="ws-col-idx">#</th>
                  <th>
                    {mode === 'documents'
                      ? t(language, '文档名称', 'Document')
                      : t(language, '笔记标题', 'Note')}
                  </th>
                  <th>{t(language, '所属工程', 'Project')}</th>
                  <th>{t(language, '分类 / 关联', 'Type')}</th>
                  <th>{t(language, '内容摘要', 'Content')}</th>
                  <th>{t(language, '作者 Agent', 'Written by')}</th>
                </tr>
              </thead>
              <tbody>
                {notes.map((n, idx) => (
                  <tr
                    key={n.id}
                    className={n.id === selectedId ? 'is-selected' : ''}
                    onClick={() => {
                      handleSelect(n);
                      setViewMode('split');
                    }}
                  >
                    <td className="ws-col-idx">{idx + 1}</td>
                    <td className="ws-col-title">
                      <span className="ws-sheet-title-cell">
                        <CdsIcon
                          name={
                            n.kind === 'ai_spec'
                              ? 'Sparkle'
                              : mode === 'documents'
                                ? 'FolderOpen'
                                : 'Document'
                          }
                          size="xs"
                        />
                        <span>{n.title}</span>
                      </span>
                    </td>
                    <td>
                      <span className="ws-sheet-project-cell">
                        <span className="ws-entity-swatch" aria-hidden="true" />
                        <span>{n.workflowLabel}</span>
                      </span>
                    </td>
                    <td>
                      <span className="ws-sheet-kind">
                        {n.pinned ? '★ ' : ''}
                        {n.kind}
                      </span>
                    </td>
                    <td className="ws-col-preview">
                      {n.contentMarkdown.replace(/\s+/g, ' ').slice(0, 96)}
                    </td>
                    <td>
                      <span className="ws-sheet-author-cell">
                        <span className="ws-agent-circle-avatar is-xs">
                          <AgentBrandIcon
                            kernelId={normalizeVendorBrand(n.vendorBrand)}
                            theme={theme}
                            size={13}
                          />
                        </span>
                        <span>{n.authorName}</span>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <div className="ws-notes-split">
          <aside className="ws-notes-rail">
            {notes.map(n => {
              const active = n.id === selectedId;
              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => handleSelect(n)}
                  className={`ws-notes-rail-row ${active ? 'is-active' : ''}`}
                >
                  <div className="ws-notes-rail-top">
                    <span className="ws-sheet-kind">{n.kind}</span>
                    <span className="ws-notes-rail-size">
                      {n.fileSizeLabel}
                    </span>
                  </div>
                  <div className="ws-notes-rail-title">{n.title}</div>
                  <div className="ws-notes-rail-meta">
                    <span className="ws-agent-circle-avatar is-xs">
                      <AgentBrandIcon
                        kernelId={normalizeVendorBrand(n.vendorBrand)}
                        theme={theme}
                        size={12}
                      />
                    </span>
                    <span>{n.authorName}</span>
                    <span>·</span>
                    <span>{n.workflowLabel}</span>
                  </div>
                </button>
              );
            })}
          </aside>

          <div className="ws-notes-editor">
            {selectedNote ? (
              <>
                <div className="ws-notes-editor-bar">
                  <input
                    type="text"
                    className="ws-notes-title-input"
                    value={editTitle}
                    onChange={e => setEditTitle(e.target.value)}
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
                      className="cds-btn is-sm"
                      onClick={() => void handleDelete()}
                    >
                      {t(language, '删除', 'Delete')}
                    </button>
                  </div>
                </div>

                <div className="ws-notes-editor-meta">
                  <span className="ws-agent-circle-avatar is-xs">
                    <AgentBrandIcon
                      kernelId={normalizeVendorBrand(selectedNote.vendorBrand)}
                      theme={theme}
                      size={13}
                    />
                  </span>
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
                  className="ws-notes-textarea"
                  value={editContent}
                  onChange={e => setEditContent(e.target.value)}
                  onBlur={() => void handleSave()}
                />
              </>
            ) : (
              <div className="ws-sheet-empty">
                {t(
                  language,
                  '选择或新建一篇工程笔记 / 规格文档',
                  'Select or create a note or document.',
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
