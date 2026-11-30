# graphlens 交接工程文档（冻结候选审查）

## 0. 文档状态与结论

- **今天只完成对冻结候选的审查，未通过、未交付。**
- 固定基线 / 候选 commit：`79af0c45ce966c7b772ae52d4f035640655f70a8`
- 验收命令针对的候选树：`4225f802037af5f5c05517aa68f2e86ae66d392c`
- 冻结运行状态：`incomplete`，停止原因：`The real product did not produce a worker-end, passed guest gate and matching Twin checkpoint`
- 独立验收：`verify-build.py --candidate-tree 4225f802037af5f5c05517aa68f2e86ae66d392c` 退出码 **1**，日志 SHA256 `f1de88cb0aca099cbf01ddcc5e9ea065286aca6b4de668f814e630b6143f968c`
- 同一候选树上的类型检查：`/node_modules/.bin/tsc --noEmit --strict --noUncheckedIndexedAccess` 退出码 **2**，日志 `编译-1.log`，SHA256 `af445f2fd76ee9232b3ec37c8937f6f661e0b4a867e8aee0ccf162d16e344e5a`
- 因此，**当前候选不能作为可发布产品**。后续“修复计划”均属计划，不是已完成事实。

---

## 1. 可核查事实清单

| 项目 | 已观察到的事实 | 含义 |
|---|---|---|
| 候选文件数 | 27 | 见候选文件清单 |
| 产品入口 | 清单中没有 `index.html`、`src/main.tsx`、`App.tsx`、样式表 | 按 Vite 默认入口约定，无法证明能产出真实页面 DOM；这是审查推断，不是已执行 `vite build` 的日志结论 |
| 类型检查 | 验收命令退出码 2，日志哈希 `af445f…` | 候选树在严格索引检查下不通过 |
| 本地配置 | `tsconfig.json` 的 `strict: true`，但**没有** `noUncheckedIndexedAccess` | `npm run typecheck` 只跑 `tsc --noEmit`，可能与验收命令不同源，存在“假通过”风险 |
| 产品闭环 | 冻结运行 `incomplete` | 没有 worker-end、没有通过 guest gate、没有匹配 Twin checkpoint |
| 代码可见范围 | 材料只提供 `package.json`、`src/core/graph.ts`（被截断）、`src/ui/NodeDetail.tsx`、`tsconfig.json` 的正文 | 不能声称已完整审阅解析器、可见性、布局、导出、上下文、路径工具 |
| 允许修改范围 | `package.json`、`src/core/graph.ts`、`src/ui/NodeDetail.tsx`、`tsconfig.json` | 其他文件应保留；若修复被迫越界，需扩大工单范围 |

---

## 2. 改动边界与文件处置

### 2.1 应修改（本工单允许范围内）

1. **`src/core/graph.ts`**
   - 修复在 `noUncheckedIndexedAccess` 下的索引访问（例如队列游标、节点数组访问、数组元素访问）。
   - 明确并修复 `maxNodes` 截断语义：截断时不得留下指向未生成节点的悬挂边，或必须在契约中明确“边也可能悬挂”并让下游不消费。
   - 明确 `descendantCount` 在截断树中的语义。
   - 保持路径唯一性：同名不同层级由完整路径区分。

2. **`src/ui/NodeDetail.tsx`**
   - 保持“无选中 / 选中节点失效 / 正常详情”三态。
   - 增加对 `context.path !== selectedPath` 的防御：上游若传了旧上下文，应显示失效态而不是旧值。此条是计划，不是现有实现。
   - 保持所有交互按钮的可访问名称。

3. **`tsconfig.json`**
   - 计划开启 `"noUncheckedIndexedAccess": true`，使本地类型检查与验收命令同源。
   - 风险：这是全局编译选项，可能牵连 `src/core/parse/*`、`src/core/layout.ts` 等范围外文件。若范围外文件报错，本工单无法闭环，必须扩大范围或改为定向检查；这一点目前未知。

