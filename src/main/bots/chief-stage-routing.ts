export interface RequirementStageGateInput {
  readonly instruction: string;
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly enabledBotIds: readonly string[];
  readonly hasFrozenSpec: boolean;
  readonly hasSpecAlignmentEvidence: boolean;
  readonly language?: 'zh-CN' | 'en';
}

const BUILDER_BOT_IDS = new Set(['core-builder', 'agent-engineer']);
const PLANNER_BOT_IDS = new Set([
  'pm-analyst',
  'architect-lead',
  'agent-pm',
  'agent-architect',
]);

export function isPlanningBot(botId: string | undefined): boolean {
  return PLANNER_BOT_IDS.has(botId ?? '');
}

export function preferredPlanningBot(
  ids: readonly string[],
): string | undefined {
  return ids.includes('pm-analyst') ? 'pm-analyst' : ids.find(isPlanningBot);
}

const EXPLICIT_BYPASS_RE =
  /(跳过\s*(需求|pm|spec|规格|分析|评审)|不用\s*(pm|需求分析|写\s*spec|拆解)|直接(写代码|编码|改代码|实现|上手改)|skip\s+(pm|spec|planning|requirements?)|no\s+spec\s+needed|just\s+(code|implement|edit))/i;

const EXPLICIT_FILE_TARGET_RE =
  /(?:^|[\s`"'(（【])(?:[a-zA-Z0-9_.-]+\/)+[a-zA-Z0-9_.-]+\.[a-zA-Z0-9]{1,8}(?:$|[\s`"')）】.,，。:：])|(?:^|[\s`"'(（【])[a-zA-Z0-9_-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|css|html|json|md|yml|yaml|sql|txt)(?:$|[\s`"')）】.,，。:：])/i;

const NEW_REQUIREMENT_OR_GREENFIELD_RE =
  /(0\s*(?:->|→|到|-to-)\s*1|从\s*0\s*到\s*1|从零(?:开始|搭建|构建|做|开发|建站)?|全新(?:项目|应用|网站|系统|产品)|新建(?:一个)?(?:项目|网站|应用|软件|系统|工具|页面|看板|平台)|建站|做(?:一?个|一款).{0,24}(?:网站|网页|应用|软件|系统|工具|页面|小程序|看板|平台|app|web|cli|服务|博客|商城|后台|游戏)|开发(?:一?个|一款).{0,24}(?:新功能|网站|应用|软件|系统|工具|模块|平台|页面)|新增(?:一?个)?.{0,24}(?:需求|功能|模块|页面|能力)|新需求|from\s+scratch|0-to-1|greenfield|build\s+(?:a|an)\s+(?:new\s+)?(?:app|application|website|web\s+app|tool|system|platform|dashboard|service|cli)|create\s+(?:a|an)\s+new\s+(?:app|application|website|feature|project|tool|service)|new\s+(?:feature|requirement))/i;

const PURE_BUGFIX_RE =
  /^(?!.*(0\s*(?:->|→|到|-to-)\s*1|从零|新建|建站|做一?个|from\s+scratch)).*(修复|修一下|排查|bug|报错|崩溃|异常|回归|fix\s+(?:the\s+)?bug|hotfix)/i;

export function isNewRequirementOrGreenfieldRequest(
  instruction: string,
): boolean {
  const text = instruction.trim();
  if (!text) return false;
  if (EXPLICIT_BYPASS_RE.test(text)) return false;
  if (PURE_BUGFIX_RE.test(text) && EXPLICIT_FILE_TARGET_RE.test(text)) {
    return false;
  }
  const hasNewBuildIntent = NEW_REQUIREMENT_OR_GREENFIELD_RE.test(text);
  if (!hasNewBuildIntent) return false;
  // Explicit targeted file edit without greenfield 0->1 phrasing stays allowed.
  const isGreenfield =
    /(0\s*(?:->|→|到|-to-)\s*1|从\s*0\s*到\s*1|从零|建站|全新|from\s+scratch|0-to-1|greenfield)/i.test(
      text,
    );
  if (!isGreenfield && EXPLICIT_FILE_TARGET_RE.test(text)) {
    return false;
  }
  return true;
}

