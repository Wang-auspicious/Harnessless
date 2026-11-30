import {useCallback, useEffect, useState} from 'react';
import {v4Api, v4Fetch} from '../../api/v4-client.ts';
import type {DiscoveredLocalCli} from '../../../../src/engines/local-cli-discovery.ts';
import {
  BOT_DOCUMENTS,
  supportsChiefToolCalling,
  type BotControlView,
  type BotDocument,
  type BotManifest,
  type BotRevision,
  type BotThreadView,
} from '../../../../src/shared/bot-workspace.ts';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import './bot-workspace-center.css';

type DocumentView = {file: BotDocument; content: string; revision: string};
type Draft = {text: string; base: string};
type TemplateView = Pick<
  BotManifest,
  'id' | 'name' | 'vendorBrand' | 'primaryCli'
>;
const url = '/api/v4/bots';
function diff(before: string, after: string) {
  if (before === after) return '';
  const a = before.split('\n'),
    b = after.split('\n');
  let first = 0,
    lastA = a.length,
    lastB = b.length;
  while (first < lastA && first < lastB && a[first] === b[first]) first++;
  while (lastA > first && lastB > first && a[lastA - 1] === b[lastB - 1]) {
    lastA--;
    lastB--;
  }
  return [
    '@@ ' + (first + 1) + ' @@',
    ...a.slice(first, lastA).map(s => '- ' + s),
    ...b.slice(first, lastB).map(s => '+ ' + s),
  ].join('\n');
}

