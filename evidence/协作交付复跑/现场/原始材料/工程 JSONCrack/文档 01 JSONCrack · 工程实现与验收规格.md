# colorFormat 颜色判定扩展 —— 交接工程文档

## 0. 文档状态与证据边界

- **基线**：`a46d0d0adb098e12e577a083e87ead7f61f90098`（任务指定）。
- **本文性质**：设计与验收计划。文中标注为【计划】的内容尚未实施，标注为【事实】的内容来自任务材料（`colorFormat.ts` 与 `packages/jsoncrack-react/package.json` 原文、会议记录）。**没有任何命令在本环境执行过，因此本文不包含、也不声称存在任何“测试已通过”的结论。**
- **判定权**：测试是否通过，只能由人类在固定基线上运行第 8 节命令、看到第 8.2 节所列输出特征后确认。

---

## 1. 背景与目标

【事实】画布渲染时需要一个“这段字符串是不是颜色”的判定函数。现状存在两个方向的偏差：

- **漏判**：4 位（`#1234`）与 8 位（`#12345678`）十六进制颜色，带 alpha 的 HEX 写法不被识别，节点无法预览透明度颜色。
- **误判**：`rgb(999, 0, 0)` 被当作颜色。原因是 RGB 通道用了无上界的 `\d+`，任何位数的数字都能通过。

【计划】目标：在**原有 `isColorFormat` 单一入口**内补齐 HEX 的 3/4/6/8 位支持，并把 RGB/RGBA 通道收紧到 0–255，同时**保持** 3/6 位 HEX、合法 RGB、小数 alpha RGBA 的现有通过行为不变。不新增导出、不改函数名、不改签名、不动调用方。

【非目标】不做颜色解析、不做规范化输出、不做 `hsl()`/命名色/百分比 alpha 支持 —— 材料未提出此类需求。

---

## 2. 现状事实（改造前）

【事实】`packages/jsoncrack-react/src/utils/colorFormat.ts` 当前全文逻辑等价于：

```ts
const HEX_CODE_PATTERN = /^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/;
const RGB_PATTERN = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/;
const RGBA_PATTERN = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(0|1|0\.\d+)\s*\)$/;

export const isColorFormat = (colorString: string) => {
  return (
    HEX_CODE_PATTERN.test(colorString) ||
    RGB_PATTERN.test(colorString) ||
    RGBA_PATTERN.test(colorString)
  );
};
```

据此可推出的行为表（由正则本身推导，非运行结果）：

| 输入 | 改造前返回值 | 原因 |
|---|---|---|
| `#123` | `true` | `{3}` 分支 |
| `#1234` | `false` | 4 位无分支 → **缺陷** |
| `#123456` | `true` | `{6}` 分支 |
| `#12345678` | `false` | 8 位无分支 → **缺陷** |
| `#12345` | `false` | 长度不匹配（正确行为，需保留） |
| `#1234567` | `false` | 长度不匹配（正确行为，需保留） |
| `rgb(255, 0, 0)` | `true` | `\d+` 命中 |
| `rgb(999, 0, 0)` | `true` | `\d+` 无上界 → **缺陷** |
| `rgba(255, 0, 0, 0.5)` | `true` | alpha 分支 `0\.\d+` |
| `rgba(256, 0, 0, 0.5)` | `true` | 通道 `\d+` 无上界 → **缺陷** |
| `rgba(255, 0, 0, 1)` | `true` | alpha 分支 `1` |
| `rgba(255, 0, 0, 1.0)` | `false` | alpha 语义不含 `1.0`（现状行为） |
| `#fff;` / ` #fff` | `false` | 三个正则均有 `^...$` 全串锚定 |

【事实】三个正则都没有 `g`/`y` 标志，因此 `.test()` 不依赖 `lastIndex`，同一字符串重复调用结果稳定，无需在实现中重置状态。改造后必须继续保持这一点（不要给常量加 `g`）。

---

## 3. 调用链与接口契约

### 3.1 调用链（材料能证实的部分）

