/**
 * Structured domain model for Engineering Loop Archives (`Loops` view).
 * All titles strictly obey MAX_NAME_VISUAL_UNITS (<= 30 half-width units = <= 15 CJK chars).
 * Each case represents an independent project scenario (`Software-factory` or `Magic Pointer`).
 */

import type {VendorBrandId} from '../../../../shared/workspace-suite-types.ts';

export type BlastRadiusTier = 'T0' | 'T1' | 'T2' | 'T3';

export interface RuntimeHopNode {
  readonly id: string;
  readonly actor: string;
  readonly roleLabel: string;
  readonly vendor: VendorBrandId;
  readonly tokenMode: string;
  readonly inputContract: string;
  readonly outputContract: string;
  readonly returnRule: string;
}

export interface GroundingProbeSnapshot {
  readonly probeId: string;
  readonly repoName: string;
  readonly targetPath: string;
  readonly durationMs: number;
  readonly tokenSavedPct: number;
  readonly extractedFacts: readonly string[];
}

export interface ContentionLedgerEntry {
  readonly id: string;
  readonly clauseId: string;
  readonly proposerLabel: string;
  readonly proposerVendor: VendorBrandId;
  readonly criticLabel: string;
  readonly criticVendor: VendorBrandId;
  readonly codeEvidencePath: string;
  readonly criticCounterexample: string;
  readonly resolutionKind: 'auto_converged' | 'human_adr';
  readonly finalResolution: string;
  readonly adrRef?: string;
  readonly rejectedOption?: string;
}

export interface GuidingDocLine {
  readonly lineNo: number;
  readonly gutter: 'unchanged' | 'added' | 'modified' | 'removed';
  readonly text: string;
  readonly provenanceTag?: string;
}

export interface GuidingDocSlot {
  readonly slotIndex: string;
  readonly fileName: string;
  readonly diskPath: string;
  readonly version: string;
  readonly status:
    'approved' | 'verified' | 'locked_readonly' | 'active' | 'skipped_by_tier';
  readonly statusLabel: string;
  readonly writeOwner: string;
  readonly summary: string;
  readonly dependsOn: readonly string[];
  readonly lines: readonly GuidingDocLine[];
}

export interface SpecDriftEvent {
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly triggerType: 'bottom_up_obstruction' | 'top_down_scope' | 'none';
  readonly triggerSource: string;
  readonly affectedClause: string;
  readonly beforeClause: string;
  readonly afterClause: string;
  readonly preservedTasks: readonly string[];
  readonly reroutedTasks: readonly string[];
}

export interface HermeticProbeResult {
  readonly probeId: string;
  readonly reqId: string;
  readonly action: string;
  readonly sinkOrFixture: string;
  readonly observedAssertion: string;
  readonly durationMs: number;
  readonly passed: boolean;
}

export interface EngineeringLoopShowcase {
  readonly id: string;
  readonly tier: BlastRadiusTier;
  readonly tierBadge: string;
  readonly projectLabel: string;
  readonly spotlightModule: string;
  readonly title: string;
  readonly subtitle: string;
  readonly updatedAtLabel: string;
  readonly whyMultiAgentOrSingle: string;
  readonly runtimeChain: readonly RuntimeHopNode[];
  readonly groundingProbes: readonly GroundingProbeSnapshot[];
  readonly contentions: readonly ContentionLedgerEntry[];
  readonly guidingSpine: readonly GuidingDocSlot[];
  readonly specDrift: SpecDriftEvent | null;
  readonly testbedTopology: readonly string[];
  readonly writeIsolationProof: string;
  readonly probes: readonly HermeticProbeResult[];
  readonly chiefFinalReceipt: string;
}

