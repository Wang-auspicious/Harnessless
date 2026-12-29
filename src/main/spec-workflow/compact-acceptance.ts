import {
  taskCardEntries,
  plannedTaskSteps,
  type ParsedTaskMdItem,
} from '../orchestration/spec-task-graph.ts';
import {
  bootstrapTestFile,
  frozenPathIssues,
  frozenTestFiles,
  initialTask,
  nodeTestFiles,
  protectedTestPath,
  taskDependencies,
  usesNodeBootstrap,
} from './initial-verification.ts';
import {localCheckCommands} from './local-task-command.ts';
import {permittedBuildPath} from './local-task-files.ts';

export const backgroundAcceptanceInstructions =
  'Reuse an installed browser. Its isolated launch in the integrated test is the readiness check. Avoid separate setup tasks, downloads or preliminary launch probes unless explicitly required. Report actual launch failures with the failed command. ' +
  'Run one background batch per integrated candidate from the project directory with project-relative paths. Map each required AC to its executable assertion and exact inputs. Use registered test outcomes for the batch result. Do not require screenshots, separate action logs or a manual replay. Preserve all approved suites and commands in their declared order. For new browser coverage without existing assignments, group related scenarios into one registered suite. Reuse one isolated headless browser for desktop and narrow views. Reset state for independent scenarios and keep it for linked steps. Load the actual local entry directly. Never open foreground windows, focus the desktop, reopen files in Explorer, use a personal browser profile or invoke OS print dialogs. Automate print-state assertions. Explicitly report exclusions and leave any genuinely physical requirements pending. Rerun only failed, missing or stale tests.';

export const inspectionPrefix = '最终后台验收：';
const legacyPrefix = '最终实机验收：';
export const isInspectionStep = (text: string) =>
  text.startsWith(inspectionPrefix) || text.startsWith(legacyPrefix);

export const compactAcceptanceInstructions =
  'T1: verify each module with its own executable automated assertions. UI state assertions are valid module work. Defer browser and end-to-end tests to the last deliverable depending transitively on every module. For visible work include exactly one last step prefixed “最终后台验收：” there. Run registered tests once on the integrated candidate. Put detailed procedures once in test.md referencing that task. Keep ACs with their automated owners. Use existing tools. Do not invent a QA-only coding task. ' +
  backgroundAcceptanceInstructions;

const defaultInspection =
  inspectionPrefix +
  '在项目目录内按 test.md 一次后台运行集成版本的登记测试，汇总结果，只补跑失败、未执行或已失效的测试。';

export function backgroundPlanIssues(path: string, text: string) {
  const issues: string[] = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const unsafe = line
      .split(/[。；;\n]/)
      .some(
        part =>
          !/(?:用户|使用者)(?:可以|可|每次|直接)?(?:从.{0,15})?双击.{0,50}(?:即可|可直接|正常启动|离线启动)|禁止|不得|无需|不应|不要|不允许|严禁|不要求|不会|不可|不调用|不打开|不操作|不使用|\b(?:never|avoid|do not|must not|no)\b/i.test(
            part,
          ) &&
          /(?:每个|每次|逐个|逐一|逐条|分别|重新|反复).{0,50}(?:双击|手动打开|(?:资源|文件)管理器|前台打开)|(?:(?:资源|文件)管理器|访达).{0,30}双击|(?:切换到|唤起|打开|启动|使用|置于).{0,6}前台(?:窗口|浏览器|页面)|(?:调用|打开|唤起).{0,6}(?:系统|原生)打印(?:对话框|窗口)|--headed\b|headless["']?\s*[:=]\s*false|\bbringToFront\s*\(|\b(?:reopen|double.click)\b.{0,60}\b(?:each|every|explorer)\b/i.test(
            part,
          ),
      );
    if (unsafe)
      issues.push(
        path +
          ':' +
          (index + 1) +
          ' 请在项目目录内统一后台执行，独立场景重置状态，保留所有输入、断言和证据。',
      );
  }
  return issues;
}