【事实】材料只提供到模块边界，可见的只有一条：`src/utils/colorFormat.ts` 顶层 `export const isColorFormat`，模块内无其他导出、无副作用、无外部依赖。

【未知】`isColorFormat` 的上游调用方（画布节点渲染处的具体文件、属性名、调用时机）**未在材料中给出**，因此本文不给出、也不猜测任何具体调用文件。已知的只有产品语义：它服务于“画布/图谱节点”的颜色预览（README 描述项目为把 JSON 可视化为交互式图谱；会议记录明确提到“画布节点无法预览”）。

### 3.2 接口契约（必须保持不变）

```
签名：isColorFormat(colorString: string) => boolean
导出：仅具名导出 isColorFormat（const 箭头函数），无 default
副作用：无
抛出：不抛异常（正则 test 对任意字符串返回布尔值；入参类型为 string，非字符串不在契约内）
幂等：同一输入任意次调用返回同一结果
```

**行为契约变化（有意为之，需上游知晓）**：返回值域不变（仍是 `boolean`），但 `true` 集合收窄 —— 原先被误判为颜色的越界 RGB/RGBA 字符串，改造后返回 `false`。任何上游“只要是颜色就着色/加透明度”的渲染分支，对这些非法输入将从“着色”变为“走非颜色分支”。这是本改动的预期效果，不是回归。

### 3.3 输入输出示例（改造后目标行为）

```
isColorFormat('#123')                  → true
isColorFormat('#1234')                 → true    ← 新增
isColorFormat('#123456')               → true
isColorFormat('#12345678')             → true    ← 新增
isColorFormat('#12345')                → false
isColorFormat('#1234567')              → false
isColorFormat('#1234g')                → false
isColorFormat('rgb(0, 0, 0)')          → true
isColorFormat('rgb(255,255,255)')      → true
isColorFormat('rgb(999, 0, 0)')        → false   ← 修复误判
isColorFormat('rgb(256, 0, 0)')        → false   ← 新增上界
isColorFormat('rgba(255, 0, 0, 0.5)')  → true
isColorFormat('rgba(256, 0, 0, 0.5)')  → false   ← 修复误判
isColorFormat('rgba(255, 0, 0, 1)')    → true
isColorFormat(' #fff')                 → false
isColorFormat('')                      → false
```

---

## 4. 计划修改：`isColorFormat` 的正则

【计划】只替换三个正则常量，函数体与导出形式一字不改。核心约束：**HEX 不能用 `{3,8}` 这类区间**，否则 5 位、7 位会被错误接受，反例必然失败；必须逐个枚举长度。

建议实现（长度分支显式枚举；通道使用 0–255 的数值分支；alpha 原样保留）：

```ts
const HEX_CODE_PATTERN =
  /^#(?:[A-Fa-f0-9]{3}|[A-Fa-f0-9]{4}|[A-Fa-f0-9]{6}|[A-Fa-f0-9]{8})$/;

const RGB_PATTERN =
  /^rgb\(\s*(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\s*,\s*(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\s*,\s*(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\s*\)$/;

const RGBA_PATTERN =
  /^rgba\(\s*(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\s*,\s*(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\s*,\s*(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\s*,\s*(?:0|1|0\.\d+)\s*\)$/;
```

逐项说明：

| 项 | 规则 | 理由 |
|---|---|---|
| HEX 长度 | 仅 3、4、6、8 | 任务要求 4/8 位；5/7 位必须拒绝 |
| HEX 字符集 | `[A-Fa-f0-9]` 不变 | 保持大小写同等对待 |
| HEX 前缀 | `#` 保留 | 不新增 `0x`/`#RRGGBBAA` 以外的写法 |
| RGB/RGBA 通道 | `0`–`99` 任意位数 1–2 位、`100`–`199`、`200`–`249`、`250`–`255` | 拒绝 `999`、`256`；`255` 必须通过 |
| 通道前导零 | **不接受** `rgb(007,0,0)`（除单独的 `0`） | 原 `\d+` 是接受的，这是有意的收紧；见 10.1 待确认项 |
| 分隔空白 | `\s*` 原样保留 | 保持 `rgb( 1 , 2 , 3 )` 类写法 |
| alpha | `(?:0|1|0\.\d+)` 语义不变 | 会议明确“alpha 保持现有语义”；`1.0`、`.5` 仍不接受 |
| 锚定 | `^` / `$` 保留 | 非全串匹配必须拒绝 |
| 标志 | 不加 `g` | 避免 `lastIndex` 状态导致的偶发 false |

