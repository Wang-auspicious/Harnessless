# jsoncrack-react 颜色格式识别改动工程交接文档

## 1. 文档状态与事实边界

### 1.1 已观察到的事实

根据本次材料，可确认以下事实：

- 任务固定基线为 `a46d0d0adb098e12e577a083e87ead7f61f90098`。
- 当前 `packages/jsoncrack-react/src/utils/colorFormat.ts` 中：
  - `HEX_CODE_PATTERN` 只匹配 3 位或 6 位十六进制颜色。
  - `RGB_PATTERN` 的通道使用 `\d+`，因此 `rgb(999, 0, 0)` 这类通道越界输入会被识别为颜色。
  - `RGBA_PATTERN` 的 RGB 通道同样使用 `\d+`，透明度分支为 `(0|1|0\.\d+)`。
  - 对外导出入口只有 `isColorFormat`，输入 `string`，返回布尔值。
- `packages/jsoncrack-react/package.json` 中：
  - 包名为 `jsoncrack-react`。
  - 测试脚本为 `"test": "vitest run"`。
  - 使用 `vitest`，版本声明为 `^3.2.7`。
- 本次允许修改的文件为：
  - `packages/jsoncrack-react/src/utils/colorFormat.ts`
  - `packages/jsoncrack-react/src/__tests__/colorFormat.test.ts`（新增）
- 验收命令为：
  ```sh
  pnpm install --offline --frozen-lockfile && pnpm --filter jsoncrack-react exec vitest run
  ```

### 1.2 计划中的改动，不是已交付事实

以下内容均为计划，材料中没有证据表明已经写入或执行：

- 尚未观察到 `colorFormat.ts` 已被修改。
- 尚未观察到 `colorFormat.test.ts` 已创建。
- 尚未执行验收命令，因此不能宣称安装成功或测试通过。
- 尚未观察到基线红灯和修改后绿灯的实际输出。
- 调用方文件、画布节点渲染路径未在材料中展示，不能确认 `isColorFormat` 是画布预览的唯一入口。

### 1.3 需求描述

需求要求：

- 支持带透明度的 4 位十六进制颜色，例如 `#1234`。
- 支持带透明度的 8 位十六进制颜色，例如 `#12345678`。
- 不再把 `rgb(999, 0, 0)` 这类通道越界值识别为颜色。
- 保留现有 3 位、6 位十六进制、合法 RGB、以及小数透明度 RGBA 的用法。
- 在原有 `isColorFormat` 入口补齐边界，并新增对应单元测试。

---

## 2. 调用链与数据流

### 2.1 已知调用入口

材料中唯一明确展示的函数入口是：

```ts
export const isColorFormat = (colorString: string) => {
  return (
    HEX_CODE_PATTERN.test(colorString) ||
    RGB_PATTERN.test(colorString) ||
    RGBA_PATTERN.test(colorString)
  );
};
```

已知数据流为：

```text
colorString: string
  -> isColorFormat(colorString)
  -> HEX_CODE_PATTERN / RGB_PATTERN / RGBA_PATTERN 依次 test
  -> boolean
```

该函数是纯判定函数，没有状态、没有副作用，也不返回解析后的颜色对象。它只回答“该字符串是否属于当前支持的颜色格式”。

### 2.2 调用方尚不明确

需求描述提到“画布节点目前无法预览带透明度的四位和八位十六进制颜色”，但材料没有展示画布节点在哪个文件、以何种方式调用 `isColorFormat`，也没有展示预览渲染逻辑。

因此本次只能确认：

- 计划保持 `isColorFormat` 的导出名、参数类型和布尔返回值不变。
- 计划不修改调用方。
- 不能仅凭本材料断定“画布无法预览”的唯一根因就是 `isColorFormat`；只能确认当前函数对 `#1234`、`#12345678` 返回 `false`，对 `rgb(999, 0, 0)` 返回 `true`。

若需要端到端证明画布预览已修复，还需要调用方和渲染路径材料，本次单测只能证明判定函数契约。

---

## 3. 接口契约

### 3.1 函数签名

计划保持原导出签名不变：

```ts
export const isColorFormat = (colorString: string) => boolean;
```

实际代码可继续使用类型推断，不强制添加显式返回类型；关键是不得改变：

- 导出名：`isColorFormat`
- 参数：单个 `string`
- 返回：`boolean`
- 不抛异常、不产生副作用

### 3.2 输入输出契约

计划接受集合：

- 3 位十六进制：`#RGB`
- 4 位十六进制：`#RGBA`
- 6 位十六进制：`#RRGGBB`
- 8 位十六进制：`#RRGGBBAA`
- 合法 RGB：`rgb(r, g, b)`，三个通道均为 0–255
- 合法 RGBA：`rgba(r, g, b, a)`，三个通道均为 0–255，透明度保留 `0`、`1`、`0.x` 形式

