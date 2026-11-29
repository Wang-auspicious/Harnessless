import {useEffect, useMemo, useRef, useState, type ReactElement} from 'react';
import type {
  EmbeddedEntityType,
  EngineeringTaskRecord,
  MeetingRecord,
  VendorBrandId,
  WhiteboardElement,
  WhiteboardEmbeddedEntity,
  WhiteboardRecord,
  WhiteboardTemplate,
} from '../../../../src/shared/workspace-suite-types.ts';
import type {TwinWorkflowGraph} from '../../../../src/shared/twin-checkpoint-types.ts';
import {
  createWhiteboard,
  deleteWhiteboard,
  fetchMeetings,
  fetchTasks,
  fetchWhiteboards,
  updateWhiteboard,
} from '../../api/workspace-suite-client.ts';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface EngineeringWhiteboardsViewProps {
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly twinGraph: TwinWorkflowGraph | null;
  readonly onBackToChat: () => void;
}

const TEMPLATES: readonly {
  readonly id: WhiteboardTemplate;
  readonly zh: string;
  readonly en: string;
  readonly descEn: string;
}[] = [
  {
    id: 'architecture',
    zh: '架构拓扑',
    en: 'Architecture Topology',
    descEn: 'Services, contracts, and Spec IR boundaries',
  },
  {
    id: 'requirements',
    zh: '需求拆解',
    en: 'Requirements Breakdown',
    descEn: 'User journeys, priorities, and acceptance criteria',
  },
  {
    id: 'postmortem',
    zh: '故障复盘',
    en: 'Incident Postmortem',
    descEn: 'Timeline, root causes, and corrective actions',
  },
  {
    id: 'release_warroom',
    zh: '发布作战室',
    en: 'Release War Room',
    descEn: 'Checkpoints, PR diffs, and go/no-go checklist',
  },
];

const ENTITY_COLORS: Record<
  EmbeddedEntityType,
  {bg: string; border: string; badge: string}
> = {
  spec_ir: {bg: 'var(--cds-surface-1)', border: '#2563eb', badge: 'Spec IR'},
  twin_checkpoint: {
    bg: 'var(--cds-surface-1)',
    border: '#16a34a',
    badge: 'Twin CP',
  },
  pr_diff: {bg: 'var(--cds-surface-1)', border: '#0f766e', badge: 'PR Diff'},
  meeting_decision: {
    bg: 'var(--cds-surface-1)',
    border: '#4338ca',
    badge: 'ADR',
  },
  task: {bg: 'var(--cds-surface-1)', border: '#d97706', badge: 'Task'},
  agent_badge: {bg: 'var(--cds-surface-1)', border: '#334155', badge: 'Agent'},
};

const STICKY_TONES: Record<
  NonNullable<WhiteboardElement['tone']>,
  {bg: string; border: string}
> = {
  neutral: {bg: 'var(--cds-surface-1)', border: 'var(--cds-hairline-strong)'},
  blue: {bg: 'rgba(37, 99, 235, 0.08)', border: 'rgba(37, 99, 235, 0.28)'},
  green: {bg: 'rgba(22, 163, 74, 0.08)', border: 'rgba(22, 163, 74, 0.28)'},
  amber: {bg: 'rgba(217, 119, 6, 0.09)', border: 'rgba(217, 119, 6, 0.3)'},
  slate: {bg: 'var(--cds-surface-0)', border: 'var(--cds-hairline-strong)'},
};

