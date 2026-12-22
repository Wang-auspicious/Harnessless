import {
  taskCardEntries,
  plannedTaskSteps,
  type ParsedTaskMdItem,
} from '../orchestration/spec-task-graph.ts';
import {frozenTestFiles, taskDependencies} from './initial-verification.ts';

export const compactAcceptanceInstructions =
  'T1: verify each module with its own executable automated assertions. Keep steps, verify and expected focused on implementation and that module test. UI behavior and state assertions are valid module work. No hands-on, screenshot, device, browser or full end-to-end checks during development. For visible or hands-on work, the last deliverable must depend transitively on every module. Include exactly one final step prefixed “最终实机验收：” there. Independent QA checks the integrated candidate once after automation passes. Put the detailed scenarios, inputs, observations and evidence once in test.md, referencing that final task. Keep functional ACs with their automated owners. Use only existing tools. Do not invent a QA-only coding task or require manual checks for a non-visual project without them.';

export const inspectionPrefix = '最终实机验收：';
const defaultInspection =
  inspectionPrefix +
  '全部模块自动化测试通过后，由独立 QA 按 test.md 对集成版本统一实测并记录证据，修复后复测受影响的场景。';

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

function hasVisibleOutput(tasks: readonly {scope?: readonly string[]}[]) {
  return tasks.some(t =>
    t.scope?.some(p => /\.(?:html?|vue|svelte|tsx|jsx)$/i.test(p)),
  );
}

const browserCommand =
  /(?:^|\s)(?:playwright|cypress|puppeteer|webdriverio)(?:\s|$)/i;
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
      const detail = step.startsWith(inspectionPrefix)
        ? step.slice(inspectionPrefix.length).trim()
        : undefined;
      if (detail === '') throw Error('请在最终实机验收步骤写明要核验的场景。');
      if (
        !detail &&
        (!requestsInspection(step) ||
          !/^(?:双击|手[动工]|人工|实机|真机|视觉验收|(?:由\s*)?(?:独立\s*QA|qa-visual-verifier)|manually |manual |capture |take )/i.test(
            step,
          ) ||
          /自动化|命令|断言|脚本|node --test|implement|assert/i.test(step))
      )
        return true;
      inspections.add(detail ?? step);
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
  const lines = markdown.split(/\r?\n/);
  const issues: string[] = [];
  let scheduled = false;
  for (const row of active) {
    const steps = plannedTaskSteps(lines, row).filter(
      s => !s.startsWith('限制：'),
    );
    const final = steps.filter(s => s.startsWith(inspectionPrefix));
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
          ' 的最终实机验收须合并为一项，放在依赖全部模块的最后一个任务末尾。',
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
      steps.some(s => !s.startsWith(inspectionPrefix) && requestsInspection(s))
    )
      issues.push(
        row.id +
          ' 请保留模块自动化断言，把实机操作和取证统一移至最后任务的“最终实机验收：”步骤，详见 test.md。',
      );
  }
  if (
    !scheduled &&
    (hasVisibleOutput(active) ||
      active.some(r => browserCommand.test(r.verifyCommand ?? '')))
  )
    issues.push(
      '可见交付需要一次独立实机验收。在依赖全部模块的最后一个任务末尾添加“最终实机验收：”步骤。',
    );
  return issues;
}

export function compactCardIssues(
  markdown: string,
  row: ParsedTaskMdItem,
  card: string,
) {
  const entries = taskCardEntries(card).map(s => s.title);
  const final = entries.filter(s => s.startsWith(inspectionPrefix));
  const issues: string[] = [];
  const planned = plannedTaskSteps(markdown.split(/\r?\n/), row).find(s =>
    s.startsWith(inspectionPrefix),
  );
  if (
    final.length > 1 ||
    final[0] !== planned ||
    (planned && entries.at(-1) !== planned)
  )
    issues.push(row.id + ' 任务卡须与 tasks.md 的最终实机验收步骤一致。');
  if (
    entries.some(s => !s.startsWith(inspectionPrefix) && requestsInspection(s))
  )
    issues.push(
      row.id + ' 开发步骤只做模块自动化测试，将实机操作和取证合并到终验。',
    );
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
  if (entries.at(-1)?.title.startsWith(inspectionPrefix)) return last.id;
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