type Row = {
  id: string;
  parentId?: string | null;
  deps?: readonly string[];
  title: string;
  verifyCommand?: string | null;
};

function terminalTask<T extends Row>(rows: readonly T[]) {
  const roots = rows.filter(t => !t.parentId);
  const last = roots.at(-1);
  if (!last) return;
  const deps = taskDependencies(last, roots);
  if (deps.has(last.id) || !roots.slice(0, -1).every(t => deps.has(t.id)))
    return;
  return last;
}

export function compactDataBuild(
  task: ParsedTaskMdItem,
  rows: readonly ParsedTaskMdItem[],
) {
  const command = task.verifyCommand;
  const output = task.generated?.[0];
  const scope = task.scope;
  if (
    !command ||
    !scope ||
    !output ||
    task.generated?.length !== 1 ||
    task.owner !== 'core-builder' ||
    !task.deps.length ||
    terminalTask(rows) !== task ||
    !scope.includes(output) ||
    !output.endsWith('.json') ||
    !permittedBuildPath(output) ||
    protectedTestPath(output)
  )
    return;
  const [make, test, ...extra] = command.split(' && ');
  const script = /^node (\w[\w./-]*\.[cm]?js)$/.exec(make ?? '')?.[1];
  const files = nodeTestFiles(test ?? '');
  const suite = files[0];
  if (
    !script ||
    !test ||
    extra.length ||
    !suite ||
    files.length !== 1 ||
    !bootstrapTestFile(suite) ||
    !scope.includes(suite) ||
    !scope.includes(script) ||
    protectedTestPath(script) ||
    /\.(?:test|spec)\.[cm]?js$/i.test(script) ||
    scope.some(file => file !== suite && protectedTestPath(file)) ||
    rows.some(
      row =>
        row !== task &&
        row.scope?.some(file =>
          [output, script, suite].some(
            p => p.toLowerCase() === file.toLowerCase(),
          ),
        ),
    )
  )
    return;
  const build = {command, root: '.', outputs: [output], output, script, test};
  try {
    localCheckCommands(
      {paths: scope, inputs: task.inputs ?? [], verify: command, build},
      command,
    );
    return build;
  } catch {
    return;
  }
}

function hasVisibleOutput(tasks: readonly {scope?: readonly string[]}[]) {
  return tasks.some(t =>
    t.scope?.some(p => /\.(?:html?|vue|svelte|tsx|jsx)$/i.test(p)),
  );
}

const browserCommand =
  /(?:^|\s|[\\/])(?:playwright|cypress|puppeteer|webdriverio|@playwright[\\/]test)(?:[\\/]cli\.js)?(?:\s|$)/i;
const inspectionAction =
  /实机(?:操作|实测|检查|验证|验收|测试|取证)|(?:手[动工]|人工|真机|肉眼)(?:操作|检查|验证|验收|测试|确认)|(?:留存|保存|采集|提供|核对|检查|截取).{0,16}(?:截图|屏幕快照)|双击.{0,65}(?:检查|验收|验证|确认|留证)|(?:操作|查看|检查)打印预览|视觉验收/i;
const englishInspection =
  /\b(?:manually (?:test|check|verify|open|inspect)|manual (?:test|check|inspection|verification|acceptance)|(?:capture|take|inspect|verify) (?:\w+ )?screenshots?|visual inspection)\b/i;
function requestsInspection(text: string, finalId?: string) {
  return text
    .split(/[。；;\n]/)
    .some(
      part =>
        !/禁止|无需|不得|不要求|不做|留到终验|仅在终验|do not|no manual/i.test(
          part,
        ) &&
        !(
          finalId &&
          part.split(/[^\w.-]+/).includes(finalId) &&
          /(?:统一|集中)(?:验收|实测|执行|检查)|移至|移到|由终验|defer(?:red)? to/i.test(
            part,
          )
        ) &&
        (inspectionAction.test(part) || englishInspection.test(part)),
    );
}