4. **`package.json`**
   - 计划让 `typecheck` / `构建` 脚本显式使用与验收一致的参数，例如包含 `--strict --noUncheckedIndexedAccess`，防止配置漂移。
   - 不得用“本地脚本绿灯”替代验收命令退出码。

### 2.2 应保留、不应在本工单改动的文件

- `src/core/parse/common.ts`、`json.ts`、`yaml.ts`、`csv.ts`、`xml.ts`、`index.ts`
- `src/core/path.ts`、`types.ts`、`context.ts`、`visible.ts`、`layout.ts`
- `src/core/exporter.ts`、`src/ui/png.ts`、`src/ui/ExportSettingsDialog.tsx`
- `src/core/samples.ts`
- `tests/*.test.ts`
- `vite.config.ts`、`tsconfig.test.json`、`.gitignore`、`scripts/ensure-deps.mjs`

**注意：** 不要把修改测试、放宽测试配置、改验收脚本当成修复。产品逻辑缺口不能用测试绿灯掩盖。

---

## 3. 调用链

### 3.1 当前可依据材料描述的链路

```
用户文本
  → src/core/parse/*（格式解析，未改动，不在本工单）
  → 已解析 JS 值 value
  → buildGraph(value, sourceFormat, { maxNodes? })
       → new GraphBuilder(value, sourceFormat, options)
       → start()：根节点入队，byParent 初始化
       → step(budget) / 构建循环（材料中 buildGraph 被截断，驱动方式未完整可见）
       → finish(elapsedMs)：汇总 descendantCount、生成 stats
  → GraphModel { nodes, edges, nodeIndex, byParent, stats }
  → src/core/visible.ts（可见性，未提供正文）
  → src/core/layout.ts（布局，未提供正文）
  → 交互画布（候选清单中无 App/main，实际挂载点未知）
  → 选中 path
  → src/core/context.ts（NodeContext 生成逻辑未提供正文）
  → NodeDetail(context, selectedPath, ...)
```

### 3.2 必须标为“推断/未知”的部分

- `parse` 到 `buildGraph` 的实际调用点不在可见文件中。
- `GraphModel` 到可见图、布局、画布的实际绑定不在可见文件中。
- `NodeContext` 的实际生成逻辑在 `context.ts`，材料未提供正文；只能从 `NodeDetail` 的 Props 反推字段。
- 输入变化后是否重新生成 `context`、是否清除旧 `selectedPath`，无法从现有材料观察。

因此，“详情无残留”不能只靠 `NodeDetail.tsx` 保证；它依赖上游在输入变化后重新计算上下文。当前工单只能加防御，不能证明上游时序正确。

---

## 4. 接口契约

### 4.1 `buildGraph`

```ts
export function buildGraph(
  value: unknown,
  sourceFormat: SourceFormat,
  options?: BuildGraphOptions,
): GraphModel
```

- `BuildGraphOptions.maxNodes?: number`：节点上限，默认 `Number.POSITIVE_INFINITY`。
- 同步构建；材料中函数尾部被截断，无法确认内部循环细节。

### 4.2 `GraphModel`（依据 `graph.ts` 使用字段）

| 字段 | 类型/含义 |
|---|---|
| `rootPath` | `ROOT_PATH` |
| `rootLabel` | `根 · ${sourceFormat.toUpperCase()}` |
| `sourceFormat` | `SourceFormat` |
| `nodes` | `GraphNode[]`，BFS 生成顺序 |
| `edges` | `GraphEdge[]` |
| `nodeIndex` | `Map<string, GraphNode>`，按路径索引 |
| `byParent` | `Map<string, string[]>`，父路径到子路径 |
| `stats` | `GraphStats` |

### 4.3 `GraphNode`

`path`、`key`、`kind`、`depth`、`parentPath`、`childCount`、`descendantCount`、`isContainer`、`preview`、`searchText`、`childPaths`。