function BotWizard({
  language,
  ready,
  templates,
  initial,
  onCreated,
  onClose,
}: {
  initial?: BotManifest;
  language: StudioLang;
  ready: readonly DiscoveredLocalCli[];
  templates: TemplateView[];
  onCreated: (id: string) => void;
  onClose: () => void;
}) {
  const [templateId, setTemplateId] = useState(
    initial?.templateId ?? templates[0]?.id ?? '',
  );
  const [config, setConfig] = useState(!!initial);
  const [name, setName] = useState(initial?.name ?? '');
  const [cli, setCli] = useState<string>(initial?.primaryCli ?? '');
  const [model, setModel] = useState(initial?.model ?? '');
  const [fallback, setFallback] = useState<string>(initial?.fallbackCli ?? '');
  const [vendor, setVendor] = useState(initial?.vendorBrand ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const template = templates.find(t => t.id === templateId);
  const eligible =
    initial?.kind === 'chief'
      ? ready.filter(c => supportsChiefToolCalling(c.id))
      : ready;
  const chosen = eligible.find(c => c.id === cli);
  const strings = (zh: string, en: string) => t(language, zh, en);
  async function create() {
    if (!chosen || (!template && !initial)) return;
    setBusy(true);
    setError('');
    try {
      const {bot} = await v4Fetch<{bot: BotManifest}>(
        initial ? url + '/' + initial.id : url,
        {
          method: initial ? 'PATCH' : 'POST',
          body: {
            templateId,
            name,
            primaryCli: chosen.id,
            fallbackCli: eligible.some(c => c.id === fallback && c.id !== cli)
              ? fallback
              : null,
            model,
            vendorBrand: vendor,
          },
        },
      );
      onCreated(bot.id);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="bot-modal-back">
      <section
        className="bot-modal"
        role="dialog"
        aria-modal="true"
        aria-label={strings('新建 Bot', 'New bot')}
      >
        <h2>
          {initial
            ? strings('配置 Bot', 'Configure bot')
            : strings('新建专职 Bot', 'Create specialist bot')}
        </h2>
        {!config ? (
          <>
            <label>
              {strings('职责模板', 'Role template')}
              <select
                value={templateId}
                onChange={e => setTemplateId(e.target.value)}
              >
                {templates.map(t => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="cds-btn is-primary"
              disabled={!template}
              onClick={() => {
                setConfig(true);
                setName(template!.name);
                setVendor(template!.vendorBrand);
                setCli(
                  eligible.find(c => c.id === template!.primaryCli)?.id ??
                    eligible[0]?.id ??
                    '',
                );
              }}
            >
              {strings('配置模型与 CLI', 'Configure model and CLI')}
            </button>
          </>
        ) : (
          <>
            <label>
              {strings('名称', 'Name')}
              <input
                value={name}
                onChange={e => setName(e.target.value)}
                maxLength={100}
              />
            </label>
            <label>
              {strings('已就绪 CLI', 'Ready CLI')}
              <select
                value={chosen?.id ?? ''}
                onChange={e => {
                  setCli(e.target.value);
                  if (fallback === e.target.value) setFallback('');
                  setModel('');
                }}
              >
                {!chosen && (
                  <option value="">
                    {strings('请选择已就绪的 CLI', 'Select a ready CLI')}
                  </option>
                )}
                {eligible.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {strings('模型', 'Model')}
              <select value={model} onChange={e => setModel(e.target.value)}>
                <option value="">
                  {chosen?.defaultModel ||
                    strings('CLI 默认模型', 'CLI default model')}
                </option>
                {chosen?.models
                  .filter(m => m.authReady !== false && m.reachable !== false)
                  .map(m => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              {strings('备用 CLI', 'Fallback CLI')}
              <select
                value={fallback}
                onChange={e => setFallback(e.target.value)}
              >
                <option value="">{strings('无', 'None')}</option>
                {eligible
                  .filter(c => c.id !== cli)
                  .map(c => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              {strings('厂商标识', 'Vendor brand')}
              <select value={vendor} onChange={e => setVendor(e.target.value)}>
                {[
                  'anthropic',
                  'codex',
                  'deepseek',
                  'gemini',
                  'pi',
                  'opencode',
                  'kimi',
                  'cursor',
                ].map(v => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            {!chosen && (
              <p>
                {strings(
                  '请先在本机登录支持的 CLI，再刷新检测。',
                  'Sign in to a supported local CLI and refresh discovery.',
                )}
              </p>
            )}
            <button
              className="cds-btn is-primary"
              disabled={busy || !name.trim() || !chosen}
              onClick={() => void create()}
            >
              {initial
                ? strings('保存配置', 'Save configuration')
                : strings('创建工作空间', 'Create workspace')}
            </button>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <button className="cds-btn" onClick={onClose} disabled={busy}>
          {strings('取消', 'Cancel')}
        </button>
      </section>
    </div>
  );
}

export function BotWorkspaceCenterView({
  language,
  theme,
  onChiefChat,
  onTwin,
  onTerminal,
}: {
  language: StudioLang;
  theme: 'light' | 'dark';
  onChiefChat: () => void;
  onTwin: (s: string) => void;
  onTerminal: (thread: BotThreadView) => Promise<void>;
}) {
  const str = (zh: string, en: string) => t(language, zh, en);
  const [id, setId] = useState('chief-supervisor');
  const [file, setFile] = useState<BotDocument>('SOUL.md');
  const [state, setState] = useState<BotControlView | null>(null);
  const [clis, setClis] = useState<DiscoveredLocalCli[] | null>(null);
  const [templates, setTemplates] = useState<TemplateView[]>([]);
  const [revision, setRevision] = useState(0);
  const [doc, setDoc] = useState<DocumentView | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [hist, setHist] = useState<BotRevision[]>([]);
  const [version, setVersion] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [wizard, setWizard] = useState<'create' | 'edit' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ready = (clis ?? []).filter(c => c.available && c.authReady);
  const key = id + '/' + file;
  const path = url + '/' + encodeURIComponent(id) + '/documents/' + file;
  const draft = drafts[key];
  const text = draft?.text ?? doc?.content ?? '';
  const dirty = !!draft && draft.text !== doc?.content;
  const bot = state?.bots.find(b => b.id === id);
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  useEffect(() => {
    let stop = false;
    async function load() {
      try {
        const r = await v4Fetch<BotControlView>(
          url + '/state?botId=' + encodeURIComponent(id),
        );
        if (!stop) setState(r);
      } catch (e) {
        if (!stop) setError(String(e));
      }
    }
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [id, revision]);
  useEffect(() => {
    let stop = false;
    void Promise.all([
      v4Api.getDetectedClis(),
      v4Fetch<{templates: TemplateView[]}>(url + '/templates'),
    ])
      .then(([registry, templates]) => {
        if (!stop) {
          setClis([...registry.clis]);
          setTemplates(templates.templates);
        }
      })
      .catch(e => {
        if (!stop) setError(String(e));
      });
    return () => {
      stop = true;
    };
  }, [wizard]);
  useEffect(() => {
    let stop = false;
    setDoc(null);
    setHist([]);
    setVersion('');
    setError('');
    void v4Fetch<DocumentView>(path)
      .then(d => {
        if (!stop) setDoc(d);
      })
      .catch(e => {
        if (!stop) setError(String(e));
      });
    if (historyOpen)
      void v4Fetch<{versions: BotRevision[]}>(path + '/history')
        .then(r => {
          if (!stop) {
            setHist(r.versions);
            setVersion((r.versions[1] ?? r.versions[0])?.id ?? '');
          }
        })
        .catch(e => {
          if (!stop) setError(String(e));
        });
    return () => {
      stop = true;
    };
  }, [path, revision, historyOpen]);
  async function action(cb: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await cb();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function persist(restore?: string) {
    if (!doc) return;
    void action(async () => {
      await v4Fetch(path + (restore ? '/restore' : ''), {
        method: restore ? 'POST' : 'PUT',
        body: restore
          ? {versionId: restore, expectedRevision: doc.revision}
          : {content: text, expectedRevision: draft?.base ?? doc.revision},
      });
      setDrafts(prev => {
        const next = {...prev};
        delete next[key];
        return next;
      });
      refresh();
    });
  }
  function heartbeat(actionName: string) {
    void action(async () => {
      await v4Fetch(url + '/chief-supervisor/heartbeat', {
        method: 'POST',
        body: {action: actionName},
      });
      refresh();
    });
  }
  const b = state?.heartbeat;
  const selectedVersion = hist.find(v => v.id === version);
  const stageLabels: Record<string, string> = {
    ready: str('就绪', 'Ready'),
    running: str('运行中', 'Running'),
    queued: str('排队中', 'Queued'),
    executing: str('执行中', 'Executing'),
    paused: str('已暂停', 'Paused'),
    failed: str('失败', 'Failed'),
    starting: str('启动中', 'Starting'),
    awaiting_human: str('待确认', 'Needs review'),
  };
  return (
    <section className="bot-center" data-testid="bot-center">
      <header>
        <div>
          <div className="bot-actions">
            <AgentBrandIcon
              kernelId={normalizeVendorBrand(
                state?.bots.find(m => m.kind === 'chief')?.vendorBrand ?? 'pi',
              )}
              theme={theme}
              size={22}
            />
            <h1>{str('Bot 工作中心', 'Bot workspace')}</h1>
          </div>
          <p>
            {str('工程总管', 'Chief supervisor')} ·{' '}
            {state?.bots.find(m => m.kind === 'chief')?.activeThreads ?? '—'}{' '}
            {str('条活跃线程', 'active threads')}{' '}
            {b?.lastCheckedAt &&
              ' · ' + new Date(b.lastCheckedAt).toLocaleTimeString()}{' '}
            {b?.paused
              ? str('· 巡检已暂停', '· paused')
              : b?.lastResult && ' · ' + b.lastResult}
          </p>
          <small>
            {str(
              '过去 24 小时 · 按 Bot 归属的 Token 与门禁通过率尚未采集',
              'Last 24 hours · token usage and gate pass rate by bot are not recorded',
            )}
          </small>
        </div>
        <div className="bot-actions">
          <button
            className="cds-btn"
            disabled={busy || !b}
            onClick={() => heartbeat(b?.paused ? 'resume' : 'pause')}
          >
            {b?.paused
              ? str('恢复巡检', 'Resume heartbeat')
              : str('暂停巡检', 'Pause heartbeat')}
          </button>
          <button
            className="cds-btn"
            disabled={busy || !b}
            onClick={() => heartbeat('trigger')}
          >
            {str('立即巡检', 'Check now')}
          </button>
          <button
            className="cds-btn is-primary"
            data-testid="bot-chief-chat"
            onClick={onChiefChat}
          >
            {str('与总管对话', 'Chat with chief')}
          </button>
        </div>
      </header>
      {error && <div role="alert">{error}</div>}
      <div className="bot-layout">
        <nav>
          <button className="cds-btn" onClick={() => setWizard('create')}>
            + {str('新建 Bot', 'New bot')}
          </button>
          {[true, false].map(chief => (
            <section key={String(chief)}>
              <h2>
                {chief ? str('总管', 'Chief') : str('专职专家', 'Specialists')}
              </h2>
              {state?.bots
                .filter(m => (m.kind === 'chief') === chief)
                .map(m => (
                  <button
                    className={'bot-row ' + (id === m.id ? 'current' : '')}
                    key={m.id}
                    onClick={() => {
                      if (id !== m.id) {
                        setId(m.id);
                        setState(null);
                      }
                    }}
                    disabled={busy}
                  >
                    <AgentBrandIcon
                      kernelId={normalizeVendorBrand(m.vendorBrand)}
                      theme={theme}
                      size={22}
                    />
                    <span>
                      <strong>{m.name}</strong>
                      <small>
                        {m.status === 'paused'
                          ? str('已暂停', 'Paused')
                          : m.activeThreads
                            ? str('有活跃线程', 'Active threads')
                            : !clis
                              ? str('检测中', 'Checking')
                              : ready.some(c => c.id === m.primaryCli)
                                ? str('就绪', 'Ready')
                                : str('CLI 未就绪', 'CLI unavailable')}{' '}
                        · {m.skills} {str('项技能', 'skills')}
                      </small>
                    </span>
                  </button>
                ))}
            </section>
          ))}
        </nav>
        <main>
          <div className="bot-actions">
            <h2>{bot?.name ?? id}</h2>
            <button
              className="cds-btn"
              disabled={!bot || busy}
              onClick={() => setWizard('edit')}
            >
              {str('配置 Bot', 'Configure bot')}
            </button>
          </div>
          <p>
            {bot?.primaryCli}
            {bot?.model ? ' / ' + bot.model : ''}
          </p>
          <div className="bot-files">
            {BOT_DOCUMENTS.map(f => (
              <button
                key={f}
                disabled={busy}
                className={f === file ? 'current' : ''}
                onClick={() => setFile(f)}
              >
                {f}
              </button>
            ))}
          </div>
          <textarea
            aria-label={file}
            value={text}
            disabled={busy || !doc}
            spellCheck={false}
            onChange={e => {
              const value = e.target.value;
              setDrafts(prev => ({
                ...prev,
                [key]: {text: value, base: prev[key]?.base ?? doc!.revision},
              }));
            }}
          />
          <div className="bot-actions">
            <button
              className="cds-btn is-primary"
              disabled={!doc || !dirty || busy}
              onClick={() => persist()}
            >
              {str('保存', 'Save')}
            </button>
            <button
              className="cds-btn"
              onClick={() => setHistoryOpen(x => !x)}
              disabled={busy}
            >
              {str('版本差异', 'Version history')}
            </button>
            <button
              className="cds-btn"
              disabled={busy || !doc || dirty}
              onClick={() => persist('template')}
            >
              {str('恢复模板', 'Restore template')}
            </button>
            {dirty && (
              <button
                className="cds-btn"
                disabled={busy}
                onClick={() => {
                  setDrafts(prev => {
                    const next = {...prev};
                    delete next[key];
                    return next;
                  });
                  refresh();
                }}
              >
                {str('放弃草稿并重载', 'Discard draft and reload')}
              </button>
            )}
          </div>
          {historyOpen && (
            <section className="bot-history">
              <label>
                {str('与当前版本比较', 'Compare with current')}{' '}
                <select
                  value={version}
                  onChange={e => setVersion(e.target.value)}
                >
                  {hist.map(v => (
                    <option key={v.id} value={v.id}>
                      {Number(v.id)} · {new Date(v.createdAt).toLocaleString()}
                    </option>
                  ))}
                </select>
              </label>
              <pre>
                {selectedVersion && doc
                  ? diff(selectedVersion.content, doc.content) ||
                    str('内容相同', 'Identical')
                  : ''}
              </pre>
              <button
                className="cds-btn"
                disabled={
                  !selectedVersion ||
                  !doc ||
                  dirty ||
                  busy ||
                  selectedVersion.content === doc.content
                }
                onClick={() => persist(version)}
              >
                {str('恢复此版本', 'Restore revision')}
              </button>
            </section>
          )}
        </main>
        <aside>
          <h2>
            {str('管辖线程', 'Threads')}{' '}
            <small>{state?.threads.length ?? '—'}</small>
          </h2>
          {state?.threads.length === 0 && (
            <p>
              {str(
                '当前没有分派给此 Bot 的活跃线程。',
                'No active threads assigned to this bot.',
              )}
            </p>
          )}
          {state?.threads.map(th => (
            <article key={th.id}>
              <strong>{th.title}</strong>
              <p className="bot-repo" title={th.repo}>
                {th.repo}
              </p>
              {th.branch && (
                <code className="bot-branch" title={th.branch}>
                  {th.branch}
                </code>
              )}
              <div className="bot-thread-badges">
                <span>{stageLabels[th.stage] ?? th.stage}</span>
                {th.mode && (
                  <span>
                    {th.mode === 'single_worker'
                      ? str('单 Worker', 'Single worker')
                      : th.mode === 'multi_agent'
                        ? str('多智能体', 'Multi-agent')
                        : th.mode}
                  </span>
                )}
                {th.checkpoint && (
                  <span>
                    {str('检查点', 'Checkpoint')} {th.checkpoint}
                  </span>
                )}
                {th.activeWorkers !== null && th.activeWorkers > 0 && (
                  <span>
                    {th.activeWorkers} {str('个执行者', 'workers')}
                  </span>
                )}
              </div>
              {th.contextBudgetPct !== null && (
                <p>
                  {str('上下文', 'Context')}{' '}
                  <progress max={100} value={th.contextBudgetPct} />{' '}
                  {th.contextBudgetPct}%
                </p>
              )}
              <div className="bot-actions">
                <button
                  className="cds-btn"
                  onClick={() => onTwin(th.sessionId)}
                >
                  {str('查看 Twin 图', 'Twin graph')}
                </button>
                <button
                  className="cds-btn"
                  disabled={busy}
                  onClick={() => void action(() => onTerminal(th))}
                >
                  {str('打开原生终端', 'Open terminal')}
                </button>
              </div>
            </article>
          ))}
        </aside>
      </div>
      {wizard && (
        <BotWizard
          initial={wizard === 'edit' ? bot : undefined}
          language={language}
          templates={templates}
          ready={ready}
          onClose={() => setWizard(null)}
          onCreated={newId => {
            setWizard(null);
            setId(newId);
            refresh();
          }}
        />
      )}
    </section>
  );
}
