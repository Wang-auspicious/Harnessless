import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {basename, join} from 'node:path';
import {resolveCustomSpecRoot} from './brownfield-onboarder.ts';

export type MockApiScenarioId =
  'normal' | 'empty' | 'long_text' | 'forbidden_403' | 'timeout_504';

export interface MockScenarioSpec {
  readonly id: MockApiScenarioId;
  readonly label: string;
  readonly httpStatus: number;
  readonly latencyMs: number;
  readonly description: string;
}

export const MOCK_API_SCENARIOS: readonly MockScenarioSpec[] = [
  {
    id: 'normal',
    label: '正常数据 (200)',
    httpStatus: 200,
    latencyMs: 120,
    description: '标准业务路径与完整字段返回',
  },
  {
    id: 'empty',
    label: '空态边界 (N=0)',
    httpStatus: 200,
    latencyMs: 90,
    description: '零数据列表，校验空态引导与防空指针',
  },
  {
    id: 'long_text',
    label: '超长文本溢出',
    httpStatus: 200,
    latencyMs: 140,
    description: '超长标题与多语言路径，校验断行与不撑破布局',
  },
  {
    id: 'forbidden_403',
    label: '权限拒收 (403)',
    httpStatus: 403,
    latencyMs: 80,
    description: '未授权访问，校验明确提示且不泄漏敏感堆栈',
  },
  {
    id: 'timeout_504',
    label: '网络超时 (504)',
    httpStatus: 504,
    latencyMs: 1200,
    description: '上游超时故障注入，校验重试按钮与降级文案',
  },
];

export interface UiMockPrototypeArtifact {
  readonly projectName: string;
  readonly changeId: string;
  readonly prototypeRelPath: string;
  readonly extractedReqs: readonly {
    readonly id: string;
    readonly title: string;
  }[];
  readonly scenarios: readonly MockScenarioSpec[];
  readonly html: string;
  readonly generatedAt: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function extractRequirementsFromPrd(
  prdText: string,
): readonly {readonly id: string; readonly title: string}[] {
  const reqs: {id: string; title: string}[] = [];
  const seen = new Set<string>();
  for (const line of prdText.split(/\r?\n/)) {
    const tableMatch = /^\|\s*`?(REQ-[A-Za-z0-9_-]+)`?\s*\|\s*([^|]+)\|/.exec(
      line.trim(),
    );
    const headingMatch = /^#{2,4}\s+(REQ-[A-Za-z0-9_-]+)[:：\s]+(.+)$/.exec(
      line.trim(),
    );
    const match = tableMatch ?? headingMatch;
    if (!match) continue;
    const id = match[1]!.trim();
    const title = match[2]!.trim().replace(/\*\*/g, '');
    if (!seen.has(id)) {
      seen.add(id);
      reqs.push({id, title});
    }
  }
  return reqs.slice(0, 8);
}

function renderInitialScenarioStage(
  reqs: readonly {readonly id: string; readonly title: string}[],
  scenarioId: MockApiScenarioId,
): string {
  if (scenarioId === 'forbidden_403') {
    return '<div class="alert alert-err"><strong>权限拒收 (403)</strong><br/>HTTP 403 Forbidden: 当前令牌无权访问该资源域，已安全拦截。</div>';
  }
  if (scenarioId === 'timeout_504') {
    return '<div class="alert alert-warn"><strong>超时故障注入 (504)</strong><br/>HTTP 504 Gateway Timeout: 上游依赖响应超过 1200ms，请重试或切换降级路径。</div>';
  }
  if (scenarioId === 'empty') {
    return '<div class="empty"><strong>当前列表为空 (N=0)</strong><p>暂无记录。点击下方按钮初始化第一条数据。</p></div>';
  }
  const items =
    scenarioId === 'long_text'
      ? reqs.map(r => ({
          id: r.id,
          title: `${r.title} — 超长边界验证文本：验证极窄视口与多语言长路径 src/main/verification/protocol-loopback-sinks/very-long-segment-name.ts 下的自动换行与零横向溢出`,
        }))
      : reqs;
  return items
    .map(
      item =>
        `<div class="row"><span class="title">${escapeHtml(item.title)}</span><span class="badge">${escapeHtml(item.id)}</span></div>`,
    )
    .join('');
}

