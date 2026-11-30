# graphlens · 冻结后复核与复工

会议记录 mtg-fdf3c479

## Codex · 监督者

2026-11-30T10:40:05.304Z  本轮执行记录

这是今天对已冻结的失败候选进行的真实复核。区分原始运行、今天的观测和下一步计划。
请用中文就这份真实工单开会。架构师指出代码中涉及的组件、当前行为和修改边界；验证工程师回应架构师，并说明什么情况下测试会假通过以及怎样用可观察结果排除。当前还没有交付，不要宣称已经测试通过。

请审阅现有冻结的 graphlens A2 候选。原始需求：
我们经常需要向不了解接口的人解释一段嵌套数据。把原始 JSON 发在群里很难看出层级，只给静态图又无法和字段值相互核对。希望做一个在浏览器里运行的小工作台，暂名 graphlens。用户在左侧粘贴或修改结构化文本，右侧立即给出相应的节点和连线。演示时可以挑一个业务对象，找到它在文本中的位置，展开一个分支，再解释为什么某个子数组的数量发生了变化。数据应在本地处理。

基本输入除了 JSON 还有 YAML、CSV 和 XML。一个输入中可以同时出现嵌套对象、数组、空集合、数字、布尔值和字符串。同一个字段名可能在不同层级重复出现，检索、选中与折叠都必须作用在正确节点上。一处修改确认生效以后，文本和值只能来自当前输入，不能继续显示旧节点的详情。解析失败时要给出可理解的位置或原因，用户修好后可以接着编辑。对于错误帧该如何呈现，可以先向我确认。

画布会用投影仪展示，也会在笔记本上独立使用。用户能平移、缩放、适配当前图的范围，并对特定分支折叠或展开；还希望在不同展示方向之间切换。连线端点应跟随节点，缩放画布时工具栏应留在固定位置。节点内可能有很长的中文字符串，布局需要给文字留出空间。图很大时产品需要有明确的反馈，避免还没有呈现第一帧时页面就失去响应。节点点击后应该有可检查的信息，包括它在整段数据中的真实上下文。

我们希望把结果放进项目说明和周报，需要得到可打开的 PNG 和 SVG，导出的内容应与正在看的图对应。浅色与深色显示、背景处理和导出设置需要与实际使用场景对齐。页面刷新的行为、颜色值等字段是否提供额外预览、不同格式的歧义希望在正式规格中记录。界面允许鼠标与键盘两种操作。至少常用动作如输入、检索、展开、导出和关闭弹窗有清晰的可访问名称。

项目使用 TypeScript 和 React。可以使用基础编辑器、图布局或解析依赖，需要自己实现从输入到图模型、再从可见模型同步到交互画布的产品逻辑。我会给它不同结构的样例，从解析结果、实际 DOM 和导出文件三方核对；也会在窄屏上用真实浏览器拖动和缩放。交付时请列出中文启动命令、已验证的格式、可重复的交互样例和已知限制。输入为空、输入非法或找不到搜索结果都要有明确的界面状态。

当前可核查证据
{"候选":"79af0c45ce966c7b772ae52d4f035640655f70a8","错误":"正式产品交付没有闭环。以下命令和日志只对应 G1 独立编译。","独立验收":{"命令":"verify-build.py --candidate-tree 4225f802037af5f5c05517aa68f2e86ae66d392c","退出码":1,"日志SHA256":"f1de88cb0aca099cbf01ddcc5e9ea065286aca6b4de668f814e630b6143f968c"}}
{
  "平台": "离线 WSL2 Linux amd64",
  "模块缺失": [],
  "检查": [
    {
      "目录": ".",
      "命令": [
        "/node_modules/.bin/tsc",
        "--noEmit",
        "--strict",
        "--noUncheckedIndexedAccess"
      ],
      "退出码": 2,
      "日志": "编译-1.log",
      "SHA256": "af445f2fd76ee9232b3ec37c8937f6f661e0b4a867e8aee0ccf162d16e344e5a"
    }
  ],
  "候选树": "4225f802037af5f5c05517aa68f2e86ae66d392c",
  "候选": "79af0c45ce966c7b772ae52d4f035640655f70a8"
}

