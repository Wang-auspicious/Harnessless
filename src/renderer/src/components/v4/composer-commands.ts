import type {WorkspaceTabId} from '../../api/v4-types.ts';

export const SLASH_COMMANDS: readonly {
  readonly cmd: string;
  readonly descZh: string;
  readonly descEn: string;
  readonly openTab?: WorkspaceTabId;
  readonly template: string;
  readonly templateEn?: string;
}[] = [
  {
    cmd: '/projects',
    descZh: '查看工作区里正在推进的项目',
    descEn: 'List active projects in this workspace',
    template: '/projects',
  },
  {
    cmd: '/delegate',
    descZh: '给 Bot 一个目标，由它分工并汇总结果',
    descEn: 'Give the bot a goal to split among specialists',
    template: '/delegate ',
  },
  {
    cmd: '/delegate-edit',
    descZh: '让 Bot 修改指定文件并运行项目验证',
    descEn: 'Have the bot edit specific files and run project checks',
    template: '/delegate-edit ',
  },
  {
    cmd: '/prd',
    descZh: '唤醒产品分析官与协调人补充并修订 Design Doc 共编文档',
    descEn: 'Collaborate on live Design Doc (PRD)',
    openTab: 'doc',
    template: '/prd ',
  },
  {
    cmd: '/review',
    descZh: '召集独立审校官评审当前需求歧义与架构边界风险',
    descEn: 'Run multi-agent Design Doc & architecture review',
    openTab: 'doc',
    template: '/review 请核对当前 Design Doc 与架构风险',
    templateEn: '/review Audit current Design Doc & architectural boundaries',
  },
];