关键语义：
- `path` 是节点唯一标识；同名不同层靠完整路径区分。
- `searchText = \`${key} ${path} ${valueTextOf(value)}\``。
- `childCount` 是真实子项数量（数组长度 / 对象条目数），即使子节点因截断未生成。
- `childPaths` 在父节点生成时即包含全部子路径，可能包含尚未 materialize 的路径。
- `descendantCount` 在 `finish` 中按节点逆序汇总；截断时只统计已生成子节点，语义需明确。

### 4.4 `GraphEdge`

`id`、`from`、`to`、`key`、`index`。`id` 形如 `${path}->${childPath}`；数组子边 `index` 为数字，对象子边为 `null`。

### 4.5 `GraphStats`

`nodeCount`、`edgeCount`、`maxDepth`、`truncated`、`elapsedMs`。

### 4.6 `NodeDetail` Props 契约

```ts
interface NodeDetailProps {
  context: NodeContext | null;
  selectedPath: string | null;
  onClose: () => void;
  onSelectPath: (path: string) => void;
  onToggleCollapse: (path: string) => void;
  collapsed: boolean;
  canCollapse: boolean;
  visibleInGraph: boolean;
}
```

`NodeContext` 的完整定义未提供；从组件使用反推至少包含：

- `found: boolean`
- `path`、`key`、`kind`
- `parent: { path } | null`
- `siblingIndex: number | null`、`siblingCount: number`
- `valueText: string`
- `ancestors: Array<{ path, kind, preview }>`
- `siblings: Array<{ path, key, kind, preview }>`

### 4.7 输入输出示例

输入：

```json
{
  "order": {
    "id": 1,
    "items": [
      { "status": "ok" },
      { "status": "bad" }
    ]
  }
}
```

以 `JSON` 调用 `buildGraph`，预期路径形状（依据 `NodeDetail` 提示文本中的 `$.order.items[0].status` 推断，最终以 `src/core/path.ts` 为准）：

- `$`
- `$.order`
- `$.order.id`
- `$.order.items`
- `$.order.items[0]`
- `$.order.items[0].status`
- `$.order.items[1]`
- `$.order.items[1].status`

预期：
- `$.order.items` 的 `childCount = 2`；
- 两个 `status` 节点路径不同，检索和选中必须落在各自路径上；
- `NodeDetail` 在 `selectedPath = "$.order.items[0].status"`、`context.found = true`、`valueText = "\"ok\""` 时显示路径、类型、父级、同级序号 `1 / 2`、完整值；
- 若 `context.found = false`，显示 `selected-node-missing`，并只显示 `selectedPath`，不得显示旧 `valueText`。

### 4.8 截断的已知风险反例

按可见代码，`materialize` 在生成父节点时就把子边推入 `edges` 并把子项入队；之后 `step` 若发现 `nodes.length >= maxNodes`，会置 `truncated = true` 并清空队列。

因此可能出现：

- `maxNodes = 1`，根节点是对象或数组；
- 根节点已生成，子边已写入 `edges`；
- 子节点未生成，队列被清空；
- 结果：`nodes.length = 1`，但 `edges` 中存在 `to` 不在 `nodeIndex` 的边。

这是图模型一致性风险。修复方向（计划）：截断时只保留两端都已生成的边，或让 `stats.edgeCount` 只统计可解析边，并在契约中写明。验收时应断言：`truncated === true` 时，不存在 `edge.to` 不在 `nodeIndex` 的情况。

---

## 5. 现有实现逐项评估

