import {availableWorkflow} from '../spec-workflow/spec-workflow-store.ts';
import {sessionWorkflowScope} from './workflow-scope.ts';
import {codexThreadHasActiveWriter} from '../../shared/turn-notice-classifier.ts';
import {createHash} from 'node:crypto';
import {join, relative} from 'node:path';
import {readFileSync, realpathSync} from 'node:fs';
import {runnableAcceptance} from '../spec-workflow/change-package-documents.ts';
import type {ForgeStore} from '../persistence/database.ts';
import {testPilotEnabled} from '../verification/testing/executor.ts';
import type {RequirementSpecWorkflow} from '../../shared/spec-workflow.ts';
import {
  isDevelopmentComplete,
  isSessionPlanStep,
} from '../../shared/session-plan-types.ts';
import type {
  SessionPlanTaskStatus,
  SessionPlanView,
  SessionPlanTaskItem,
} from '../../shared/session-plan-types.ts';

export interface ThreadFact {
  readonly id: string;
  readonly title: string;
  readonly goal: string;
  readonly status: SessionPlanTaskStatus;
  readonly ownerLabel?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly bindingId?: string;
  readonly receipt?: string;
  readonly postId?: string;
}

export function frozenPlan(
  store: ForgeStore,
  sessionId: string,
  workspace: string,
) {
  const rows = store.db
    .prepare(
      "SELECT w.record_json FROM req_spec_workflows w WHERE w.status='handed_off' AND EXISTS (SELECT 1 FROM v4_engineering_tasks t WHERE t.linked_entity_id=w.change_id AND t.session_id=? AND t.linked_entity_type='change_spec') ORDER BY json_extract(w.record_json,'$.handedOffAt') DESC",
    )
    .all(sessionId);
  for (const row of rows) {
    const wf = JSON.parse(String(row.record_json)) as RequirementSpecWorkflow;
    const scope = sessionWorkflowScope(store, sessionId);
    if (
      (scope && scope.workflowId !== wf.id) ||
      relative(workspace, wf.workspacePath) ||
      !availableWorkflow(wf)
    )
      continue;
    const manifest = wf.freezeManifest;
    if (
      !manifest ||
      !wf.taskBindings?.length ||
      relative(workspace, wf.workspacePath)
    )
      continue;
    const bindings = new Map(
      wf.taskBindings.flatMap(b => {
        if (
          b.frozenAt !== manifest.frozenAt ||
          !wf.handedOffTaskIds.includes(b.taskId)
        )
          return [];
        const task = store.suite.getTask(b.taskId);
        if (
          !task ||
          task.sessionId !== sessionId ||
          task.linkedEntityId !== wf.changeId ||
          task.linkedEntityType !== 'change_spec' ||
          !task.repoPath ||
          relative(workspace, task.repoPath)
        )
          return [];
        return [[b.code, task] as const];
      }),
    );
    const expected = new Map(
      wf.taskBindings
        .filter(b => wf.handedOffTaskIds.includes(b.taskId))
        .map(b => [b.code, b.taskId]),
    );
    const knownIds = new Set(expected.values());
    for (const id of wf.handedOffTaskIds)
      if (!knownIds.has(id)) expected.set(id, id);
    if (!expected.size) continue;
    const path = manifest.changeDir + '/tasks.md';
    const digest = manifest.files.find(f => f.relPath === path);
    let markdown = '';
    try {
      const file = join(workspace, path);
      if (
        path === 'docs/changes/' + wf.changeId + '/tasks.md' &&
        /^[\w.-]+$/.test(wf.changeId) &&
        wf.changeId !== '..' &&
        relative(realpathSync(workspace), realpathSync(file)) === join(path)
      ) {
        const text = readFileSync(file, 'utf8');
        if (createHash('sha256').update(text).digest('hex') === digest?.sha256)
          markdown = text;
      }
    } catch {
      /* Keep the handed-off task list visible if its file is missing. */
    }
    return {
      wf,
      expected,
      bindings,
      markdown,
      file: join(workspace, path),
      frozenAt: manifest.frozenAt,
    };
  }
  return undefined;
}

type FrozenPlan = NonNullable<ReturnType<typeof frozenPlan>>;

