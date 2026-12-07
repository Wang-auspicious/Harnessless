import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
} from 'react';
import type {ConsistencyGateReport} from '../../../../main/spec-workflow/doc-consistency-gate.ts';
import type {
  ProjectDocEntry,
  ProjectDocGroupId,
  ProjectDocReadPayload,
  ProjectDocsTreePayload,
} from '../../../../main/spec-workflow/project-docs-workspace.ts';
import type {ParsedTasksMdResult} from '../../../../main/orchestration/spec-task-graph.ts';
import {v4Fetch} from '../../api/v4-client.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {MpMarkdown} from './MpMarkdown.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import './project-docs-split.css';

interface BoardCardItem {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly title: string;
  readonly body: string;
  readonly tone?: string;
}

interface ParsedBoardFile {
  readonly title: string;
  readonly revision: number;
  readonly nodes: readonly BoardCardItem[];
}

export interface ProjectDocsSplitPaneProps {
  readonly workspacePath: string;
  readonly language: StudioLang;
  readonly initialPath?: string | null;
  readonly onOpenFlowWithTasks?: (parsed: ParsedTasksMdResult) => void;
  readonly onConsistencyChange?: (status: {
    readonly ok: boolean;
    readonly staleCount: number;
    readonly summary: string;
  }) => void;
}

const GROUP_META: readonly {
  readonly id: ProjectDocGroupId;
  readonly zh: string;
  readonly en: string;
}[] = [
  {id: 'baseline', zh: '项目基线', en: 'Baseline'},
  {id: 'changes', zh: '变更规格包', en: 'Changes'},
  {id: 'specs', zh: '规格与文档', en: 'Specs & Docs'},
  {id: 'boards', zh: '工程白板 (.board)', en: 'Boards (.board)'},
];

function parseBoardJson(raw: string, fallbackTitle: string): ParsedBoardFile {
  try {
    const obj = JSON.parse(raw) as Partial<ParsedBoardFile>;
    return {
      title: typeof obj.title === 'string' ? obj.title : fallbackTitle,
      revision: typeof obj.revision === 'number' ? obj.revision : 1,
      nodes: Array.isArray(obj.nodes) ? obj.nodes : [],
    };
  } catch {
    return {title: fallbackTitle, revision: 1, nodes: []};
  }
}

