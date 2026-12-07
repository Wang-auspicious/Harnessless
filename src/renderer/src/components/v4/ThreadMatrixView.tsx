/**
 * Multi-Thread Parallel Monitoring Matrix (`1×1`, `2×1`, `2×2`, `3×3`, `4×4`).
 *
 * Lets the user stay hands-off with the Master Agent by default while retaining
 * full flexibility to tile and monitor multiple active agent threads side by side,
 * inspect live conversation + tool/todo progress, or jump directly into any thread.
 */

import {ClaudeWorkingMark} from './assets/claude-working-mark.js';
import {ClaudeShimmerText} from './ClaudeStreamCards.tsx';
import {useMemo, useState, type ReactElement} from 'react';
import {BOT_INBOX_SESSION_ID} from '../../../../shared/bot-chat.ts';
import type {
  MasterSession,
  UnifiedThreadProjection,
} from '../../api/v4-types.ts';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {CdsIcon, StarburstMark} from './CdsIcon.tsx';
import {QuickChatToolbarSlot} from './QuickChatToolbarSlot.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export type MatrixGridPreset = '1x1' | '2x1' | '2x2' | '3x3' | '4x4';

export interface MatrixThreadTile {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly status: 'working' | 'awaiting_human' | 'done' | 'failed' | 'idle';
  readonly vendorBrand: string;
  readonly modelLabel?: string;
  readonly updatedAt?: string;
  readonly previewLines: readonly string[];
  readonly fileScope?: readonly string[];
  readonly kind: 'swarm' | 'session';
  readonly sessionId?: string;
}

export interface ThreadMatrixViewProps {
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly liveThreads: readonly UnifiedThreadProjection[];
  readonly sessions: readonly MasterSession[];
  readonly activeSessionId: string | null;
  readonly onSelectSession: (sessionId: string) => void;
  readonly onOpenLiveThread?: (thread: UnifiedThreadProjection) => void;
  readonly onBackToChat: () => void;
}

const GRID_PRESETS: readonly {
  readonly id: MatrixGridPreset;
  readonly label: string;
  readonly cols: number;
  readonly capacity: number;
}[] = [
  {id: '1x1', label: '1×1', cols: 1, capacity: 1},
  {id: '2x1', label: '2×1', cols: 2, capacity: 2},
  {id: '2x2', label: '2×2', cols: 2, capacity: 4},
  {id: '3x3', label: '3×3', cols: 3, capacity: 9},
  {id: '4x4', label: '4×4', cols: 4, capacity: 16},
];

function mapSwarmStatus(status?: string): MatrixThreadTile['status'] {
  if (status === 'working' || status === 'running' || status === 'active') {
    return 'working';
  }
  if (status === 'awaiting_human' || status === 'waiting') {
    return 'awaiting_human';
  }
  if (status === 'failed' || status === 'error') return 'failed';
  if (status === 'done' || status === 'completed' || status === 'verified') {
    return 'done';
  }
  return 'idle';
}

