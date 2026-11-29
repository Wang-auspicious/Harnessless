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

  return (
    <section className="suite-page" data-testid="engineering-memory-view">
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
            {t(
              language,
              '模型厂商工程记忆库 Memory',
              'Vendor-Agent Engineering Memory',
            )}
          </strong>
        </div>

        <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
          <QuickChatToolbarSlot />
          <input
            type="search"
            className="suite-input"
            placeholder={t(
              language,
              '检索规则、架构决策或复盘记忆…',
              'Search engineering memories…',
            )}
            value={query}
            onChange={e => setQuery(e.target.value)}
            style={{width: 220}}
          />
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={() => void handlePrune()}
          >
            {t(language, '清理未固定记忆', 'Prune Unpinned')}
          </button>
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            onClick={() => setShowCreate(v => !v)}
          >
            + {t(language, '记录新规则/记忆', 'Add Memory')}
          </button>
        </div>
      </header>

      <div className="suite-subbar">
        <div style={{display: 'flex', gap: 5, flexWrap: 'wrap'}}>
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
                  ? t(language, '全部厂商', 'All Vendors')
                  : vendorDisplayName(normalizeVendorBrand(v))}
              </span>
            </button>
          ))}
        </div>
        <span style={{fontSize: 11.5, color: 'var(--cds-ink-muted)'}}>
          {memories.length} {t(language, '条记忆', 'memories')}
        </span>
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

      <div className="suite-body">
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))',
            gap: 14,
          }}
        >
          {memories.map(m => (
            <div
              key={m.id}
              className="suite-card"
              style={{
                padding: 15,
                display: 'flex',
                flexDirection: 'column',
                gap: 9,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <span
                  style={{display: 'inline-flex', alignItems: 'center', gap: 7}}
                >
                  <AgentBrandIcon
                    kernelId={normalizeVendorBrand(m.vendorBrand)}
                    theme={theme}
                    size={18}
                  />
                  <strong style={{fontSize: 12.5}}>{m.agentName}</strong>
                </span>
                <div style={{display: 'flex', gap: 5}}>
                  <span className={`suite-pill ${m.pinned ? 'is-info' : ''}`}>
                    {m.pinned ? '📌 Pinned' : m.kind}
                  </span>
                </div>
              </div>

              <div style={{fontSize: 13.5, fontWeight: 600}}>{m.title}</div>
              <div
                style={{
                  fontSize: 12.2,
                  color: 'var(--cds-ink-secondary)',
                  lineHeight: 1.55,
                }}
              >
                {m.summary}
              </div>

              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginTop: 'auto',
                  paddingTop: 6,
                  borderTop: '1px solid var(--cds-hairline)',
                }}
              >
                <span style={{fontSize: 11, color: 'var(--cds-ink-muted)'}}>
                  {t(
                    language,
                    `保留 ${m.retentionDays} 天`,
                    `${m.retentionDays}d retention`,
                  )}
                </span>
                <div style={{display: 'flex', gap: 6}}>
                  <button
                    type="button"
                    className="cds-btn is-sm"
                    onClick={() => void handleTogglePin(m)}
                  >
                    {m.pinned
                      ? t(language, '取消固定', 'Unpin')
                      : t(language, '固定规则', 'Pin Rule')}
                  </button>
                  <button
                    type="button"
                    className="cds-btn is-sm"
                    onClick={() => void handleDelete(m.id)}
                  >
                    {t(language, '删除', 'Delete')}
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