计划拒绝集合：

- 通道越界的 RGB/RGBA，例如 `rgb(999, 0, 0)`、`rgb(256, 0, 0)`
- 透明度越界或非法，例如 `rgba(0, 0, 0, 1.1)`、`rgba(0, 0, 0, 2)`
- 缺位或非法十六进制，例如 `#12`、`#12345`、`#12G4`
- 非法字符或结构不完整的 RGB/RGBA

输入输出示例：

```ts
isColorFormat("#123") === true;
isColorFormat("#1234") === true;
isColorFormat("#123456") === true;
isColorFormat("#12345678") === true;

isColorFormat("rgb(0, 0, 0)") === true;
isColorFormat("rgb(255, 255, 255)") === true;
isColorFormat("rgba(0, 0, 0, 0.5)") === true;

isColorFormat("rgb(999, 0, 0)") === false;
isColorFormat("rgb(256, 0, 0)") === false;
isColorFormat("rgba(0, 0, 0, 1.1)") === false;
isColorFormat("#12345") === false;
```

### 3.3 计划实现示例

以下为计划实现，不是已写入仓库的代码。计划保留原常量名和导出入口，只扩展十六进制位数并收紧 RGB/RGBA 通道范围：

```ts
const HEX_CODE_PATTERN =
  /^#([A-Fa-f0-9]{8}|[A-Fa-f0-9]{6}|[A-Fa-f0-9]{4}|[A-Fa-f0-9]{3})$/;

const CHANNEL = "(?:25[0-5]|2[0-4]\\d|1\\d{2}|0?\\d{1,2})";

const RGB_PATTERN = new RegExp(
  `^rgb\\(\\s*${CHANNEL}\\s*,\\s*${CHANNEL}\\s*,\\s*${CHANNEL}\\s*\\)$`
);

const RGBA_PATTERN = new RegExp(
  `^rgba\\(\\s*${CHANNEL}\\s*,\\s*${CHANNEL}\\s*,\\s*${CHANNEL}\\s*,\\s*(0|1|0\\.\\d+)\\s*\\)$`
);

export const isColorFormat = (colorString: string) => {
  return (
    HEX_CODE_PATTERN.test(colorString) ||
    RGB_PATTERN.test(colorString) ||
    RGBA_PATTERN.test(colorString)
  );
};
```

说明：

- `HEX_CODE_PATTERN` 计划覆盖 3、4、6、8 位。
- RGB/RGBA 通道计划限制在 0–255。
- RGBA 透明度计划保留原正则语义：`0`、`1`、`0.x`。
- 上述通道正则中使用 `0?\d{1,2}` 是为了尽量保留原实现可能接受的前导零形式，例如 `rgb(000, 0, 0)`。前导零是否应正式纳入契约，材料未明确，属于待确认项。
- 按保留原透明度正则的语义，`rgba(0, 0, 0, .5)`、`rgba(0, 0, 0, 1.0)`、`rgba(0, 0, 0, 0.)` 计划仍为 `false`。这些边界是否要扩展，材料未要求，不应擅自扩大。

---

## 4. 应修改、应新增与应保留的文件

| 类别 | 路径 | 处理 | 说明 |
|---|---|---|---|
| 修改 | `packages/jsoncrack-react/src/utils/colorFormat.ts` | 扩展 `HEX_CODE_PATTERN`，收紧 RGB/RGBA 通道范围 | 保持 `isColorFormat` 导出名和调用方式 |
| 新增 | `packages/jsoncrack-react/src/__tests__/colorFormat.test.ts` | 新增正例、负例、回归用例 | 覆盖 4/8 位十六进制、越界 RGB、非法透明度等 |
| 保留 | `packages/jsoncrack-react/package.json` | 不修改 | 验收命令依赖现有脚本和依赖声明 |
| 保留 | `pnpm-lock.yaml` 等锁文件 | 不修改 | `--frozen-lockfile` 要求锁文件一致 |
| 保留 | 调用方源码 | 不修改 | 本改动只改判定函数，不改调用链 |
| 保留 | README、构建配置、其他包 | 不修改 | 超出本次允许范围 |

风险点：如果修改了 `package.json`、锁文件或调用方，即使单测通过，也不符合本次文件边界。

---

## 5. 测试计划与输入输出矩阵

### 5.1 测试文件位置与导入

计划新增：

```text
packages/jsoncrack-react/src/__tests__/colorFormat.test.ts
```

计划从测试文件导入：

```ts
import { isColorFormat } from "../utils/colorFormat";
```

### 5.2 必须逐条断言的矩阵

以下均为计划验收期望，不是已执行结果。

正例，期望 `true`：

