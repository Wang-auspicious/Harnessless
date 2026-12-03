import type {WorkspaceTabId} from '../../api/v4-types.ts';

export const SLASH_COMMANDS: readonly {
  readonly cmd: string;
  readonly descZh: string;
  readonly descEn: string;
  readonly route: 'collab' | 'turn';
  readonly turnAction?: 'decompose' | 'execute' | 'ship';
  readonly openTab?: WorkspaceTabId;
  readonly template: string;
  readonly templateEn?: string;
}[] = [
  {
    cmd: '/projects',
    descZh: '查看工作区里正在推进的项目',
    descEn: 'List active projects in this workspace',
    route: 'collab',
    template: '/projects',
  },
  {
    cmd: '/delegate',
    descZh: '给 Bot 一个目标，由它分工并汇总结果',
    descEn: 'Give the bot a goal to split among specialists',
    route: 'collab',
    template: '/delegate ',
  },
  {
    cmd: '/delegate-edit',
    descZh: '让 Bot 修改指定文件并运行项目验证',
    descEn: 'Have the bot edit specific files and run project checks',
    route: 'collab',
    template: '/delegate-edit ',
  },
  {
    cmd: '/prd',
    descZh: '唤醒产品分析官与协调人补充并修订 Design Doc 共编文档',
    descEn: 'Collaborate on live Design Doc (PRD)',
    route: 'collab',
    openTab: 'doc',
    template: '/prd ',
  },
  {
    cmd: '/spec',
    descZh: '从当前 Design Doc 实时编译生成结构化 Spec 契约并同步白板',
    descEn: 'Compile Design Doc into Spec IR and sync whiteboard',
    route: 'collab',
    openTab: 'doc',
    template: '/spec 从当前 Design Doc 同步结构化 Spec',
    templateEn: '/spec Compile Design Doc into Spec IR',
  },
  {
    cmd: '/whiteboard',
    descZh: '召唤系统架构师在右侧白板绘制系统边界与模块拓扑',
    descEn: 'Update system boundaries on Excalidraw board',
    route: 'collab',
    openTab: 'board',
    template: '/whiteboard ',
  },
  {
    cmd: '/mockup',
    descZh: '召唤 UI 原型师生成可直接预览与编辑源码的 HTML 交互界面',
    descEn: 'Generate editable interactive HTML UI prototype',
    route: 'collab',
    openTab: 'preview',
    template: '/mockup ',
  },
  {
    cmd: '/review',
    descZh: '召集独立审校官评审当前需求歧义与架构边界风险',
    descEn: 'Run multi-agent Design Doc & architecture review',
    route: 'collab',
    openTab: 'doc',
    template: '/review 请核对当前 Design Doc 与架构风险',
    templateEn: '/review Audit current Design Doc & architectural boundaries',
  },
  {
    cmd: '/schedule',
    descZh: '创建周期巡检任务，定时追踪未关闭讨论与文档变更',
    descEn: 'Schedule recurring workspace hygiene check',
    route: 'collab',
    template: '/schedule 每2小时 巡检未决评论与文档一致性',
    templateEn: '/schedule Every2h Review open comments & Design Doc drift',
  },
  {
    cmd: '/decompose',
    descZh: '基于已确认 Spec 拆解多内核并行研发任务树',
    descEn: 'Decompose Spec IR into parallel worktree waves',
    route: 'turn',
    turnAction: 'decompose',
    openTab: 'tasks',
    template: '/decompose',
  },
  {
    cmd: '/execute',
    descZh: '为各并行任务分配独立工作树并触发多智能体编码',
    descEn: 'Execute task waves in isolated git worktrees',
    route: 'turn',
    turnAction: 'execute',
    openTab: 'code',
    template: '/execute',
  },
  {
    cmd: '/ship',
    descZh: '触发编码与审校分离的交叉验收并生成验收报告',
    descEn: 'Run independent Ship verification gates',
    route: 'turn',
    turnAction: 'ship',
    openTab: 'verify',
    template: '/ship',
  },
];
