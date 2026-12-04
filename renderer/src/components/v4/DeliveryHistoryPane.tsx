import {createPortal} from 'react-dom';
import {Suspense, useEffect, useState} from 'react';
import {lazyWithRetry} from '../../lib/lazy-with-retry.ts';
import {v4Fetch} from '../../api/v4-client.ts';
import type {WhiteboardRecord} from '../../../../src/shared/workspace-suite-types.ts';
import {AgentBrandIcon, type AgentBrandId} from './AgentAvatar.tsx';
import {StarburstMark} from './CdsIcon.tsx';
import {
  ClaudeToolActivityStack,
  type StreamToolCallItem,
} from './ClaudeStreamCards.tsx';
import {MpMarkdown} from './MpMarkdown.tsx';
import './delivery-history.css';
const Canvas = lazyWithRetry(() => import('./FrameworkCanvas.tsx'), {
  reloadKey: 'DeliveryHistoryFrameworkCanvas',
});
type Archive = {id: string; updatedAt: string; title?: string};
type Message = {
  id: string;
  at: string;
  speaker: string;
  model?: string;
  text: string;
  kind: string;
};
type Note = {
  id: string;
  at: string;
  title: string;
  author: string;
  text: string;
  kind: string;
};
type Meeting = {id: string; at: string; title: string; turns: Message[]};
type Board = {
  id: string;
  title: string;
  summary: string;
  at: string;
  elements: WhiteboardRecord['elements'];
  entities: WhiteboardRecord['embeddedEntities'];
  scene?: string | null;
  template?: WhiteboardRecord['template'];
  updatedAt?: string;
};
type Project = {
  id: string;
  name: string;
  goal: string;
  base: string;
  events: {
    id: number;
    kind: string;
    at: string;
    data: Record<string, unknown>;
  }[];
  messages: Message[];
  documents: Note[];
  meetings: Meeting[];
  boards: Board[];
  evidence: {
    已验证?: boolean;
    候选?: string;
    错误?: string;
    独立验收?: {命令: string; 退出码: number; 日志SHA256: string};
  };
  diff: string;
  log: string;
  receipts?: {worker: string; edits: unknown; artifact: unknown}[];
  drawingExchange?: {request: string; reply: string};
  attempts?: {
    title: string;
    at: string;
    base: string;
    candidate: string;
    request: string;
    messages: Message[];
    diff: string;
    workerStatus: string;
    workerError?: string;
    compiled: boolean;
    gateLabel?: string;
    browser: {passed: boolean; reason?: string; measured?: unknown};
    screenshot: string;
  }[];
  extraProof?: {title: string; text: string}[];
  documentExchange?: {request: string; reply: string; model: string};
};
type History = {
  assessment?: {complete: boolean; passed: boolean | null};
  live?: boolean;
  source: string;
  start: string;
  end: string | null;
  messages: Message[];
  projects: Project[];
  tools: {
    id: string;
    name: string;
    at: string;
    state: string;
    result: unknown;
  }[];
};
const sections = ['记录', '会议', '项目文档', '白板', '代码与验收'] as const;
type Section = (typeof sections)[number];
const fmt = (stamp: string) =>
  new Date(stamp).toLocaleString('zh-CN', {hour12: false});
const names: Record<string, string> = {
  'worker-request': '发给工人的完整委托',
  'worker-response': '工人的原始答复',
  instruction: '总管派工',
  'worker-start': '工人开始工作',
  'worker-progress': '工人进展',
  'worker-end': '工人提交结果',
  'worker-failed': '工人报告失败',
  checkpoint: '检查点',
  gate: '门禁结果',
  topology: '调度决定',
  'persistent-worker': '工人会话',
  'review-required': '等待审校',
  'workers-admitted': '工人已就绪',
};
function extractBalancedJsonObject(raw: string): string | null {
  if (!raw.startsWith('{')) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return raw.slice(0, i + 1);
      }
    }
  }
  return null;
}