| 输入 | 说明 |
|---|---|
| `#123` | 保留 3 位十六进制 |
| `#1234` | 新增 4 位带透明度十六进制 |
| `#123456` | 保留 6 位十六进制 |
| `#12345678` | 新增 8 位带透明度十六进制 |
| `#ABCD` | 4 位大小写混合 |
| `rgb(0, 0, 0)` | 合法 RGB 下界 |
| `rgb(255, 255, 255)` | 合法 RGB 上界 |
| `rgba(0, 0, 0, 0)` | 合法 RGBA 透明度 0 |
| `rgba(255, 255, 255, 1)` | 合法 RGBA 透明度 1 |
| `rgba(12, 34, 56, 0.5)` | 保留小数透明度 |

负例，期望 `false`：

| 输入 | 说明 |
|---|---|
| `rgb(999, 0, 0)` | 需求明确指出的当前误判 |
| `rgb(256, 0, 0)` | R 通道越界 |
| `rgb(0, 256, 0)` | G 通道越界 |
| `rgb(0, 0, 256)` | B 通道越界 |
| `rgb(-1, 0, 0)` | 负通道 |
| `rgba(0, 0, 0, 1.1)` | 透明度大于 1 |
| `rgba(0, 0, 0, 2)` | 透明度越界 |
| `rgba(0, 0, 0, -0.1)` | 负透明度 |
| `#12` | 缺位十六进制 |
| `#12345` | 5 位缺位 |
| `#1234567` | 7 位缺位 |
| `#123456789` | 9 位超长 |
| `#12G4` | 非法十六进制字符 |
| `#1234567G` | 非法十六进制字符 |
| `rgb(1, 2)` | RGB 参数不足 |
| `rgb(1, 2, 3, 4)` | RGB 参数过多 |
| `rgba(1, 2, 3)` | RGBA 缺少透明度 |

回归要求：上述正例中包含原有 3 位、6 位、合法 RGB、`0.x` RGBA；这些用例必须与新增正例同时通过，不能只测新增格式。

### 5.3 计划测试结构示例

以下为计划模板，不是已创建文件：

```ts
import { describe, expect, it } from "vitest";
import { isColorFormat } from "../utils/colorFormat";

describe("isColorFormat", () => {
  it.each([
    "#123",
    "#1234",
    "#123456",
    "#12345678",
    "#ABCD",
    "rgb(0, 0, 0)",
    "rgb(255, 255, 255)",
    "rgba(0, 0, 0, 0)",
    "rgba(255, 255, 255, 1)",
    "rgba(12, 34, 56, 0.5)",
  ])("接受颜色格式 %s", (input) => {
    expect(isColorFormat(input)).toBe(true);
  });

  it.each([
    "rgb(999, 0, 0)",
    "rgb(256, 0, 0)",
    "rgb(0, 256, 0)",
    "rgb(0, 0, 256)",
    "rgb(-1, 0, 0)",
    "rgba(0, 0, 0, 1.1)",
    "rgba(0, 0, 0, 2)",
    "rgba(0, 0, 0, -0.1)",
    "#12",
    "#12345",
    "#1234567",
    "#123456789",
    "#12G4",
    "#1234567G",
    "rgb(1, 2)",
    "rgb(1, 2, 3, 4)",
    "rgba(1, 2, 3)",
  ])("拒绝非颜色格式 %s", (input) => {
    expect(isColorFormat(input)).toBe(false);
  });
});
```

---

## 6. 逐项验收与失败条件

| 编号 | 验收项 | 通过条件 | 失败条件 |
|---|---|---|---|
| A1 | 文件边界 | 仅修改 `colorFormat.ts`，仅新增 `colorFormat.test.ts` | 修改 `package.json`、锁文件、调用方或其他文件；新增文件出现在非允许路径 |
| A2 | 接口契约 | `isColorFormat` 导出名、参数 `string`、返回值 `boolean` 保持不变 | 改名、改参数类型、返回非布尔值、增加对调用方的新约束 |
| A3 | 新增正例 | `#1234`、`#12345678` 返回 `true` | 任一新增格式仍为 `false` |
| A4 | 原误判排除 | `rgb(999, 0, 0)` 返回 `false`，越界通道返回 `false` | `rgb(999, 0, 0)` 或 `rgb(256, 0, 0)` 仍返回 `true` |
| A5 | 回归 | `#123`、`#123456`、合法 RGB、`rgba(..., 0.x)` 均返回 `true` | 原有合法格式被新正则误杀 |
| A6 | 基线红灯 | 在基线上先加入新测试运行时，新增目标用例应失败；例如 `#1234` 期望 `true` 实际 `false`，`rgb(999, 0, 0)` 期望 `false` 实际 `true` | 基线运行时新增目标用例全绿，说明测试未覆盖目标或未真正运行 |
| A7 | 修改后绿灯 | 完整验收命令退出码为 0，所有用例通过 | 命令非 0；部分用例失败；只运行了部分文件 |
| A8 | 测试完整性 | 测试包含正例、负例、回归；无 `skip`、`todo`、`only`；用例列表可核对 | 有跳过用例、只跑新增正例、负例未逐条断言、0 个测试被发现 |
| A9 | 离线与可复现记录 | 记录 `pnpm install --offline --frozen-lockfile` 和 vitest 完整输出、退出码；锁文件未变 | 离线安装因缓存或锁文件失败；未记录输出；锁文件被改动 |
| A10 | 端到端预览 | 本材料不足以验收；只能验收 `isColorFormat` 判定 | 若宣称画布预览端到端通过，但未提供调用方或实际运行证据，则属于越界结论 |