export function ProjectDocsSplitPane({
  workspacePath,
  language,
  initialPath = null,
  onOpenFlowWithTasks,
  onConsistencyChange,
}: ProjectDocsSplitPaneProps): ReactElement {
  const [tree, setTree] = useState<ProjectDocsTreePayload | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(initialPath);
  const [activeDoc, setActiveDoc] = useState<ProjectDocReadPayload | null>(
    null,
  );
  const [parsedTasks, setParsedTasks] = useState<ParsedTasksMdResult | null>(
    null,
  );
  const [mode, setMode] = useState<'preview' | 'edit'>('preview');
  const [draftContent, setDraftContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [creatingKind, setCreatingKind] = useState<'md' | 'board' | null>(null);
  const [newName, setNewName] = useState('');
  const [showGateDrawer, setShowGateDrawer] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [collapsedChangeIds, setCollapsedChangeIds] = useState<Set<string>>(
    () => new Set(),
  );

  const loadTree =
    useCallback(async (): Promise<ProjectDocsTreePayload | null> => {
      if (!workspacePath) return null;
      try {
        const data = await v4Fetch<ProjectDocsTreePayload>(
          `/api/v4/orchestration/docs/tree?workspacePath=${encodeURIComponent(workspacePath)}`,
        );
        setTree(data);
        onConsistencyChange?.({
          ok: data.overallConsistency.ok,
          staleCount: data.overallConsistency.staleCount,
          summary: data.overallConsistency.summary,
        });
        return data;
      } catch {
        return null;
      }
    }, [workspacePath, onConsistencyChange]);

  const openFile = useCallback(
    async (relPath: string): Promise<void> => {
      if (!workspacePath) return;
      setSelectedPath(relPath);
      try {
        const res = await v4Fetch<{
          doc: ProjectDocReadPayload;
          parsedTasks: ParsedTasksMdResult | null;
        }>(
          `/api/v4/orchestration/docs/read?workspacePath=${encodeURIComponent(workspacePath)}&path=${encodeURIComponent(relPath)}`,
        );
        setActiveDoc(res.doc);
        setDraftContent(res.doc.content);
        setParsedTasks(res.parsedTasks);
        setMode('preview');
      } catch {
        setActiveDoc(null);
      }
    },
    [workspacePath],
  );

  useEffect(() => {
    void loadTree().then(data => {
      if (!data) return;
      const target =
        initialPath ||
        data.docs.find(d => d.isStale)?.path ||
        data.docs.find(d => d.group === 'changes')?.path ||
        data.docs.find(d => d.group === 'baseline')?.path ||
        data.docs[0]?.path ||
        null;
      if (target) void openFile(target);
    });
  }, [loadTree, openFile, initialPath]);

  const handleSave = async (nextContent?: string): Promise<void> => {
    if (!activeDoc || saving) return;
    setSaving(true);
    try {
      const contentToWrite = nextContent ?? draftContent;
      const res = await v4Fetch<{
        doc: ProjectDocReadPayload;
        tree: ProjectDocsTreePayload;
      }>('/api/v4/orchestration/docs/write', {
        method: 'POST',
        body: JSON.stringify({
          workspacePath,
          path: activeDoc.path,
          content: contentToWrite,
        }),
      });
      setActiveDoc(res.doc);
      setDraftContent(res.doc.content);
      setTree(res.tree);
      onConsistencyChange?.({
        ok: res.tree.overallConsistency.ok,
        staleCount: res.tree.overallConsistency.staleCount,
        summary: res.tree.overallConsistency.summary,
      });
      setNotice(t(language, '已保存并完成一致性校验', 'Saved & checked'));
      window.setTimeout(() => setNotice(null), 2200);
    } finally {
      setSaving(false);
    }
  };

  const handleInitBaseline = async (): Promise<void> => {
    setSaving(true);
    try {
      const res = await v4Fetch<{
        created: string[];
        tree: ProjectDocsTreePayload;
      }>('/api/v4/orchestration/docs/init-baseline', {
        method: 'POST',
        body: JSON.stringify({workspacePath, subDir: 'docs'}),
      });
      setTree(res.tree);
      if (res.created[0]) {
        void openFile(res.created[0]);
      }
      setNotice(
        t(
          language,
          `已初始化 ${res.created.length} 份基线文档`,
          `Initialized ${res.created.length} baseline doc(s)`,
        ),
      );
      window.setTimeout(() => setNotice(null), 2500);
    } finally {
      setSaving(false);
    }
  };

  const handleCreateDoc = async (): Promise<void> => {
    const clean = newName.trim().replace(/[\\/]+/g, '-');
    if (!clean || !creatingKind) return;
    const relPath =
      creatingKind === 'board'
        ? `docs/boards/${clean.endsWith('.board') ? clean : `${clean}.board`}`
        : `docs/specs/${clean.endsWith('.md') ? clean : `${clean}.md`}`;
    const now = new Date().toISOString();
    const initialContent =
      creatingKind === 'board'
        ? undefined
        : `---\nid: doc-${clean.replace(/\.md$/i, '')}\nproject: ${tree?.projectName ?? 'Workspace'}\ntype: spec\nstatus: draft\nversion: 1.0.0\nupdated_at: ${now}\n---\n\n# ${clean.replace(/\.md$/i, '')}\n\n`;
    setSaving(true);
    try {
      const res = await v4Fetch<{
        doc: ProjectDocReadPayload;
        tree: ProjectDocsTreePayload;
      }>('/api/v4/orchestration/docs/write', {
        method: 'POST',
        body: JSON.stringify({
          workspacePath,
          path: relPath,
          title: clean,
          ...(initialContent !== undefined ? {content: initialContent} : {}),
        }),
      });
      setTree(res.tree);
      setCreatingKind(null);
      setNewName('');
      await openFile(res.doc.path);
      if (creatingKind === 'md') setMode('edit');
    } finally {
      setSaving(false);
    }
  };

  const groupedDocs = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const docs = (tree?.docs ?? []).filter(
      d =>
        !q ||
        d.name.toLowerCase().includes(q) ||
        d.path.toLowerCase().includes(q),
    );
    const map = new Map<ProjectDocGroupId, ProjectDocEntry[]>();
    for (const g of GROUP_META) map.set(g.id, []);
    for (const d of docs) {
      map.get(d.group)?.push(d);
    }
    return map;
  }, [tree, filterText]);

  const changeFolders = useMemo(() => {
    const changes = groupedDocs.get('changes') ?? [];
    const byChange = new Map<
      string,
      {
        readonly changeId: string;
        readonly docs: ProjectDocEntry[];
        readonly latestUpdatedAt: string;
        readonly hasStale: boolean;
      }
    >();
    for (const doc of changes) {
      const cid = doc.changeId || 'default';
      const existing = byChange.get(cid);
      if (!existing) {
        byChange.set(cid, {
          changeId: cid,
          docs: [doc],
          latestUpdatedAt: doc.updatedAt,
          hasStale: doc.isStale,
        });
      } else {
        existing.docs.push(doc);
        if (doc.updatedAt > existing.latestUpdatedAt) {
          byChange.set(cid, {
            ...existing,
            latestUpdatedAt: doc.updatedAt,
            hasStale: existing.hasStale || doc.isStale,
          });
        } else if (doc.isStale && !existing.hasStale) {
          byChange.set(cid, {...existing, hasStale: true});
        }
      }
    }
    return [...byChange.values()].sort((a, b) =>
      b.latestUpdatedAt.localeCompare(a.latestUpdatedAt),
    );
  }, [groupedDocs]);

  const activeBoard = useMemo(() => {
    if (!activeDoc?.isBoard) return null;
    return parseBoardJson(draftContent, activeDoc.name);
  }, [activeDoc, draftContent]);

  const handleAddBoardCard = (): void => {
    if (!activeBoard) return;
    const nextIdx = activeBoard.nodes.length + 1;
    const nextBoard: ParsedBoardFile = {
      ...activeBoard,
      revision: activeBoard.revision + 1,
      nodes: [
        ...activeBoard.nodes,
        {
          id: `card-${Date.now()}`,
          x: 60 + ((nextIdx - 1) % 3) * 210,
          y: 70 + Math.floor((nextIdx - 1) / 3) * 125,
          title: t(language, `模块节点 ${nextIdx}`, `Module ${nextIdx}`),
          body: t(
            language,
            '点击右上保存同步到项目 .board 文件。',
            'Click Save to persist to workspace .board.',
          ),
          tone: nextIdx % 2 === 0 ? 'violet' : 'emerald',
        },
      ],
    };
    const serialized = JSON.stringify(nextBoard, null, 2);
    setDraftContent(serialized);
    void handleSave(serialized);
  };

  const allIssues = useMemo(
    () =>
      (tree?.consistencyReports ?? []).flatMap((r: ConsistencyGateReport) =>
        r.issues.map(issue => ({...issue, changeDir: r.changeDir})),
      ),
    [tree],
  );

  return (
    <div className="pdocs-root" data-testid="project-docs-workspace">
      {/* Top Bar: Consistency Gate + Quick Create + Init Baseline */}
      <div className="pdocs-topbar">
        <div className="pdocs-topbar-left">
          <button
            type="button"
            className={`pdocs-gate-pill ${tree?.overallConsistency.ok === false ? 'is-stale' : 'is-ok'}`}
            data-testid="docs-consistency-pill"
            onClick={() => setShowGateDrawer(prev => !prev)}
          >
            <span className="pdocs-gate-dot" />
            <span>
              {tree?.overallConsistency.ok === false
                ? t(
                    language,
                    `一致性阻断 · ${tree.overallConsistency.staleCount} 失步 / ${tree.overallConsistency.errorCount} 错`,
                    `Gate blocked · ${tree.overallConsistency.staleCount} stale`,
                  )
                : t(language, '文档一致', 'Specs synced')}
            </span>
          </button>
          {notice ? <span className="pdocs-notice">{notice}</span> : null}
          {workspacePath ? (
            <span
              className="pdocs-workspace-path"
              title={workspacePath}
              style={{
                fontSize: '0.75rem',
                color: 'var(--muted-foreground)',
                maxWidth: '28rem',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {workspacePath}
            </span>
          ) : null}
        </div>

        <div className="pdocs-topbar-right">
          {(tree?.baselineMissing.length ?? 0) > 0 ? (
            <button
              type="button"
              className="pdocs-action-btn"
              data-testid="docs-init-baseline-btn"
              disabled={saving}
              onClick={() => void handleInitBaseline()}
            >
              {t(language, '初始化基线 MD', 'Init baseline')}
            </button>
          ) : null}
          <button
            type="button"
            className="pdocs-action-btn"
            data-testid="docs-new-md-btn"
            onClick={() => setCreatingKind('md')}
          >
            + MD
          </button>
          <button
            type="button"
            className="pdocs-action-btn"
            data-testid="docs-new-board-btn"
            onClick={() => setCreatingKind('board')}
          >
            + {t(language, '白板', 'Board')}
          </button>
        </div>
      </div>

      {creatingKind ? (
        <div className="pdocs-create-bar">
          <input
            type="text"
            className="pdocs-create-input"
            placeholder={
              creatingKind === 'board'
                ? t(
                    language,
                    '输入白板名称，如 architecture',
                    'Board name, e.g. architecture',
                  )
                : t(
                    language,
                    '输入文档名，如 auth-spec',
                    'Doc name, e.g. auth-spec',
                  )
            }
            value={newName}
            onChange={e => setNewName(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') void handleCreateDoc();
              if (e.key === 'Escape') setCreatingKind(null);
            }}
          />
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            disabled={!newName.trim() || saving}
            onClick={() => void handleCreateDoc()}
          >
            {t(language, '创建', 'Create')}
          </button>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={() => setCreatingKind(null)}
          >
            {t(language, '取消', 'Cancel')}
          </button>
        </div>
      ) : null}

      {showGateDrawer ? (
        <div
          className="pdocs-gate-drawer"
          data-testid="docs-consistency-drawer"
        >
          <div className="pdocs-gate-drawer-head">
            <strong>
              {t(language, '跨文档一致性检查明细', 'Consistency Gate Report')}
            </strong>
            <span>{tree?.overallConsistency.summary}</span>
          </div>
          {allIssues.length === 0 ? (
            <p className="pdocs-gate-empty">
              {t(
                language,
                '全部变更包版本血缘、需求覆盖与真实验收环境校验均已通过。',
                'All change packages passed version lineage, traceability, and real-env checks.',
              )}
            </p>
          ) : (
            <ul className="pdocs-gate-list">
              {allIssues.map((issue, i) => (
                <li
                  key={`${issue.code}-${i}`}
                  className={`is-${issue.severity}`}
                >
                  <span className="pdocs-issue-code">{issue.code}</span>
                  <span>
                    <strong>{issue.file}</strong>: {issue.message}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      {/* Main Split Body: Left Vault Tree + Right MD/Board Canvas */}
      <div className="pdocs-split">
        <aside className="pdocs-tree" data-testid="project-docs-tree">
          <input
            type="search"
            className="pdocs-tree-search"
            placeholder={t(
              language,
              '筛选项目文档...',
              'Filter project docs...',
            )}
            value={filterText}
            onChange={e => setFilterText(e.target.value)}
          />
          <div className="pdocs-tree-scroll">
            {GROUP_META.map(group => {
              const list = groupedDocs.get(group.id) ?? [];
              if (list.length === 0) return null;
              return (
                <div key={group.id} className="pdocs-tree-group">
                  <div className="pdocs-tree-group-head">
                    <span>{t(language, group.zh, group.en)}</span>
                    <small>{list.length}</small>
                  </div>
                  {group.id === 'changes'
                    ? changeFolders.map((folder, folderIdx) => {
                        const isCollapsed = collapsedChangeIds.has(
                          folder.changeId,
                        );
                        return (
                          <div
                            key={folder.changeId}
                            className="pdocs-change-folder"
                            data-testid={`project-change-folder-${folder.changeId}`}
                          >
                            <button
                              type="button"
                              className="pdocs-tree-item"
                              style={{
                                fontWeight: 600,
                                background:
                                  folderIdx === 0
                                    ? 'color-mix(in srgb, var(--accent) 45%, transparent)'
                                    : undefined,
                              }}
                              title={`docs/changes/${folder.changeId}/`}
                              onClick={() =>
                                setCollapsedChangeIds(prev => {
                                  const next = new Set(prev);
                                  if (next.has(folder.changeId)) {
                                    next.delete(folder.changeId);
                                  } else {
                                    next.add(folder.changeId);
                                  }
                                  return next;
                                })
                              }
                            >
                              <CdsIcon
                                name={isCollapsed ? 'CaretRight' : 'CaretDown'}
                                size="xs"
                              />
                              <span className="pdocs-tree-name">
                                {folder.changeId}
                              </span>
                              <span className="pdocs-ver-tag">
                                {folder.docs.length}
                              </span>
                            </button>
                            {!isCollapsed
                              ? folder.docs.map(doc => {
                                  const relSub = doc.path.replace(
                                    new RegExp(
                                      `^.*changes/${folder.changeId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`,
                                      'i',
                                    ),
                                    '',
                                  );
                                  return (
                                    <button
                                      key={doc.path}
                                      type="button"
                                      className={`pdocs-tree-item ${selectedPath === doc.path ? 'is-active' : ''}`}
                                      style={{paddingLeft: '1.35rem'}}
                                      data-testid={`project-doc-item-${doc.name}`}
                                      title={doc.path}
                                      onClick={() => void openFile(doc.path)}
                                    >
                                      <CdsIcon
                                        name={doc.isBoard ? 'Edit' : 'File'}
                                        size="xs"
                                      />
                                      <span className="pdocs-tree-name">
                                        {relSub || doc.name}
                                      </span>
                                      {doc.isStale ? (
                                        <span className="pdocs-stale-tag">
                                          STALE
                                        </span>
                                      ) : doc.version ? (
                                        <span className="pdocs-ver-tag">
                                          v{doc.version}
                                        </span>
                                      ) : null}
                                    </button>
                                  );
                                })
                              : null}
                          </div>
                        );
                      })
                    : list.map(doc => (
                        <button
                          key={doc.path}
                          type="button"
                          className={`pdocs-tree-item ${selectedPath === doc.path ? 'is-active' : ''}`}
                          data-testid={`project-doc-item-${doc.name}`}
                          title={doc.path}
                          onClick={() => void openFile(doc.path)}
                        >
                          <CdsIcon
                            name={doc.isBoard ? 'Edit' : 'File'}
                            size="xs"
                          />
                          <span className="pdocs-tree-name">{doc.name}</span>
                          {doc.isStale ? (
                            <span className="pdocs-stale-tag">STALE</span>
                          ) : doc.version ? (
                            <span className="pdocs-ver-tag">
                              v{doc.version}
                            </span>
                          ) : null}
                        </button>
                      ))}
                </div>
              );
            })}
          </div>
        </aside>

        <div className="pdocs-viewer">
          {!activeDoc ? (
            <div className="pdocs-empty">
              <p>
                {t(
                  language,
                  '从左侧选择项目 MD 文档或 .board 白板，边聊边同步维护。',
                  'Select a project Markdown doc or .board canvas from the vault tree.',
                )}
              </p>
            </div>
          ) : activeDoc.isBoard && activeBoard ? (
            <div
              className="pdocs-board-wrap"
              data-testid="project-board-canvas"
            >
              <div className="pdocs-doc-bar">
                <strong>{activeDoc.path}</strong>
                <button
                  type="button"
                  className="cds-btn is-sm is-primary"
                  onClick={handleAddBoardCard}
                >
                  + {t(language, '添加卡片', 'Add card')}
                </button>
              </div>
              <div className="pdocs-board-stage">
                {activeBoard.nodes.map(card => (
                  <div
                    key={card.id}
                    className={`pdocs-board-card tone-${card.tone ?? 'blue'}`}
                    style={{left: card.x, top: card.y}}
                  >
                    <strong>{card.title}</strong>
                    <p>{card.body}</p>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="pdocs-md-wrap">
              <div className="pdocs-doc-bar">
                <div className="pdocs-doc-path" title={activeDoc.path}>
                  <strong>{activeDoc.name}</strong>
                  <span>{activeDoc.path}</span>
                </div>
                <div className="pdocs-doc-actions">
                  {parsedTasks &&
                  parsedTasks.tasks.length > 0 &&
                  onOpenFlowWithTasks ? (
                    <button
                      type="button"
                      className="pdocs-flow-jump"
                      data-testid="docs-open-tasks-flow"
                      onClick={() => onOpenFlowWithTasks(parsedTasks)}
                    >
                      {t(
                        language,
                        `在 Flow 查看 (${parsedTasks.tasks.length}) ›`,
                        `View in Flow (${parsedTasks.tasks.length}) ›`,
                      )}
                    </button>
                  ) : null}
                  <div className="pdocs-seg">
                    <button
                      type="button"
                      className={`pdocs-seg-btn ${mode === 'preview' ? 'is-active' : ''}`}
                      onClick={() => setMode('preview')}
                    >
                      {t(language, '预览', 'Preview')}
                    </button>
                    <button
                      type="button"
                      className={`pdocs-seg-btn ${mode === 'edit' ? 'is-active' : ''}`}
                      onClick={() => setMode('edit')}
                    >
                      {t(language, '编辑', 'Edit')}
                    </button>
                  </div>
                  {mode === 'edit' ? (
                    <button
                      type="button"
                      className="cds-btn is-sm is-primary"
                      disabled={saving}
                      onClick={() => void handleSave()}
                    >
                      {t(language, '保存', 'Save')}
                    </button>
                  ) : null}
                </div>
              </div>

              {activeDoc.frontmatter && mode === 'preview' ? (
                <div
                  className="pdocs-fm-strip"
                  data-testid="docs-frontmatter-strip"
                >
                  {activeDoc.frontmatter.type ? (
                    <span className="pdocs-fm-pill">
                      type: {activeDoc.frontmatter.type}
                    </span>
                  ) : null}
                  {activeDoc.frontmatter.status ? (
                    <span className="pdocs-fm-pill">
                      status: {activeDoc.frontmatter.status}
                    </span>
                  ) : null}
                  {activeDoc.frontmatter.version ? (
                    <span className="pdocs-fm-pill">
                      v{activeDoc.frontmatter.version}
                    </span>
                  ) : null}
                  {activeDoc.frontmatter.dependsOn.length > 0 ? (
                    <span className="pdocs-fm-pill">
                      deps: {activeDoc.frontmatter.dependsOn.join(', ')}
                    </span>
                  ) : null}
                </div>
              ) : null}

              {mode === 'edit' ? (
                <textarea
                  className="pdocs-editor"
                  value={draftContent}
                  onChange={e => setDraftContent(e.target.value)}
                />
              ) : (
                <div className="pdocs-preview-scroll">
                  <MpMarkdown
                    text={activeDoc.body.replace(/<!--[\s\S]*?-->/g, '')}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
