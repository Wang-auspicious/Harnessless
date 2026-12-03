import {useCallback, useEffect, useMemo, useState} from 'react';
import type {
  BotMemoryState,
  BotRuntimeContextSnapshot,
  BotSoulProposal,
} from '../../../../../src/shared/bot-system.ts';
import {
  BOT_DOCUMENTS,
  type BotDocument,
  type BotRevision,
} from '../../../../../src/shared/bot-workspace.ts';
import {MpMarkdown} from '../MpMarkdown.tsx';
import {t, type StudioLang} from '../studioLocale.ts';
import {botApi} from './botApi.ts';

function computeLineDiff(beforeText: string, afterText: string): string {
  const prev = beforeText.split('\n');
  const next = afterText.split('\n');
  const diff: string[] = [];
  const total = Math.max(prev.length, next.length);
  for (let i = 0; i < total; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (a === b) {
      if (a !== undefined) diff.push(`  ${a}`);
    } else {
      if (a !== undefined) diff.push(`- ${a}`);
      if (b !== undefined) diff.push(`+ ${b}`);
    }
  }
  return diff.join('\n');
}

function docStats(text: string): {
  readonly lines: number;
  readonly words: number;
} {
  if (!text) return {lines: 0, words: 0};
  const lines = text.split(/\r?\n/).length;
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return {lines, words};
}