export function buildUiMockPrototype(
  workspacePath: string,
  requestedChangeId?: string,
  activeScenario: MockApiScenarioId = 'normal',
): UiMockPrototypeArtifact {
  const projectName = basename(workspacePath) || 'workspace';
  const specRoot = resolveCustomSpecRoot(workspacePath);
  const changesDir = join(workspacePath, specRoot, 'changes');

  let changeId = requestedChangeId?.trim() || '';
  if (!changeId && existsSync(changesDir)) {
    const dirs = readdirSync(changesDir, {withFileTypes: true}).filter(d =>
      d.isDirectory(),
    );
    changeId = dirs[0]?.name ?? 'workspace-preview';
  }
  if (!changeId) changeId = 'workspace-preview';

  const prdPath = join(changesDir, changeId, 'prd.md');
  const prdText = existsSync(prdPath) ? readFileSync(prdPath, 'utf8') : '';
  const extractedReqs =
    extractRequirementsFromPrd(prdText).length > 0
      ? extractRequirementsFromPrd(prdText)
      : [
          {id: 'REQ-01', title: `${projectName} 核心工作流交互视图`},
          {id: 'REQ-02', title: '异常边界与空态恢复路径'},
        ];

  const activeMeta =
    MOCK_API_SCENARIOS.find(s => s.id === activeScenario) ??
    MOCK_API_SCENARIOS[0]!;
  const initialPillsHtml = MOCK_API_SCENARIOS.map(
    s =>
      `<button type="button" class="pill${s.id === activeScenario ? ' active' : ''}" data-scenario="${escapeHtml(s.id)}">${escapeHtml(s.label)}</button>`,
  ).join('');
  const initialStageHtml = renderInitialScenarioStage(
    extractedReqs,
    activeScenario,
  );

  const reqJson = JSON.stringify(extractedReqs);
  const scenarioJson = JSON.stringify(MOCK_API_SCENARIOS);

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>UI Mock Prototype · ${escapeHtml(projectName)} (${escapeHtml(changeId)})</title>
<style>
  :root { color-scheme: light; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  body { margin: 0; padding: 14px; background: #f8fafc; color: #0f172a; font-size: 13px; }
  .bar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-bottom: 12px; padding: 10px 12px; background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; }
  .pill { border: 1px solid #cbd5e1; background: #fff; border-radius: 999px; padding: 4px 10px; font-size: 11px; cursor: pointer; color: #334155; }
  .pill.active { background: #111827; color: #fff; border-color: #111827; }
  .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px 14px; margin-bottom: 10px; }
  .meta { font-size: 11px; color: #64748b; margin-bottom: 8px; display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .row { padding: 8px 10px; border: 1px solid #f1f5f9; border-radius: 8px; margin-bottom: 6px; display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
  .badge { font-size: 10px; padding: 2px 6px; border-radius: 6px; background: #eff6ff; color: #1d4ed8; font-family: monospace; flex-shrink: 0; }
  .alert { padding: 12px; border-radius: 8px; font-size: 12px; line-height: 1.5; }
  .alert-warn { background: #fffbeb; border: 1px solid #fcd34d; color: #92400e; }
  .alert-err { background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; }
  .empty { text-align: center; padding: 24px 12px; color: #64748b; border: 1px dashed #cbd5e1; border-radius: 8px; }
  button.act { margin-top: 8px; padding: 5px 12px; border-radius: 6px; border: 1px solid #cbd5e1; background: #fff; cursor: pointer; font-size: 12px; }
  .title { font-weight: 600; word-break: break-word; }
</style>
</head>
<body>
  <div class="bar">
    <strong>Mock 原型 · ${escapeHtml(projectName)}</strong>
    <span style="font-size:11px;color:#64748b">(${escapeHtml(changeId)})</span>
    <div id="scenario-pills" style="display:flex;gap:6px;flex-wrap:wrap;margin-left:auto">${initialPillsHtml}</div>
  </div>
  <div class="card">
    <div class="meta">
      <span id="scenario-desc">${escapeHtml(activeMeta.description)}</span>
      <code id="scenario-status">HTTP ${activeMeta.httpStatus} · ${activeMeta.latencyMs}ms</code>
    </div>
    <div id="stage">${initialStageHtml}</div>
  </div>
<script>
  const REQS = ${reqJson};
  const SCENARIOS = ${scenarioJson};
  let active = ${JSON.stringify(activeScenario)};

  function mockFetch(scenarioId) {
    if (scenarioId === 'empty') return { status: 200, items: [] };
    if (scenarioId === 'forbidden_403') return { status: 403, error: 'HTTP 403 Forbidden: 当前令牌无权访问该资源域，已安全拦截。' };
    if (scenarioId === 'timeout_504') return { status: 504, error: 'HTTP 504 Gateway Timeout: 上游依赖响应超过 1200ms，请重试或切换降级路径。' };
    if (scenarioId === 'long_text') {
      return {
        status: 200,
        items: REQS.map(r => ({
          id: r.id,
          title: r.title + ' — 超长边界验证文本：验证极窄视口与多语言长路径 src/main/verification/protocol-loopback-sinks/very-long-segment-name.ts 下的自动换行与零横向溢出'
        }))
      };
    }
    return { status: 200, items: REQS };
  }

  function render() {
    const pills = document.getElementById('scenario-pills');
    pills.innerHTML = '';
    SCENARIOS.forEach(s => {
      const btn = document.createElement('button');
      btn.className = 'pill' + (s.id === active ? ' active' : '');
      btn.textContent = s.label;
      btn.onclick = () => { active = s.id; render(); };
      pills.appendChild(btn);
    });
    const meta = SCENARIOS.find(s => s.id === active) || SCENARIOS[0];
    document.getElementById('scenario-desc').textContent = meta.description;
    document.getElementById('scenario-status').textContent = 'HTTP ' + meta.httpStatus + ' · ' + meta.latencyMs + 'ms';
    const res = mockFetch(active);
    const stage = document.getElementById('stage');
    if (res.status === 403) {
      stage.innerHTML = '<div class="alert alert-err"><strong>权限拒收 (403)</strong><br/>' + res.error + '</div>';
      return;
    }
    if (res.status === 504) {
      stage.innerHTML = '<div class="alert alert-warn"><strong>超时故障注入 (504)</strong><br/>' + res.error + '<br/><button class="act" onclick="active=\\'normal\\';render()">重试并恢复正常态</button></div>';
      return;
    }
    if (!res.items.length) {
      stage.innerHTML = '<div class="empty"><strong>当前列表为空 (N=0)</strong><p>暂无记录。点击下方按钮初始化第一条数据。</p><button class="act" onclick="active=\\'normal\\';render()">载入示例数据</button></div>';
      return;
    }
    stage.innerHTML = res.items.map(item =>
      '<div class="row"><span class="title">' + item.title + '</span><span class="badge">' + item.id + '</span></div>'
    ).join('');
  }
  window.addEventListener('message', ev => {
    if (ev.data && ev.data.type === 'SET_MOCK_SCENARIO' && ev.data.scenario) {
      active = ev.data.scenario;
      render();
    }
  });
  render();
</script>
</body>
</html>`;

  const protoDir = join(
    workspacePath,
    specRoot,
    'changes',
    changeId,
    'prototype',
  );
  mkdirSync(protoDir, {recursive: true});
  const absOut = join(protoDir, 'index.html');
  writeFileSync(absOut, html, 'utf8');

  return {
    projectName,
    changeId,
    prototypeRelPath: `${specRoot}/changes/${changeId}/prototype/index.html`,
    extractedReqs,
    scenarios: MOCK_API_SCENARIOS,
    html,
    generatedAt: new Date().toISOString(),
  };
}