export function EngineeringWhiteboardsView({
  language,
  theme,
  twinGraph,
  onBackToChat,
}: EngineeringWhiteboardsViewProps): ReactElement {
  const [boards, setBoards] = useState<WhiteboardRecord[]>([]);
  const [activeBoardId, setActiveBoardId] = useState<string | null>(null);
  const [liveTasks, setLiveTasks] = useState<EngineeringTaskRecord[]>([]);
  const [liveMeetings, setLiveMeetings] = useState<MeetingRecord[]>([]);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({x: 0, y: 0});
  const [showCreate, setShowCreate] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newTemplate, setNewTemplate] =
    useState<WhiteboardTemplate>('architecture');
  const [showEmbedDrawer, setShowEmbedDrawer] = useState(true);
  const [saving, setSaving] = useState(false);

  const dragRef = useRef<{
    kind: 'element' | 'entity' | 'pan';
    id?: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const loadAll = async (focusId?: string): Promise<void> => {
    const [wbRes, tRes, mRes] = await Promise.all([
      fetchWhiteboards(),
      fetchTasks(),
      fetchMeetings(),
    ]);
    setBoards(wbRes.whiteboards);
    setLiveTasks(tRes.tasks);
    setLiveMeetings(mRes.meetings);
    if (focusId) {
      setActiveBoardId(focusId);
    } else if (!activeBoardId && wbRes.whiteboards.length > 0) {
      setActiveBoardId(wbRes.whiteboards[0]!.id);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const activeBoard = useMemo(
    () => boards.find(b => b.id === activeBoardId) ?? null,
    [boards, activeBoardId],
  );

  // Live-sync status on embedded SE entity cards from live backend records
  const syncedEntities = useMemo(() => {
    if (!activeBoard) return [];
    return activeBoard.embeddedEntities.map(ent => {
      if (ent.entityType === 'task') {
        const match = liveTasks.find(tk => tk.id === ent.entityId);
        if (match) {
          return {
            ...ent,
            title: match.title,
            subtitle: `${match.assigneeName} · ${match.priority}`,
            status: match.status,
            vendorBrand: match.assigneeVendor,
          };
        }
      }
      if (ent.entityType === 'meeting_decision') {
        const match = liveMeetings.find(m => m.id === ent.entityId);
        if (match) {
          return {
            ...ent,
            status:
              match.status === 'live'
                ? 'Live'
                : match.status === 'ended'
                  ? 'Ratified'
                  : 'Scheduled',
          };
        }
      }
      if (ent.entityType === 'twin_checkpoint' && twinGraph) {
        const cp = twinGraph.nodes.find(
          n => n.id === ent.entityId || n.code === ent.entityId,
        );
        if (cp) {
          return {
            ...ent,
            title: `${cp.code} · ${cp.title}`,
            subtitle: `ctx ${cp.contextBudgetPct}% · rev ${cp.revision}`,
            status: cp.status,
          };
        }
      }
      return ent;
    });
  }, [activeBoard, liveTasks, liveMeetings, twinGraph]);

  const persistBoard = async (
    boardId: string,
    patch: Parameters<typeof updateWhiteboard>[1],
  ): Promise<void> => {
    setSaving(true);
    try {
      const res = await updateWhiteboard(boardId, patch);
      setBoards(prev => prev.map(b => (b.id === boardId ? res.whiteboard : b)));
    } finally {
      setSaving(false);
    }
  };

  const handleCreateBoard = async (): Promise<void> => {
    const clean = newTitle.trim();
    if (!clean) return;
    const starterElements: WhiteboardElement[] =
      newTemplate === 'postmortem'
        ? [
            {
              id: `el-${Date.now()}-1`,
              kind: 'sticky',
              x: 48,
              y: 48,
              width: 220,
              height: 112,
              text: 'Incident Symptom & Impact',
              tone: 'amber',
            },
            {
              id: `el-${Date.now()}-2`,
              kind: 'sticky',
              x: 300,
              y: 48,
              width: 220,
              height: 112,
              text: 'Root Cause & Guardrail Fix',
              tone: 'green',
            },
          ]
        : [
            {
              id: `el-${Date.now()}-1`,
              kind: 'frame',
              x: 40,
              y: 36,
              width: 320,
              height: 200,
              title: clean,
              text: 'Drop sticky notes or live SE cards here',
              tone: 'neutral',
            },
            {
              id: `el-${Date.now()}-2`,
              kind: 'sticky',
              x: 64,
              y: 84,
              width: 140,
              height: 100,
              text: 'Core invariant #1',
              tone: 'blue',
            },
          ];
    const res = await createWhiteboard({
      title: clean,
      template: newTemplate,
      summary: `${newTemplate} engineering whiteboard`,
      collaborators: ['anthropic', 'codex', 'deepseek', 'gemini'],
      elements: starterElements,
      embeddedEntities: [],
    });
    setNewTitle('');
    setShowCreate(false);
    await loadAll(res.whiteboard.id);
  };

  const handleAddSticky = (tone: WhiteboardElement['tone'] = 'blue'): void => {
    if (!activeBoard) return;
    const nextEl: WhiteboardElement = {
      id: `el-${Date.now().toString(36)}`,
      kind: 'sticky',
      x: 80 + ((activeBoard.elements.length * 36) % 340),
      y: 80 + ((activeBoard.elements.length * 28) % 240),
      width: 196,
      height: 112,
      text: t(language, '点击编辑工程便签…', 'Double-click or edit note…'),
      tone,
    };
    void persistBoard(activeBoard.id, {
      elements: [...activeBoard.elements, nextEl],
    });
  };

  const handleEmbedEntity = (
    ent: Omit<WhiteboardEmbeddedEntity, 'id' | 'x' | 'y' | 'width'>,
  ): void => {
    if (!activeBoard) return;
    const nextEnt: WhiteboardEmbeddedEntity = {
      ...ent,
      id: `ent-${Date.now().toString(36)}`,
      x: 420 + ((activeBoard.embeddedEntities.length * 26) % 260),
      y: 64 + ((activeBoard.embeddedEntities.length * 96) % 320),
      width: 268,
    };
    void persistBoard(activeBoard.id, {
      embeddedEntities: [...activeBoard.embeddedEntities, nextEnt],
    });
  };

  const handleUpdateStickyText = (elId: string, text: string): void => {
    if (!activeBoard) return;
    const next = activeBoard.elements.map(e =>
      e.id === elId ? {...e, text} : e,
    );
    setBoards(prev =>
      prev.map(b => (b.id === activeBoard.id ? {...b, elements: next} : b)),
    );
  };

  const handleRemoveEntity = (entId: string): void => {
    if (!activeBoard) return;
    void persistBoard(activeBoard.id, {
      embeddedEntities: activeBoard.embeddedEntities.filter(
        e => e.id !== entId,
      ),
    });
  };

  const handleRemoveElement = (elId: string): void => {
    if (!activeBoard) return;
    void persistBoard(activeBoard.id, {
      elements: activeBoard.elements.filter(e => e.id !== elId),
    });
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current;
    if (!d || !activeBoard) return;
    const dx = (e.clientX - d.startX) / zoom;
    const dy = (e.clientY - d.startY) / zoom;

    if (d.kind === 'pan') {
      setPan({
        x: d.origX + (e.clientX - d.startX),
        y: d.origY + (e.clientY - d.startY),
      });
      return;
    }

    if (d.kind === 'element' && d.id) {
      setBoards(prev =>
        prev.map(b =>
          b.id === activeBoard.id
            ? {
                ...b,
                elements: b.elements.map(el =>
                  el.id === d.id
                    ? {
                        ...el,
                        x: Math.round(d.origX + dx),
                        y: Math.round(d.origY + dy),
                      }
                    : el,
                ),
              }
            : b,
        ),
      );
    } else if (d.kind === 'entity' && d.id) {
      setBoards(prev =>
        prev.map(b =>
          b.id === activeBoard.id
            ? {
                ...b,
                embeddedEntities: b.embeddedEntities.map(ent =>
                  ent.id === d.id
                    ? {
                        ...ent,
                        x: Math.round(d.origX + dx),
                        y: Math.round(d.origY + dy),
                      }
                    : ent,
                ),
              }
            : b,
        ),
      );
    }
  };

  const onPointerUp = (): void => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d || !activeBoard || d.kind === 'pan') return;
    void persistBoard(activeBoard.id, {
      elements: activeBoard.elements,
      embeddedEntities: activeBoard.embeddedEntities,
    });
  };

  return (
    <section className="suite-page" data-testid="engineering-whiteboards-view">
      {/* Header */}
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
            {t(language, '工程白板库', 'Engineering Whiteboards')}
          </strong>
          {activeBoard ? (
            <span style={{fontSize: 12.5, color: 'var(--cds-ink-muted)'}}>
              / {activeBoard.title}
            </span>
          ) : null}
          {saving ? (
            <span className="suite-pill">
              {t(language, '同步中', 'Saving…')}
            </span>
          ) : null}
        </div>

        <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
          {activeBoard ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                marginRight: 6,
              }}
            >
              {activeBoard.collaborators.map((v, idx) => (
                <AgentBrandIcon
                  key={`${v}-${idx}`}
                  kernelId={normalizeVendorBrand(v)}
                  theme={theme}
                  size={16}
                />
              ))}
            </div>
          ) : null}
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={() => setShowEmbedDrawer(v => !v)}
          >
            {showEmbedDrawer
              ? t(language, '隐藏实体托盘', 'Hide Entity Tray')
              : t(language, '嵌入软工实体', 'Embed SE Entities')}
          </button>
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            data-testid="whiteboard-new-btn"
            onClick={() => setShowCreate(v => !v)}
          >
            + {t(language, '新建白板', 'New Whiteboard')}
          </button>
        </div>
      </header>

      {/* New Whiteboard Template Creator */}
      {showCreate ? (
        <div
          style={{
            padding: '12px 20px',
            borderBottom: '1px solid var(--cds-hairline)',
            background: 'var(--cds-surface-0)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <input
            type="text"
            className="suite-input"
            placeholder={t(
              language,
              '白板名称（如：订单幂等架构拓扑）…',
              'Whiteboard title…',
            )}
            value={newTitle}
            onChange={e => setNewTitle(e.target.value)}
            style={{flex: '1 1 240px'}}
          />
          <select
            className="suite-select"
            value={newTemplate}
            onChange={e => setNewTemplate(e.target.value as WhiteboardTemplate)}
          >
            {TEMPLATES.map(tp => (
              <option key={tp.id} value={tp.id}>
                {language === 'zh-CN' ? tp.zh : tp.en}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={() => setShowCreate(false)}
          >
            {t(language, '取消', 'Cancel')}
          </button>
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            disabled={!newTitle.trim()}
            onClick={() => void handleCreateBoard()}
          >
            {t(language, '创建白板', 'Create Board')}
          </button>
        </div>
      ) : null}

      {/* Main 3-column Canvas Workspace */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'grid',
          gridTemplateColumns: showEmbedDrawer
            ? '230px minmax(0, 1fr) 276px'
            : '230px minmax(0, 1fr)',
        }}
      >
        {/* Left Board List */}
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
          <div
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: 'var(--cds-ink-muted)',
              padding: '2px 4px',
            }}
          >
            {t(
              language,
              `白板列表 (${boards.length})`,
              `Whiteboards (${boards.length})`,
            )}
          </div>
          {boards.map(b => {
            const active = b.id === activeBoardId;
            return (
              <div
                key={b.id}
                role="button"
                tabIndex={0}
                onClick={() => {
                  setActiveBoardId(b.id);
                  setPan({x: 0, y: 0});
                  setZoom(1);
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter') setActiveBoardId(b.id);
                }}
                className="suite-card"
                style={{
                  padding: '10px 11px',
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
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <span className="suite-pill" style={{fontSize: 10}}>
                    {b.template}
                  </span>
                  {boards.length > 1 ? (
                    <button
                      type="button"
                      className="cds-quiet-action"
                      onClick={e => {
                        e.stopPropagation();
                        void deleteWhiteboard(b.id).then(() => loadAll());
                      }}
                      title="Delete board"
                    >
                      ×
                    </button>
                  ) : null}
                </div>
                <div
                  style={{
                    fontSize: 12.5,
                    fontWeight: 600,
                    marginTop: 5,
                    lineHeight: 1.35,
                  }}
                >
                  {b.title}
                </div>
                <div
                  style={{
                    fontSize: 11,
                    color: 'var(--cds-ink-muted)',
                    marginTop: 4,
                  }}
                >
                  {b.elements.length} notes · {b.embeddedEntities.length} live
                  cards
                </div>
              </div>
            );
          })}
        </aside>

        {/* Infinite Interactive Canvas */}
        <div
          style={{
            position: 'relative',
            overflow: 'hidden',
            backgroundColor: 'var(--cds-surface-0)',
            backgroundImage:
              theme === 'dark'
                ? 'radial-gradient(rgba(255,255,255,0.12) 1px, transparent 1px)'
                : 'radial-gradient(rgba(15,23,42,0.14) 1px, transparent 1px)',
            backgroundSize: `${Math.round(20 * zoom)}px ${Math.round(20 * zoom)}px`,
            backgroundPosition: `${pan.x}px ${pan.y}px`,
            cursor: 'grab',
          }}
          onPointerDown={e => {
            if (e.target === e.currentTarget) {
              dragRef.current = {
                kind: 'pan',
                startX: e.clientX,
                startY: e.clientY,
                origX: pan.x,
                origY: pan.y,
              };
            }
          }}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
        >
          {activeBoard ? (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: '0 0',
              }}
            >
              {/* Frames & Sticky Notes */}
              {activeBoard.elements.map(el => {
                const tone = STICKY_TONES[el.tone ?? 'neutral'];
                return (
                  <div
                    key={el.id}
                    onPointerDown={e => {
                      if ((e.target as HTMLElement).tagName === 'TEXTAREA')
                        return;
                      e.stopPropagation();
                      dragRef.current = {
                        kind: 'element',
                        id: el.id,
                        startX: e.clientX,
                        startY: e.clientY,
                        origX: el.x,
                        origY: el.y,
                      };
                    }}
                    style={{
                      position: 'absolute',
                      left: el.x,
                      top: el.y,
                      width: el.width,
                      minHeight: el.height,
                      borderRadius: 11,
                      background: tone.bg,
                      border: `1px solid ${tone.border}`,
                      padding: 10,
                      boxShadow: '0 2px 8px rgba(15,23,42,0.05)',
                      cursor: 'move',
                      zIndex: el.kind === 'frame' ? 1 : 3,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        marginBottom: 4,
                      }}
                    >
                      <span
                        style={{
                          fontSize: 10.5,
                          fontWeight: 600,
                          color: 'var(--cds-ink-muted)',
                        }}
                      >
                        {el.title ?? el.kind.toUpperCase()}
                      </span>
                      <button
                        type="button"
                        className="cds-quiet-action"
                        onClick={e => {
                          e.stopPropagation();
                          handleRemoveElement(el.id);
                        }}
                      >
                        ×
                      </button>
                    </div>
                    {el.kind === 'frame' ? (
                      <div
                        style={{
                          fontSize: 11.5,
                          color: 'var(--cds-ink-secondary)',
                        }}
                      >
                        {el.text}
                      </div>
                    ) : (
                      <textarea
                        value={el.text}
                        onChange={e =>
                          handleUpdateStickyText(el.id, e.target.value)
                        }
                        onBlur={() =>
                          void persistBoard(activeBoard.id, {
                            elements: activeBoard.elements,
                          })
                        }
                        rows={3}
                        style={{
                          width: '100%',
                          border: 0,
                          background: 'transparent',
                          resize: 'none',
                          fontSize: 12,
                          color: 'var(--cds-ink)',
                          fontFamily: 'inherit',
                          outline: 'none',
                        }}
                      />
                    )}
                  </div>
                );
              })}

              {/* Live-Synced Embedded SE Entity Cards */}
              {syncedEntities.map(ent => {
                const palette = ENTITY_COLORS[ent.entityType];
                return (
                  <div
                    key={ent.id}
                    data-testid={`wb-entity-${ent.id}`}
                    onPointerDown={e => {
                      e.stopPropagation();
                      dragRef.current = {
                        kind: 'entity',
                        id: ent.id,
                        startX: e.clientX,
                        startY: e.clientY,
                        origX: ent.x,
                        origY: ent.y,
                      };
                    }}
                    className="suite-card"
                    style={{
                      position: 'absolute',
                      left: ent.x,
                      top: ent.y,
                      width: ent.width,
                      padding: '10px 12px',
                      borderLeft: `3.5px solid ${palette.border}`,
                      cursor: 'move',
                      zIndex: 5,
                      boxShadow: '0 4px 14px rgba(15, 23, 42, 0.08)',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                        marginBottom: 5,
                      }}
                    >
                      <span
                        className="suite-pill"
                        style={{fontSize: 10, fontWeight: 600}}
                      >
                        ● LIVE · {palette.badge}
                      </span>
                      <div
                        style={{display: 'flex', alignItems: 'center', gap: 5}}
                      >
                        <span
                          className="suite-pill is-ok"
                          style={{fontSize: 10}}
                        >
                          {ent.status}
                        </span>
                        <button
                          type="button"
                          className="cds-quiet-action"
                          onClick={e => {
                            e.stopPropagation();
                            handleRemoveEntity(ent.id);
                          }}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 7,
                      }}
                    >
                      {ent.vendorBrand ? (
                        <AgentBrandIcon
                          kernelId={normalizeVendorBrand(ent.vendorBrand)}
                          theme={theme}
                          size={16}
                        />
                      ) : null}
                      <div style={{minWidth: 0}}>
                        <div
                          style={{
                            fontSize: 12.4,
                            fontWeight: 600,
                            lineHeight: 1.35,
                          }}
                        >
                          {ent.title}
                        </div>
                        <div
                          style={{
                            fontSize: 11,
                            color: 'var(--cds-ink-muted)',
                            marginTop: 3,
                          }}
                        >
                          {ent.subtitle}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}

          {/* Floating Accordee-style Bottom Canvas Toolbar */}
          <div
            style={{
              position: 'absolute',
              left: '50%',
              bottom: 18,
              transform: 'translateX(-50%)',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '6px 10px',
              borderRadius: 12,
              background: 'var(--cds-surface-1)',
              border: '1px solid var(--cds-hairline)',
              boxShadow: '0 8px 24px rgba(15, 23, 42, 0.12)',
              zIndex: 10,
            }}
          >
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() => handleAddSticky('blue')}
            >
              + {t(language, '蓝便签', 'Note')}
            </button>
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() => handleAddSticky('green')}
            >
              + {t(language, '绿便签', 'Verified')}
            </button>
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() => handleAddSticky('amber')}
            >
              + {t(language, '风险卡', 'Risk')}
            </button>
            <span
              style={{width: 1, height: 18, background: 'var(--cds-hairline)'}}
            />
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() =>
                setZoom(z => Math.max(0.5, Number((z - 0.15).toFixed(2))))
              }
            >
              −
            </button>
            <span
              style={{
                fontSize: 11.5,
                fontFamily: 'var(--mp-font-mono)',
                minWidth: 42,
                textAlign: 'center',
              }}
            >
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() =>
                setZoom(z => Math.min(1.8, Number((z + 0.15).toFixed(2))))
              }
            >
              +
            </button>
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() => {
                setZoom(1);
                setPan({x: 0, y: 0});
              }}
            >
              {t(language, '重置视角', 'Fit')}
            </button>
          </div>
        </div>

        {/* Right Live SE Entity Embed Tray */}
        {showEmbedDrawer ? (
          <aside
            style={{
              borderLeft: '1px solid var(--cds-hairline)',
              background: 'var(--cds-surface-1)',
              overflowY: 'auto',
              padding: 13,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            <div>
              <div style={{fontSize: 12, fontWeight: 600, marginBottom: 4}}>
                {t(
                  language,
                  '嵌入实时软工实体卡',
                  'Embed Live SE Entity Cards',
                )}
              </div>
              <div
                style={{
                  fontSize: 11,
                  color: 'var(--cds-ink-muted)',
                  lineHeight: 1.45,
                }}
              >
                {t(
                  language,
                  '点击即可将 Spec IR、Twin 检查点、PR Diff、会议决议或任务卡嵌入画布并保持状态同步。',
                  'Insert live Spec IR, Twin Checkpoints, PR Diffs, Meeting ADRs, or Tasks onto the board.',
                )}
              </div>
            </div>

            <div style={{display: 'flex', flexDirection: 'column', gap: 6}}>
              <div
                style={{
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: 'var(--cds-ink-muted)',
                }}
              >
                QUICK CARDS
              </div>
              <button
                type="button"
                className="cds-btn is-sm"
                style={{justifyContent: 'flex-start'}}
                onClick={() =>
                  handleEmbedEntity({
                    entityType: 'spec_ir',
                    entityId: `spec-${Date.now()}`,
                    title: 'Spec IR · Contract Boundary',
                    subtitle: 'Frozen schema & API invariant',
                    status: 'Frozen',
                    vendorBrand: 'anthropic',
                  })
                }
              >
                + Spec IR Contract Card
              </button>
              <button
                type="button"
                className="cds-btn is-sm"
                style={{justifyContent: 'flex-start'}}
                onClick={() =>
                  handleEmbedEntity({
                    entityType: 'pr_diff',
                    entityId: `pr-${Date.now()}`,
                    title: 'PR Diff · Verification Bundle',
                    subtitle: '+320 / -48 · Cross-model review',
                    status: 'In Review',
                    vendorBrand: 'deepseek',
                  })
                }
              >
                + PR Diff Change Card
              </button>
              <button
                type="button"
                className="cds-btn is-sm"
                style={{justifyContent: 'flex-start'}}
                onClick={() =>
                  handleEmbedEntity({
                    entityType: 'agent_badge',
                    entityId: `agent-pi-${Date.now()}`,
                    title: 'Pi · DeepSeek v4.1 Flash',
                    subtitle: 'Ready local CLI executor',
                    status: 'Ready',
                    vendorBrand: 'pi',
                  })
                }
              >
                + Vendor Agent Badge
              </button>
            </div>

            {twinGraph ? (
              <div style={{display: 'flex', flexDirection: 'column', gap: 6}}>
                <div
                  style={{
                    fontSize: 10.5,
                    fontWeight: 600,
                    color: 'var(--cds-ink-muted)',
                  }}
                >
                  TWIN CHECKPOINTS
                </div>
                {twinGraph.nodes
                  .filter(n => n.kind === 'checkpoint' || n.kind === 'gate')
                  .slice(0, 4)
                  .map(cp => (
                    <button
                      key={cp.id}
                      type="button"
                      className="suite-card"
                      style={{
                        padding: '7px 9px',
                        textAlign: 'left',
                        cursor: 'pointer',
                        fontSize: 11.5,
                      }}
                      onClick={() =>
                        handleEmbedEntity({
                          entityType: 'twin_checkpoint',
                          entityId: cp.id,
                          title: `${cp.code} · ${cp.title}`,
                          subtitle: `ctx ${cp.contextBudgetPct}% · rev ${cp.revision}`,
                          status: cp.status,
                          vendorBrand: 'pi',
                        })
                      }
                    >
                      <div style={{fontWeight: 600}}>
                        + {cp.code} · {cp.title}
                      </div>
                      <div
                        style={{fontSize: 10.5, color: 'var(--cds-ink-muted)'}}
                      >
                        {cp.status}
                      </div>
                    </button>
                  ))}
              </div>
            ) : null}

            <div style={{display: 'flex', flexDirection: 'column', gap: 6}}>
              <div
                style={{
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: 'var(--cds-ink-muted)',
                }}
              >
                LIVE TASKS ({liveTasks.length})
              </div>
              {liveTasks.slice(0, 4).map(tk => (
                <button
                  key={tk.id}
                  type="button"
                  className="suite-card"
                  style={{
                    padding: '7px 9px',
                    textAlign: 'left',
                    cursor: 'pointer',
                    fontSize: 11.5,
                  }}
                  onClick={() =>
                    handleEmbedEntity({
                      entityType: 'task',
                      entityId: tk.id,
                      title: tk.title,
                      subtitle: `${tk.assigneeName} · ${tk.priority}`,
                      status: tk.status,
                      vendorBrand: tk.assigneeVendor as VendorBrandId,
                    })
                  }
                >
                  <div style={{display: 'flex', alignItems: 'center', gap: 6}}>
                    <AgentBrandIcon
                      kernelId={normalizeVendorBrand(tk.assigneeVendor)}
                      theme={theme}
                      size={13}
                    />
                    <span
                      style={{
                        fontWeight: 560,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      + {tk.title}
                    </span>
                  </div>
                </button>
              ))}
            </div>

            <div style={{display: 'flex', flexDirection: 'column', gap: 6}}>
              <div
                style={{
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: 'var(--cds-ink-muted)',
                }}
              >
                MEETING ADRs ({liveMeetings.length})
              </div>
              {liveMeetings.slice(0, 3).map(m => (
                <button
                  key={m.id}
                  type="button"
                  className="suite-card"
                  style={{
                    padding: '7px 9px',
                    textAlign: 'left',
                    cursor: 'pointer',
                    fontSize: 11.5,
                  }}
                  onClick={() =>
                    handleEmbedEntity({
                      entityType: 'meeting_decision',
                      entityId: m.id,
                      title: m.title,
                      subtitle: `${m.participants.length} vendor models`,
                      status: m.status,
                      vendorBrand:
                        m.participants[0]?.vendorBrand ?? 'anthropic',
                    })
                  }
                >
                  <div style={{fontWeight: 560}}>+ {m.title}</div>
                </button>
              ))}
            </div>
          </aside>
        ) : null}
      </div>
    </section>
  );
}