| 需求/契约 | 已有实现 | 缺口或阻断反例 |
|---|---|---|
| JSON/YAML/CSV/XML 解析 | 候选清单存在解析文件 | 正文未提供，未审阅；不能声称格式已验证 |
| 嵌套对象、数组、空集合、数字、布尔、字符串 | `graph.ts` 用 `valueKind` / `isContainerKind` 分类，容器生成子节点 | 空集合、特殊值的具体表现未验证 |
| 同名跨层路径唯一 | 节点以 `path` 为键，`nodeIndex` 按路径 | 检索逻辑不在 `graph.ts`；检索是否按路径精确作用未观察 |
| 检索/选中/折叠作用正确节点 | `NodeDetail` 按 `context.path` 展示，同级按钮按路径回调 | 画布选中与折叠逻辑不在可见文件；无 DOM 证据 |
| 修改后详情只用当前输入 | `NodeDetail` 注释声明“从当前输入重新计算” | 组件只消费 props，无法证明上游重新计算；需加 `context.path !== selectedPath` 防御 |
| 解析失败位置/原因、修好后继续编辑 | 解析器存在 | 错误帧如何呈现尚未确认；需求明确要求先确认 |
| 空输入状态 | `NodeDetail` 有 `selectedPath = null` 空态 | 输入框空态不在可见文件；无法验证 |
| 选中节点失效清除旧值 | 有 `selected-node-missing` 分支 | 触发条件依赖 `context.found`；上游时序未验证 |
| 平移、缩放、适配、折叠展开、方向切换 | `layout.ts` 等存在 | 画布组件缺失，无浏览器证据 |
| 工具栏固定 | — | 无样式表、无 App，无法验证 |
| 大图反馈、首帧不卡死 | `GraphBuilder.step(budget)` 提供增量处理能力 | `buildGraph` 是同步接口；UI 是否分帧消费不可见；无性能证据 |
| 点击节点检查真实上下文 | `NodeDetail` 展示路径、父级、祖先、同级、完整值 | `context.ts` 正文未提供；无法验证“真实上下文”计算 |
| PNG/SVG 导出与当前视图一致 | `exporter.ts`、`png.ts`、导出设置对话框存在 | 内容未提供；无导出文件字节证据 |
| 浅色/深色、背景、导出设置 | 有导出设置对话框 | 与画布是否一致未验证 |
| 鼠标与键盘操作、可访问名称 | `NodeDetail` 的关闭、折叠/展开、同级选择有 `aria-label` | 输入、检索、导出、画布节点操作在缺失入口中，无法核对 |
| 类型检查与构建 | `package.json` 有中文脚本 | `tsconfig.json` 未开 `noUncheckedIndexedAccess`；验收命令退出 2；无入口文件 |
| 产品闭环 | — | 冻结运行 `incomplete`，三项门禁未通过 |

---

## 6. 修复计划（计划，不是已完成）

1. **类型严格性对齐**
   - 在 `tsconfig.json` 开启 `noUncheckedIndexedAccess`。
   - 修正 `graph.ts` 中所有可能为 `undefined` 的索引访问。
   - 若范围外文件因此报错，停止并上报，不擅自扩大改动范围。

2. **图模型一致性**
   - 修正 `maxNodes` 截断时边与节点不一致的问题。
   - 明确 `descendantCount`、`childCount`、`childPaths` 在截断时的契约。
   - 为截断行为增加可重复单测：`maxNodes` 边界、`truncated` 标志、无悬挂边。

3. **详情无残留**
   - 在 `NodeDetail` 中增加防御：`context.path !== selectedPath` 时按失效态处理。
   - 保持失效态只显示路径，不显示 `valueText`。
   - 与上游约定：输入变化必须重新计算 `context`；否则本工单无法单独闭环。

4. **脚本与验收同源**
   - 让 `typecheck` / `构建` 的参数与验收命令一致。
   - 保留中文启动命令，不删除现有脚本名。

5. **产品入口**
   - 当前允许修改范围不含 `index.html` / `main.tsx` / `App.tsx` / 样式。若这些文件确实缺失，**本工单无法让 `vite build` 产出可加载页面**。需要另立工单或扩大范围；在此之前不得宣称浏览器可用。

---

## 7. 逐项验收条件与失败条件