export function BotSoulEditor({
  language,
  botId,
  activeFile,
  onSelectFile,
  onBotUpdated,
}: {
  readonly language: StudioLang;
  readonly botId: string;
  readonly activeFile: BotDocument;
  readonly onSelectFile: (file: BotDocument) => void;
  readonly onBotUpdated?: () => void;
}) {
  const [content, setContent] = useState('');
  const [savedContent, setSavedContent] = useState('');
  const [revision, setRevision] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflictDiskContent, setConflictDiskContent] = useState<string | null>(
    null,
  );
  const [conflictDiskRevision, setConflictDiskRevision] = useState<
    string | null
  >(null);
  const [error, setError] = useState('');

  const [showPreview, setShowPreview] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [versions, setVersions] = useState<readonly BotRevision[]>([]);

  const [proposals, setProposals] = useState<readonly BotSoulProposal[]>([]);
  const [showProposeModal, setShowProposeModal] = useState(false);
  const [proposalRationale, setProposalRationale] = useState('');

  const [runtimeCtx, setRuntimeCtx] =
    useState<BotRuntimeContextSnapshot | null>(null);
  const [memoryState, setMemoryState] = useState<BotMemoryState | null>(null);
  const [newFactText, setNewFactText] = useState('');
  const [selectedTopicFile, setSelectedTopicFile] = useState<string | null>(
    null,
  );
  const [newTopicName, setNewTopicName] = useState('');
  const [newTopicBody, setNewTopicBody] = useState('');

  const dirty = content !== savedContent;
  const stats = useMemo(() => docStats(content), [content]);

  const loadDocument = useCallback(async () => {
    setLoading(true);
    setError('');
    setConflictDiskContent(null);
    setConflictDiskRevision(null);
    try {
      const doc = await botApi.getDocument(botId, activeFile);
      setContent(doc.content);
      setSavedContent(doc.content);
      setRevision(doc.revision);
      if (activeFile === 'SOUL.md') {
        const propsRes = await botApi.listSoulProposals(botId);
        setProposals(propsRes.proposals);
      } else {
        setProposals([]);
      }
      if (activeFile === 'MEMORY.md') {
        const mem = await botApi.getMemory(botId);
        setMemoryState(mem);
      } else {
        setMemoryState(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [botId, activeFile]);

  const loadHistory = useCallback(async () => {
    const res = await botApi.getDocumentHistory(botId, activeFile);
    setVersions(res.versions);
  }, [botId, activeFile]);

  useEffect(() => {
    void loadDocument();
    if (showHistory) {
      void loadHistory();
    }
  }, [loadDocument, loadHistory, showHistory]);

  const handleSave = async (overrideRevision?: string) => {
    setSaving(true);
    setError('');
    try {
      const targetRev = overrideRevision ?? revision;
      const saved = await botApi.saveDocument(
        botId,
        activeFile,
        content,
        targetRev,
      );
      setContent(saved.content);
      setSavedContent(saved.content);
      setRevision(saved.revision);
      setConflictDiskContent(null);
      setConflictDiskRevision(null);
      if (showHistory) await loadHistory();
      if (activeFile === 'MEMORY.md') {
        setMemoryState(await botApi.getMemory(botId));
      }
      onBotUpdated?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes('conflict') || msg.includes('Reload')) {
        try {
          const latest = await botApi.getDocument(botId, activeFile);
          setConflictDiskContent(latest.content);
          setConflictDiskRevision(latest.revision);
        } catch {
          // ignore
        }
      }
      setError(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleRestore = async (versionId: string) => {
    setSaving(true);
    setError('');
    try {
      const restored = await botApi.restoreDocument(
        botId,
        activeFile,
        versionId,
        revision,
      );
      setContent(restored.content);
      setSavedContent(restored.content);
      setRevision(restored.revision);
      setConflictDiskContent(null);
      setConflictDiskRevision(null);
      if (showHistory) await loadHistory();
      onBotUpdated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const pendingProposal = proposals.find(p => p.status === 'pending') ?? null;

  return (
    <div className="bot-soul-workspace">
      <div className="bot-doc-tabs-bar">
        <div className="bot-files" role="tablist">
          {BOT_DOCUMENTS.map(file => (
            <button
              key={file}
              type="button"
              role="tab"
              aria-selected={activeFile === file}
              className={activeFile === file ? 'active' : ''}
              onClick={() => onSelectFile(file)}
            >
              {file}
            </button>
          ))}
        </div>
        <div className="bot-doc-action-group">
          <span className="bot-rev-pill" title={revision}>
            rev {revision.slice(0, 8)}
          </span>
          <span
            className={`bot-save-pill ${dirty ? 'is-unsaved' : 'is-saved'}`}
          >
            {saving
              ? t(language, '保存中…', 'Saving…')
              : dirty
                ? t(language, '未保存', 'Unsaved')
                : t(language, '已保存', 'Saved')}
          </span>
          <button
            type="button"
            className="bot-btn-secondary"
            onClick={() => setShowPreview(prev => !prev)}
          >
            {showPreview
              ? t(language, '隐藏预览', 'Hide preview')
              : t(language, '渲染预览', 'Preview')}
          </button>
          <button
            type="button"
            className="bot-btn-secondary"
            onClick={() => {
              const next = !showHistory;
              setShowHistory(next);
              if (next) void loadHistory();
            }}
          >
            {t(language, '版本差异', 'Diffs')}
          </button>
          <button
            type="button"
            className="bot-btn-secondary"
            onClick={async () => {
              if (runtimeCtx) {
                setRuntimeCtx(null);
              } else {
                const ctx = await botApi.getRuntimeContext(botId);
                setRuntimeCtx(ctx);
              }
            }}
          >
            {runtimeCtx
              ? t(language, '关闭上下文', 'Hide prompt')
              : t(language, '运行时上下文', 'Runtime Prompt')}
          </button>
          <button
            type="button"
            className="bot-btn-primary"
            disabled={!dirty || saving}
            onClick={() => void handleSave()}
          >
            {t(language, '保存', 'Save')}
          </button>
        </div>
      </div>

      {conflictDiskContent !== null && conflictDiskRevision !== null && (
        <div className="bot-conflict-banner">
          <span>
            {t(
              language,
              '该文档已在磁盘被其他线程或编辑器更新，请选择处理方式：',
              'Document changed on disk since you started editing:',
            )}
          </span>
          <div className="bot-conflict-actions">
            <button
              type="button"
              className="bot-btn-secondary"
              onClick={() => {
                setContent(conflictDiskContent);
                setSavedContent(conflictDiskContent);
                setRevision(conflictDiskRevision);
                setConflictDiskContent(null);
                setConflictDiskRevision(null);
                setError('');
              }}
            >
              {t(language, '采用磁盘版本 (Use theirs)', 'Use theirs')}
            </button>
            <button
              type="button"
              className="bot-btn-primary"
              onClick={() => void handleSave(conflictDiskRevision)}
            >
              {t(language, '保留我的修改 (Keep mine)', 'Keep mine')}
            </button>
          </div>
        </div>
      )}

      {activeFile === 'SOUL.md' && pendingProposal && (
        <div className="bot-proposal-banner">
          <div className="bot-proposal-info">
            <strong>
              {t(language, '待审 SOUL.md 修订提案', 'Pending SOUL.md Proposal')}
            </strong>
            <span>
              {t(language, '提议方：', 'By: ')} {pendingProposal.proposer} ·{' '}
              {pendingProposal.rationale}
            </span>
          </div>
          <div className="bot-conflict-actions">
            <button
              type="button"
              className="bot-btn-secondary"
              onClick={async () => {
                await botApi.resolveSoulProposal(
                  botId,
                  pendingProposal.id,
                  'reject',
                );
                await loadDocument();
              }}
            >
              {t(language, '驳回', 'Reject')}
            </button>
            <button
              type="button"
              className="bot-btn-primary"
              onClick={async () => {
                await botApi.resolveSoulProposal(
                  botId,
                  pendingProposal.id,
                  'approve',
                  true,
                );
                await loadDocument();
                onBotUpdated?.();
              }}
            >
              {t(language, '批准并固化版本', 'Approve & Pin')}
            </button>
          </div>
        </div>
      )}

      {runtimeCtx && (
        <div className="bot-runtime-ctx-panel">
          <div className="bot-runtime-ctx-head">
            <strong>
              {t(
                language,
                '运行时提示词装配快照（权限隔离校验）',
                'Assembled Runtime Context (Capability Boundary Enforced)',
              )}
            </strong>
            <span className="bot-mini-pill">
              permission: {runtimeCtx.permissionMode}
            </span>
            <span className="bot-mini-pill">
              SOUL: {runtimeCtx.soulRevision.slice(0, 8)}
            </span>
            <span className="bot-mini-pill">
              CLI: {runtimeCtx.primaryCli} {runtimeCtx.model || ''}
            </span>
          </div>
          <pre className="bot-runtime-ctx-pre">
            {runtimeCtx.assembledPrompt}
          </pre>
        </div>
      )}

      <div className={`bot-editor-split ${showPreview ? 'has-preview' : ''}`}>
        <div className="bot-editor-pane">
          <textarea
            value={content}
            disabled={loading}
            onChange={e => setContent(e.target.value)}
            aria-label={activeFile}
          />
          <div className="bot-editor-statusbar">
            <span>
              {stats.lines} {t(language, '行', 'lines')} · {stats.words}{' '}
              {t(language, '词', 'words')}
            </span>
            {activeFile === 'SOUL.md' && (
              <button
                type="button"
                className="bot-link-btn"
                onClick={() => setShowProposeModal(v => !v)}
              >
                {t(language, '以修订提案提交审核…', 'Submit as SOUL proposal…')}
              </button>
            )}
          </div>
        </div>

        {showPreview && (
          <div
            className="bot-preview-pane"
            title={t(
              language,
              '双击切换回编辑焦点',
              'Double-click to focus editor',
            )}
            onDoubleClick={() => {
              const area = document.querySelector<HTMLTextAreaElement>(
                '.bot-editor-pane textarea',
              );
              area?.focus();
            }}
          >
            <MpMarkdown text={content} />
          </div>
        )}
      </div>

      {showProposeModal && activeFile === 'SOUL.md' && (
        <div className="bot-propose-bar">
          <input
            type="text"
            value={proposalRationale}
            onChange={e => setProposalRationale(e.target.value)}
            placeholder={t(
              language,
              '填写本次 SOUL.md 修订依据（供工程总管/用户审签）…',
              'Rationale for this SOUL.md revision proposal…',
            )}
          />
          <button
            type="button"
            className="bot-btn-primary"
            onClick={async () => {
              await botApi.proposeSoulRevision(
                botId,
                content,
                proposalRationale || 'SOUL.md update proposal',
                'bot',
              );
              setProposalRationale('');
              setShowProposeModal(false);
              await loadDocument();
            }}
          >
            {t(language, '提交提案', 'Submit Proposal')}
          </button>
        </div>
      )}

      {error && <p className="bot-inline-error">{error}</p>}

      {showHistory && (
        <div className="bot-history">
          <div className="bot-history-head">
            <strong>
              {t(
                language,
                `${activeFile} 版本快照历史 (${versions.length})`,
                `${activeFile} Revision History (${versions.length})`,
              )}
            </strong>
          </div>
          {versions
            .filter((v, idx) => idx > 0 || v.content !== content)
            .slice(0, 6)
            .map(v => (
              <div key={v.id} className="bot-history-entry">
                <div className="bot-history-entry-head">
                  <span>
                    #{v.id} · {new Date(v.createdAt).toLocaleString()}
                  </span>
                  <button
                    type="button"
                    className="bot-btn-secondary"
                    disabled={saving}
                    onClick={() => void handleRestore(v.id)}
                  >
                    {t(language, '恢复此版本', 'Restore version')}
                  </button>
                </div>
                <pre>{computeLineDiff(v.content, content)}</pre>
              </div>
            ))}
          {versions.filter((v, idx) => idx > 0 || v.content !== content)
            .length === 0 && (
            <p className="bot-muted-sub">
              {t(
                language,
                '当前内容与初始版本一致，尚无历史差异。',
                'Current content matches the initial snapshot; no diffs yet.',
              )}
            </p>
          )}
        </div>
      )}

      {activeFile === 'MEMORY.md' && memoryState && (
        <div className="bot-memory-panel">
          <div className="bot-memory-col">
            <div className="bot-memory-head">
              <strong>
                {t(
                  language,
                  '结构化长期事实 (Facts)',
                  'Structured Memory Facts',
                )}
              </strong>
              <span className="bot-mini-pill">
                {memoryState.facts.filter(f => !f.retracted).length}
              </span>
            </div>
            <div className="bot-memory-add-row">
              <input
                type="text"
                value={newFactText}
                onChange={e => setNewFactText(e.target.value)}
                placeholder={t(
                  language,
                  '新增一条置顶约束或事实…',
                  'Pin a durable engineering fact…',
                )}
              />
              <button
                type="button"
                className="bot-btn-primary"
                disabled={!newFactText.trim()}
                onClick={async () => {
                  const updated = await botApi.addMemoryFact(
                    botId,
                    newFactText,
                    memoryState.mainRevision,
                  );
                  setMemoryState(updated);
                  setNewFactText('');
                  await loadDocument();
                }}
              >
                {t(language, '记住', 'Pin Fact')}
              </button>
            </div>
            <ul className="bot-facts-list">
              {memoryState.facts.map(fact => (
                <li
                  key={fact.id}
                  className={fact.retracted ? 'is-retracted' : ''}
                >
                  <span>{fact.text}</span>
                  {!fact.retracted && (
                    <button
                      type="button"
                      className="bot-chip-btn"
                      onClick={async () => {
                        const updated = await botApi.forgetMemoryFact(
                          botId,
                          fact.lineNumber,
                        );
                        setMemoryState(updated);
                        await loadDocument();
                      }}
                    >
                      {t(language, '撤回', 'Forget')}
                    </button>
                  )}
                </li>
              ))}
              {memoryState.facts.length === 0 && (
                <li className="bot-muted-sub">
                  {t(language, '暂无记忆条目', 'No structured facts yet')}
                </li>
              )}
            </ul>
          </div>

          <div className="bot-memory-col">
            <div className="bot-memory-head">
              <strong>
                {t(
                  language,
                  '主题与日志档案 (memory/*.md)',
                  'Topic & Daily Memory Files',
                )}
              </strong>
              <span className="bot-mini-pill">{memoryState.topics.length}</span>
            </div>
            <div className="bot-topics-pills">
              {memoryState.topics.map(tp => (
                <button
                  key={tp.file}
                  type="button"
                  className={`bot-chip-btn ${selectedTopicFile === tp.file ? 'is-active' : ''}`}
                  onClick={() => setSelectedTopicFile(tp.file)}
                >
                  {tp.file}
                </button>
              ))}
            </div>
            {selectedTopicFile && (
              <pre className="bot-topic-preview">
                {memoryState.topics.find(
                  tItem => tItem.file === selectedTopicFile,
                )?.content ?? ''}
              </pre>
            )}
            <div className="bot-topic-new">
              <input
                type="text"
                value={newTopicName}
                onChange={e => setNewTopicName(e.target.value)}
                placeholder={t(
                  language,
                  '主题文件名 (如 architecture.md)',
                  'Topic filename (e.g. architecture.md)',
                )}
              />
              <textarea
                rows={2}
                value={newTopicBody}
                onChange={e => setNewTopicBody(e.target.value)}
                placeholder={t(
                  language,
                  '主题备忘内容…',
                  'Topic note markdown…',
                )}
              />
              <button
                type="button"
                className="bot-btn-secondary"
                disabled={!newTopicName.trim() || !newTopicBody.trim()}
                onClick={async () => {
                  const updated = await botApi.saveMemoryTopic(
                    botId,
                    newTopicName.trim(),
                    newTopicBody,
                  );
                  setMemoryState(updated);
                  setSelectedTopicFile(
                    newTopicName.trim().endsWith('.md')
                      ? newTopicName.trim()
                      : `${newTopicName.trim()}.md`,
                  );
                  setNewTopicName('');
                  setNewTopicBody('');
                }}
              >
                {t(language, '保存主题文件', 'Save Topic File')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
