import {QuickChatToolbarSlot} from './QuickChatToolbarSlot.tsx';
import {useEffect, useState, type ReactElement} from 'react';
import type {
  MemoryKind,
  VendorBrandId,
  WorkspaceMemoryRecord,
} from '../../../../src/shared/workspace-suite-types.ts';
import {
  createMemory,
  deleteMemory,
  fetchMemories,
  pruneMemories,
  updateMemory,
} from '../../api/workspace-suite-client.ts';
import {
  AgentBrandIcon,
  normalizeVendorBrand,
  vendorDisplayName,
} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface EngineeringMemoryViewProps {
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly onBackToChat: () => void;
}

const VENDORS: readonly ('all' | VendorBrandId)[] = [
  'all',
  'anthropic',
  'codex',
  'deepseek',
  'pi',
  'gemini',
  'opencode',
];

export function EngineeringMemoryView({
  language,
  theme,
  onBackToChat,
}: EngineeringMemoryViewProps): ReactElement {
  const [memories, setMemories] = useState<WorkspaceMemoryRecord[]>([]);
  const [vendorFilter, setVendorFilter] = useState<'all' | VendorBrandId>(
    'all',
  );
  const [query, setQuery] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newSummary, setNewSummary] = useState('');
  const [newVendor, setNewVendor] = useState<VendorBrandId>('anthropic');
  const [newKind, setNewKind] = useState<MemoryKind>('rule');

  const loadMemories = async (): Promise<void> => {
    const res = await fetchMemories({
      vendor: vendorFilter === 'all' ? undefined : vendorFilter,
      q: query.trim() || undefined,
    });
    setMemories(res.memories);
  };

  useEffect(() => {
    void loadMemories();
  }, [vendorFilter, query]);

  const handleCreate = async (): Promise<void> => {
    if (!newTitle.trim()) return;
    await createMemory({
      agentName: vendorDisplayName(normalizeVendorBrand(newVendor)),
      vendorBrand: newVendor,
      kind: newKind,
      title: newTitle.trim(),
      summary: newSummary.trim() || newTitle.trim(),
      pinned: newKind === 'rule',
    });
    setNewTitle('');
    setNewSummary('');
    setShowCreate(false);
    await loadMemories();
  };

  const handleTogglePin = async (m: WorkspaceMemoryRecord): Promise<void> => {
    const res = await updateMemory(m.id, {pinned: !m.pinned});
    setMemories(prev => prev.map(x => (x.id === m.id ? res.memory : x)));
  };

  const handleDelete = async (id: string): Promise<void> => {
    await deleteMemory(id);
    setMemories(prev => prev.filter(x => x.id !== id));
  };

  const handlePrune = async (): Promise<void> => {
    await pruneMemories();
    await loadMemories();
  };

  const pinnedMemories = memories.filter(m => m.pinned);
  const recentMemories = memories.filter(m => !m.pinned);

  return (
    <section className="suite-page" data-testid="engineering-memory-view">
      <header className="suite-header">
        <div className="ws-page-title-group">
          <button
            type="button"
            className="ws-back-icon-btn"
            title={t(language, '返回主对话', 'Back to Master Agent')}
            onClick={onBackToChat}
          >
            <CdsIcon name="Scroll" size="small" />
          </button>
          <h1>{t(language, '厂商记忆库', 'Memory')}</h1>
        </div>

        <div className="suite-quick-actions">
          <QuickChatToolbarSlot />
        </div>
      </header>

      <div className="suite-subbar">
        <div className="ws-subbar-tabs">
          {VENDORS.map(v => (
            <button
              key={v}
              type="button"
              className={`suite-tab-btn ${vendorFilter === v ? 'is-active' : ''}`}
              onClick={() => setVendorFilter(v)}
            >
              {v !== 'all' ? (
                <AgentBrandIcon
                  kernelId={normalizeVendorBrand(v)}
                  theme={theme}
                  size={13}
                />
              ) : null}
              <span>
                {v === 'all'
                  ? t(language, '全部', 'All')
                  : vendorDisplayName(normalizeVendorBrand(v))}
              </span>
              {v === 'all' ? (
                <span className="ws-tab-count">{memories.length}</span>
              ) : null}
            </button>
          ))}
        </div>

        <div className="ws-subbar-right">
          <label className="wb-search ws-subbar-search">
            <CdsIcon name="Search" size="xs" />
            <input
              type="search"
              placeholder={t(language, '搜索记忆…', 'Search memories…')}
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={() => void handlePrune()}
          >
            {t(language, '清理', 'Prune')}
          </button>
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            onClick={() => setShowCreate(v => !v)}
          >
            + {t(language, '新增记忆', 'Add Memory')}
          </button>
        </div>
      </div>

      {showCreate ? (
        <div
          style={{
            padding: '12px 20px',
            borderBottom: '1px solid var(--cds-hairline)',
            background: 'var(--cds-surface-0)',
            display: 'flex',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <input
            type="text"
            className="suite-input"
            placeholder={t(
              language,
              '记忆/规则标题…',
              'Memory or guardrail title…',
            )}
            value={newTitle}
            onChange={e => setNewTitle(e.target.value)}
            style={{flex: '1 1 220px'}}
          />
          <input
            type="text"
            className="suite-input"
            placeholder={t(language, '详细内容…', 'Summary details…')}
            value={newSummary}
            onChange={e => setNewSummary(e.target.value)}
            style={{flex: '2 1 280px'}}
          />
          <select
            className="suite-select"
            value={newVendor}
            onChange={e => setNewVendor(e.target.value as VendorBrandId)}
          >
            <option value="anthropic">Claude</option>
            <option value="codex">OpenAI Codex</option>
            <option value="deepseek">Pi · DeepSeek</option>
            <option value="gemini">Gemini</option>
            <option value="opencode">OpenCode</option>
          </select>
          <select
            className="suite-select"
            value={newKind}
            onChange={e => setNewKind(e.target.value as MemoryKind)}
          >
            <option value="rule">Rule (Pinned)</option>
            <option value="architecture">Architecture</option>
            <option value="decision">Decision</option>
            <option value="checkpoint">Checkpoint</option>
            <option value="incident">Incident</option>
          </select>
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            disabled={!newTitle.trim()}
            onClick={() => void handleCreate()}
          >
            {t(language, '保存', 'Save')}
          </button>
        </div>
      ) : null}

      <div className="suite-body ws-memory-body">
        {memories.length === 0 ? (
          <div className="ws-sheet-empty">
            {t(
              language,
              '当前筛选下没有记忆记录。',
              'No memories match this filter.',
            )}
          </div>
        ) : (
          [
            {
              key: 'pinned',
              label: t(language, '已固定规则', 'Pinned'),
              items: pinnedMemories,
            },
            {
              key: 'recent',
              label: t(language, '近期沉淀', 'Recent'),
              items: recentMemories,
            },
          ]
            .filter(group => group.items.length > 0)
            .map(group => (
              <div key={group.key} className="ws-memory-group">
                <div className="ws-memory-group-head">
                  <span>{group.label}</span>
                  <span>{group.items.length}</span>
                </div>
                <div className="ws-flat-group-card">
                  {group.items.map(m => (
                    <div key={m.id} className="ws-flat-group-row">
                      <span className="ws-agent-circle-avatar is-sm">
                        <AgentBrandIcon
                          kernelId={normalizeVendorBrand(m.vendorBrand)}
                          theme={theme}
                          size={15}
                        />
                      </span>
                      <div className="ws-memory-row-copy">
                        <div className="ws-memory-row-title">{m.title}</div>
                        <div className="ws-memory-row-summary">{m.summary}</div>
                      </div>
                      <div className="ws-memory-row-meta">
                        <span className="suite-pill">
                          {m.agentName} · {m.retentionDays}d
                        </span>
                        <button
                          type="button"
                          className="cds-btn is-sm"
                          onClick={() => void handleTogglePin(m)}
                        >
                          {m.pinned
                            ? t(language, '取消固定', 'Unpin')
                            : t(language, '固定', 'Pin')}
                        </button>
                        <button
                          type="button"
                          className="cds-btn is-sm"
                          onClick={() => void handleDelete(m.id)}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))
        )}
      </div>
    </section>
  );
}
