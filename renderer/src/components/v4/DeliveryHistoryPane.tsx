import {createPortal} from 'react-dom';
import {lazy, Suspense, useEffect, useState} from 'react';
import {v4Fetch} from '../../api/v4-client.ts';
import type {WhiteboardRecord} from '../../../../src/shared/workspace-suite-types.ts';
import {MpMarkdown} from './MpMarkdown.tsx';
import './delivery-history.css';
const Canvas = lazy(() => import('./FrameworkCanvas.tsx'));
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
function Text({text}: {text: string}) {
  return text.length > 1150 ? (
    <>
      <p>{text.slice(0, 230)}…</p>
      <details>
        <summary>展开完整原文（{text.length} 字符）</summary>
        <pre>{text}</pre>
      </details>
    </>
  ) : (
    <p>{text}</p>
  );
}
function Messages({items}: {items: Message[]}) {
  return (
    <>
      {items.map((m, i) => (
        <article className="delivery-statement" key={m.id + '-' + i}>
          <b>{m.speaker}</b> <time>{fmt(m.at)}</time>
          {m.model && <small>{m.model}</small>}
          <Text text={m.text} />
        </article>
      ))}
    </>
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
          <details open={i === p.meetings.length - 1} key={m.id}>
            <summary>
              {m.title} · {m.turns.length} 条发言
            </summary>
            <Messages items={m.turns} />
          </details>
        ))}
      </>
    );
  if (section === '项目文档')
    return (
      <>
        {p.documents.map(d => (
          <details key={d.id} open={d.kind === 'ai_spec'}>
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
          <details key={a.candidate}>
            <summary>
              {a.title} · {a.gateLabel ?? '浏览器'}实测
              {a.browser.passed ? '通过' : '未通过'}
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
            <pre>{JSON.stringify(a.browser, null, 2)}</pre>
            {a.screenshot.startsWith('data:image/png;base64,') && (
              <img
                className="delivery-candidate-image"
                src={a.screenshot}
                alt={a.title + '在独立浏览器中实测的画面'}
              />
            )}
            <details>
              <summary>这次续修的工人对话与工具往返</summary>
              <Messages items={a.messages} />
            </details>
            <details>
              <summary>这次续修的完整代码差异</summary>
              <pre>{a.diff}</pre>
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
      <Messages items={items} />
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
            <Messages items={selected ? selected.messages : record.messages} />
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
      <div className="delivery-toolbar">
        {archives.length > 1 && (
          <select
            aria-label="选择交付记录"
            value={id}
            onChange={e => {
              setRecord(null);
              setScope('');
              choose('记录');
              select(e.target.value);
            }}
          >
            {archives.map(a => (
              <option key={a.id} value={a.id}>
                {a.title ?? '协作交付档案'} · {fmt(a.updatedAt)}
              </option>
            ))}
          </select>
        )}
        <span>{record ? fmt(record.start) : ''}</span>
        <button type="button" onClick={() => refresh(n => n + 1)}>
          刷新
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
            <small>
              按派工源帖查看。会议、文档和白板显示同一项目在该时段产生的材料。
            </small>
          )}
          {record.assessment?.complete && (
            <p className="delivery-verdict">
              {record.assessment.passed
                ? '本次工单与总管汇报已完成。'
                : '本轮整体交付未通过。各仓门禁与总管收尾可分别核对。'}
            </p>
          )}
          <nav aria-label="选择工程">
            {[
              ['', '总管与全部工程'],
              ...record.projects.map(p => [p.id, p.name]),
            ].map(([key, label]) => (
              <button
                key={label}
                type="button"
                aria-pressed={scope === key}
                onClick={() => setScope(key!)}
              >
                {label}
              </button>
            ))}
          </nav>
          <nav aria-label="交付材料">
            {sections.map(s => (
              <button
                key={s}
                type="button"
                aria-pressed={section === s}
                onClick={() => choose(s)}
              >
                {s}
              </button>
            ))}
          </nav>
          {section === '记录' && !scope && (
            <>
              <h3>总管对话</h3>
              <Messages items={record.messages} />
              <details>
                <summary>总管工具调用 · {record.tools.length} 条</summary>
                {record.tools.map(t => (
                  <details key={t.id}>
                    <summary>
                      {t.name} · {t.state}
                    </summary>
                    <time>{fmt(t.at)}</time>
                    <pre>{JSON.stringify(t.result, null, 2)}</pre>
                  </details>
                ))}
              </details>
            </>
          )}
          {record.projects
            .filter(p => !scope || p.id === scope)
            .map(p => (
              <div key={p.id}>
                <h3>{p.name}</h3>
                <ProjectRecord p={p} section={section} theme={theme} />
              </div>
            ))}
        </>
      )}
    </section>
  );
}