export function arrangeCompactChecks(
  tasks: readonly {steps: readonly string[]; scope: readonly string[]}[],
) {
  const inspections = new Set<string>();
  const modules = tasks.map(task =>
    task.steps.filter(step => {
      const detail = isInspectionStep(step)
        ? step.slice(inspectionPrefix.length).trim()
        : undefined;
      if (detail === '') throw Error('请在最终后台验收步骤写明要核验的场景。');
      if (
        !detail &&
        (!requestsInspection(step) ||
          !/^(?:双击|手[动工]|人工|实机|真机|视觉验收|(?:由\s*)?(?:独立\s*QA|qa-visual-verifier)|manually |manual |capture |take )/i.test(
            step,
          ) ||
          /自动化|命令|断言|脚本|node --test|implement|assert/i.test(step))
      )
        return true;
      inspections.add(
        (detail ?? step).replace(
          /^(?:手动)?双击\s*(?=[\w./\x60-]+\.html?\b)/i,
          '在后台加载 ',
        ),
      );
      return false;
    }),
  );
  const inspection =
    inspections.size || hasVisibleOutput(tasks)
      ? [
          defaultInspection,
          ...[...inspections].filter(
            detail => inspectionPrefix + detail !== defaultInspection,
          ),
        ].join(' ')
      : undefined;
  return {modules, inspection};
}

export function compactPlanIssues(
  markdown: string,
  rows: readonly ParsedTaskMdItem[],
) {
  const active = rows.filter(t => !t.checked);
  const last = terminalTask(active);
  const modules = rows.filter(t => !t.parentId);
  const node = usesNodeBootstrap(modules) && !!initialTask(modules);
  const lines = markdown.split(/\r?\n/);
  const issues: string[] = [];
  let scheduled = false;
  for (const row of active) {
    if (node && !row.parentId) {
      issues.push(...frozenPathIssues(row));
      if (row.generated?.length && !compactDataBuild(row, modules))
        issues.push(
          row.id +
            ' 仅允许在依赖全部模块的最终任务中生成一份独占 JSON。请在本任务范围声明生成器、JSON 和独立测试，并登记 node scripts/build.cjs && node --test tests/integration.test.cjs 形式的两步命令。',
        );
    }
    const steps = plannedTaskSteps(lines, row).filter(
      s => !s.startsWith('限制：'),
    );
    const final = steps.filter(s => isInspectionStep(s));
    if (final.length) scheduled = true;
    if (
      final.length &&
      (row !== last ||
        final.length !== 1 ||
        final[0] !== steps.at(-1) ||
        !final[0]!.slice(inspectionPrefix.length).trim())
    )
      issues.push(
        row.id +
          ' 的最终后台验收须合并为一项，放在依赖全部模块的最后一个任务末尾。',
      );
    if (
      !row.parentId &&
      (!row.verifyCommand ||
        (row !== last && browserCommand.test(row.verifyCommand)))
    )
      issues.push(
        row.id + ' 开发阶段需要模块自动化测试命令，浏览器联测只能放在最后。',
      );
    if (
      !row.parentId &&
      /^node\s+--check\s+/i.test(row.verifyCommand ?? '') &&
      !row.verifyCommand?.includes('&&')
    )
      issues.push(
        row.id +
          ' 仅检查语法无法验证模块。请在本任务范围内添加断言脚本并用 node --test 执行，页面任务直接检查对应 HTML 和 CSS。',
      );
    if (
      row !== last &&
      frozenTestFiles(row.verifyCommand ?? '').some(file =>
        active.some(other => other !== row && other.scope?.includes(file)),
      )
    )
      issues.push(
        row.id + ' 请只运行本模块的自动化测试，把跨模块联合回归移至终验。',
      );
    if (
      (row !== last && requestsInspection(row.title)) ||
      steps.some(s => !isInspectionStep(s) && requestsInspection(s))
    )
      issues.push(
        row.id +
          ' 请保留模块自动化断言，把后台联测统一移至最后任务的“最终后台验收：”步骤，详见 test.md。',
      );
  }
  if (
    !scheduled &&
    (hasVisibleOutput(active) ||
      active.some(r => browserCommand.test(r.verifyCommand ?? '')))
  )
    issues.push(
      '可见交付需要一次独立后台验收。在依赖全部模块的最后一个任务末尾添加“最终后台验收：”步骤。',
    );
  return issues;
}