冻结时的产品运行记录
{
  "状态": "incomplete",
  "停止原因": "The real product did not produce a worker-end, passed guest gate and matching Twin checkpoint",
  "合同摘要": "83887d4eb55adc8ac5f2497560ae5673a6b905d295e81cf03ecdb51ffce0c69f",
  "总秒数": 725.707,
  "报告令牌": 973660,
  "文件数": 27
}

候选文件清单
.gitignore
package.json
scripts/ensure-deps.mjs
src/core/context.ts
src/core/exporter.ts
src/core/graph.ts
src/core/layout.ts
src/core/parse/common.ts
src/core/parse/csv.ts
src/core/parse/index.ts
src/core/parse/json.ts
src/core/parse/xml.ts
src/core/parse/yaml.ts
src/core/path.ts
src/core/samples.ts
src/core/types.ts
src/core/visible.ts
src/ui/ExportSettingsDialog.tsx
src/ui/NodeDetail.tsx
src/ui/png.ts
tests/graph-visible.test.ts
tests/layout-export.test.ts
tests/parse.test.ts
tests/path.test.ts
tsconfig.json
tsconfig.test.json
vite.config.ts

请逐项指出已有实现、缺口、阻断发布的具体反例，并为下一次真实修复写出可以推翻结论的验收条件。请准确标明今天只在审查候选。

固定基线 79af0c45ce966c7b772ae52d4f035640655f70a8

验收命令 verify-build.py --candidate-tree 4225f802037af5f5c05517aa68f2e86ae66d392c

允许修改 package.json、src/core/graph.ts、src/ui/NodeDetail.tsx、tsconfig.json

文件 package.json
{
  "name": "graphlens",
  "version": "0.1.0",
  "private": true,
  "description": "graphlens：纯本地运行的结构化数据图谱工作台（JSON / YAML / CSV / XML）",
  "scripts": {
    "准备依赖": "node scripts/ensure-deps.mjs",
    "开发": "npm run 准备依赖 && vite",
    "构建": "npm run 准备依赖 && tsc --noEmit && vite build",
    "测试": "npm run 准备依赖 && tsc -p tsconfig.test.json && node --test .test-build/tests/*.test.js",
    "预览": "vite preview",
    "dev": "npm run 开发",
    "build": "npm run 构建",
    "test": "npm run 测试",
    "typecheck": "npm run 准备依赖 && tsc --noEmit"
  },
  "dependencies": {
    "@dagrejs/dagre": "^1.1.5",
    "fast-xml-parser": "^5.2.5",
    "papaparse": "^5.5.3",
    "react": "^19.3.1",
    "react-dom": "^19.3.1",
    "yaml": "^2.8.1"
  },
  "devDependencies": {
    "@types/papaparse": "^5.3.16",
    "@types/react": "^19.3.0",
    "@types/react-dom": "^19.3.0",
    "typescript": "^5.9.3",
    "vite": "^8.3.8"
  }
}


文件 src/core/graph.ts
import {
  arrayChildPath,
  isContainerKind,
  kindLabel,
  objectChildPath,
  previewOf,
  ROOT_PATH,
  truncateText,
  valueKind,
  valueTextOf,
} from './path';
import type { GraphEdge, GraphModel, GraphNode, GraphStats, SourceFormat } from './types';

export interface BuildGraphOptions {
  /** 节点上限，防止超大文档占满内存。 */
  maxNodes?: number;
}

class GraphBuilder {
  readonly nodes: GraphNode[] = [];
  readonly edges: GraphEdge[] = [];
  readonly nodeIndex = new Map<string, GraphNode>();
  readonly byParent = new Map<string, string[]>();
  readonly maxNodes: number;
  truncated = false;
  maxDepth = 0;
  processed = 0;

  private queue: Array<{
    value: unknown;
    path: string;
    key: string;
    depth: number;
    parentPath: string | null;
  }> = [];
  private cursor = 0;

  constructor(
    private readonly rootValue: unknown,
    private readonly sourceFormat: SourceFormat,
    options: BuildGraphOptions,
  ) {
    this.maxNodes = options.maxNodes ?? Number.POSITIVE_INFINITY;
  }