export function ThreadMatrixView({
  language,
  theme,
  liveThreads,
  sessions,
  activeSessionId,
  onSelectSession,
  onOpenLiveThread,
  onBackToChat,
}: ThreadMatrixViewProps): ReactElement {
  const [preset, setPreset] = useState<MatrixGridPreset>('2x2');
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'working' | 'awaiting_human'
  >('all');
  const [focusedTileId, setFocusedTileId] = useState<string | null>(null);

  const tiles = useMemo<MatrixThreadTile[]>(() => {
    const list: MatrixThreadTile[] = [];
    for (const th of liveThreads) {
      list.push({
        id: `thread:${th.threadId}`,
        title: th.title || th.threadId,
        subtitle: [th.repoLabel, th.botName].filter(Boolean).join(' · '),
        status: mapSwarmStatus(th.status),
        vendorBrand: normalizeVendorBrand(th.modelLabel || th.botId || 'codex'),
        modelLabel: th.modelLabel || th.botName,
        updatedAt: th.updatedAt,
        previewLines: [
          th.lastSummary,
          th.branch ? `Branch: ${th.branch}` : '',
        ].filter((v): v is string => Boolean(v && v.trim())),
        kind: 'swarm',
        sessionId: th.threadId,
      });
    }
    for (const s of sessions) {
      if (s.id === BOT_INBOX_SESSION_ID) continue;
      list.push({
        id: `session:${s.id}`,
        title: s.title,
        subtitle: s.workspacePath || s.id,
        status: s.id === activeSessionId ? 'working' : 'idle',
        vendorBrand: 'claude-code',
        updatedAt: s.updatedAt,
        previewLines: [
          s.workspacePath ? `Workspace: ${s.workspacePath}` : '',
        ].filter(Boolean),
        kind: 'session',
        sessionId: s.id,
      });
    }
    return list;
  }, [liveThreads, sessions, activeSessionId]);

  const filteredTiles = useMemo(() => {
    const base =
      statusFilter === 'all'
        ? tiles
        : tiles.filter(tile => tile.status === statusFilter);
    if (focusedTileId) {
      const target = base.find(tile => tile.id === focusedTileId);
      if (target) return [target];
    }
    const activePreset =
      GRID_PRESETS.find(p => p.id === preset) ?? GRID_PRESETS[2]!;
    return base.slice(0, activePreset.capacity);
  }, [tiles, statusFilter, focusedTileId, preset]);

  const activePreset = focusedTileId
    ? GRID_PRESETS[0]!
    : (GRID_PRESETS.find(p => p.id === preset) ?? GRID_PRESETS[2]!);

  const statusText = (s: MatrixThreadTile['status']): string => {
    switch (s) {
      case 'working':
        return t(language, '执行中', 'Working');
      case 'awaiting_human':
        return t(language, '待拍板', 'Needs input');
      case 'done':
        return t(language, '已完成', 'Done');
      case 'failed':
        return t(language, '异常', 'Failed');
      default:
        return t(language, '就绪', 'Ready');
    }
  };

  return (
    <section
      className="suite-page ws-matrix-page"
      data-testid="thread-matrix-view"
    >
      <header className="suite-header">
        <div className="ws-page-title-group">
          <button
            type="button"
            className="ws-back-icon-btn"
            title={t(language, '返回主对话', 'Back to Master Agent')}
            onClick={onBackToChat}
          >
            <CdsIcon name="Tasks" size="small" />
          </button>
          <h1>{t(language, '多线程并行监控矩阵', 'Thread Matrix')}</h1>
        </div>
        <div className="ws-subbar-right">
          <QuickChatToolbarSlot />
        </div>
      </header>

      <div className="suite-subbar ws-matrix-toolbar">
        <div className="ws-subbar-tabs">
          {(
            [
              ['all', t(language, '全部线程', 'All'), tiles.length],
              [
                'working',
                t(language, '运行中', 'Working'),
                tiles.filter(x => x.status === 'working').length,
              ],
              [
                'awaiting_human',
                t(language, '待拍板', 'Needs input'),
                tiles.filter(x => x.status === 'awaiting_human').length,
              ],
            ] as const
          ).map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              className={`suite-tab-btn ${statusFilter === id ? 'is-active' : ''}`}
              onClick={() => {
                setStatusFilter(id);
                setFocusedTileId(null);
              }}
            >
              <span>{label}</span>
              <span className="ws-tab-count">{count}</span>
            </button>
          ))}
        </div>

        <div className="ws-subbar-right">
          {focusedTileId ? (
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() => setFocusedTileId(null)}
            >
              {t(language, '恢复网格', 'Restore grid')}
            </button>
          ) : null}
          <div
            className="ws-matrix-presets"
            role="group"
            aria-label={t(language, '网格布局', 'Grid layout')}
          >
            {GRID_PRESETS.map(p => (
              <button
                key={p.id}
                type="button"
                data-testid={`matrix-preset-${p.id}`}
                className={`ws-matrix-preset-btn ${!focusedTileId && preset === p.id ? 'is-active' : ''}`}
                onClick={() => {
                  setFocusedTileId(null);
                  setPreset(p.id);
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div
        className={`ws-matrix-grid cols-${activePreset.cols}`}
        data-grid-preset={activePreset.id}
      >
        {filteredTiles.length === 0 ? (
          <div className="ws-matrix-empty">
            <StarburstMark size={24} prismatic />
            <strong>
              {t(
                language,
                '当前暂无活跃并行线程',
                'No active parallel threads yet',
              )}
            </strong>
            <span>
              {t(
                language,
                '在主对话中向工程总管派发多仓库或多角色任务后，所有工作线程会实时出现在此处与左侧栏，支持 1×1、2×2、4×4 并排监督。',
                'Dispatch work via Master Agent and every worker thread appears live here and in the left sidebar for 1×1, 2×2, or 4×4 supervision.',
              )}
            </span>
          </div>
        ) : (
          filteredTiles.map(tile => (
            <article
              key={tile.id}
              className={`ws-matrix-tile is-${tile.status}`}
              data-testid={`matrix-tile-${tile.id}`}
            >
              <header className="ws-matrix-tile-head">
                <span className="ws-agent-circle-avatar is-sm">
                  <AgentBrandIcon
                    kernelId={normalizeVendorBrand(tile.vendorBrand)}
                    theme={theme}
                    size={15}
                  />
                </span>
                <div className="ws-matrix-tile-title">
                  <strong title={tile.title}>{tile.title}</strong>
                  <span>{tile.subtitle}</span>
                </div>
                <span className={`ws-matrix-status is-${tile.status}`}>
                  <i />
                  {statusText(tile.status)}
                </span>
                <button
                  type="button"
                  className="ws-back-icon-btn"
                  title={
                    focusedTileId === tile.id
                      ? t(language, '退出单格放大', 'Exit focus')
                      : t(language, '放大单格', 'Focus tile')
                  }
                  onClick={() =>
                    setFocusedTileId(curr =>
                      curr === tile.id ? null : tile.id,
                    )
                  }
                >
                  <CdsIcon
                    name={focusedTileId === tile.id ? 'X' : 'ArrowRight'}
                    size="xs"
                  />
                </button>
              </header>

              <div className="ws-matrix-tile-body">
                {tile.status === 'working' ? (
                  <div className="cds-stream-shimmer-line">
                    <ClaudeWorkingMark className="claude-working-mark" />
                    <ClaudeShimmerText
                      active
                      text={t(
                        language,
                        '正在推进工具调用与实时验证…',
                        'Running tools and live verification…',
                      )}
                    />
                  </div>
                ) : null}
                {tile.previewLines.length > 0 ? (
                  <div className="ws-matrix-tile-lines">
                    {tile.previewLines.map((line, i) => (
                      <p key={i}>{line}</p>
                    ))}
                  </div>
                ) : (
                  <p className="ws-matrix-tile-muted">
                    {t(
                      language,
                      '点击下方按钮进入该线程完整流式对话与工具记录。',
                      'Open this thread to inspect its live conversation stream and tool cards.',
                    )}
                  </p>
                )}
              </div>

              <footer className="ws-matrix-tile-foot">
                {tile.modelLabel ? (
                  <code className="ws-matrix-model">{tile.modelLabel}</code>
                ) : (
                  <span className="ws-matrix-model">
                    {tile.kind === 'swarm' ? 'Worker Thread' : 'Workflow'}
                  </span>
                )}
                <button
                  type="button"
                  className="cds-btn is-sm"
                  onClick={() => {
                    if (
                      tile.kind === 'swarm' &&
                      onOpenLiveThread &&
                      tile.sessionId
                    ) {
                      const matched = liveThreads.find(
                        th => th.threadId === tile.sessionId,
                      );
                      if (matched) onOpenLiveThread(matched);
                    } else if (tile.sessionId) {
                      onSelectSession(tile.sessionId);
                    }
                  }}
                >
                  {t(language, '进入线程', 'Open thread')}
                </button>
              </footer>
            </article>
          ))
        )}
      </div>
    </section>
  );
}