export function stopsDelivery(
  text: string,
  source: 'request' | 'decision' | 'repair-label' = 'request',
) {
  // Preserve the verb in "only test the pause button" when ignoring the label.
  const instruction = text
    .replace(
      /(提供|支持|包含|显示|添加|新增|带有?|检查|复核|验证|测试|点击|按下)(?:一个)?[ \t]*[「“"]?(?:暂停|停止|取消)[」”"]?[ \t]*(?:按钮|按键|控件)/g,
      '$1控件',
    )
    .replace(
      /(^|[。；;，,\n])\s*(?:(?:普通|常规|日常)(?:工程|技术)?(?:事项|问题|决策|选择))?(?:无需|不用|不必)(?:再|反复)?等我(?:确认|决定|回复)(?=$|[。；;，,！!\s])/g,
      '$1',
    );
  if (
    /(?:^|[。！？!?，,、；;\n])\s*(?:本次|这次|现在|后续|接下来)?(?:请|先|暂时)?(?:缩小(?:开发|交付|本次)?范围|(?:只|仅)(?:要求|允许)?(?:限于?|改|写|更新|修订|修改|做|进行)?(?:需求分析|文档|规格|评审|规划|计划)(?:阶段|文件)?|不(?:再|做|进行|用|要)?(?:开发|实现|编码|交付))(?=$|[。！？!?，,、；;：:\s])|(?:别|不要|暂不)(?:再|开始|继续)?(?:开发|实现|编码|交付)/.test(
      instruction,
    ) ||
    /\b(?:documentation only|docs only|only (?:change|update|edit) (?:the )?(?:docs|documentation)|do not (?:develop|code|deliver))\b/i.test(
      instruction,
    ) ||
    (source !== 'request' &&
      /暂停|停止|取消|先不|仅评审|\b(?:pause|cancel|stop)\b/i.test(instruction))
  )
    return true;
  // A repair option describes a single grant within the original scope.
  return (
    source !== 'repair-label' &&
    (/(?:暂停|先停|(?:取消|停止)(?:当前|本次|这个)?(?:任务|开发|项目|工作流)|^\s*请?(?:取消|停止)[。!！\s]*$|到此为止|等我(?:确认|批准|决定|回复))/.test(
      instruction,
    ) ||
      /(?:暂不|不要|停止|禁止)(?:再)?(?:继续|实现|开发|编码|交付|执行|写代码|派工|修改)|(?:只|仅)(?:需|做|要|到|完成|进行)?(?:需求|分析|设计|规格|草稿|文档|评审|规划|计划|审计|测试|验证|检查|复评)/.test(
        instruction,
      ) ||
      /\b(?:stop|pause|cancel|review only|plan only|do not implement)\b/i.test(
        instruction,
      ))
  );
}

export function limitsExecution(text: string): boolean {
  return (
    stopsDelivery(text) ||
    /(?:只(?:做|写|到|看|需|分析|输出|查|读|检查)|(?:只|仅)(?:完成|发布|修订|派发|评审|复评|报告|诊断)|(?:先)?(?:别|不要)改|(?:后|就)(?:先)?停(?:下|止)?(?:[。！!，,.\s]|$)|wait for (?:me|my)|\bonly\b)/i.test(
      text,
    )
  );
}

export function requestsDraftOnly(instruction: string): boolean {
  return /^(?:请|现在|先|开始|继续|帮我)*起草(?:需求|规格|需求规格)?(?:文档)?[。！!\s]*$|^(?:please )?(?:start|continue) drafting[.!\s]*$/i.test(
    instruction.trim(),
  );
}