  start(): void {
    this.queue.push({ value: this.rootValue, path: ROOT_PATH, key: '根', depth: 0, parentPath: null });
    this.byParent.set(ROOT_PATH, []);
  }

  get done(): boolean {
    return this.cursor >= this.queue.length;
  }

  /** 处理至多 budget 个节点；返回本次实际处理数量。 */
  step(budget: number): number {
    let count = 0;
    while (count < budget && !this.done) {
      const item = this.queue[this.cursor];
      this.cursor += 1;
      if (this.nodes.length >= this.maxNodes) {
        this.truncated = true;
        this.queue = [];
        break;
      }
      this.materialize(item.value, item.path, item.key, item.depth, item.parentPath);
      count += 1;
      this.processed += 1;
    }
    return count;
  }

  private materialize(
    value: unknown,
    path: string,
    key: string,
    depth: number,
    parentPath: string | null,
  ): void {
    const kind = valueKind(value);
    const container = isContainerKind(kind);
    const node: GraphNode = {
      path,
      key,
      kind,
      depth,
      parentPath,
      childCount: 0,
      descendantCount: 1,
      isContainer: container,
      preview: previewOf(value),
      searchText: `${key} ${path} ${valueTextOf(value)}`,
      childPaths: [],
    };
    this.nodes.push(node);
    this.nodeIndex.set(path, node);
    this.maxDepth = Math.max(this.maxDepth, depth);
    if (!this.byParent.has(path)) this.byParent.set(path, []);
    if (parentPath !== null) {
      const parentEdges = this.byParent.get(parentPath);
      if (parentEdges) parentEdges.push(path);
    }
    if (!container) return;

    if (kind === 'array') {
      const items = value as unknown[];
      node.childCount = items.length;
      for (let index = 0; index < items.length; index += 1) {
        const childPath = arrayChildPath(path, index);
        node.childPaths.push(childPath);
        this.edges.push({
          id: `${path}->${childPath}`,
          from: path,
          to: childPath,
          key: String(index),
          index,
        });
        this.queue.push({ value: items[index], path: childPath, key: `[${index}]`, depth: depth + 1, parentPath: path });
      }
      return;
    }

    if (kind === 'object') {
      const entries = Object.entries(value as Record<string, unknown>);
      node.childCount = entries.length;
      for (const [childKey, childValue] of entries) {
        const childPath = objectChildPath(path, childKey);
        node.childPaths.push(childPath);
        this.edges.push({
          id: `${path}->${childPath}`,
          from: path,
          to: childPath,
          key: childKey,
          index: null,
        });
        this.queue.push({
          value: childValue,
          path: childPath,
          key: childKey,
          depth: depth + 1,
          parentPath: path,
        });
      }
    }
  }

  finish(elapsedMs: number): GraphModel {
    // 节点按 BFS 顺序生成，逆序汇总子树规模。
    for (let i = this.nodes.length - 1; i >= 0; i -= 1) {
      const node = this.nodes[i];
      let count = 1;
      for (const childPath of node.childPaths) {
        const child = this.nodeIndex.get(childPath);
        if (child) count += child.descendantCount;
      }
      node.descendantCount = count;
    }
    const stats: GraphStats = {
      nodeCount: this.nodes.length,
      edgeCount: this.edges.length,
      maxDepth: this.maxDepth,
      truncated: this.truncated,
      elapsedMs: Math.round(elapsedMs),
    };
    return {
      rootPath: ROOT_PATH,
      rootLabel: `根 · ${this.sourceFormat.toUpperCase()}`,
      sourceFormat: this.sourceFormat,
      nodes: this.nodes,
      edges: this.edges,
      nodeIndex: this.nodeIndex,
      byParent: this.byParent,
      stats,
    };
  }
}