export function compactCardIssues(
  markdown: string,
  row: ParsedTaskMdItem,
  card: string,
) {
  const entries = taskCardEntries(card).map(s => s.title);
  const final = entries.filter(s => isInspectionStep(s));
  const issues: string[] = [];
  const planned = plannedTaskSteps(markdown.split(/\r?\n/), row).find(s =>
    isInspectionStep(s),
  );
  if (
    final.length > 1 ||
    final[0] !== planned ||
    (planned && entries.at(-1) !== planned)
  )
    issues.push(row.id + ' 任务卡须与 tasks.md 的最终后台验收步骤一致。');
  if (entries.some(s => !isInspectionStep(s) && requestsInspection(s)))
    issues.push(row.id + ' 开发步骤只做模块自动化测试，将后台联测合并到终验。');
  return issues;
}

export function compactTestIssues(
  test: string,
  rows: readonly ParsedTaskMdItem[],
  finalId?: string,
) {
  const modules = new Set(
    rows.filter(t => !t.checked && t.id !== finalId).map(t => t.id),
  );
  const issues: string[] = [];
  let section: {id: string; depth: number} | undefined;
  let fence: string | undefined;
  for (const [i, line] of test.split(/\r?\n/).entries()) {
    const delimiter = /^\s*(```|~~~)/.exec(line)?.[1];
    if (delimiter) {
      if (!fence || delimiter === fence) fence = fence ? undefined : delimiter;
      continue;
    }
    if (fence) continue;
    const heading = /^#{1,6}(?=\s)/.exec(line)?.[0];
    if (heading && section && heading.length <= section.depth)
      section = undefined;
    if (heading || /^\s*[-*]\s+(?:Task|任务)/i.test(line)) {
      const id = line
        .replace(/[*`]/g, '')
        .match(
          /^\s*(?:#{1,6}|-)?\s*(?:CP-?\d+\s*[:：]\s*)?(?:(?:Task|任务)[- ]*)?([\w-]+(?:\.[\w-]+)*)/i,
        )?.[1];
      if (id && modules.has(id)) {
        if (heading) section = {id, depth: heading.length};
        else if (requestsInspection(line, finalId))
          issues.push(id + ' · test.md:' + (i + 1));
        continue;
      }
    }
    if (section && requestsInspection(line, finalId))
      issues.push(section.id + ' · test.md:' + (i + 1));
  }
  return issues;
}

export function compactInspectionTask<T extends Row>(
  rows: readonly T[],
  card: (task: T) => string | undefined,
  legacyPlan?: string,
) {
  const last = terminalTask(rows);
  if (
    !last?.verifyCommand ||
    rows.some(
      t =>
        !t.parentId &&
        t !== last &&
        (!t.verifyCommand || browserCommand.test(t.verifyCommand)),
    )
  )
    return;
  const entries = taskCardEntries(card(last) ?? '');
  if (isInspectionStep(entries.at(-1)?.title ?? '')) return last.id;
  // Older signed plans can already have a dedicated, downstream independent acceptance card.
  if (
    legacyPlan
      ?.split(/\r?\n/)
      .some(
        line =>
          line.split(/[^\w.-]+/).includes(last.id) &&
          /(?:负责|覆盖|承担).{0,20}(?:全部|所有)场景.{0,8}独立实机验收/.test(
            line,
          ) &&
          !/无需|不负责|不覆盖|不承担/.test(line),
      ) &&
    /独立实机验收/.test(last.title) &&
    entries.some(
      e =>
        /qa-visual-verifier|独立\s*QA/i.test(e.title) && /实机/.test(e.title),
    )
  )
    return last.id;
}