---

## 5. 计划新增测试文件

【计划】新建 `packages/jsoncrack-react/src/__tests__/colorFormat.test.ts`，只导入被测入口，逐条断言**确切布尔值**（用 `toBe(true)` / `toBe(false)`，不要用 `toBeTruthy()` / `toBeFalsy()`，以避免假通过）。建议用 `describe` 分组 + `it.each` 表格，让 vitest 输出能直接体现用例数。

文件形态建议（示例，非已落盘内容）：

```ts
import { describe, expect, it } from 'vitest';
import { isColorFormat } from '../utils/colorFormat';

describe('isColorFormat - HEX', () => {
  it.each(['#123', '#1234', '#123456', '#12345678', '#ABCDEF', '#abcd'])(
    'accepts %s',
    input => expect(isColorFormat(input)).toBe(true)
  );

  it.each(['#12', '#12345', '#1234567', '#123456789', '#GGG', '#', 'fff', ' #fff', '#fff;', ''])(
    'rejects %s',
    input => expect(isColorFormat(input)).toBe(false)
  );
});

describe('isColorFormat - RGB', () => {
  it.each(['rgb(0,0,0)', 'rgb(255, 255, 255)', 'rgb( 1 , 2 , 3 )'])(
    'accepts %s', input => expect(isColorFormat(input)).toBe(true)
  );

  it.each(['rgb(999, 0, 0)', 'rgb(256,0,0)', 'rgb(-1,0,0)', 'rgb(0,0)', 'rgb(0,0,0,0)', 'RGB(0,0,0)', 'xrgb(0,0,0)'])(
    'rejects %s', input => expect(isColorFormat(input)).toBe(false)
  );
});

describe('isColorFormat - RGBA', () => {
  it.each(['rgba(255,0,0,0.5)', 'rgba(0, 0, 0, 0)', 'rgba(0,0,0,1)', 'rgba(255,255,255,0.05)'])(
    'accepts %s', input => expect(isColorFormat(input)).toBe(true)
  );

  it.each(['rgba(256,0,0,0.5)', 'rgba(999,0,0,0.5)', 'rgba(0,0,0,1.0)', 'rgba(0,0,0,.5)', 'rgba(0,0,0,2)', 'rgba(0,0,0)'])(
    'rejects %s', input => expect(isColorFormat(input)).toBe(false)
  );
});
```

用例设计意图（对应会议共识）：**只补 4/8 位正例会产生“假通过”** —— 因为 `rgb(999,0,0)` 仍会被误判。所以正例组必须同时包含 3/4/6/8 位 HEX、合法 RGB、小数 alpha RGBA；反例组必须同时包含 `#12345`、`#1234567`、`rgb(999,0,0)`、`rgba(256,0,0,0.5)` 以及越界与非全串匹配样本。

---

## 6. 应修改 / 应保留 / 禁止改动

### 6.1 应修改（仅这两个文件）

| 文件 | 动作 |
|---|---|
| `packages/jsoncrack-react/src/utils/colorFormat.ts` | 改：三个正则常量 |
| `packages/jsoncrack-react/src/__tests__/colorFormat.test.ts` | 新增 |

### 6.2 应保留（回归红线）