export const REAL_ENGINEERING_LOOPS: readonly EngineeringLoopShowcase[] = [
  {
    id: 'loop-archive-wal-t2',
    tier: 'T2',
    tierBadge: 'T2 · 撞墙升版 v1.0→v1.2',
    projectLabel: 'Software-factory',
    spotlightModule: 'Worker 撞墙上诉 + 规格语义 Diff + 局部失效重跑',
    title: '归档线程源码流式回溯',
    subtitle:
      '解决临时 Worktree 回收后点击文件胶囊报 404 的顽疾；底层编码撞上 8MB 缓冲溢出后通过上诉触发 spec v1.2 局部重跑。',
    updatedAtLabel: '12月3日 · 3/3 探针已签发 evidence.md',
    whyMultiAgentOrSingle:
      '横跨 SQLite 事件回溯、Git 对象库、HTTP 流响应与前端分块着色：异构冷审先抓出 Worktree 删除后的 404 盲区（v1.1），随后执行线程实测触发 escalate_spec_obstruction 升至 v1.2。',
    runtimeChain: [
      {
        id: 'hop-a1',
        actor: 'Chief -> PM Bot',
        roleLabel: 'T2 立项与并发探底',
        vendor: 'agy',
        tokenMode: '探针快照聚合',
        inputContract: '修复已结项线程文件胶囊 404，支持大媒体流预览',
        outputContract: '签发 spec.md@1.1（吸收异构冷审写入 ADR-08）',
        returnRule: '自动同步 tasks.md 依赖版本指针',
      },
      {
        id: 'hop-a2',
        actor: 'Worker T1 & T2',
        roleLabel: '原生 CLI 独立工作树施工',
        vendor: 'codex',
        tokenMode: '直接调用 codex / pi CLI',
        inputContract: 'T1 写 workspace-browser.ts；T2 写虚拟滚动着色',
        outputContract:
          'T2 一次转绿；T1 实测 >16MB 资产撞上 maxBuffer 8MB 溢出',
        returnRule:
          '严禁写假修复吞错，调用 escalate_spec_obstruction 上报 PM Bot',
      },
      {
        id: 'hop-a3',
        actor: 'ConsistencyGate',
        roleLabel: '0-Token 子图局部失效',
        vendor: 'pi',
        tokenMode: '50ms 确定性血缘计算',
        inputContract: 'REQ-FS-02 冲突证据（workspace-browser.ts:50）',
        outputContract:
          'spec.md 升 v1.2（改 git cat-file 流式管道）；T2 保留绿灯，仅重跑 T1',
        returnRule: '内部消化技术修订，主对话仅推 1 张变更摘要卡',
      },
      {
        id: 'hop-a4',
        actor: 'Hermetic Verifier',
        roleLabel: '删目录实测 + 签发回执',
        vendor: 'pi',
        tokenMode: '黑盒 HTTP 实测',
        inputContract: 'test.md@1.2（含 PROBE-03 大对象流断言）',
        outputContract: '签发只读 evidence.md@1.2，1 跳越级回传 Chief Bot',
        returnRule: '直传结构化回执闭环',
      },
    ],
    groundingProbes: [
      {
        probeId: 'PROBE-GND-01',
        repoName: 'Software-factory',
        targetPath: 'src/main/daemon/workspace-browser.ts#L59-L151',
        durationMs: 860,
        tokenSavedPct: 86,
        extractedFacts: [
          'chief_thread_events 持久化了门禁通过的 commitSha 与 base_commit，可校验祖先血缘。',
          '未提交草稿线程通过 archivedThreadFileScope 存入只读快照目录。',
        ],
      },
      {
        probeId: 'PROBE-GND-02',
        repoName: 'Software-factory',
        targetPath:
          'src/renderer/src/components/v4/WorkspaceFileBrowser.tsx#L34-L188',
        durationMs: 740,
        tokenSavedPct: 88,
        extractedFacts: [
          '每 128 行建立偏移索引，单行超 1,000 字符跳过分词防渲染阻塞。',
        ],
      },
    ],
    contentions: [
      {
        id: 'cnt-fs-01',
        clauseId: 'REQ-FS-01 / ADR-08',
        proposerLabel: 'PM Bot 初稿 (v1.0)',
        proposerVendor: 'agy',
        criticLabel: 'Codex Critic (零历史冷审)',
        criticVendor: 'codex',
        codeEvidencePath: 'src/main/daemon/workspace-browser.ts#L73-L143',
        criticCounterexample:
          'v1.0 仅按 thread.worktreePath 读盘。Worker 结项回收后目录被删，历史文件胶囊点开全报 404。',
        resolutionKind: 'human_adr',
        finalResolution:
          '不保留 12GB 冗余工作树目录；已提交线程校验 merge-base 后直读 Git Commit Tree，未提交草稿仅存增量文件快照。',
        adrRef: 'ADR-08',
        rejectedOption: '永久保留所有历史 Worker 的完整 Git Worktree 目录',
      },
    ],
    guidingSpine: [
      {
        slotIndex: '①',
        fileName: 'proposal.md',
        diskPath: 'tests/fixtures/changes/chg-thread-archive-wal/proposal.md',
        version: 'v1.0',
        status: 'approved',
        statusLabel: '已批准',
        writeOwner: 'PM Bot',
        summary: '消除历史线程文件胶囊 404 与大媒体预览缓冲崩溃。',
        dependsOn: ['CONSTRAINTS.md@1.3'],
        lines: [
          {
            lineNo: 10,
            gutter: 'unchanged',
            text: '# 立项提案：归档线程源码流式回溯 (T2)',
          },
          {
            lineNo: 14,
            gutter: 'added',
            text: '- 核心目标：工作树回收后仍可 100% 精确回溯当时源码与行号。',
          },
        ],
      },
      {
        slotIndex: '②',
        fileName: 'prd.md',
        diskPath: 'tests/fixtures/changes/chg-thread-archive-wal/prd.md',
        version: 'v1.1',
        status: 'approved',
        statusLabel: '已批准',
        writeOwner: 'PM Bot',
        summary: '定义三级回溯体验与 512MB 媒体流式预览上限。',
        dependsOn: ['proposal.md@1.0'],
        lines: [
          {
            lineNo: 11,
            gutter: 'unchanged',
            text: '1. 无论活跃、已回收或草稿归档，点击文件胶囊均须定位目标行。',
          },
          {
            lineNo: 12,
            gutter: 'added',
            text: '2. 音视频与 PDF 支持流式加载（上限 512MB）。',
          },
        ],
      },
      {
        slotIndex: '③',
        fileName: 'spec.md',
        diskPath: 'tests/fixtures/changes/chg-thread-archive-wal/spec.md',
        version: 'v1.2',
        status: 'approved',
        statusLabel: 'v1.1 → v1.2 已变更',
        writeOwner: 'PM Bot',
        summary: '记录 REQ-FS-02 因底层 8MB 缓冲溢出触发的条款级语义修订。',
        dependsOn: ['prd.md@1.1', 'DECISIONS.md@1.4'],
        lines: [
          {
            lineNo: 12,
            gutter: 'unchanged',
            text: '## [ADDED] REQ-FS-01 · 三级文件作用域回退链（快照 -> 工作树 -> Git Commit）',
          },
          {
            lineNo: 17,
            gutter: 'modified',
            text: '## [MODIFIED] REQ-FS-02 · Git 历史对象流式传输 (v1.1 -> v1.2)',
            provenanceTag: '来自 T1 撞墙上诉',
          },
          {
            lineNo: 18,
            gutter: 'removed',
            text: '- [v1.1 作废] 统一通过 execFile("git", ["show", sha + ":" + path]) 缓冲读取返回。',
          },
          {
            lineNo: 19,
            gutter: 'added',
            text: '- [v1.2 现行] 采用 spawn("git", ["cat-file", "blob", ...]) + pipeline() 流式直出 ServerResponse。',
          },
        ],
      },
      {
        slotIndex: '④',
        fileName: 'tasks.md',
        diskPath: 'tests/fixtures/changes/chg-thread-archive-wal/tasks.md',
        version: 'v1.2',
        status: 'approved',
        statusLabel: '局部重跑 3/3 完成',
        writeOwner: 'PM Bot',
        summary: 'T2 保留绿灯零重跑；仅 T1 与 T3 随 v1.2 增量重跑。',
        dependsOn: ['spec.md@1.2'],
        lines: [
          {
            lineNo: 11,
            gutter: 'modified',
            text: '- [x] T1 · 三级作用域解析与 Git Blob 流式管道 [按 v1.2 重跑通过]',
            provenanceTag: '局部重跑',
          },
          {
            lineNo: 12,
            gutter: 'unchanged',
            text: '- [x] T2 · 虚拟滚动源码视图与 Markdown 预览切换 [未受波及保留]',
          },
          {
            lineNo: 13,
            gutter: 'modified',
            text: '- [x] T3 · Worktree 物理删除后端到端验证 [补充 PROBE-03]',
          },
        ],
      },
      {
        slotIndex: '⑤',
        fileName: 'test.md',
        diskPath: 'tests/fixtures/changes/chg-thread-archive-wal/test.md',
        version: 'v1.2',
        status: 'locked_readonly',
        statusLabel: '对编码只读锁定',
        writeOwner: 'Verification Engineer',
        summary:
          '物理 rmSync 删除临时 Worktree 复现回收态，注入路径穿越与 >16MB 流探针。',
        dependsOn: ['spec.md@1.2'],
        lines: [
          {
            lineNo: 12,
            gutter: 'unchanged',
            text: '- PROBE-01：物理删除 Worker Worktree 后请求历史文件 -> 断言 HTTP 200',
          },
          {
            lineNo: 13,
            gutter: 'unchanged',
            text: '- PROBE-02：注入 ../../.git/config -> 断言 100% 返回 HTTP 404',
          },
          {
            lineNo: 14,
            gutter: 'added',
            text: '- PROBE-03 (v1.2)：流式读取 >16MB 历史对象 -> 断言内存增量 < 32MB',
            provenanceTag: '增量探针',
          },
        ],
      },
      {
        slotIndex: '⑥',
        fileName: 'evidence.md',
        diskPath: 'tests/fixtures/changes/chg-thread-archive-wal/evidence.md',
        version: 'v1.2',
        status: 'verified',
        statusLabel: '沙箱自动签发 ✓',
        writeOwner: 'Deterministic E2E Verifier',
        summary: 'tests/unit/thread-file-links.verify.ts 全绿通过。',
        dependsOn: ['test.md@1.2'],
        lines: [
          {
            lineNo: 12,
            gutter: 'added',
            text: '- PROBE-01..03 全绿通过：历史回溯、目录穿越阻断与大文件流传输全部实测达标。',
          },
        ],
      },
    ],
    specDrift: {
      fromVersion: 'v1.1',
      toVersion: 'v1.2',
      triggerType: 'bottom_up_obstruction',
      triggerSource:
        'Worker T1 调用 escalate_spec_obstruction("REQ-FS-02", "src/main/daemon/workspace-browser.ts:50")',
      affectedClause: 'REQ-FS-02 · Git 历史对象读取方式',
      beforeClause:
        'execFile("git", ["show", `${sha}:${path}`], { maxBuffer: 8MB }) 一次性读入内存返回。',
      afterClause:
        'spawn("git", ["cat-file", "blob", `${sha}:${path}`]) + stream.pipeline() 流式直推响应，支持 512MB 零溢出。',
      preservedTasks: [
        'T2 · 前端虚拟滚动与着色（绑定 REQ-FS-03，零重跑直接保留成果）',
      ],
      reroutedTasks: [
        'T1 · 后端流式管道（回退至检查点注入 v1.2 重跑）',
        'T3 · 验收套件补充 PROBE-03',
      ],
    },
    testbedTopology: [
      '真实临时 Git 仓库 + 独立分支提交 + 物理删除子 Worktree 目录模拟回收后状态',
      '启动真实 HTTP 服务监听动态空闲端口，发起路径穿越与 >16MB 对象读取请求',
    ],
    writeIsolationProof:
      'T1 Worker 无权修改 verify/thread-file-links.verify.ts，遭遇限制只能通过上诉修订 spec.md。',
    probes: [
      {
        probeId: 'PROBE-01',
        reqId: 'REQ-FS-01',
        action: 'rmSync 物理删除 Worktree 后请求历史线程文件预览 API',
        sinkOrFixture: 'ephemeral-git-worktree',
        observedAssertion:
          '凭事件表验证 commitSha 成功回溯源码，HTTP 200 字节级一致',
        durationMs: 420,
        passed: true,
      },
      {
        probeId: 'PROBE-02',
        reqId: 'REQ-FS-01',
        action: '构造 ../../.git/config 与界外软链访问请求',
        sinkOrFixture: 'path-traversal-fuzzer',
        observedAssertion: '全部拦截返回 HTTP 404 NOT_FOUND',
        durationMs: 95,
        passed: true,
      },
      {
        probeId: 'PROBE-03',
        reqId: 'REQ-FS-02',
        action: '并发拉取 >16MB 历史 Commit 媒体流（v1.2 新增）',
        sinkOrFixture: 'git-cat-file-stream-probe',
        observedAssertion:
          '流式完整送达，进程 RSS 峰值增量 19MB（< 32MB 红线）',
        durationMs: 610,
        passed: true,
      },
    ],
    chiefFinalReceipt:
      '归档线程源码流式回溯（v1.2）已完成局部重跑与 3 项黑盒探针实测。',
  },
  {
    id: 'loop-mp-pdf-slice-t3',
    tier: 'T3',
    tierBadge: 'T3 · 0到1多阶段闭环',
    projectLabel: 'Magic Pointer',
    spotlightModule: '异构冷审防丢包 + 本地协议回环 Sink + 503 故障注入',
    title: 'PDF跨页批注切片引擎',
    subtitle:
      '从 0 到 1 实现学术 PDF 双栏跨页高亮几何合并、Stash 临时文件原子替换落盘，以及本地 Webhook 回环接收器容错黑盒验收。',
    updatedAtLabel: '12月3日 · 3/3 探针已签发 evidence.md',
    whyMultiAgentOrSingle:
      '涉及双栏版面几何剥离、并发文件原子替换与网络重试幂等性：由 agy 主笔规格、pi dsf4.1 并发探底、codex 零历史冷审补齐幂等键，并在写隔离沙箱完成 503 故障注入实测。',
    runtimeChain: [
      {
        id: 'hop-mp-1',
        actor: 'Chief -> PM Bot',
        roleLabel: 'T3 规划与规格主笔',
        vendor: 'agy',
        tokenMode: '原生 agy CLI 直连',
        inputContract: '解决双栏学术 PDF 跨页批注断裂与本地分片并发写损坏',
        outputContract:
          '签发 proposal / prd / spec@1.1 与 5 阶段 Task x.x.x 拆解',
        returnRule: '关键存储原子性决策沉淀入 DECISIONS.md',
      },
      {
        id: 'hop-mp-2',
        actor: 'Grounding & Builder',
        roleLabel: '高速探底与分片实现',
        vendor: 'pi',
        tokenMode: '原生 pi dsf4.1 CLI',
        inputContract: '扫描 PDF 坐标归一化与分片索引写入模块',
        outputContract: '实现页眉页脚 6% 几何剥离与 write-temp-rename 原子落盘',
        returnRule: '对 test.md 与回环接收器目录物理只读锁定',
      },
      {
        id: 'hop-mp-3',
        actor: 'Codex Critic',
        roleLabel: '零历史异构对抗挑刺',
        vendor: 'codex',
        tokenMode: '原生 codex CLI 冷审',
        inputContract: '冷审 spec.md@1.0 同步队列重试协议',
        outputContract:
          '抓出超时重传缺少 X-Idempotency-Key 导致批注卡片重复生成的漏洞',
        returnRule: '自动收敛补入 REQ-PDF-02',
      },
      {
        id: 'hop-mp-4',
        actor: 'Loopback Verifier',
        roleLabel: '协议回环 + 503 故障注入',
        vendor: 'pi',
        tokenMode: '真实 TCP 回环抓包',
        inputContract: 'test.md@1.1 + http-webhook-sink + 20Hz 并发写干扰',
        outputContract: '自动签发 evidence.md 并 1 跳回传 Chief Bot',
        returnRule: '只认真实抓包载荷与目录哈希',
      },
    ],
    groundingProbes: [
      {
        probeId: 'PROBE-MP-01',
        repoName: 'Magic Pointer',
        targetPath: 'D:/MagicPointerData/stash/index.json',
        durationMs: 680,
        tokenSavedPct: 90,
        extractedFacts: [
          '分片 Markdown 采用按月目录组织，直接覆盖写在大文档导出时存在半截 JSON 窗口，须改为同盘临时文件 rename。',
        ],
      },
    ],
    contentions: [
      {
        id: 'cnt-mp-pdf-1',
        clauseId: 'REQ-PDF-02',
        proposerLabel: 'PM Bot (agy)',
        proposerVendor: 'agy',
        criticLabel: 'Codex Critic (零历史)',
        criticVendor: 'codex',
        codeEvidencePath:
          'tests/fixtures/changes/chg-mp-pdf-slice/spec.md#L16-L19',
        criticCounterexample:
          '初稿仅声明 5xx 重试 3 次，未规定请求幂等键；当接收端落库成功但响应超时，重传会产生重复批注卡片。',
        resolutionKind: 'auto_converged',
        finalResolution:
          '补入 REQ-PDF-02：强制携带 X-Idempotency-Key: <cardId>:<rev>，并在回环探针断言三次重传键完全恒定。',
      },
    ],
    guidingSpine: [
      {
        slotIndex: '①',
        fileName: 'proposal.md',
        diskPath: 'tests/fixtures/changes/chg-mp-pdf-slice/proposal.md',
        version: 'v1.0',
        status: 'approved',
        statusLabel: '已批准',
        writeOwner: 'PM Bot',
        summary: '定义跨页选区拼接与本地原子分片边界。',
        dependsOn: ['CONSTRAINTS.md@1.3'],
        lines: [
          {
            lineNo: 10,
            gutter: 'unchanged',
            text: '# 立项提案：PDF跨页批注切片引擎 (Magic Pointer)',
          },
          {
            lineNo: 16,
            gutter: 'added',
            text: '- 目标：跨页选区几何拼接、原子分片落盘与回环黑盒验证。',
          },
        ],
      },
      {
        slotIndex: '②',
        fileName: 'prd.md',
        diskPath: 'tests/fixtures/changes/chg-mp-pdf-slice/prd.md',
        version: 'v1.0',
        status: 'approved',
        statusLabel: '已批准',
        writeOwner: 'PM Bot',
        summary: '跨页连续段落合并为单一卡片，并发读取错误率 = 0%。',
        dependsOn: ['proposal.md@1.0'],
        lines: [
          {
            lineNo: 12,
            gutter: 'added',
            text: '1. 跨页连续段落高亮自动合并为单一语义卡片，保留双页包围盒数组。',
          },
          {
            lineNo: 13,
            gutter: 'added',
            text: '2. 临时文件写入 + 原子 rename，并发读取错误率 = 0%。',
          },
        ],
      },
      {
        slotIndex: '③',
        fileName: 'spec.md',
        diskPath: 'tests/fixtures/changes/chg-mp-pdf-slice/spec.md',
        version: 'v1.1',
        status: 'approved',
        statusLabel: '对质修正 v1.1',
        writeOwner: 'PM Bot',
        summary: '规定页眉页脚 6% 几何剥离与 X-Idempotency-Key 重传协议。',
        dependsOn: ['prd.md@1.0'],
        lines: [
          {
            lineNo: 13,
            gutter: 'added',
            text: '## [ADDED] REQ-PDF-01 · 依据上下 6% 重复文本特征剥离页眉页脚后合并 Range',
          },
          {
            lineNo: 16,
            gutter: 'modified',
            text: '## [ADDED] REQ-PDF-02 · 原子分片写入与 X-Idempotency-Key 5xx 退避重试',
            provenanceTag: '经 Codex 冷审补全',
          },
        ],
      },
      {
        slotIndex: '④',
        fileName: 'tasks.md',
        diskPath: 'tests/fixtures/changes/chg-mp-pdf-slice/tasks.md',
        version: 'v1.1',
        status: 'approved',
        statusLabel: '3/3 已完成',
        writeOwner: 'PM Bot',
        summary: '按 T1.1.1 -> T3.1.1 层级切分写域。',
        dependsOn: ['spec.md@1.1'],
        lines: [
          {
            lineNo: 12,
            gutter: 'unchanged',
            text: '- [x] T1.1.1 · 页眉页脚几何过滤与跨页合并',
          },
          {
            lineNo: 13,
            gutter: 'unchanged',
            text: '- [x] T2.1.1 · Stash 临时文件原子替换落盘',
          },
          {
            lineNo: 14,
            gutter: 'unchanged',
            text: '- [x] T3.1.1 · 本地回环接收器与 503 故障注入验收',
          },
        ],
      },
      {
        slotIndex: '⑤',
        fileName: 'test.md',
        diskPath: 'tests/fixtures/changes/chg-mp-pdf-slice/test.md',
        version: 'v1.1',
        status: 'locked_readonly',
        statusLabel: '对编码只读锁定',
        writeOwner: 'Verification Engineer',
        summary: '声明 {{FREE_PORT}} 本地回环 Sink 与连续 503 故障注入探针。',
        dependsOn: ['spec.md@1.1'],
        lines: [
          {
            lineNo: 12,
            gutter: 'added',
            text: '- 隔离拓扑：动态端口 {{FREE_PORT}} + 本地 http-webhook-sink + 503 故障注入',
          },
          {
            lineNo: 14,
            gutter: 'added',
            text: '- PROBE-02：连续注入两次 HTTP 503 -> 断言 3 次重传幂等键恒定且零丢包',
          },
        ],
      },
      {
        slotIndex: '⑥',
        fileName: 'evidence.md',
        diskPath: 'tests/fixtures/changes/chg-mp-pdf-slice/evidence.md',
        version: 'v1.1',
        status: 'verified',
        statusLabel: '沙箱自动签发 ✓',
        writeOwner: 'Deterministic E2E Verifier',
        summary: '跨页合并准确率 100%，503×2 故障恢复零重入。',
        dependsOn: ['test.md@1.1'],
        lines: [
          {
            lineNo: 12,
            gutter: 'added',
            text: '- PROBE-01：跨双页选区合并准确，页眉干扰剔除率 100%。',
          },
          {
            lineNo: 13,
            gutter: 'added',
            text: '- PROBE-02：本地回环实收 HMAC 报文，503×2 恢复后 SQLite 零重复记录。',
          },
        ],
      },
    ],
    specDrift: null,
    testbedTopology: [
      '动态分配本地回环端口，自动剥离宿主机外部环境凭证',
      '内置 http-webhook-sink + Fault Injector（连续返回 HTTP 503 ×2 后恢复 200 OK）',
    ],
    writeIsolationProof:
      '编码 Worker 对 test.md 与回环探针物理只读，杜绝 Mock 绕过真实协议栈。',
    probes: [
      {
        probeId: 'PROBE-01',
        reqId: 'REQ-PDF-01',
        action: '输入跨第 10-11 页双栏学术 PDF 选区流',
        sinkOrFixture: 'pdf-crosspage-fixture',
        observedAssertion: '精准剥离页眉页脚并生成单一连续语义卡片',
        durationMs: 180,
        passed: true,
      },
      {
        probeId: 'PROBE-02',
        reqId: 'REQ-PDF-02',
        action: '激活 Fault Injector 返回连续 2 次 503 后恢复 200',
        sinkOrFixture: 'http-webhook-sink',
        observedAssertion:
          '捕获 3 次真实重传（间隔 210ms/430ms），幂等键恒定无重入',
        durationMs: 840,
        passed: true,
      },
    ],
    chiefFinalReceipt:
      'PDF跨页批注切片引擎已通过跨页夹具与本地协议回环容错验收。',
  },
  {
    id: 'loop-inline-triage-t1',
    tier: 'T1',
    tierBadge: 'T1 · 单模极速直通',
    projectLabel: 'Software-factory',
    spotlightModule: '爆炸半径省流（跳过圆桌会议 · 单强模型直通 + 像素审计）',
    title: '内联审批与活文档对齐',
    subtitle:
      '展示为什么常规单仓任务不开多 Agent 圆桌：前置路由判定明确边界后直接探底、改码、跑无头浏览器像素核验，1 跳闭环。',
    updatedAtLabel: '12月3日 · 0 轮会议 · 像素审计全绿',
    whyMultiAgentOrSingle:
      '任务边界高度确定（主对话审批同步 Inbox + Tasks 活文档去边框对齐）：前置路由直接走单模型原生 CLI + 确定性视觉探针，零多角色复读损耗。',
    runtimeChain: [
      {
        id: 'hop-fast-1',
        actor: 'Chief Bot',
        roleLabel: '判定 T1 · 跳过 PM 圆桌',
        vendor: 'codex',
        tokenMode: '0 会议开销',
        inputContract:
          '主对话审批自动归入 Inbox 已处理；Tasks 对齐无边框活文档',
        outputContract: '2s 定位 command-hub.ts 与全局 select 样式污染源',
        returnRule: '沉淀轻量规则至 DECISIONS.md#ADR-07',
      },
      {
        id: 'hop-fast-2',
        actor: 'Builder + Pixel Probe',
        roleLabel: '窄写域修改 + Chromium 实测',
        vendor: 'pi',
        tokenMode: 'DOM 计算样式断言',
        inputContract: '修改 command-hub.ts 与 engineering-tasks.css',
        outputContract: '实测 canvasInputs === 0 & selectBorder === 0px',
        returnRule: '截图与通过回执 1 跳直返主对话',
      },
    ],
    groundingProbes: [
      {
        probeId: 'PROBE-GND-CSS',
        repoName: 'Software-factory',
        targetPath:
          'src/renderer/src/styles/mp/workspace_visual_system.css#L924',
        durationMs: 410,
        tokenSavedPct: 94,
        extractedFacts: [
          '定位全局 body.studio select 注入圆角边框，局部显式重置 border: 0 !important。',
        ],
      },
    ],
    contentions: [],
    guidingSpine: [
      {
        slotIndex: '决策',
        fileName: 'DECISIONS.md',
        diskPath: 'docs/DECISIONS.md',
        version: 'v1.4',
        status: 'approved',
        statusLabel: 'ADR-07 沉淀',
        writeOwner: 'Chief Bot',
        summary: '跳过重型 6 文件仪式，将双态同源归档规则追加至 ADR-07。',
        dependsOn: ['CONSTRAINTS.md@1.3'],
        lines: [
          {
            lineNo: 11,
            gutter: 'added',
            text: '## ADR-07 · 主对话内联处理与 Inbox 异步归档同源同步',
          },
        ],
      },
      {
        slotIndex: '验证',
        fileName: 'living-task.verify.ts',
        diskPath: 'tests/unit/living-task.verify.ts',
        version: 'v1.0',
        status: 'verified',
        statusLabel: '实测通过 ✓',
        writeOwner: 'Deterministic Verifier',
        summary: '验证双表归档同步与 Chromium 0px 边框断言。',
        dependsOn: ['ADR-07'],
        lines: [
          {
            lineNo: 1,
            gutter: 'added',
            text: '✓ living-task.verify.ts + triage-inbox.verify.ts 全部通过',
          },
        ],
      },
    ],
    specDrift: null,
    testbedTopology: [
      'Node 原生测试运行器校验双表事务同步',
      '无头 Chromium 1440×900 亮/暗双模式读取 getComputedStyle 断言零边框泄漏',
    ],
    writeIsolationProof: '单测与像素探针独立执行，0 运行时异常。',
    probes: [
      {
        probeId: 'PROBE-UI-01',
        reqId: 'ADR-07',
        action: '主对话触发审批后查询 v4_inbox_items 与未读徽标',
        sinkOrFixture: 'sqlite-gate',
        observedAssertion: '关联条目同步 resolved=1，未读数立即归零',
        durationMs: 48,
        passed: true,
      },
      {
        probeId: 'PROBE-UI-02',
        reqId: 'LIVING-DOC',
        action: '无头 Chromium 检测 Tasks 画布输入框与下拉边框',
        sinkOrFixture: 'headless-chromium-cdp',
        observedAssertion: 'canvasInputs === 0，select border === "0px"',
        durationMs: 780,
        passed: true,
      },
    ],
    chiefFinalReceipt:
      'T1 直通闭环完成：零多智能体会议开销，双端状态与像素核验通过。',
  },
];