以下均为下一次真实修复后的验收条件，**今天未执行通过**。

### A. 验收命令与类型检查

**通过条件**
1. 同一候选树上执行：
   ```bash
   verify-build.py --candidate-tree <新候选树哈希>
   ```
   退出码 **0**，且新日志 SHA256 不等于 `f1de88cb0aca099cbf01ddcc5e9ea065286aca6b4de668f814e630b6143f968c`，也不等于 `af445f2fd76ee9232b3ec37c8937f6f661e0b4a867e8aee0ccf162d16e344e5a`。
2. 执行：
   ```bash
   /node_modules/.bin/tsc --noEmit --strict --noUncheckedIndexedAccess
   ```
   退出码 **0**，新日志哈希不同于 `af445f…`。
3. `vite build` 成功，产物可由 `vite preview` 加载出非空 DOM。

**失败条件**
- 任一命令退出码非 0。
- 用 `npm run typecheck` 绿灯替代验收命令，但验收命令仍退出 2。
- 复用本次失败日志哈希，或日志与本次同源。
- 构建成功但页面 DOM 为空、或只有静态壳没有图。

### B. 图模型与路径

**通过条件**
- 对包含同名跨层字段的样例，`buildGraph` 产生不同完整路径；`nodeIndex` 可按各自路径命中。
- `truncated === true` 时，`stats.nodeCount` 不超过 `maxNodes`，且不存在 `edge.to` 不在 `nodeIndex` 的悬挂边（或契约明确允许并下游不消费）。
- `stats.nodeCount`、`edgeCount`、`maxDepth` 与实际节点/边/深度一致。

**失败条件**
- 同名不同层节点合并或路径冲突。
- 截断后仍报告不可解析的边。
- `descendantCount` 与可见子树规模不一致且无契约说明。

### C. 详情无残留

**通过条件**
- 修改输入并确认生效后，`NodeDetail` 的 `valueText`、父级、同级、祖先链只来自当前输入。
- 选中节点在修改后消失时，显示 `selected-node-missing`，DOM 中不出现旧 `valueText`。
- 上游传入的 `context.path` 与 `selectedPath` 不一致时，组件显示失效态。

**失败条件**
- DOM 中仍能查到旧节点的完整值或旧路径。
- 修改后详情仍显示旧 `siblingCount` / 旧 `ancestors`。
- 选中节点失效但面板仍显示正常详情。

### D. 交互与可访问性

**通过条件**
- 真实浏览器中可平移、缩放、适配当前图、折叠/展开分支、切换展示方向。
- 缩放时工具栏位置固定。
- 窄屏下可拖动和缩放。
- 空输入、非法输入、搜索无结果均有明确界面状态。
- 常用动作有可访问名称：输入、检索、展开、导出、关闭弹窗。

**失败条件**
- 工具栏随画布滚动。
- 窄屏下无法拖动或缩放。
- 非法输入无位置/原因提示，或修好后不能继续编辑。
- 搜索无结果无提示。

### E. 导出

**通过条件**
- 可打开 PNG 与 SVG 文件。
- 导出内容与当前可见图对应：当前折叠状态、当前方向、当前背景/主题设置一致。
- 有文件字节证据与 DOM 证据。

**失败条件**
- 导出的是旧图、全量图或与当前视图不一致的图。
- 文件存在但无法打开。
- 背景/主题设置与画布不一致。

### F. 产品闭环

**通过条件**
- 冻结运行不再为 `incomplete`；出现 worker-end、通过 guest gate、产生匹配 Twin checkpoint。
- 真实浏览器交互样例可重复执行。

**失败条件**
- 仍为 `incomplete`。
- 仅单测通过，无真实 DOM/浏览器证据。

---

## 8. 复验命令

以下按材料中的脚本与验收命令原样给出；执行前需确认当前目录就是候选树根目录。