- `isColorFormat` 的函数名、导出方式、参数类型 `string`、返回 `boolean`。
- 3 位与 6 位 HEX 继续通过（`#fff`、`#ffffff`）。
- 合法 RGB（含 `\s*` 空白写法）继续通过。
- RGBA 小数 alpha 继续通过，且 alpha 语义仍是 `0 | 1 | 0.\d+`，不扩展为 `1.0`、`.5`、百分比。
- 全串锚定：带前后缀的字符串仍返回 `false`。
- 正则不加 `g`/`y` 标志。
- 文件不引入新的运行时依赖（`package.json` 的 `dependencies` 已无颜色相关库，不得为此新增）。

### 6.3 禁止改动（超出授权范围）

`packages/jsoncrack-react/package.json`、`vite`/`vitest` 配置、`tsconfig*`、任何调用方组件、任何其他 `src` 文件、任何 index/barrel 导出文件。若测试因配置原因无法被收集，**不得**修改配置来凑通，应作为失败上报（见 9.3）。

---

## 7. 一致性、性能与安全（非功能）

- **性能**：三个正则仍在同一函数内顺序 `test`，最坏三次全串扫描；改动只是把 `\d+` 换成固定分支，时间复杂度不升。无缓存、无 I/O，无需实测基准。
- **一致性**：纯函数，无共享可变状态；无 `g` 标志即无 `lastIndex` 泄漏，多节点并发渲染下结果确定。
- **安全**：输入为长度不受限的任意字符串，三个正则均为线性扫描，**不存在**嵌套量词导致灾难性回溯的结构（改造前后均如此）；不得在本次改动中引入嵌套量词或回溯引用。
- **可维护性**：通道分支重复三遍属于有意的可读性权衡（保持顶部全为字面量正则）；若后续改为共享片段字符串 + `new RegExp`，需另行评审，因为会改变常量类型与导出文件的静态可分析性。

---

## 8. 验收

### 8.1 验收命令（原文照用，不加不减）

```bash
pnpm install --offline --frozen-lockfile && pnpm --filter jsoncrack-react exec vitest run
```

前置环境依据 README：Node.js >= 24.x、pnpm >= 10。`--offline` 要求本机 store 已有依赖；`--frozen-lockfile` 要求锁文件与 `package.json` 一致（本改动不涉及依赖，应满足）。

### 8.2 通过判据（必须全部满足，缺一不可）

1. 安装阶段退出码 0，未因 `--offline` 缺包或 `--frozen-lockfile` 不一致而中断。
2. vitest 输出中**可见文件路径** `src/__tests__/colorFormat.test.ts`（或 `packages/jsoncrack-react/src/__tests__/colorFormat.test.ts`）出现在执行清单里，并带有该文件的用例计数。
3. 该文件的用例计数等于第 5 节实际编写数量，且 `failed` 为 0、无 `skipped` / `todo`。
4. 第 3.3 节全部示例的实际返回值与目标一致（覆盖 4/8 位正例与 `rgb(999,0,0)`、`rgba(256,0,0,0.5)` 反例）。
5. `git status` 显示改动仅落在第 6.1 节两个文件（基线为 `a46d0d0`；确认命令见 8.4）。
6. 通过结论由人类在看到上述完整输出后记录；在此之前文档与提交说明中不得写“已通过”。

### 8.3 交付物

提交输出时附：基线 commit、上述命令的**完整终端输出**（含 vitest 文件清单与用例计数）、`git status --porcelain` 结果、以及第 5 节用例清单（分组列出正例/反例文本）。

### 8.4 复验命令（建议，只读；本次未执行）

```bash
git rev-parse HEAD                                        # 应等于 a46d0d0adb098e12e577a083e87ead7f61f90098
git status --porcelain                                     # 应仅含第 6.1 节两个文件
pnpm install --offline --frozen-lockfile                   # 退出码 0
pnpm --filter jsoncrack-react exec vitest run              # 看到 colorFormat.test.ts 与用例数，failed 0
```

若需要更细的逐条输出以便粘贴到交付记录，可另跑 `pnpm --filter jsoncrack-react exec vitest run --reporter=verbose`；**该命令是补充证据，不替代 8.1 的验收命令。**

---

## 9. 失败条件