function parseEmbeddedJson(text: string): {
  lead: string;
  json: Record<string, unknown> | null;
} {
  const tryParseObj = (raw: string): Record<string, unknown> | null => {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
    return null;
  };
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    const balanced = extractBalancedJsonObject(trimmed);
    const direct = tryParseObj(balanced ?? trimmed);
    if (direct) return {lead: '', json: direct};
  }
  const idx = text.search(/\n\s*\{/);
  if (idx >= 0) {
    const braceStart = text.indexOf('{', idx);
    const tail = text.slice(braceStart).trim();
    const balanced = extractBalancedJsonObject(tail);
    if (balanced) {
      const parsed = tryParseObj(balanced);
      if (parsed) {
        return {lead: text.slice(0, idx).trim(), json: parsed};
      }
    }
    const parsed = tryParseObj(tail);
    if (parsed) {
      return {lead: text.slice(0, idx).trim(), json: parsed};
    }
  }
  return {lead: '', json: null};
}

function summarizePayloadChips(
  obj: Record<string, unknown>,
): Array<{key: string; val: string}> {
  const chips: Array<{key: string; val: string}> = [];
  for (const [k, v] of Object.entries(obj)) {
    if (chips.length >= 4) break;
    if (v === null || v === undefined) continue;
    if (
      typeof v === 'string' ||
      typeof v === 'number' ||
      typeof v === 'boolean'
    ) {
      const str = String(v);
      chips.push({key: k, val: str.length > 26 ? `${str.slice(0, 24)}…` : str});
    }
  }
  return chips;
}