/** 同步构建图模型（测试与中小数据使用）。 */
export function buildGraph(
  value: unknown,
  sourceFormat: SourceFormat,
  options: BuildGraphOptions = {},
): GraphModel {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const builder = new GraphBuilder(value, sourceFormat, o

文件 src/ui/NodeDetail.tsx
import type { NodeContext } from '../core/types';
import { kindLabel } from '../core/path';

export interface NodeDetailProps {
  context: NodeContext | null;
  selectedPath: string | null;
  onClose: () => void;
  onSelectPath: (path: string) => void;
  onToggleCollapse: (path: string) => void;
  collapsed: boolean;
  canCollapse: boolean;
  visibleInGraph: boolean;
}

/** 节点检查面板：所有值都从当前输入重新计算，避免残留旧节点内容。 */
export function NodeDetail(props: NodeDetailProps) {
  if (!props.selectedPath) {
    return (
      <aside className="detail-panel" aria-label="节点检查">
        <h2>节点检查</h2>
        <p className="muted" data-testid="node-detail-empty">
          点击画布中的节点，查看它在整段数据中的真实上下文：路径、父级、同级与完整值。
        </p>
        <p className="muted small">提示：同名不同层级的字段以路径区分，例如 $.order.status 与 $.order.items[0].status。</p>
      </aside>
    );
  }

  if (!props.context || !props.context.found) {
    return (
      <aside className="detail-panel" aria-label="节点检查">
        <div className="detail-head">
          <h2>节点检查</h2>
          <button type="button" className="icon-button" aria-label="关闭节点详情" onClick={props.onClose}>
            ×
          </button>
        </div>
        <p className="muted" data-testid="selected-node-missing">
          该节点已不在当前数据中，详情已清除。请重新选择节点。
        </p>
        <code className="path-code">{props.selectedPath}</code>
      </aside>
    );
  }

  const context = props.context;
  return (
    <aside className="detail-panel" aria-label="节点检查" data-testid="selected-node">
      <div className="detail-head">
        <div>
          <h2>节点检查</h2>
          <p className="muted small">{props.visibleInGraph ? '当前可见' : '当前不在可见图中（可能被折叠或过滤）'}</p>
        </div>
        <button type="button" className="icon-button" aria-label="关闭节点详情" onClick={props.onClose}>
          ×
        </button>
      </div>

      <section className="detail-section">
        <h3>路径与类型</h3>
        <code className="path-code" data-testid="selected-node-path">{context.path}</code>
        <dl className="detail-grid">
          <dt>字段名</dt>
          <dd>{context.key}</dd>
          <dt>类型</dt>
          <dd>{context.kind ? kindLabel(context.kind) : '未知'}</dd>
          <dt>父级</dt>
          <dd>
            {context.parent ? (
              <button type="button" className="link-button" onClick={() => props.onSelectPath(context.parent!.path)}>
                {context.parent.path}
              </button>
            ) : '无（根节点）'}
          </dd>
          <dt>同级序号</dt>
          <dd>{context.siblingIndex === null ? '—' : `${context.siblingIndex + 1} / ${context.siblingCount}`}</dd>
        </dl>
        {props.canCollapse ? (
          <button
            type="button"
            className="secondary-button"
            aria-label={props.collapsed ? `展开分支 ${context.path}` : `折叠分支 ${context.path}`}
            onClick={() => props.onToggleCollapse(context.path)}
          >
            {props.collapsed ? '展开该分支' : '折叠该分支'}
          </button>
        ) : null}
      </section>

      <section className="detail-section">
        <h3>当前完整值</h3>
        <pre className="value-block" aria-label="节点完整值">{context.valueText}</pre>
      </section>

      <section className="detail-section">
        <h3>祖先链（{context.ancestors.length}）</h3>
        <ol className="chain-list">
          {context.ancestors.map(entry => (
            <li key={entry.path}>
              <button type="button" className="link-button" onClick={() => props.onSelectPath(entry.path)}>
                <code>{entry.path}</code>
                <span className="muted small">{kindLabel(entry.kind)} · {entry.preview}</span>
              </button>
            </li>
          ))}
        </ol>
      </section>

      <section className="detail-section">
        <h3>同级节点（{context.siblingCount}）</h3>
        <ul className="sibling-list">
          {context.siblings.map(entry => (
            <li key={entry.path}>
              <button
                type="button"
                className={`sibling-button ${entry.path === context.path ? 'current' : ''}`}
                aria-current={entry.path === context.path ? 'true' : undefined}
                aria-label={`选择同级节点 ${entry.path}`}
                onClick={() => props.onSelectPath(entry.path)}
              >
                <span>{entry.key}</span>
                <span className="muted small">{kindLabel(entry.kind)} · {entry.preview}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </aside>
  );
}


文件 tsconfig.json
{
  "compilerOptions": {
    "target": "ES2022",
    "useDefineForClassFields": true,
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "skipLibCheck": true,
    "allowImportingTsExtensions": false,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "noEmit": true,
    "jsx": "react-jsx",
    "strict": true,
    "noUnusedLocals": false,
    "noUnusedParameters": false,
    "noFallthroughCasesInSwitch": true,
    "esModuleInterop": true,
    "allowSyntheticDefaultImports": true,
    "forceConsistentCasingInFileNames": true,
    "types": ["vite/client"]
  },
  "include": ["src", "vite.config.ts"]
}


## 架构师

2026-11-30T10:40:27.841Z  pi · opencode-go/deepseek-v4.1-flash

**边界立场**：实现边界应锁定在 `src/core/graph.ts`（把已解析的值以 BFS 方式构建成图、路径唯一、同名不同层用路径区分，并截断超限）、`src/ui/NodeDetail.tsx`（详情只根据当前输入重建上下文，选中节点失效即清除旧值）以及 `package.json`/`tsconfig.json`（类型检查与启动脚本）；解析器、可见性、布局与导出文件不在本工单改动范围。**阻断性反例**：基线 `79af0c4` 的冻结运行状态为 `incomplete`，而 `verify-build.py --candidate-tree 4225f80` 退出码 1、`tsc --noEmit --strict --noUncheckedIndexedAccess` 退出码 2（日志 SHA256 `af445f…`），且当前 `tsconfig.json` 未启用 `noUncheckedIndexedAccess`，本地 `npm run typecheck` 可能在真实验收命令下仍显示通过；仅用 `buildGraph` 同步单测覆盖 `tests/*.test.ts` 而不经真实 DOM/浏览器交互，也会让“详情无残留、窄屏拖拽缩放、PNG/SVG 与当前视图一致”出现误判通过。**可推翻结论的验收条件**：同一候选树上 `verify-build.py --candidate-tree` 退出码 0 且构建日志与本次不同源、`tsc` 在 `--strict --noUncheckedIndexedAccess` 下退出码 0、`vite build` 成功，并在真实浏览器中对非法/空输入、同名跨层检索选中、修改后详情刷新、折叠后选中失效、窄屏平移缩放与导出可见图逐项给出可重复 DOM 与文件证据；今天仅完成对冻结候选的审查，未通过、未交付。

## 验证工程师

2026-11-30T10:40:27.841Z  pi · opencode-go/deepseek-v4.1-flash

我站架构师的边界，但补两处复核要点：候选文件清单里没有 `index.html`、`main.tsx`/`App.tsx` 与任何样式表，只有 `core`、`ui` 组件和 `vite.config.ts`，这意味着 `vite build` 缺入口、真实页面 DOM 根本不可产出，任何“浏览器已可操作”的说法都无法成立；同时冻结证据里 `verify-build.py` 退出码 1 与其内部 `tsc` 退出码 2 并列，加上本地 `tsconfig.json` 未开 `noUncheckedIndexedAccess`，用 `npm run typecheck` 通过来判通过就是典型假通过，必须用验收命令本身的退出码与日志哈希逐字对齐，而不是替代命令的绿灯。

下一次可推翻结论的验收条件应写成可观察量：同一候选树上 `verify-build.py --candidate-tree` 退出码 0 且日志哈希与 `af445f…` 不同源、`tsc --strict --noUncheckedIndexedAccess` 退出码 0、`vite build` 产出可打开的产物并由 `vite preview` 实际加载出非空 DOM，再对空输入/非法输入/同名跨层选中/改后详情刷新/折叠后选中失效/窄屏平移缩放/PNG·SVG 与当前视图一致逐项留 DOM 快照与文件字节证据；在此之前，我只确认今天是对固定基线 `79af0c4` 的审查，未通过、未交付。