特别失败条件：

- 只新增 `#1234`、`#12345678` 正例，没有断言 `rgb(999, 0, 0)` 为 `false`，不能验收。
- 正则过宽导致 `rgb(999, 0, 0)`、`rgb(256, 0, 0)`、`rgba(0, 0, 0, 1.1)` 仍为 `true`，不能验收。
- 正则过窄导致 `#123`、`#123456`、`rgb(0, 0, 0)`、`rgba(0, 0, 0, 0.5)` 变为 `false`，不能验收。
- 测试文件存在 `it.skip`、`describe.skip`、`it.only`，或实际只执行了部分用例，不能验收。
- 修改后命令通过，但在基线上新增测试没有失败过，说明测试未锁住“新增通过”和“原误判排除”两类行为，不能算完整验收。

---

## 7. 复验命令与记录要求

在仓库根目录执行主验收命令：

```sh
pnpm install --offline --frozen-lockfile && pnpm --filter jsoncrack-react exec vitest run
```

要求记录：

- 完整命令、完整 stdout/stderr、退出码。
- 测试用例列表，确认 `colorFormat.test.ts` 被实际发现。
- 无 `skip`、`todo`、`only`。
- `pnpm-lock.yaml` 未被修改。
- 若离线安装成功，也需记录锁文件状态；会议已指出“离线安装成功不等于干净可复现”。

可选定位命令，最终仍以完整验收命令为准：

```sh
pnpm --filter jsoncrack-react exec vitest run src/__tests__/colorFormat.test.ts
```

文件范围核验可使用：

```sh
git status --short
git diff --name-only a46d0d0adb098e12e577a083e87ead7f61f90098
```

材料未提供上述命令的实际执行输出，因此本文不能给出“已通过”的验收结论。

---

## 8. 仍未知的范围

1. **调用方具体路径未知**  
   材料未展示画布节点在哪个文件调用 `isColorFormat`，也未展示预览渲染逻辑。无法确认该函数是否为画布颜色预览的唯一判定入口。

2. **画布端到端行为未知**  
   本改动计划只让 `isColorFormat` 识别 4/8 位十六进制。四位/八位颜色最终能否在画布上正确预览，还取决于调用方和渲染层，材料未提供。

3. **前导零是否属于正式契约未知**  
   计划通道正则尽量保留前导零形式，但 `rgb(000, 0, 0)` 是否应被正式接受，材料未明确。

4. **透明度边界是否需扩展未知**  
   会议要求保留 `0`、`1`、`0.x`，未要求 `1.0`、`.5`、`0.`。这些输入计划仍为 `false`，是否应支持需另行确认。

5. **测试目录和配置未知**  
   材料未展示 `src/__tests__` 是否存在、vitest 配置、离线依赖缓存状态。新增测试能否被发现需以实际命令为准。

6. **当前工作区状态未知**  
   材料未提供 `git status` 输出，不能确认工作区是否处于固定基线，也不能确认是否已有未提交改动。

7. **基线红灯和修改后绿灯未实际观察**  
   会议建议要求新用例在基线上失败、修改后通过，但材料没有执行输出，不能宣称已经发生。

8. **文档、发布说明和类型声明是否需要更新未知**  
   本次允许文件不包含 README、CHANGELOG 或类型声明文件；是否需要后续发布说明不在本次范围内。

---

## 9. 当前验收结论

当前状态：**未交付、未执行、不能判定通过**。

已能从材料静态确认的是：

- 当前 4 位和 8 位十六进制不在 `HEX_CODE_PATTERN` 覆盖范围内。
- 当前 RGB/RGBA 通道使用 `\d+`，因此 `rgb(999, 0, 0)` 会被当前函数判为颜色。
- 当前 RGBA 透明度只覆盖 `0`、`1`、`0.x`。

计划验收目标是：修改 `colorFormat.ts` 后，正例矩阵全部返回 `true`，负例矩阵全部返回 `false`，原有合法格式不回归，并通过指定验收命令。最终是否通过，必须以实际命令输出、用例列表和逐条断言结果为准；在拿到这些输出前，不应记录为“测试通过”。