出现任一条即判定**不通过**，不得合并，不得口头豁免：

1. **反例误判未修**：`rgb(999,0,0)` 或 `rgba(256,0,0,0.5)` 仍返回 `true` —— 这是本次的核心缺陷，单靠补 4/8 位正例无法覆盖。
2. **长度区间写错**：HEX 使用 `{3,8}` 之类区间，导致 `#12345` / `#1234567` 返回 `true`。
3. **回归破坏**：`#123`、`#123456`、`rgb(255, 255, 255)`、`rgba(255,0,0,0.5)` 任一返回 `false`。
4. **alpha 语义被擅自扩展**：`rgba(0,0,0,1.0)` 或 `rgba(0,0,0,.5)` 由 `false` 变 `true`，或 `rgba(0,0,0,0.5)` 由 `true` 变 `false`。
5. **锚定丢失**：`' #fff'`、`'#fff;'`、`'xrgb(0,0,0)'` 返回 `true`。
6. **测试未被收集**：vitest 输出中没有 `colorFormat.test.ts` 这一行；或文件存在但被 `describe.skip` / `it.todo` / `it.skip` 跳过；或断言写成恒真形式（如 `expect(typeof x).toBe('boolean')`、`toBeTruthy()`）以致无法区分 true/false。
7. **用例数不足**：反例覆盖缺 `#12345`、`#1234567`、`rgb(999,0,0)`、`rgba(256,0,0,0.5)` 任一项。
8. **越界改动**：`package.json`、vitest/vite 配置、tsconfig、调用方文件被修改；或新增依赖。
9. **命令环境失败**：`pnpm install --offline --frozen-lockfile` 失败（store 缺包、锁文件漂移），使后续测试未能真正执行 —— 这属于“未验证”，不等于“通过”。
10. **结论越权**：只有输出、没有人类确认就记录“验收通过”；或在材料未覆盖的情况下宣称检查了调用方。

---

## 10. 仍未知 / 待确认

1. **通道前导零策略**（需决策）：`rgb(007,0,0)` 在原 `\d+` 下是 `true`，按第 4 节方案会变 `false`。这是唯一一处“合法但写法不规范”的行为收紧，若上游存在此类数据需沿用，应改通道分支以容忍前导零，并在测试中显式固定该期望。
2. **调用方与渲染路径未知**：`isColorFormat` 的具体引用文件、它在节点样式计算中的位置、以及“非法颜色”分支的实际视觉表现，材料未提供，本文不做断言。接手者需自行检索引用点后确认收窄 `true` 集合不会影响其他分支。
3. **vitest 收集配置未知**：`packages/jsoncrack-react` 的 vitest/vite 配置未在材料中提供，`src/__tests__/*.test.ts` 是否在 include 范围内**只能由 8.1 的实际输出证明**。若未被收集，按 9.6 判失败并上报，不得改配置绕过。
4. **是否已有同名测试文件或同目录既有测试约定**：材料未提供，若已存在需改为追加用例而非覆盖。
5. **CI 是否执行该命令**：材料未提供仓库 CI 定义，无法确认本验收与流水线一致。
6. **其他格式的容错需求**（大写 `RGB(...)`、`hsl()`、百分比 alpha、`transparent` 关键字）：材料未要求，本文一律视为“不支持且不得顺手扩展”。

---

## 11. 给接手者的一页速查

- 改哪：`utils/colorFormat.ts` 三个正则；新增 `__tests__/colorFormat.test.ts`。
- 不改哪：函数名/导出/签名、alpha 语义、锚定、无 `g` 标志、任何调用方与配置。
- 最容易翻车的两处：HEX 用区间 `{3,8}`（会放过 5/7 位）；只测 4/8 位正例而漏掉 `rgb(999,0,0)` 反例。
- 验收：跑 8.1 原文命令，在输出里**亲眼看到** `colorFormat.test.ts` 与其用例数，`failed` 为 0，再由人确认。
- 当前状态：【计划】未实施，【事实】仅为改造前的源码文本与会议边界约定。