function Text({text}: {text: string}) {
  const embedded = parseEmbeddedJson(text);
  const looksLikeStructuredPayload = /^\s*[[{]/.test(text) || embedded.json;
  if (embedded.json) {
    const chips = summarizePayloadChips(embedded.json);
    return (
      <>
        {embedded.lead ? <MpMarkdown text={embedded.lead} /> : null}
        {chips.length > 0 ? (
          <div className="delivery-payload-chips">
            {chips.map(c => (
              <span key={c.key} className="delivery-payload-chip">
                <b>{c.key}</b>
                <span>{c.val}</span>
              </span>
            ))}
          </div>
        ) : null}
        <details className="yj-fold">
          <summary>查看结构化上下文（{text.length} 字符）</summary>
          <pre>{text}</pre>
        </details>
      </>
    );
  }
  return text.length > 1150 || looksLikeStructuredPayload ? (
    <>
      <div className="delivery-message-preview">
        {looksLikeStructuredPayload ? (
          <span className="delivery-payload-chip">结构化上下文</span>
        ) : (
          <MpMarkdown text={text.slice(0, 320) + '…'} />
        )}
      </div>
      <details className="yj-fold">
        <summary>展开完整原文（{text.length} 字符）</summary>
        <pre>{text}</pre>
      </details>
    </>
  ) : (
    <MpMarkdown text={text} />
  );
}
function UnifiedDiffView({text}: {text: string}) {
  const lines = text.split('\n');
  return (
    <pre className="yj-diff-block">
      {lines.map((line, index) => {
        const kind = line.startsWith('@@')
          ? 'is-hunk'
          : line.startsWith('+++') ||
              line.startsWith('---') ||
              line.startsWith('diff ')
            ? 'is-meta'
            : line.startsWith('+')
              ? 'is-add'
              : line.startsWith('-')
                ? 'is-del'
                : '';
        return (
          <span className={`yj-diff-line ${kind}`} key={`${index}-${line}`}>
            {line}
            {index < lines.length - 1 ? '\n' : ''}
          </span>
        );
      })}
    </pre>
  );
}
function speakerKind(
  speaker: string,
): 'human' | 'chief' | 'architect' | 'reviewer' | 'worker' {
  const value = speaker.toLowerCase();
  if (value.includes('human') || value.includes('人') || value.includes('提交'))
    return 'human';
  if (value.includes('架构')) return 'architect';
  if (value.includes('验') || value.includes('review')) return 'reviewer';
  if (value.includes('工人') || value.includes('worker')) return 'worker';
  return 'chief';
}
function resolveSpeakerBrand(
  speaker: string,
  model?: string,
): AgentBrandId | 'prismatic' {
  const raw = `${speaker} ${model ?? ''}`.toLowerCase();
  if (speakerKind(speaker) === 'human') return 'human';
  if (raw.includes('claude')) return 'claude-code';
  if (raw.includes('codex') || raw.includes('openai') || raw.includes('gpt'))
    return 'codex';
  if (raw.includes('gemini')) return 'gemini';
  if (raw.includes('deepseek')) return 'deepseek';
  if (raw.includes('qwen')) return 'qwen';
  if (raw.includes('opencode')) return 'opencode';
  if (raw.includes('cursor')) return 'cursor';
  if (raw.includes('pi·') || raw.startsWith('pi ') || raw.includes('pi-'))
    return 'pi';
  if (raw.includes('agy') || raw.includes('antigravity')) return 'agy';
  return 'prismatic';
}
function SpeakerAvatar({
  speaker,
  model,
  theme,
}: {
  speaker: string;
  model?: string;
  theme: 'dark' | 'light';
}) {
  const kind = speakerKind(speaker);
  const brand = resolveSpeakerBrand(speaker, model);
  return (
    <span className={`delivery-avatar is-${kind}`} aria-hidden="true">
      {brand === 'prismatic' ? (
        <StarburstMark size={17} prismatic />
      ) : brand === 'human' ? (
        <span className="delivery-human-orb" />
      ) : (
        <AgentBrandIcon kernelId={brand} theme={theme} size={17} />
      )}
    </span>
  );
}
function Messages({
  items,
  theme = 'light',
}: {
  items: Message[];
  theme?: 'dark' | 'light';
}) {
  return (
    <div className="delivery-message-list">
      {items.map((m, i) => {
        const kind = speakerKind(m.speaker);
        return (
          <article
            className={`delivery-statement is-${kind}`}
            data-role={kind}
            key={m.id + '-' + i}
          >
            <SpeakerAvatar speaker={m.speaker} model={m.model} theme={theme} />
            <div className="delivery-statement-content">
              <header>
                <b>{m.speaker}</b>
                {m.model && <span className="delivery-via">{m.model}</span>}
                <time>{fmt(m.at)}</time>
              </header>
              <Text text={m.text} />
            </div>
          </article>
        );
      })}
    </div>
  );
}
function ProcessStageFlow({
  p,
  index,
  onJumpSection,
}: {
  p: Project;
  index: number;
  onJumpSection: (s: Section) => void;
}) {
  const phasePrefix = `P${index + 1}`;
  const stages: Array<{
    id: string;
    label: string;
    detail: string;
    state: 'passed' | 'active' | 'pending';
    target: Section;
  }> = [
    {
      id: `${phasePrefix}-01`,
      label: '需求与派工',
      detail: `${p.messages.length} 条记录`,
      state:
        p.messages.length > 0 || p.events.length > 0 ? 'passed' : 'pending',
      target: '记录',
    },
    {
      id: `${phasePrefix}-02`,
      label: '多 Agent 会议',
      detail: `${p.meetings.length} 场会议`,
      state: p.meetings.length > 0 ? 'passed' : 'pending',
      target: '会议',
    },
    {
      id: `${phasePrefix}-03`,
      label: '规格与白板',
      detail: `${p.documents.length} 文档 · ${p.boards.length} 白板`,
      state:
        p.documents.length > 0 || p.boards.length > 0 ? 'passed' : 'pending',
      target: p.documents.length > 0 ? '项目文档' : '白板',
    },
    {
      id: `${phasePrefix}-04`,
      label: '独立验收',
      detail: p.evidence.已验证
        ? '已验证'
        : (p.receipts?.length ?? 0) > 0
          ? `${p.receipts?.length ?? 0} 回执`
          : '待验证',
      state: p.evidence.已验证
        ? 'passed'
        : (p.receipts?.length ?? 0) > 0
          ? 'active'
          : 'pending',
      target: '代码与验收',
    },
  ];
  const doneCount = stages.filter(s => s.state === 'passed').length;
  const pct = Math.round((doneCount / stages.length) * 100);
  return (
    <div className="delivery-twin-strip" aria-label={`${p.name} 阶段任务分解`}>
      <div className="delivery-twin-head">
        <span className="delivery-twin-code">{phasePrefix}</span>
        <strong>{p.name}</strong>
        <span className="delivery-twin-progress-text">
          {doneCount}/{stages.length} 阶段
        </span>
      </div>
      <div className="delivery-twin-bar">
        <div style={{width: `${pct}%`}} />
      </div>
      <div className="delivery-twin-nodes">
        {stages.map(stage => (
          <button
            key={stage.id}
            type="button"
            className={`delivery-twin-node is-${stage.state}`}
            onClick={() => onJumpSection(stage.target)}
          >
            <span className="delivery-twin-node-top">
              <i className="delivery-twin-dot" />
              <code>{stage.id}</code>
            </span>
            <b>{stage.label}</b>
            <small>{stage.detail}</small>
          </button>
        ))}
      </div>
    </div>
  );
}

function ProjectRecord({
  p,
  section,
  theme,
}: {
  p: Project;
  section: Section;
  theme: 'dark' | 'light';
}) {
  if (section === '会议')
    return (
      <>
        {p.meetings.length === 0 && <p>本次运行没有留下会议记录。</p>}
        {p.meetings.map((m, i) => (
          <details
            className="yj-meeting-card"
            open={i === p.meetings.length - 1}
            key={m.id}
          >
            <summary>
              <span className="delivery-summary-icon" aria-hidden="true">
                ◎
              </span>
              <span>{m.title}</span>
              <span className="delivery-count-badge">{m.turns.length}</span>
            </summary>
            <Messages items={m.turns} theme={theme} />
          </details>
        ))}
      </>
    );
  if (section === '项目文档')
    return (
      <>
        {p.documents.map(d => (
          <details
            className="yj-doc-card"
            key={d.id}
            open={d.kind === 'ai_spec'}
          >
            <summary>{d.title}</summary>
            <small>
              {d.author} · {fmt(d.at)}
            </small>
            <MpMarkdown text={d.text} />
          </details>
        ))}
        {p.documentExchange && (
          <details>
            <summary>编写规格时的原始委托与答复</summary>
            <pre>{p.documentExchange.request}</pre>
            <small>{p.documentExchange.model}</small>
            <MpMarkdown text={p.documentExchange.reply} />
          </details>
        )}
      </>
    );
  if (section === '白板')
    return (
      <>
        {p.drawingExchange && (
          <details>
            <summary>架构图的原始委托与答复</summary>
            <pre>{p.drawingExchange.request}</pre>
            <pre>{p.drawingExchange.reply}</pre>
          </details>
        )}
        {[...p.boards]
          .sort(
            (a, b) =>
              Number(b.title.includes('组件、调用')) -
              Number(a.title.includes('组件、调用')),
          )
          .map(b => (
            <details open key={b.id}>
              <summary>{b.title}</summary>
              <small>
                {fmt(b.at)} · {b.id}
              </small>
              <small>画布显示卡片摘要，下方可展开原文。</small>
              <div className="delivery-board">
                <button
                  className="delivery-zoom"
                  type="button"
                  onClick={e => {
                    const frame = e.currentTarget.parentElement;
                    if (document.fullscreenElement === frame)
                      void document.exitFullscreen();
                    else if (frame) void frame.requestFullscreen();
                  }}
                >
                  <span>放大画布</span>
                  <span>退出全屏</span>
                </button>
                <Suspense fallback={<p>正在读取画布</p>}>
                  <Canvas
                    theme={theme}
                    language="zh-CN"
                    board={{
                      id: b.id,
                      title: b.title,
                      sessionId: p.id,
                      template: b.template ?? 'blank',
                      summary: b.summary,
                      collaborators: [],
                      elements: b.elements.map(e =>
                        e.kind === 'connector'
                          ? e
                          : {
                              ...e,
                              text: [
                                e.title,
                                e.text.length > 70
                                  ? e.text.slice(0, 69) + '…'
                                  : e.text,
                              ]
                                .filter(Boolean)
                                .filter((v, i, a) => a.indexOf(v) === i)
                                .join('\n'),
                            },
                      ),
                      embeddedEntities: b.entities,
                      excalidrawJson: b.scene ?? null,
                      createdAt: b.at,
                      updatedAt: b.updatedAt ?? b.at,
                    }}
                  />
                </Suspense>
              </div>
              {b.elements
                .filter(e => e.kind !== 'connector' || e.title)
                .map(e => (
                  <details key={e.id}>
                    <summary>{e.title || '画板文字'}</summary>
                    <p>
                      {e.kind === 'connector'
                        ? [e.fromId, e.toId]
                            .map(
                              id =>
                                b.elements.find(n => n.id === id)?.title ?? id,
                            )
                            .join(' → ')
                        : e.text}
                    </p>
                  </details>
                ))}
            </details>
          ))}
      </>
    );
  if (section === '代码与验收')
    return (
      <>
        <p className="delivery-verdict">
          {p.evidence.已验证 ? '独立克隆验收通过' : '尚无通过的独立验收回执'}
        </p>
        {p.attempts?.map(a => (
          <details className="yj-attempt-card" key={a.candidate}>
            <summary>
              <span
                className={`delivery-status-dot ${a.browser.passed ? 'is-ok' : 'is-warn'}`}
                aria-hidden="true"
              />
              <span>{a.title}</span>
              <span className="delivery-state-badge">
                {a.browser.passed ? '通过' : '未通过'}
              </span>
            </summary>
            <time>{fmt(a.at)}</time>
            <p>
              起点 <code>{a.base}</code>
            </p>
            <p>
              候选 <code>{a.candidate}</code>
            </p>
            <p>{a.request}</p>
            <p>
              独立编译{a.compiled ? '通过' : '失败'}。工人结束状态{' '}
              {a.workerStatus}。{a.workerError}
            </p>
            <div className="delivery-metric-grid">
              <span>
                <b>结果</b>
                {a.browser.passed ? '通过' : '未通过'}
              </span>
              {a.browser.measured
                ? Object.entries(a.browser.measured as Record<string, unknown>)
                    .slice(0, 6)
                    .map(([key, value]) => (
                      <span key={key}>
                        <b>{key}</b>
                        {String(value)}
                      </span>
                    ))
                : null}
            </div>
            <details className="yj-fold">
              <summary>查看原始浏览器回执</summary>
              <pre>{JSON.stringify(a.browser, null, 2)}</pre>
            </details>
            {a.screenshot.startsWith('data:image/png;base64,') && (
              <img
                className="delivery-candidate-image"
                src={a.screenshot}
                alt={a.title + '在独立浏览器中实测的画面'}
              />
            )}
            <details>
              <summary>这次续修的工人对话与工具往返</summary>
              <Messages items={a.messages} theme={theme} />
            </details>
            <details>
              <summary>这次续修的完整代码差异</summary>
              <UnifiedDiffView text={a.diff} />
            </details>
          </details>
        ))}
        {p.extraProof?.map(x => (
          <details key={x.title}>
            <summary>{x.title}</summary>
            <pre>{x.text}</pre>
          </details>
        ))}
        {p.base && (
          <p>
            基线 <code>{p.base}</code>
          </p>
        )}
        {p.evidence.候选 && (
          <p>
            候选 <code>{p.evidence.候选}</code>
          </p>
        )}
        {p.evidence.独立验收 && (
          <>
            <code>{p.evidence.独立验收.命令}</code>
            <p>退出码 {p.evidence.独立验收.退出码}</p>
            <details>
              <summary>验收日志 SHA256</summary>
              <code>{p.evidence.独立验收.日志SHA256}</code>
            </details>
          </>
        )}
        {p.evidence.错误 && <p>{p.evidence.错误}</p>}
        {p.receipts?.map(r => (
          <details key={r.worker}>
            <summary>工人提交的文件与原生验证回执 · {r.worker}</summary>
            <pre>{JSON.stringify(r.edits, null, 2)}</pre>
            <pre>{JSON.stringify(r.artifact, null, 2)}</pre>
          </details>
        ))}
        {p.diff && (
          <details open>
            <summary>Git 实际改动</summary>
            <pre>{p.diff}</pre>
          </details>
        )}
        {p.log && (
          <details open>
            <summary>独立克隆的原始命令输出</summary>
            <pre>{p.log}</pre>
          </details>
        )}
      </>
    );
  const items = [
    ...p.messages,
    ...p.meetings.flatMap(m =>
      m.turns.map(t => ({...t, speaker: t.speaker + ' · ' + m.title})),
    ),
    ...p.events.map(e => ({
      id: 'event-' + e.id,
      at: e.at,
      speaker: names[e.kind] || e.kind,
      model: typeof e.data.model === 'string' ? e.data.model : undefined,
      kind: 'event',
      text: String(
        e.data.text ||
          e.data.instruction ||
          e.data.summary ||
          e.data.command ||
          e.data.digest ||
          e.data.error ||
          JSON.stringify(e.data, null, 2),
      ),
    })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  return (
    <>
      <h4>{p.goal}</h4>
      <Messages items={items} theme={theme} />
    </>
  );
}
export default function DeliveryHistoryPane({
  theme,
}: {
  theme: 'dark' | 'light';
}) {
  const [archives, setArchives] = useState<Archive[]>([]),
    [id, select] = useState(''),
    [record, setRecord] = useState<History | null>(null);
  const [scope, setScope] = useState(''),
    [section, choose] = useState<Section>('会议'),
    [error, setError] = useState(''),
    [loaded, setLoaded] = useState(false),
    [revision, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    v4Fetch<{archives: Archive[]}>('/api/v4/delivery-archives')
      .then(r => {
        if (active) {
          setArchives(r.archives);
          select(old =>
            r.archives.some(a => a.id === old)
              ? old
              : (r.archives[0]?.id ?? ''),
          );
          setLoaded(true);
        }
      })
      .catch(e => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [revision]);
  useEffect(() => {
    if (!id) return;
    let active = true;
    setError('');
    v4Fetch<{record: History}>(
      '/api/v4/delivery-archives/' + encodeURIComponent(id),
    )
      .then(r => {
        if (active) setRecord(r.record);
      })
      .catch(e => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [id, revision]);
  useEffect(() => {
    if (!record?.live) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refresh(n => n + 1);
    }, 10000);
    return () => window.clearInterval(timer);
  }, [record?.live]);
  const conversation = document.getElementById('delivery-conversation');
  const selected = record?.projects.find(p => p.id === scope);
  return (
    <section data-testid="delivery-history-pane" className="delivery-reading">
      {conversation &&
        record &&
        createPortal(
          <div className="delivery-reading delivery-transcript">
            <h3>{selected ? selected.name + ' · 派工与回复' : '工程总管'}</h3>
            <Messages
              items={selected ? selected.messages : record.messages}
              theme={theme}
            />
            {selected && (
              <details open>
                <summary>执行过程与会议发言</summary>
                <ProjectRecord
                  p={{...selected, messages: []}}
                  section="记录"
                  theme={theme}
                />
              </details>
            )}
          </div>,
          conversation,
        )}
      <div className="delivery-toolbar yj-archive-bar">
        <select
          aria-label="选择交付记录"
          value={id}
          disabled={archives.length <= 1}
          onChange={e => {
            setRecord(null);
            setScope('');
            choose('记录');
            select(e.target.value);
          }}
        >
          {archives.length === 0 && <option value="">交付记录</option>}
          {archives.map(a => (
            <option key={a.id} value={a.id}>
              {a.title ?? '协作交付档案'} · {fmt(a.updatedAt)}
            </option>
          ))}
        </select>
        <span className="delivery-archive-time">
          {record ? fmt(record.start) : ''}
        </span>
        <button
          type="button"
          className="delivery-refresh"
          onClick={() => refresh(n => n + 1)}
        >
          <span aria-hidden="true">↻</span>刷新
        </button>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !record ? (
        <p role="status">
          {loaded && !id ? '此工作区尚无归档记录。' : '正在读取交付记录…'}
        </p>
      ) : (
        <>
          {record.live && (
            <small className="delivery-live-note">
              按派工源帖查看。会议、文档和白板显示同一项目在该时段产生的材料。
            </small>
          )}
          {record.assessment?.complete && (
            <section
              className={`yj-verdict-banner ${record.assessment.passed ? 'is-passed' : 'is-pending'}`}
            >
              <span className="delivery-verdict-mark" aria-hidden="true">
                {record.assessment.passed ? '✓' : '!'}
              </span>
              <div>
                <strong>
                  {record.assessment.passed
                    ? '本次工单与总管汇报已完成。'
                    : '本轮整体交付未通过。'}
                </strong>
                <p>
                  {record.assessment.passed
                    ? '所有可见材料已归档，可按工程追溯。'
                    : '各仓门禁与总管收尾可分别核对。'}
                </p>
              </div>
              <div className="delivery-stats" aria-label="交付统计">
                <span>
                  <b>{record.projects.length}</b>工程
                </span>
                <span>
                  <b>{record.projects.filter(p => p.evidence.已验证).length}</b>
                  已验证
                </span>
                <span>
                  <b>
                    {record.projects.reduce((n, p) => n + p.meetings.length, 0)}
                  </b>
                  会议
                </span>
                <span>
                  <b>
                    {record.projects.reduce((n, p) => n + p.boards.length, 0)}
                  </b>
                  白板
                </span>
              </div>
            </section>
          )}
          <nav aria-label="选择工程" className="yj-scope-nav">
            {[
              ['', '总管与全部工程'],
              ...record.projects.map(p => [p.id, p.name]),
            ].map(([key, label]) => {
              const project = record.projects.find(p => p.id === key);
              const passed =
                key === ''
                  ? record.assessment?.passed
                  : project?.evidence.已验证;
              return (
                <button
                  key={key || '__all'}
                  type="button"
                  aria-pressed={scope === key}
                  onClick={() => setScope(key!)}
                >
                  <span
                    className="yj-status-dot"
                    data-state={passed ? 'ok' : 'warn'}
                    aria-hidden="true"
                  />
                  {label}
                </button>
              );
            })}
          </nav>
          <nav aria-label="交付材料" className="yj-section-tabs">
            {sections.map(s => {
              const count =
                s === '会议'
                  ? record.projects.reduce((n, p) => n + p.meetings.length, 0)
                  : s === '项目文档'
                    ? record.projects.reduce(
                        (n, p) => n + p.documents.length,
                        0,
                      )
                    : s === '白板'
                      ? record.projects.reduce((n, p) => n + p.boards.length, 0)
                      : 0;
              return (
                <button
                  key={s}
                  type="button"
                  aria-pressed={section === s}
                  data-count={count || undefined}
                  onClick={() => choose(s)}
                >
                  {s}
                </button>
              );
            })}
          </nav>
          {section === '记录' && !scope && (
            <>
              <h3>总管对话</h3>
              <Messages items={record.messages} theme={theme} />
              {record.tools.length > 0 ? (
                <ClaudeToolActivityStack
                  language="zh-CN"
                  items={record.tools.map((tl): StreamToolCallItem => ({
                    id: tl.id,
                    name: tl.name,
                    target: fmt(tl.at),
                    output: JSON.stringify(tl.result, null, 2),
                    state:
                      tl.state === 'failed' || tl.state === 'error'
                        ? 'failed'
                        : tl.state === 'running'
                          ? 'busy'
                          : 'done',
                  }))}
                />
              ) : null}
            </>
          )}
          {(() => {
            const visibleProjects = record.projects.filter(
              p => !scope || p.id === scope,
            );
            const hasSectionData = (p: Project): boolean => {
              if (section === '会议') return p.meetings.length > 0;
              if (section === '项目文档') return p.documents.length > 0;
              if (section === '白板') return p.boards.length > 0;
              return true;
            };
            const populatedProjects =
              visibleProjects.length > 1
                ? visibleProjects.filter(hasSectionData)
                : visibleProjects;
            if (populatedProjects.length === 0) {
              return (
                <p className="delivery-empty-note">
                  当前视图暂无{section}记录，可点击上方阶段节点切换查看。
                </p>
              );
            }
            return populatedProjects.map((p, idx) => (
              <div key={p.id} className="delivery-project-block">
                <ProcessStageFlow p={p} index={idx} onJumpSection={choose} />
                <ProjectRecord p={p} section={section} theme={theme} />
              </div>
            ));
          })()}
        </>
      )}
    </section>
  );
}