export function permitsLocalHandoff(instruction: string): boolean {
  if (
    /(?:只读|仅(?:查|看|做|写|验|限|检查|分析)|只验|不要(?:执行|验证|派工|构建|集成)|(?:不要|别|禁止|不许|暂不)(?:再)?(?:动|写|改|跑|派|开发|继续|发布|交付)|不(?:改|写|重建|接入|集成)|[?？]|\b(?:status|readonly|read only|do not|don't)\b)/i.test(
      instruction,
    )
  )
    return false;
  if (!limitsExecution(instruction)) return true;
  if (
    !/(?:^|[，。；！\n])\s*(?:请|现在|继续|先|这次先)*(?:交付|发布|修复|实现|构建|更新|接入|重建)/.test(
      instruction,
    )
  )
    return false;
  // A label can constrain the rendered text while another clause requests delivery.
  return !limitsExecution(
    instruction.replace(
      /(?:预览|页面|界面|弹窗|标题|按钮|标签|提示语|文案)(?:里|内|上)?(?:均|都)?只写(?!入|代码|方案|文档|需求|测试|文件|报告|计划|草稿)/g,
      '',
    ),
  );
}

export function requestedFrozenTask(instruction: string): string | undefined {
  const text = instruction.trim().replace(/[。.!！]$/, '');
  const [request, preserve, ...other] = text.split(/\s*[，,]\s*/);
  if (
    !request ||
    other.length ||
    (preserve !== undefined &&
      !/^(?:保留|沿用|保持)(?:当前|原有|原)?(?:冻结)?(?:验收)?命令(?:(?:和|及|、)(?:前[一二两三四五六七八九十\d]+项|已有|原有)?(?:验收)?回执)?$/.test(
        preserve,
      ))
  )
    return;
  return /^(?:(?:请(?:你)?|帮我)?(?:继续|开始)?(?:执行|派发|实现|开发)\s*(?:当前)?(?:冻结)?(?:任务|task)?\s*|(?:please )?(?:execute|implement|dispatch|start|continue) (?:frozen )?task )(\d+(?:\.\d+)+|T\d+)$/i.exec(
    request,
  )?.[1];
}

export function requestsReadyImplementation(instruction: string): boolean {
  const text = instruction.trim().replace(/[。.!！]$/, '');
  const chinese =
    /^(?:请|现在|请现在)?(?:把|将)?(?:当前|这个|本)项目[中里的]?(?:全部|所有)(?:已就绪|可以开工|已准备好)的?(?:本地)?(?:实现|开发|编码)任务(?:都|全部)?(?:并行|一起)?(?:派出去|派发|派下去|执行|开工)$/;
  const english =
    /^(?:please )?(?:run|dispatch|start) all ready (?:local )?(?:implementation|coding) tasks in (?:this|the current) project(?: in parallel)?$/i;
  return chinese.test(text) || english.test(text);
}

export function isPrematureBuilderDispatch(
  tool: string,
  args: Record<string, unknown>,
): boolean {
  if (tool === 'thread_spawn') {
    const botId = typeof args.botId === 'string' ? args.botId.trim() : '';
    const threadKind =
      typeof args.threadKind === 'string' ? args.threadKind.trim() : '';
    const targetFiles = Array.isArray(args.targetFiles)
      ? args.targetFiles.filter(
          (item): item is string =>
            typeof item === 'string' && item.trim() !== '',
        )
      : [];
    const lightweightReadOnlyKind =
      (threadKind === 'conversation' || threadKind === 'research') &&
      targetFiles.length === 0;
    if (lightweightReadOnlyKind) return false;
    if (
      isPlanningBot(botId) &&
      targetFiles.length === 0 &&
      threadKind !== 'engineering'
    )
      return false;
    if (BUILDER_BOT_IDS.has(botId)) return true;
    return (
      targetFiles.length > 0 ||
      threadKind === 'engineering' ||
      (Boolean(args.repoId) && !threadKind)
    );
  }

  if (tool === 'thread_fanout_subagents') {
    const subtasks = Array.isArray(args.subtasks) ? args.subtasks : [];
    return subtasks.some(item => {
      if (!item || typeof item !== 'object') return false;
      const entry = item as Record<string, unknown>;
      const readOnly = entry.readOnly === true;
      return !readOnly;
    });
  }

  return false;
}

export interface FrontendPrototypeStageInput {
  readonly instruction: string;
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly workspacePath?: string;
  readonly changeId?: string;
  readonly prototypeApproved: boolean;
  readonly hasCustomPrototype: boolean;
  readonly language?: 'zh-CN' | 'en';
}

export type DelegationStrategy =
  'direct' | 'parallel_workers' | 'independent_review';

export interface DelegationDecision {
  readonly strategy: DelegationStrategy;
  readonly reason: string;
}

const SKIP_PROTOTYPE_RE =
  /(跳过\s*(原型|视觉原型|prototype)|不用\s*(画原型|做原型|视觉原型)|直接(写前端|写页面|改样式)|skip\s+(?:visual\s+)?prototype)/i;

const PROTOTYPE_CONFIRMED_RE =
  /(确认\s*(?:这个|当前)?原型|原型\s*(?:确认|定稿|通过|没问题|可以了)|就?按(?:这个|当前)?原型(?:开始|来做|实现|写)|(?:就按这个|就这样|可以)(?:开始)?(?:做|写前端|实现|开发)|approve\s+prototype|prototype\s+(?:looks\s+good|approved)|go\s+ahead\s+(?:and\s+)?build)/i;

const PRODUCTION_FRONTEND_FILE_RE =
  /\.(?:tsx|jsx|html|htm|css|scss|less|vue|svelte)$/i;

export function isPrototypeConfirmedByUser(instruction: string): boolean {
  return PROTOTYPE_CONFIRMED_RE.test(instruction.trim());
}

export function isProductionFrontendDispatch(
  tool: string,
  args: Record<string, unknown>,
): boolean {
  if (tool !== 'thread_spawn' && tool !== 'thread_fanout_subagents') {
    return false;
  }
  const files: string[] = [];
  if (Array.isArray(args.targetFiles)) {
    for (const item of args.targetFiles) {
      if (typeof item === 'string') files.push(item);
    }
  }
  if (Array.isArray(args.subtasks)) {
    for (const st of args.subtasks) {
      if (
        st &&
        typeof st === 'object' &&
        Array.isArray((st as Record<string, unknown>).targetFiles)
      ) {
        for (const item of (st as {targetFiles: unknown[]}).targetFiles) {
          if (typeof item === 'string') files.push(item);
        }
      }
    }
  }
  return files.some(raw => {
    const clean = raw.replace(/\\/g, '/').trim();
    if (!PRODUCTION_FRONTEND_FILE_RE.test(clean)) return false;
    if (/\/prototype\//i.test(clean)) return false;
    if (/(?:^|\/)(?:tests?|__tests__|e2e)\//i.test(clean)) return false;
    return true;
  });
}

/**
 * Keeps frontend work in a conversational prototype stage before production
 * frontend implementation starts, so the user can review and refine the
 * prototype directly in chat and confirm when ready.
 */
export function checkFrontendPrototypeStage(
  input: FrontendPrototypeStageInput,
): string | null {
  if (input.prototypeApproved) return null;
  if (SKIP_PROTOTYPE_RE.test(input.instruction)) return null;
  if (
    input.hasCustomPrototype &&
    isPrototypeConfirmedByUser(input.instruction)
  ) {
    return null;
  }
  if (!isProductionFrontendDispatch(input.tool, input.args)) return null;
  if (
    !isNewRequirementOrGreenfieldRequest(input.instruction) &&
    !input.changeId
  ) {
    return null;
  }
  const changeHint = input.changeId
    ? `docs/changes/${input.changeId}/prototype/index.html`
    : 'docs/changes/<change-id>/prototype/index.html';
  if (input.language === 'en') {
    return input.hasCustomPrototype
      ? `Prototype review stage: the interactive prototype (${changeHint}) has not been confirmed by the user yet. Share it in chat, iterate on their feedback, and start production frontend coding once they confirm.`
      : `Prototype review stage: before dispatching production frontend coding (${input.tool}), align visual layout and interactions internally, produce a clickable HTML prototype at ${changeHint}, and discuss it with the user in chat until confirmed.`;
  }
  return input.hasCustomPrototype
    ? `前端原型阶段：交互原型（${changeHint}）尚未经用户确认定稿。请先在对话里发给用户预览并按反馈微调，等用户明确确认后再派发正式前端编码。`
    : `前端原型阶段：进入正式前端编码（${input.tool}）前，请先完成内部视觉和交互讨论，产出可交互原型 ${changeHint}，发到主对话里和用户对齐几轮，确认后再开始写正式前端代码。`;
}

/**
 * Pragmatic 3-tier delegation rule: workers are not formalism.
 */
export function evaluateDelegationStrategy(input: {
  readonly readyTasks: readonly {
    readonly id: string;
    readonly scope: readonly string[];
    readonly kind?: 'implementation' | 'verification' | 'research';
  }[];
}): DelegationDecision {
  if (input.readyTasks.some(t => t.kind === 'verification')) {
    return {
      strategy: 'independent_review',
      reason: '独立冷审、数据正交核验与视觉验收必须由非作者视角执行。',
    };
  }
  if (input.readyTasks.length <= 1) {
    return {
      strategy: 'direct',
      reason: '单一就绪任务无需形式主义拆子代理，直接由负责角色端到端完成。',
    };
  }
  const seen = new Set<string>();
  let disjoint = true;
  for (const task of input.readyTasks) {
    for (const file of task.scope) {
      const key = file.replace(/\\/g, '/').toLowerCase();
      if (seen.has(key)) {
        disjoint = false;
        break;
      }
      seen.add(key);
    }
    if (!disjoint) break;
  }
  if (disjoint && seen.size > 0) {
    return {
      strategy: 'parallel_workers',
      reason: `${input.readyTasks.length} 个就绪任务文件作用域互不重叠，适合并行派工提速。`,
    };
  }
  return {
    strategy: 'direct',
    reason: '任务涉及共享文件写范围，串行直做避免合并冲突与无谓调度开销。',
  };
}

export function checkRequirementStageGate(
  input: RequirementStageGateInput,
): string | null {
  if (input.hasFrozenSpec || input.hasSpecAlignmentEvidence) return null;
  const preferredPlanner = preferredPlanningBot(input.enabledBotIds);
  if (!preferredPlanner) return null;
  if (!isNewRequirementOrGreenfieldRequest(input.instruction)) return null;
  if (!isPrematureBuilderDispatch(input.tool, input.args)) return null;

  if (input.language === 'en') {
    return (
      `Stage gate blocked direct implementation dispatch (${input.tool}): this is a new requirement / 0-to-1 build request with no frozen Spec or PM/Architect alignment yet. ` +
      `Dispatch ${preferredPlanner} (and/or architect-lead) first via thread_spawn(botId="${preferredPlanner}", threadKind="bot_task", autoStart=true), ` +
      'meeting_convene(kind="req_clarification"), or note_or_adr_write(kind="ai_spec") before dispatching core-builder.'
    );
  }
  return (
    `阶段门禁拦截：当前是新需求 / 0→1 构建请求，且尚无已冻结的 Spec 或需求/架构规格对齐产物，禁止跳过 PM/架构分析直接派发给实现工程师（${input.tool}）。` +
    `请先调度 ${preferredPlanner}（以及按需协同 architect-lead）完成需求澄清、验收标准与文件规划——可调用 ` +
    `thread_spawn(botId="${preferredPlanner}", threadKind="bot_task", autoStart=true)、meeting_convene(kind="req_clarification") 或 note_or_adr_write(kind="ai_spec")（或引导在 Specs 面板完成冻结），再进入 core-builder 编码阶段。`
  );
}