// Old messages often mention upstream tasks as context. Only bind the leading assignment.
export function assignedCodes(
  message: string,
  workflowId: string,
  codes: readonly string[],
) {
  const workflow = message.match(/reqwf-[\w-]+/i)?.[0];
  if (workflow && workflow !== workflowId) return [];
  const match = message.match(
    /\bTask\s+((?:\d+(?:\.\d+)+|T\d+))(?!\d|\.\d)(?:\s*(→|–|至|->)\s*(?:Task\s+)?(\d+(?:\.\d+)+)(?![\d.]))?/i,
  );
  if (!match || !codes.includes(match[1]!)) return [];
  const first = match[1]!,
    last = match[3];
  if (!last || !codes.includes(last)) return [first];
  if (match[2] === '→' || match[2] === '->') return [first, last];
  if (
    first.slice(0, first.lastIndexOf('.')) !==
    last.slice(0, last.lastIndexOf('.'))
  )
    return [first];
  return codes.slice(codes.indexOf(first), codes.indexOf(last) + 1);
}

function passedModule(body: string) {
  const verify = body.match(/verify\.py --module ([\w-]+)\x60\s*\|\s*0\s*\|/);
  const suite = body.match(/run_tests\.py --module ([\w-]+)\x60\s*\|\s*0\s*\|/);
  if (
    verify &&
    verify[1] === suite?.[1] &&
    /verify\.py --plan [^\n]+\|\s*0\s*\|/.test(body) &&
    /剩余失败为 0|全部通过|all passed/i.test(body)
  )
    return verify[1];
  return undefined;
}

function dispatchScope(goal: string) {
  const request = goal.replace(
    /(?:不(?:得|要)?|禁止|勿|无需|暂缓|跳过)(?:重跑|复跑|执行|跑|做|进行|[^。；;，,\n]{1,22}[、或])?(?:全量|完整验收|--all)|(?:skip|without|do not run|no)\s+(?:the\s+)?(?:full (?:suite|acceptance)|--all)/gi,
    '',
  );
  if (
    /--all\b|全量|完整验收|全部验收|full (?:suite|acceptance|regression)/i.test(
      request,
    )
  )
    return 'full';
  if (
    /专项|定向(?:复[验跑查]|验证)|仅.{0,18}(?:复跑|复验|核查|验证|检查)|\b(?:scoped|targeted) (?:check|recheck|regression|test)/i.test(
      request,
    )
  )
    return 'targeted';
  if (
    /修复|修正|修补|改正|补齐|批次|分批|分组处理|续办.{0,50}段|\b(?:fix|repair|patch|remediate|batch)\b/i.test(
      request,
    )
  )
    return 'repair';
  if (
    /定向|针对性|局部|--module\b|\b(?:scoped|targeted|probe-\d+)\b/i.test(
      request,
    )
  )
    return 'targeted';
  return 'other';
}

function requestKey(goal: string) {
  return createHash('sha256')
    .update(goal.toLowerCase().replace(/dsp_[\da-f]+|[\s\p{P}]/gu, ''))
    .digest('hex');
}