```bash
# 1. 依赖准备
node scripts/ensure-deps.mjs

# 2. 验收命令本身（不得替换）
verify-build.py --candidate-tree <候选树哈希>

# 3. 与验收同源的严格类型检查
/node_modules/.bin/tsc --noEmit --strict --noUncheckedIndexedAccess
echo "tsc exit=$?"

# 4. 项目脚本（仅作辅助，不得替代第 2、3 步）
npm run typecheck
npm run test
npm run build

# 5. 若 build 成功，加载产物
npx vite preview --port 4173
```

复验时必须同时记录：
- 每条命令的退出码；
- 日志文件路径与 SHA256；
- 浏览器 DOM 快照或可核查的页面文本；
- 导出文件路径与文件字节证据。

---

## 9. 可重复交互样例（计划验收用）

1. **同名跨层**
   - 输入：`{"order":{"id":1,"items":[{"status":"ok"},{"status":"bad"}]}}`
   - 检索 `status`，分别选中 `$.order.items[0].status` 与 `$.order.items[1].status`。
   - 断言：详情路径、值、同级序号分别正确，不串节点。

2. **修改后详情刷新**
   - 将 `items` 从 2 项改为 3 项。
   - 断言：`$.order.items` 的 `childCount` / 完整值 / 同级信息更新；DOM 不含旧值残留。

3. **折叠后选中失效**
   - 选中 `$.order.items[0].status` 后折叠 `$.order.items`。
   - 断言：详情进入失效态或明确提示不在可见图，不显示旧完整值。

4. **空输入 / 非法输入 / 无搜索结果**
   - 空输入：明确空态。
   - 非法 JSON：给出可理解的位置或原因，修复后可继续编辑。
   - 搜索不存在字符串：明确“无结果”状态。

5. **窄屏交互**
   - 真实浏览器窄屏下平移、缩放、适配、折叠展开、切换方向。
   - 断言：工具栏固定，连线端点跟随节点。

6. **导出**
   - 在当前折叠/方向/主题下导出 PNG 与 SVG。
   - 断言：文件可打开，内容与当前视图一致。

---

## 10. 仍未知的范围

1. **错误帧呈现方式**：需求明确“可以先向我确认”，材料中无确认结论。
2. **页面刷新行为**：刷新后是否保留输入、选中、折叠、主题，未记录。
3. **颜色值字段是否提供额外预览**：未记录。
4. **不同格式的歧义**：CSV 类型推断、XML 属性/文本节点表示、YAML 重复键等，解析器正文未提供。
5. **大图首帧性能**：`GraphBuilder.step(budget)` 存在，但 UI 是否分帧渲染、是否有加载反馈，不可见。
6. **`NodeContext` 的真实计算**：`context.ts` 正文未提供，无法确认“真实上下文”的完整性与刷新时机。
7. **导出设置与画布一致性**：`ExportSettingsDialog.tsx`、`png.ts`、`exporter.ts` 正文未提供。
8. **测试覆盖**：`tests/*.test.ts` 正文未提供，不能确认是否覆盖截断、同名跨层、详情失效。
9. **`tsconfig.test.json` 是否继承根配置**：未提供，开启 `noUncheckedIndexedAccess` 后测试编译是否同步未知。
10. **产品入口缺失的处置**：当前允许修改范围不含入口文件与样式；是否扩大范围未决定。

---

## 11. 给接手工程师的注意事项

- 先复现失败，再改代码；不要先改测试。
- 以 `verify-build.py` 的退出码和日志哈希为准，不以 `npm run typecheck` 的绿灯为准。
- `NodeDetail` 只能防御它看得到的契约；上游 `context` 的刷新时序必须另行确认。
- `maxNodes` 截断不是“少画几个节点”这么简单，必须检查边、`childPaths`、`descendantCount` 的一致性。
- 在入口文件缺失问题解决前，任何“浏览器已可操作”“导出已可用”的说法都不成立。
- 今天的状态是：**已审查冻结候选，未通过，未交付。**