function outcome(
  fact: ThreadFact,
  code: string,
  formal = false,
): SessionPlanTaskStatus {
  if (fact.status !== 'completed') return fact.status;
  if (fact.receipt === undefined) return 'in_review';
  const body = fact.receipt;
  const lines = body.split('\n');
  const results = lines.filter(s => s.startsWith('TASK_RESULT ' + code + ' '));
  const result = results.length === 1 ? results[0] : undefined;
  if (
    lines.some(line => line.startsWith('BATCH_PROGRESS ' + code + ' ')) &&
    (backlog(fact, code)?.after ?? 0) > 0
  )
    return 'blocked';
  const stageResult = lines.find(line =>
    line.startsWith('STAGE_RESULT runnable ' + code + ' '),
  );
  if (
    stageResult &&
    !stageResult.startsWith('STAGE_RESULT runnable ' + code + ' passed | ')
  )
    return 'blocked';
  if (result) {
    const totals = result.match(/(\d+)\s*\/\s*(\d+)/);
    if (totals && Number(totals[1]) < Number(totals[2])) return 'blocked';
  }
  const summary = body
    .slice(0, 500)
    .replace(/(?:0 (?:BLOCKING|失败)|失败[为：:]?\s*0)/gi, '');
  if (
    results.some(line => line.includes(' blocked ')) ||
    /^TASK_RESULT \S+ completed \| .*(?:exit(?: code)?[=: ]+[1-9]|失败|未通过|整体覆盖仍(?:未达标|阻塞)|blocked|failed)/i.test(
      result ?? '',
    ) ||
    (/(?:不放行|拒绝放行|验收未通过|验收失败|尚未签署|missing signature)/i.test(
      body,
    ) &&
      !!result) ||
    /(?:验收|CP-?\d+|门禁|复验|全量).{0,18}(?:失败|未通过|不通过|受阻)|不放行|拒绝放行|未放行|尚未完成验收|(?:acceptance|verification|gate)\s+(?:failed|blocked)|\bBLOCKING\b/i.test(
      summary,
    )
  )
    return 'blocked';
  if (fact.goal.includes('[stage-work ')) {
    return /^STAGE_WORK \w+ (?:blocked|human) \| /m.test(body)
      ? 'blocked'
      : 'in_review';
  }
  if (stageResult || /--runnable\b/.test(fact.goal)) return 'in_review';
  if (
    formal &&
    (!result ||
      dispatchScope(fact.goal) !== 'full' ||
      /(?:\bunverified\b|待签署|待人工|尚未签|未签署|待校勘|未放行|待核验)/i.test(
        body,
      ))
  )
    return 'in_review';
  if (
    result &&
    (!result.startsWith('TASK_RESULT ' + code + ' completed ') ||
      dispatchScope(fact.goal) === 'targeted')
  )
    return 'in_review';
  if (
    result &&
    /(?:\bpass(?:ed)?\b|通过|exit(?: code)?[=: ]+0|退出码?\s*0|\d+\/\d+)/i.test(
      result,
    ) &&
    /^TASK_RESULT \S+ completed \| \S.+/.test(result.trim())
  )
    return 'completed';
  // A legacy multi-task report can attest an individual module without passing the release gate.
  const row = lines.find(line => line.startsWith('| `task-' + code + '` '));
  if (
    row &&
    /^\|[^|]+\|\s*0\s*\|\s*0\s*\|\s*0\s*\|\s*[1-9]\d*\s*\|/.test(row) &&
    /\|\s*`--plan./.test(body) &&
    body.includes('verify --module') &&
    body.includes('run_tests --module')
  )
    return 'completed';
  if (passedModule(body)) return 'completed';
  return 'in_review';
}

function fewerFailures(latest: ThreadFact, previous: ThreadFact) {
  const failures = (fact: ThreadFact) => {
    const match = fact.receipt?.match(/--all[^\n]*?(\d+)\s*\/\s*(\d+)/);
    return match ? Number(match[2]) - Number(match[1]) : undefined;
  };
  const a = failures(latest),
    b = failures(previous);
  return a !== undefined && b !== undefined && a < b;
}

// Accept whole-backlog measurements, never module test totals or individual bucket sizes.
function backlog(fact: ThreadFact, code: string) {
  if (fact.status !== 'completed' || !fact.receipt) return;
  const text = fact.receipt
    .replaceAll('**', '')
    .replace(/(?<=\d),(?=\d{3}\b)/g, '');
  const explicit = text
    .split('\n')
    .find(l => l.startsWith('BATCH_PROGRESS ' + code + ' '));
  if (
    !explicit &&
    (fact.ownerLabel === 'bot:qa-visual-verifier' ||
      /只读(?:核对|检查|复核|复现|验证)|仅.{0,10}(?:复验|复查|核对)|专项复核|read.only/i.test(
        fact.goal,
      ))
  )
    return;
  const pair =
    explicit?.match(/remaining\s+(\d+)\s*(?:->|→)\s*(\d+)/i) ??
    text.match(
      /^\|[^\n]*\|\s*(?:修复后|整改后)\s*\|\r?\n(?:\|[^\n]*\n){1,24}\|\s*待处置(?:原段|段落)?\s*\|\s*(\d+)\s*\|(?:\s*\d+\s*\|)?\s*(\d+)\s*\|\s*$/m,
    ) ??
    text.match(
      /^\|\s*(?:合计|总计|total)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*$/im,
    ) ??
    text.match(
      /(?:待处置(?:段落)?|remaining)\s*(?:从|由|[:=：])?\s*(\d+)\s*(?:段|条|items?)?\s*(?:降至|减至|->|→)\s*(\d+)/i,
    );
  const single =
    !pair && !/单一缺陷|专项复查|定向复验/.test(fact.goal)
      ? text.match(
          /(?:剩余|待处置(?:段落)?|remaining)\s*[=:：]?\s*(\d+)\s*(?:段|条|items?)/i,
        )
      : undefined;
  if (!pair && !single) return;
  const after = Number(pair?.[2] ?? single?.[1]);
  const before = pair ? Number(pair[1]) : undefined;
  if (
    !Number.isSafeInteger(after) ||
    (before !== undefined && !Number.isSafeInteger(before))
  )
    return;
  const groups = [
    ...text.matchAll(
      /^\|\s*([\p{L}\d /、-]{1,30}?)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*$/gmu,
    ),
  ].filter(m => !/^(合计|总计|total)$/i.test(m[1]!.trim()) && Number(m[3]) > 0);
  const causes =
    groups.reduce((sum, m) => sum + Number(m[3]), 0) === after
      ? groups
          .sort((a, b) => Number(b[3]) - Number(a[3]))
          .slice(0, 6)
          .map(m => m[1]!.trim() + ' ' + m[3])
      : [];
  return {before, after, causes};
}

function recoveryFor(
  history: readonly ThreadFact[],
  threads: readonly ThreadFact[],
  workflowId: string,
  code: string,
) {
  let last: number | undefined;
  let streak = 0;
  let key = '';
  let causes: string[] = [];
  let causesAt: number | undefined;
  let evidenceId = '';
  let before = 0;
  for (const fact of [...history].reverse()) {
    if (!fact.bindingId && fact.goal.match(/reqwf-[\w-]+/i)?.[0] !== workflowId)
      continue;
    const measure = backlog(fact, code);
    if (!measure) continue;
    const base = measure.before ?? last;
    if (
      base !== undefined &&
      base >= 20 &&
      measure.after >= 20 &&
      measure.after >= base * 0.95 &&
      (last === undefined || base >= last * 0.95)
    ) {
      if (!streak) {
        key = requestKey([workflowId, code, fact.id].join('/')).slice(0, 20);
        before = base;
      }
      streak++;
    } else {
      streak = 0;
    }
    if (measure.causes.length || !streak) {
      causes = measure.causes;
      causesAt = causes.length ? measure.after : undefined;
    }
    evidenceId = fact.id;
    last = measure.after;
  }
  if (streak < 2 || last === undefined) return;
  const assigned = threads
    .filter(t => t.goal.includes('[batch-review ' + key + ']'))
    .map(t => t.ownerLabel?.replace(/^bot:/, '') ?? '');
  return {key, before, remaining: last, causes, causesAt, assigned, evidenceId};
}

export function frozenProgress(
  plan: FrozenPlan,
  threads: readonly ThreadFact[],
) {
  const formal = runnableAcceptance(plan.wf)?.acceptanceTasks;
  const codes = [...plan.bindings.keys()];
  const byCode = new Map<string, ThreadFact[]>();
  for (const fact of threads) {
    if (fact.createdAt < plan.frozenAt) continue;
    const matched = fact.bindingId
      ? codes.filter(c => plan.bindings.get(c)?.id === fact.bindingId)
      : fact.receipt !== undefined
        ? assignedCodes(fact.goal, plan.wf.id, codes)
        : [];
    if (
      !fact.bindingId &&
      !matched.length &&
      fact.goal.includes(plan.wf.id) &&
      fact.receipt
    ) {
      for (const line of fact.receipt.split('\n')) {
        const audit = line.match(
          /^\|\s*(\d+(?:\.\d+)+)\s[^|]+\|[^|]+\|\s*0\s*\|/,
        );
        if (audit && codes.includes(audit[1]!)) matched.push(audit[1]!);
      }
    }
    for (const code of matched) {
      const target = plan.bindings.get(code)!;
      if (!fact.bindingId && fact.ownerLabel !== 'bot:' + target.assigneeName)
        continue;
      const entries = byCode.get(code) ?? [];
      entries.push(fact);
      byCode.set(code, entries);
    }
  }
  for (const history of byCode.values())
    history.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (item: SessionPlanTaskItem): SessionPlanTaskItem => {
    const target = plan.bindings.get(item.id);
    if (!target) return {...item, workflowId: plan.wf.id, status: 'blocked'};
    const history = byCode.get(item.id) ?? [];
    let latest = history[0];
    if (latest && outcome(latest, item.id) === 'blocked' && item.markdown) {
      for (const dependency of item.deps ?? []) {
        const rerun = byCode.get(dependency)?.[0];
        if (
          !rerun?.receipt ||
          rerun.updatedAt <= latest.updatedAt ||
          rerun.ownerLabel !== latest.ownerLabel ||
          outcome(rerun, dependency) !== 'completed'
        )
          continue;
        const module = passedModule(rerun.receipt);
        if (
          module &&
          latest.receipt?.includes('--module ' + module) &&
          !/人工|签署|署名|不放行/.test(latest.receipt.slice(0, 120)) &&
          ['verify', 'run_tests'].every(cmd =>
            item.markdown
              ?.split(/\r?\n/)
              .some(line => line.endsWith(cmd + '.py --module ' + module)),
          )
        )
          latest = rerun;
      }
    }
    const taskOutcome = (fact: ThreadFact) =>
      outcome(fact, item.id, formal?.includes(item.id));
    const current = latest && taskOutcome(latest);
    const priorGate =
      current === 'in_review'
        ? history.find(f => taskOutcome(f) !== 'in_review')
        : undefined;
    const stillBlocked = priorGate && taskOutcome(priorGate) === 'blocked';
    const verified = target.dispatchStatus === 'verified';
    const newerReceipt = latest && latest.updatedAt >= target.updatedAt;
    const status: SessionPlanTaskStatus =
      target.status === 'blocked' ||
      !plan.markdown ||
      plan.wf.integrity?.ok === false
        ? 'blocked'
        : target.dispatchStatus === 'running' ||
            target.dispatchStatus === 'queued'
          ? 'in_progress'
          : verified && !newerReceipt
            ? 'completed'
            : stillBlocked
              ? 'blocked'
              : (current ??
                (target.dispatchStatus === 'failed'
                  ? 'failed'
                  : target.status === 'in_review' ||
                      target.status === 'done' ||
                      item.status === 'completed'
                    ? 'in_review'
                    : item.status));
    const previous = history[1];
    const rechecked =
      latest &&
      threads.some(
        t =>
          t.postId === latest.postId &&
          t.createdAt > latest.updatedAt &&
          t.status === 'completed' &&
          t.receipt
            ?.split('\n')
            .some(
              line =>
                line.startsWith('RECHECK ' + item.id + ' passed | ') &&
                line.length > 30 &&
                !/未通过|失败|failed|blocked/i.test(line) &&
                ![...line.matchAll(/(\d+)\s*\/\s*(\d+)/g)].some(
                  m => Number(m[1]) < Number(m[2]),
                ),
            ) &&
          codes.some(
            c => byCode.get(c)?.includes(t) && outcome(t, c) === 'completed',
          ),
      );
    const batchRecovery =
      plan.markdown &&
      plan.wf.integrity?.ok !== false &&
      (status === 'blocked' || status === 'in_review' || status === 'failed')
        ? recoveryFor(history, threads, plan.wf.id, item.id)
        : undefined;
    const writerBusy = (entry: ThreadFact) =>
      entry.status === 'failed' &&
      codexThreadHasActiveWriter(entry.receipt ?? '');
    const unchanged =
      latest &&
      previous &&
      ((status === 'blocked' &&
        outcome(previous, item.id) === 'blocked' &&
        !fewerFailures(latest, previous)) ||
        (status === 'failed' &&
          previous.status === 'failed' &&
          (!writerBusy(latest) || writerBusy(previous)) &&
          latest.createdAt > previous.updatedAt) ||
        (status === 'in_review' &&
          previous.receipt?.trim() &&
          (latest.receipt?.trim() === previous.receipt.trim() ||
            requestKey(latest.goal) === requestKey(previous.goal))));
    const stalled =
      latest?.postId &&
      previous?.postId === latest.postId &&
      !rechecked &&
      (unchanged || (stillBlocked && priorGate.postId === latest.postId));
    return {
      ...item,
      status,
      ownerLabel: target.assigneeName,
      ...(batchRecovery ? {batchRecovery} : {}),
      ...(latest && status === 'failed' && writerBusy(latest) && !stalled
        ? {writerBusy: true}
        : {}),
      bindingId: target.id,
      workflowId: plan.wf.id,
      ...(stalled && latest
        ? {
            stalledPostId: latest.postId,
            stalledRequests: history
              .slice(0, 3)
              .filter(f => f.postId === latest.postId)
              .map(f => requestKey(f.goal)),
          }
        : {}),
      ...(latest?.bindingId ? {linkedThreadId: latest.id} : {}),
      updatedAt:
        latest && latest.updatedAt > target.updatedAt
          ? latest.updatedAt
          : target.updatedAt,
    };
  };
}

export function deliveryHold(
  view: SessionPlanView,
  expected: readonly SessionPlanTaskItem[],
  flags: {
    waiting?: boolean;
    decision?: boolean;
    paused?: boolean;
    newerReply?: boolean;
    en?: boolean;
  } = {},
) {
  const {en, waiting, decision, paused} = flags;
  const all = view.phases.flatMap(phase => phase.tasks);
  const items = all.filter(t => !isSessionPlanStep(t));
  const byId = new Map(items.map(task => [task.id, task]));
  const changed =
    !items.length ||
    expected.length !== items.length ||
    view.source !== 'spec_tasks' ||
    items.length !== byId.size ||
    items.some(task => !task.bindingId || !task.workflowId) ||
    expected.some(task => {
      const current = byId.get(task.id);
      return (
        !current ||
        current.workflowId !== task.workflowId ||
        current.bindingId !== task.bindingId
      );
    });
  const missing = view.missingTaskCards?.length;
  const open = all.filter(task => task.status !== 'completed');
  if (
    !changed &&
    !missing &&
    !open.length &&
    !waiting &&
    !decision &&
    !flags.newerReply &&
    !paused &&
    view.totalCount === items.length &&
    view.completedCount === items.length
  )
    return;

  const progress = view.completedCount + '/' + view.totalCount;
  const developed =
    (view.developmentCount ?? view.completedCount) + '/' + view.totalCount;
  const lines = [
    en
      ? `Progress only · Developed ${developed} · Verified ${progress}. Final delivery is on hold.`
      : `执行进度 · 开发完成 ${developed} · 验证通过 ${progress}，暂不交付最终结果。`,
  ];
  if (changed)
    lines.push(
      en
        ? 'Check the frozen task bindings.'
        : '冻结任务清单或绑定有变动，需重新核对。',
    );
  if (missing)
    lines.push(
      (en ? 'Missing task cards · ' : '缺少任务卡 · ') +
        view.missingTaskCards!.join('、'),
    );
  const repairs = items.filter(
    t => isDevelopmentComplete(t) && t.acceptance?.state === 'failed',
  );
  for (const task of repairs) {
    const failed = open.filter(
      t => t.parentId === task.id && t.acceptance?.state === 'failed',
    );
    const label = task.acceptance?.canSupplement
      ? en
        ? 'Evidence needed'
        : '待补证'
      : en
        ? 'Repair needed'
        : '待返修';
    lines.push(
      label +
        ' · ' +
        (failed.length ? failed : [task]).map(t => t.id).join(en ? ', ' : '、'),
    );
  }
  for (const [status, label] of [
    ['blocked', en ? 'Blocked' : '阻塞'],
    ['failed', en ? 'Failed' : '失败'],
    ['in_review', en ? 'Awaiting verification' : '待复核'],
    ['in_progress', en ? 'In progress' : '执行中'],
    ['pending', en ? 'Pending' : '待执行'],
  ] as const) {
    const ids = items
      .filter(
        t =>
          t.status !== 'completed' &&
          !repairs.includes(t) &&
          (isDevelopmentComplete(t) ? 'in_review' : t.status) === status,
      )
      .map(t => t.id);
    if (ids.length)
      lines.push(
        label +
          ' · ' +
          ids.slice(0, 10).join(en ? ', ' : '、') +
          (ids.length > 10 ? ' …' : ''),
      );
  }
  if (decision)
    lines.push(
      en
        ? 'An approval or decision is pending in chat.'
        : '有待确认事项，请在对话中处理。',
    );
  const browserTask=items.find(t=>
    (t.status==='failed' || t.status==='blocked' || (paused && t.status==='pending')) &&
    t.verifyCommand?.startsWith('npx playwright test ') &&
    t.deps?.every(id=>byId.get(id)?.status==='completed')
  );
  if(browserTask && !waiting && !testPilotEnabled())
    lines.push(en
      ? `Task ${browserTask.id} needs trusted local TestPilot. Browser checks have not run. If you trust the project tests, fully quit Harnessless, set HARNESSLESS_ALLOW_TRUSTED_TESTPILOT=1 in the launch environment, restart and resume the original task.`
      : `Task ${browserTask.id} 需要本地 TestPilot 许可，浏览器验收尚未运行。如果你信任项目中的测试代码，请完全退出 Harnessless，在启动环境中设置 HARNESSLESS_ALLOW_TRUSTED_TESTPILOT=1，重启后继续原任务。无需改写代码或重开规格。`);
  else if (waiting)
    lines.push(
      en ? 'Waiting for worker receipts.' : '正在等待并核对执行回执。',
    );
  else if (paused)
    lines.push(
      en
        ? 'Automatic follow-up paused. No final result was issued.'
        : '自动跟进已暂停，需核对未解决项。',
    );
  return lines.join('\n\n');
}

export function batchFollowUp(
  tasks: readonly SessionPlanTaskItem[],
  postId: string,
  stage?: ReturnType<typeof runnableAcceptance>,
  options: {
    guidanceOnly?: boolean;
    evidence?: {coverageComplete: boolean};
  } = {},
) {
  const {guidanceOnly, evidence} = options;
  const stalled = guidanceOnly
    ? []
    : tasks.filter(
        t =>
          t.stalledPostId === postId &&
          !stage?.backlogTasks.includes(t.id) &&
          !stage?.acceptanceTasks.includes(t.id),
      );
  const slow = guidanceOnly
    ? []
    : tasks.filter(t => t.batchRecovery && !stage?.backlogTasks.includes(t.id));
  if (!stalled.length && !slow.length && !stage) return;
  const codes = [...new Set([...stalled, ...slow].map(t => t.id))];
  const stageNotice = evidence
    ? 'Runnable automation already passed. Continue authorized work beyond this milestone. Read current batch receipts, fix actual defects under their frozen owners and recheck the affected probes. Do not repeat assigned work, claim manual verification or close the final gate on partial evidence. Use decision_ask only for remaining human judgments with specific evidence. '
    : stage
      ? 'Runnable stage for ' +
        stage.acceptanceTasks.join(', ') +
        '. Read ' +
        stage.path +
        ' in the project root. Use a single canonical verification entry, never both a wrapper and its underlying suite. Reuse only scope, version, input and environment-matched successful automation. Fix actual defects and recheck affected probes. Keep completeness backlog for ' +
        (stage.backlogTasks.join(', ') || 'deferred scope') +
        ' in grouped follow-up batches with original evidence. Do not repeatedly dispatch backlog reduction or final acceptance. Report STAGE_RESULT runnable <code> passed|blocked | evidence with remaining blockers. Do not mark the frozen task complete. '
      : '';
  const notice =
    stageNotice +
    (slow.length
      ? 'For tasks ' +
        slow
          .map(
            t =>
              t.code +
              ' (' +
              t.batchRecovery!.before +
              ' -> ' +
              t.batchRecovery!.remaining +
              ')',
          )
          .join(', ') +
        ' two consecutive rounds removed at most 5% each. Change strategy now. Reuse the existing ledger, prioritize the largest tractable causes, merge evidence from the read-only specialists and assign the frozen owner ONE batch covering all safe cases per cause with counterexamples. Do not repeat triage, convene discussions or rerun unchanged acceptance. Run module checks once per batch. Require BATCH_PROGRESS <code> | remaining <before> -> <after> and TASK_RESULT with evidence. Leave uncertain cases and manual gates open. '
      : '') +
    (!codes.length
      ? ''
      : 'Unresolved work on ' +
        codes.join(', ') +
        '. Do not repeat full integration or acceptance for a small delta. Act now: send one concrete repair batch per shared cause and owner with bot_message (waitForReply=false) or thread_spawn. In parallel, assign independent targeted checks on stable inputs. Specify a limited scope, failed probes and before/after evidence. Do not hold unrelated tasks for one failed gate. For a genuine human review or attribution, use decision_ask with specific evidence and requiresSignature only on the signing option. Do not invent signers. Have the responsible specialist reproduce the failed probes after the batch. For a passing targeted recheck, include TASK_RESULT for the repair and a separate line RECHECK <blocked code> passed | <probe and evidence>. Only retry the authorized gate once its blockers change. If unresolved, summarize the evidence and stop repeating the same dispatch.');
  return {
    notice,
    stageNotice,
    slow,
    ownerBatch(args: Record<string, unknown>) {
      if (
        typeof args.message !== 'string' ||
        dispatchScope(args.message) !== 'repair'
      )
        return;
      const assigned = assignedCodes(
        args.message,
        slow[0]?.workflowId ?? '',
        tasks.map(t => t.id),
      );
      return slow.find(
        t => t.ownerLabel === args.botId && assigned.includes(t.id),
      );
    },
    defer(tool: string, args: Record<string, unknown>) {
      if (tool === 'group_convene' || tool === 'group_message') {
        const discussion = String(args.initialMessage ?? args.message ?? '');
        const codes = assignedCodes(
          discussion,
          tasks[0]?.workflowId ?? '',
          tasks.map(t => t.id),
        );
        return (
          [...slow, ...stalled].some(t => codes.includes(t.id)) &&
          /再次讨论|重新讨论|重复讨论|再讨论|重新梳理|再开会|rediscuss|discuss again/i.test(
            discussion,
          )
        );
      }
      if (tool !== 'thread_spawn' && tool !== 'bot_message') return false;
      const message = String(
        (tool === 'thread_spawn' ? args.goal : args.message) ?? '',
      );
      const target = assignedCodes(
        message,
        tasks[0]?.workflowId ?? '',
        tasks.map(t => t.id),
      );
      const affected = stalled.filter(t =>
        tool === 'thread_spawn'
          ? t.bindingId && args.orchTaskId === t.bindingId
          : t.ownerLabel === args.botId && target.includes(t.id),
      );
      const scope = dispatchScope(message);
      if (
        stage &&
        !evidence?.coverageComplete &&
        scope === 'full' &&
        tasks.some(
          t =>
            stage.acceptanceTasks.includes(t.id) &&
            (tool === 'thread_spawn' && args.orchTaskId
              ? t.bindingId === args.orchTaskId
              : target.includes(t.id)),
        )
      )
        return true;
      if (
        scope === 'full' &&
        slow.some(t =>
          tool === 'thread_spawn'
            ? t.bindingId && t.bindingId === args.orchTaskId
            : args.botId === t.ownerLabel && target.includes(t.id),
        )
      )
        return true;
      if (!affected.length) return false;
      return (
        scope === 'full' ||
        scope === 'other' ||
        affected.some(t => t.stalledRequests?.includes(requestKey(message)))
      );
    },
  };
}

const reviewRoles = [
  [
    'architect-lead',
    '归纳可批量实现的规则',
    '针对高频结构缺口给出可泛化的规则、适用条件和边界反例。',
  ],
  [
    'pm-analyst',
    '归并同类证据',
    '按来源和证据关系归并剩余样本，列可直接处理的组、样本位置和判据。',
  ],
  [
    'independent-critic',
    '筛查误判与人工边界',
    '检查歧义、反例和必须保留的人工判定，不将不确定项当作已解决。',
  ],
] as const;

export function batchReviews(
  tasks: readonly SessionPlanTaskItem[],
  available: Set<string>,
) {
  const requests = [];
  for (const task of [...tasks].sort(
    (a, b) =>
      (b.batchRecovery?.remaining ?? 0) - (a.batchRecovery?.remaining ?? 0),
  )) {
    const recovery = task.batchRecovery;
    if (!recovery?.evidenceId || !task.workflowId || !task.bindingId) continue;
    for (const [index, [botId, description, focus]] of reviewRoles.entries()) {
      if (
        !available.has(botId) ||
        recovery.assigned.includes(botId) ||
        task.ownerLabel === botId
      )
        continue;
      const causes = recovery.causes.filter(
        (_, i) => i % reviewRoles.length === index,
      );
      requests.push({
        botId,
        description,
        evidenceId: recovery.evidenceId,
        message: [
          'Task ' +
            task.id +
            ' ' +
            task.workflowId +
            ' ' +
            task.bindingId +
            ' [batch-review ' +
            recovery.key +
            ']',
          '仅在当前项目内只读核查冻结任务和现有证据，禁止修改、派工、签署或执行全量验收。',
          '待处置数量从 ' +
            recovery.before +
            ' 到 ' +
            recovery.remaining +
            '，已连续两轮改善不足。' +
            focus,
          causes.length
            ? '历史分组（当时共 ' +
              recovery.causesAt +
              ' 项，须用最新台账复核） ' +
              JSON.stringify(causes)
            : '',
          '引用可核对的文件及样本位置，说明同类批量处理方法、受益范围和最小验证集。资料缺失直接标明。只返回简短证据，不重复讨论。可批量处理时末行给出 BATCH_FIX ' +
            task.id +
            ' | 证据位置、适用规则和反例。存在疑义或缺少证据时不要给出此行。',
        ]
          .filter(Boolean)
          .join('\n'),
      });
      available.delete(botId);
    }
  }
  return requests;
}
