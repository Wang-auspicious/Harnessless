import type {
  CollabPostRecord,
  UnifiedThreadProjection,
} from '../../api/v4-types.ts';
import type {
  EngineeringTaskPriority,
  EngineeringTaskRecord,
  EngineeringTaskStatus,
} from '../../../../shared/workspace-suite-types.ts';
import type {
  SessionPlanPhase,
  SessionPlanTaskItem,
  SessionPlanTaskStatus,
  SessionPlanView,
} from '../../../../shared/session-plan-types.ts';
import type {ParsedTasksMdResult} from '../../../../main/orchestration/spec-task-graph.ts';
import {
  buildTaskLiveExecution,
  cleanTaskRepoName,
  parseTaskDocumentBody,
} from './livingTaskModel.ts';

export interface MissionFlowTaskRef {
  readonly id: string;
  readonly code: string;
  readonly phaseCode: string;
  readonly phaseTitle: string;
  readonly title: string;
  readonly status: 'passed' | 'active' | 'failed' | 'pending';
  readonly markdown: string;
  readonly linkedTaskId?: string | null;
}

function toFlowTaskRef(
  phase: SessionPlanPhase,
  task: SessionPlanTaskItem,
): MissionFlowTaskRef {
  const status: MissionFlowTaskRef['status'] =
    task.status === 'completed'
      ? 'passed'
      : task.status === 'in_progress' || task.status === 'in_review'
        ? 'active'
        : task.status === 'failed' || task.status === 'blocked'
          ? 'failed'
          : 'pending';
  return {
    id: task.id,
    code: task.code || task.id,
    phaseCode: phase.id,
    phaseTitle: phase.title,
    title: task.title,
    status,
    markdown: task.markdown || task.description || '',
    linkedTaskId: task.bindingId ?? task.id,
  };
}

export type MissionStatusKind =
  'open' | 'in_progress' | 'in_review' | 'blocked' | 'done';

export type MissionActivityKind =
  'created' | 'priority' | 'assigned' | 'comment' | 'status' | 'checkpoint';

export interface MissionActivityEntry {
  readonly id: string;
  readonly kind: MissionActivityKind;
  readonly actor: string;
  readonly actorBotId?: string;
  readonly actorVendor?: string;
  readonly verb: string;
  readonly dateLabel: string;
  readonly sortKey: number;
  readonly comment?: string;
  readonly statusKind?: MissionStatusKind;
  readonly priority?: EngineeringTaskPriority;
  readonly flowTask?: MissionFlowTaskRef;
  readonly flowNodeId?: string;
  readonly checkpointId?: string;
  readonly threadId?: string;
  readonly postId?: string;
  readonly channelId?: string;
  readonly parentPostId?: string;
  readonly sessionId?: string;
}

export interface MissionPropertiesModel {
  readonly status: MissionStatusKind;
  readonly statusLabel: string;
  readonly priority: EngineeringTaskPriority;
  readonly priorityLabel: string;
  readonly assignee: string;
  readonly assigneeVendor?: string;
  readonly collaboratorCount: number;
  readonly reporter: string;
  readonly dateLabel: string;
  readonly projectLabel: string;
  readonly completedCount: number;
  readonly totalCount: number;
}

export interface MissionDocumentModel {
  readonly id: string;
  readonly title: string;
  readonly editableTask: EngineeringTaskRecord | null;
  readonly sessionId: string | null;
  readonly properties: MissionPropertiesModel;
  readonly activities: readonly MissionActivityEntry[];
  readonly liveFooterText: string;
  readonly isLiveRunning: boolean;
}

export interface LiveCheckpointEventItem {
  readonly checkpointId: string;
  readonly label?: string;
  readonly taskId?: string;
  readonly createdAt?: string;
  readonly rewoundAt?: string;
}

export interface BuildMissionDocumentInput {
  readonly language: 'zh' | 'en';
  readonly sessionId?: string | null;
  readonly projectTitle?: string;
  readonly workspaceName?: string;
  readonly sessionCreatedAt?: string;
  readonly sessionUpdatedAt?: string;
  readonly sessionPlan?: SessionPlanView | null;
  readonly parsedTasksMd?: ParsedTasksMdResult | null;
  readonly groupTitle?: string;
  readonly groupMembers?: readonly EngineeringTaskRecord[];
  readonly standaloneTask?: EngineeringTaskRecord | null;
  readonly liveThreads?: readonly UnifiedThreadProjection[];
  readonly sessionPosts?: readonly CollabPostRecord[];
  readonly checkpoints?: readonly LiveCheckpointEventItem[];
}

const MONTH_SHORT_EN = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export function formatQuietDate(
  iso: string | undefined | null,
  language: 'zh' | 'en',
  includeYear = false,
): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const pad = (n: number) => String(n).padStart(2, '0');
  if (includeYear) {
    if (language === 'en') {
      return `${MONTH_SHORT_EN[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
    }
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  }
  if (sameDay) {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  if (language === 'en') {
    return `${d.getDate()} ${MONTH_SHORT_EN[d.getMonth()]}`;
  }
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function toTimestamp(iso: string | undefined | null, fallback: number): number {
  if (!iso) return fallback;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : fallback;
}

function mapPlanStatus(status: SessionPlanTaskStatus): MissionStatusKind {
  if (status === 'completed') return 'done';
  if (status === 'in_progress') return 'in_progress';
  if (status === 'in_review') return 'in_review';
  if (status === 'failed' || status === 'blocked') return 'blocked';
  return 'open';
}

function mapTaskStatus(
  status: EngineeringTaskStatus,
  running: boolean,
): MissionStatusKind {
  if (running) return 'in_progress';
  if (status === 'done') return 'done';
  if (status === 'in_review') return 'in_review';
  if (status === 'blocked') return 'blocked';
  return 'open';
}

function formatStatusLabel(
  status: MissionStatusKind,
  language: 'zh' | 'en',
): string {
  switch (status) {
    case 'done':
      return language === 'en' ? 'Done' : '已完成';
    case 'in_review':
      return language === 'en' ? 'In review' : '验收中';
    case 'in_progress':
      return language === 'en' ? 'In progress' : '进行中';
    case 'blocked':
      return language === 'en' ? 'Blocked' : '受阻';
    default:
      return language === 'en' ? 'Open' : '待开始';
  }
}

function formatPriorityLabel(
  priority: EngineeringTaskPriority,
  language: 'zh' | 'en',
): string {
  switch (priority) {
    case 'urgent':
      return language === 'en' ? 'Urgent' : '紧急';
    case 'high':
      return language === 'en' ? 'High' : '高';
    case 'low':
      return language === 'en' ? 'Low' : '低';
    default:
      return language === 'en' ? 'Medium' : '中';
  }
}

function normalizeOwnerLabel(
  raw: string | undefined,
  language: 'zh' | 'en',
): string {
  const s = (raw ?? '').trim();
  if (!s || s === 'Unassigned' || s === '未分派') {
    return language === 'en' ? 'Core Builder' : '核心实现 Bot';
  }
  const lower = s.toLowerCase();
  if (lower === 'core-builder' || s === '核心实现') {
    return language === 'en' ? 'Core Builder' : '核心实现 Bot';
  }
  if (lower === 'architect-lead' || s === '架构与规格') {
    return language === 'en' ? 'Architect Lead' : '架构与规格 Bot';
  }
  if (lower === 'pm-analyst' || s === 'PM 需求') {
    return language === 'en' ? 'PM Analyst' : 'PM 需求 Bot';
  }
  if (
    lower === 'independent-reviewer' ||
    lower === 'reviewer' ||
    s === '独立审校'
  ) {
    return language === 'en' ? 'Independent Reviewer' : '独立审校 Bot';
  }
  if (lower === 'qa-visual-verifier' || lower === 'qa' || s === 'QA 验收') {
    return language === 'en' ? 'QA Verifier' : 'QA 验收 Bot';
  }
  if (lower === 'master' || lower === 'chief') {
    return language === 'en' ? 'Chief' : '管家';
  }
  return s;
}

function formatSubtaskLabel(code: string, title: string): string {
  const cleanTitle = title.replace(/^Task\s+/i, '').trim();
  const cleanCode = code.replace(/^Task\s+/i, '').trim();
  if (!cleanCode) return cleanTitle;
  if (
    cleanTitle === cleanCode ||
    cleanTitle.startsWith(`${cleanCode} `) ||
    cleanTitle.startsWith(`${cleanCode}·`) ||
    cleanTitle.startsWith(`${cleanCode}-`)
  ) {
    return cleanTitle;
  }
  return `${cleanCode} ${cleanTitle}`;
}

function summarizeComment(
  raw: string | undefined | null,
  maxLen = 320,
): string {
  if (!raw) return '';
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, '')
    .replace(/\r/g, '')
    .split('\n')
    .map(l => l.trim())
    .filter(
      l =>
        l &&
        !l.startsWith('---') &&
        !l.startsWith('<!--') &&
        !/^(?:id|project|type|version|status|depends_on|updated_at):/i.test(l),
    )
    .join('\n')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  return cleaned.slice(0, maxLen).trimEnd() + '…';
}

function isSubstantivePost(post: CollabPostRecord): boolean {
  if (post.hiddenInThread) return false;
  const text = (post.content ?? '').trim();
  if (text.length < 18) return false;
  if (/^\s*\{[\s\S]*\}\s*$/.test(text)) return false;
  if (/^(?:ok|好的|收到|继续|嗯|好)\s*[。!！]?$/i.test(text)) return false;
  return true;
}

function resolveAggregateStatus(counts: {
  total: number;
  done: number;
  inProgress: number;
  inReview: number;
  blocked: number;
}): MissionStatusKind {
  if (counts.total > 0 && counts.done >= counts.total) return 'done';
  if (counts.inProgress > 0) return 'in_progress';
  if (counts.inReview > 0) return 'in_review';
  if (counts.blocked > 0) return 'blocked';
  if (counts.done > 0 && counts.done < counts.total) return 'in_progress';
  return 'open';
}

/**
 * Unifies an entire project mission (OpenSpec plan + live threads + tasks +
 * substantive bot comments + checkpoints) into one single living document with
 * clean Properties and a continuous chronological Activity stream.
 */
export function buildMissionDocument(
  input: BuildMissionDocumentInput,
): MissionDocumentModel | null {
  const {language} = input;
  const reporter = language === 'en' ? 'Chief' : '管家';
  const liveThreads = input.liveThreads ?? [];
  const checkpoints = input.checkpoints ?? [];

  // Mode 1: Complete large mission driven by active sessionPlan / OpenSpec tasks.md / task group
  const hasPlan = Boolean(
    input.sessionPlan &&
    (input.sessionPlan.totalCount > 0 || input.sessionPlan.phases.length > 0),
  );
  const hasParsedMd = Boolean(
    input.parsedTasksMd && input.parsedTasksMd.tasks.length > 0,
  );
  const groupMembers = input.groupMembers ?? [];
  const isLargeMission =
    !input.standaloneTask &&
    (hasPlan || hasParsedMd || groupMembers.length > 0);

  if (isLargeMission) {
    const plan = input.sessionPlan ?? null;
    const sessionId =
      plan?.sessionId ?? input.sessionId ?? groupMembers[0]?.sessionId ?? null;
    const scopedThreads = sessionId
      ? liveThreads.filter(
          th => th.sessionId === sessionId || th.sourceSessionId === sessionId,
        )
      : liveThreads;

    const title =
      input.groupTitle?.trim() ||
      input.projectTitle?.trim() ||
      plan?.changeId ||
      cleanTaskRepoName(groupMembers[0]?.repoLabel) ||
      (language === 'en' ? 'Active Engineering Mission' : '当前研发大任务');

    const projectLabel =
      input.workspaceName?.trim() ||
      cleanTaskRepoName(groupMembers[0]?.repoLabel) ||
      input.projectTitle?.trim() ||
      (language === 'en' ? 'Workspace' : '当前项目');

    const memberById = new Map(groupMembers.map(m => [m.id, m]));
    const mdTaskById = new Map(
      (input.parsedTasksMd?.tasks ?? []).map(t => [t.id, t]),
    );

    // Flatten every task across the whole mission into one ordered list
    interface UnifiedMissionSubtask {
      readonly id: string;
      readonly code: string;
      readonly title: string;
      readonly phaseTitle: string;
      readonly status: MissionStatusKind;
      readonly owner: string;
      readonly ownerBotId?: string;
      readonly vendor?: string;
      readonly createdAt?: string;
      readonly updatedAt?: string;
      readonly summary?: string;
      readonly receipt?: string;
      readonly flowTask?: MissionFlowTaskRef;
      readonly flowNodeId?: string;
      readonly threadId?: string;
      readonly postId?: string;
      readonly channelId?: string;
    }

    const substantivePosts = (input.sessionPosts ?? []).filter(
      isSubstantivePost,
    );
    const openingPost = substantivePosts[0] ?? input.sessionPosts?.[0];
    const findRelatedPost = (
      code: string,
      taskTitle: string,
      thread?: UnifiedThreadProjection | null,
    ): CollabPostRecord | undefined => {
      if (thread?.rootPostId) {
        const byRoot = input.sessionPosts?.find(
          p => p.id === thread.rootPostId,
        );
        if (byRoot) return byRoot;
      }
      if (thread?.sourcePostId) {
        const bySrc = input.sessionPosts?.find(
          p => p.id === thread.sourcePostId,
        );
        if (bySrc) return bySrc;
      }
      const cleanCode = code.replace(/^Task\s+/i, '').trim();
      const shortTitle = taskTitle.trim().slice(0, 12);
      return (
        substantivePosts.find(
          p =>
            (cleanCode && p.content.includes(cleanCode)) ||
            (shortTitle.length >= 4 && p.content.includes(shortTitle)),
        ) ?? openingPost
      );
    };

    const subtasks: UnifiedMissionSubtask[] = [];
    const seenCodes = new Set<string>();

    if (plan && plan.phases.length > 0) {
      for (const phase of plan.phases) {
        for (const item of phase.tasks) {
          const bound = item.bindingId
            ? memberById.get(item.bindingId)
            : undefined;
          const mdItem = mdTaskById.get(item.code) ?? mdTaskById.get(item.id);
          const linkedThread = scopedThreads.find(
            th =>
              th.threadId === bound?.linkedEntityId ||
              (item.code && th.title.includes(item.code)),
          );
          const rawOwner =
            linkedThread?.botName || mdItem?.owner || bound?.assigneeName || '';
          const status: MissionStatusKind = mdItem?.checked
            ? 'done'
            : linkedThread &&
                (linkedThread.status === 'running' ||
                  linkedThread.status === 'starting')
              ? 'in_progress'
              : mapPlanStatus(item.status);
          const parsedBody = bound
            ? parseTaskDocumentBody(bound.description)
            : null;
          const summary = summarizeComment(
            parsedBody?.prose || item.description || bound?.dispatchOutput,
            280,
          );
          const receipt = summarizeComment(
            item.localReceipt || item.acceptance?.reason || linkedThread?.error,
            240,
          );
          const cleanCode = (item.code || item.id)
            .replace(/^Task\s+/i, '')
            .trim();
          const relatedPost = findRelatedPost(
            cleanCode,
            item.title,
            linkedThread,
          );
          subtasks.push({
            id: item.id,
            code: item.code || item.id,
            title: item.title,
            phaseTitle: phase.title,
            status,
            owner: normalizeOwnerLabel(rawOwner, language),
            ownerBotId: linkedThread?.botId,
            vendor: bound?.assigneeVendor ?? linkedThread?.vendorBrand,
            createdAt: bound?.createdAt ?? linkedThread?.createdAt,
            updatedAt: bound?.updatedAt ?? linkedThread?.updatedAt,
            summary: summary || undefined,
            receipt: receipt || undefined,
            flowTask: toFlowTaskRef(phase, item),
            flowNodeId: cleanCode ? `md:${cleanCode}` : undefined,
            threadId: linkedThread?.threadId,
            postId: relatedPost?.id,
            channelId: relatedPost?.channelId,
          });
          seenCodes.add(item.code || item.id);
          seenCodes.add(item.id);
        }
      }
    }

    // Merge live tasks newly added in OpenSpec tasks.md (not yet in sessionPlan)
    if (input.parsedTasksMd) {
      for (const mdItem of input.parsedTasksMd.tasks) {
        if (seenCodes.has(mdItem.id)) continue;
        const matchedThread = scopedThreads.find(th =>
          th.title.includes(mdItem.id),
        );
        const relatedPost = findRelatedPost(
          mdItem.id,
          mdItem.title,
          matchedThread,
        );
        subtasks.push({
          id: `md:${mdItem.id}`,
          code: mdItem.id,
          title: mdItem.title,
          phaseTitle:
            mdItem.stageName || (language === 'en' ? 'Plan' : '执行阶段'),
          status: mdItem.checked ? 'done' : 'open',
          owner: normalizeOwnerLabel(mdItem.owner, language),
          summary: mdItem.scope?.length ? mdItem.scope.join(', ') : undefined,
          flowNodeId: `md:${mdItem.id}`,
          threadId: matchedThread?.threadId,
          postId: relatedPost?.id,
          channelId: relatedPost?.channelId,
        });
        seenCodes.add(mdItem.id);
      }
    }

    // Fallback to group members when no plan / tasks.md exists
    if (subtasks.length === 0 && groupMembers.length > 0) {
      for (const member of [...groupMembers].sort((a, b) =>
        a.createdAt.localeCompare(b.createdAt),
      )) {
        const exec = buildTaskLiveExecution(member, scopedThreads, language);
        const doc = parseTaskDocumentBody(member.description);
        const running =
          member.dispatchStatus === 'running' ||
          member.dispatchStatus === 'queued';
        const relatedPost = findRelatedPost(
          '',
          member.title,
          exec.linkedThread,
        );
        subtasks.push({
          id: member.id,
          code: '',
          title: member.title,
          phaseTitle: member.group?.title || title,
          status: mapTaskStatus(member.status, running),
          owner: normalizeOwnerLabel(exec.agentName, language),
          vendor: exec.vendor,
          createdAt: member.createdAt,
          updatedAt: member.updatedAt,
          summary:
            summarizeComment(doc.prose || member.dispatchOutput, 280) ||
            undefined,
          flowNodeId: exec.linkedThread
            ? `th:${exec.linkedThread.threadId}`
            : undefined,
          threadId: exec.linkedThread?.threadId,
          postId: relatedPost?.id,
          channelId: relatedPost?.channelId,
        });
      }
    }

    const doneCount = subtasks.filter(s => s.status === 'done').length;
    const inProgressCount = subtasks.filter(
      s => s.status === 'in_progress',
    ).length;
    const inReviewCount = subtasks.filter(s => s.status === 'in_review').length;
    const blockedCount = subtasks.filter(s => s.status === 'blocked').length;

    const runningThreads = scopedThreads.filter(
      th =>
        th.status === 'running' ||
        th.status === 'starting' ||
        th.status === 'queued',
    );
    const activeStatus = resolveAggregateStatus({
      total: subtasks.length,
      done: doneCount,
      inProgress: inProgressCount + runningThreads.length,
      inReview: inReviewCount,
      blocked: blockedCount,
    });

    const baseStatusText = formatStatusLabel(activeStatus, language);
    const statusLabel =
      subtasks.length > 0 && activeStatus !== 'done'
        ? `${baseStatusText} · ${doneCount}/${subtasks.length}`
        : baseStatusText;

    const priority: EngineeringTaskPriority =
      blockedCount > 0 || groupMembers.some(m => m.priority === 'urgent')
        ? 'urgent'
        : subtasks.length >= 4 || groupMembers.some(m => m.priority === 'high')
          ? 'high'
          : 'medium';

    const uniqueAssignees = Array.from(
      new Set([
        ...runningThreads.map(th => normalizeOwnerLabel(th.botName, language)),
        ...subtasks.map(s => s.owner),
      ]),
    ).filter(Boolean);
    const primaryAssignee =
      uniqueAssignees[0] ??
      (language === 'en' ? 'Core Builder' : '核心实现 Bot');
    const assigneeVendor =
      runningThreads[0]?.vendorBrand ?? subtasks[0]?.vendor ?? 'codex';

    const createdIso =
      input.sessionCreatedAt ||
      groupMembers[0]?.createdAt ||
      scopedThreads[0]?.createdAt ||
      new Date().toISOString();
    const updatedIso =
      [
        input.sessionUpdatedAt,
        ...groupMembers.map(m => m.updatedAt),
        ...scopedThreads.map(th => th.updatedAt),
      ]
        .filter((v): v is string => Boolean(v))
        .sort()
        .at(-1) ?? createdIso;

    const baseMs = toTimestamp(createdIso, Date.now() - 600_000);
    const activities: MissionActivityEntry[] = [];

    // 1. Created origin entry
    activities.push({
      id: 'mission-created',
      kind: 'created',
      actor: reporter,
      actorBotId: 'chief',
      actorVendor: 'master',
      verb:
        language === 'en'
          ? `created the mission for ${projectLabel}`
          : `发起了「${projectLabel}」工程大任务`,
      dateLabel: formatQuietDate(createdIso, language),
      sortKey: baseMs,
      flowNodeId: 'orch-root',
      postId: openingPost?.id,
      channelId: openingPost?.channelId,
      sessionId: sessionId ?? undefined,
    });

    // 2. Spec / Priority milestone entry
    const phaseCount =
      plan?.phases.length || input.parsedTasksMd?.stages.length || 1;
    const specPost =
      substantivePosts.find(p =>
        /tasks\.md|规格|拆解|计划|prd|proposal/i.test(p.content),
      ) ?? openingPost;
    if (subtasks.length > 0) {
      activities.push({
        id: `mission-spec-${phaseCount}-${subtasks.length}`,
        kind: 'priority',
        priority,
        actor: language === 'en' ? 'Architect Lead' : '架构与规格 Bot',
        actorBotId: 'architect-lead',
        verb:
          language === 'en'
            ? `structured ${subtasks.length} tasks across ${phaseCount} phases (${formatPriorityLabel(priority, language)})`
            : `拆解并同步了 ${phaseCount} 个阶段、共 ${subtasks.length} 项细粒度子任务`,
        dateLabel: formatQuietDate(createdIso, language),
        sortKey: baseMs + 1000,
        flowTask: subtasks[0]?.flowTask,
        flowNodeId: subtasks[0]?.flowNodeId ?? 'orch-root',
        postId: specPost?.id,
        channelId: specPost?.channelId,
        sessionId: sessionId ?? undefined,
      });
    }

    // 3. Unified subtask lifecycle stream (assignments + deliverables + status transitions)
    const subtaskTimeByCode = new Map<string, number>();
    const subtaskRefByCode = new Map<string, UnifiedMissionSubtask>();
    subtasks.forEach((st, idx) => {
      const label = formatSubtaskLabel(st.code, st.title);
      const minStepTime = baseMs + 2000 + idx * 5000;
      const stepTime = Math.max(
        minStepTime,
        toTimestamp(st.createdAt, minStepTime),
      );
      const updateTime = Math.max(
        stepTime + 2000,
        toTimestamp(st.updatedAt, stepTime + 2000),
      );
      const cleanCode = st.code.replace(/^Task\s+/i, '').trim();
      if (cleanCode) {
        subtaskTimeByCode.set(cleanCode, updateTime);
        subtaskRefByCode.set(cleanCode, st);
      }
      subtaskTimeByCode.set(st.id, updateTime);
      subtaskRefByCode.set(st.id, st);

      activities.push({
        id: `sub-assign-${st.id}`,
        kind: 'assigned',
        actor: reporter,
        actorBotId: 'chief',
        verb:
          language === 'en'
            ? `assigned "${label}" to ${st.owner}`
            : `将「${label}」分配给 ${st.owner}`,
        dateLabel: formatQuietDate(st.createdAt ?? createdIso, language),
        sortKey: stepTime,
        flowTask: st.flowTask,
        flowNodeId: st.flowNodeId,
        threadId: st.threadId,
        postId: st.postId,
        channelId: st.channelId,
        sessionId: sessionId ?? undefined,
      });

      if (st.summary) {
        activities.push({
          id: `sub-note-${st.id}`,
          kind: 'comment',
          actor: st.owner,
          actorBotId: st.ownerBotId,
          actorVendor: st.vendor,
          verb:
            language === 'en'
              ? `commented on ${label}`
              : `同步了「${label}」执行说明`,
          dateLabel: formatQuietDate(st.updatedAt ?? createdIso, language),
          sortKey: stepTime + 1200,
          comment: st.summary,
          flowTask: st.flowTask,
          flowNodeId: st.flowNodeId,
          threadId: st.threadId,
          postId: st.postId,
          channelId: st.channelId,
          sessionId: sessionId ?? undefined,
        });
      }

      if (st.status !== 'open') {
        const stLabel = formatStatusLabel(st.status, language);
        activities.push({
          id: `sub-status-${st.id}-${st.status}`,
          kind: 'status',
          statusKind: st.status,
          actor: st.owner,
          actorBotId: st.ownerBotId,
          actorVendor: st.vendor,
          verb:
            language === 'en'
              ? `moved "${label}" to ${stLabel}`
              : `将「${label}」状态更新为 ${stLabel}`,
          dateLabel: formatQuietDate(st.updatedAt ?? updatedIso, language),
          sortKey: updateTime,
          comment:
            st.receipt && st.receipt !== st.summary ? st.receipt : undefined,
          flowTask: st.flowTask,
          flowNodeId: st.flowNodeId,
          threadId: st.threadId,
          postId: st.postId,
          channelId: st.channelId,
          sessionId: sessionId ?? undefined,
        });
      }
    });

    // 4. Key substantive discussion comments from the active session (capped cleanly)
    const keyPosts = substantivePosts.slice(-6);
    for (const post of keyPosts) {
      const body = summarizeComment(post.content, 300);
      if (!body) continue;
      const mentionedTask = subtasks.find(st => {
        const cleanCode = st.code.replace(/^Task\s+/i, '').trim();
        return cleanCode && post.content.includes(cleanCode);
      });
      activities.push({
        id: `post-${post.id}`,
        kind: 'comment',
        actor:
          post.authorKind === 'human'
            ? language === 'en'
              ? 'You'
              : '你'
            : normalizeOwnerLabel(post.authorName, language),
        actorBotId: post.authorId,
        verb: language === 'en' ? 'commented' : '发表了评审与推进意见',
        dateLabel: formatQuietDate(post.createdAt, language),
        sortKey: Math.max(
          baseMs + 2500,
          toTimestamp(post.createdAt, baseMs + 50_000),
        ),
        comment: body,
        postId: post.id,
        channelId: post.channelId,
        parentPostId: post.parentPostId ?? undefined,
        flowTask: mentionedTask?.flowTask,
        flowNodeId: mentionedTask?.flowNodeId,
        sessionId: sessionId ?? undefined,
      });
    }

    // 5. Real captured/rewound checkpoints (strictly after linked subtask or spec setup)
    for (const cp of checkpoints.slice(-6)) {
      const linkedTime = cp.taskId
        ? subtaskTimeByCode.get(cp.taskId)
        : undefined;
      const linkedSubtask = cp.taskId
        ? subtaskRefByCode.get(cp.taskId)
        : undefined;
      const minCpTime = linkedTime ? linkedTime + 600 : baseMs + 3000;
      const cpTime = Math.max(
        minCpTime,
        toTimestamp(cp.rewoundAt ?? cp.createdAt, minCpTime),
      );
      activities.push({
        id: `cp-${cp.checkpointId}-${cp.rewoundAt ? 'rewound' : 'saved'}`,
        kind: 'checkpoint',
        statusKind: cp.rewoundAt ? 'in_review' : 'done',
        actor: reporter,
        actorBotId: 'chief',
        verb: cp.rewoundAt
          ? language === 'en'
            ? `rewound workspace to checkpoint ${cp.checkpointId}`
            : `已将工作区与规格回退至检查点 ${cp.checkpointId}`
          : language === 'en'
            ? `saved reversible checkpoint ${cp.checkpointId}${cp.label ? ` · ${cp.label}` : ''}`
            : `已归档可回退检查点 ${cp.checkpointId}${cp.label ? `（${cp.label}）` : ''}`,
        dateLabel: formatQuietDate(cp.rewoundAt ?? cp.createdAt, language),
        sortKey: cpTime,
        checkpointId: cp.checkpointId,
        flowTask: linkedSubtask?.flowTask,
        flowNodeId: cp.taskId ? `md:${cp.taskId}` : cp.checkpointId,
        threadId: linkedSubtask?.threadId,
        postId: linkedSubtask?.postId ?? openingPost?.id,
        channelId: linkedSubtask?.channelId ?? openingPost?.channelId,
        sessionId: sessionId ?? undefined,
      });
    }

    activities.sort((a, b) => a.sortKey - b.sortKey);

    const activeRunningSubtask = subtasks.find(s => s.status === 'in_progress');
    const activeThread = runningThreads[0];
    const isLiveRunning = Boolean(activeThread || activeRunningSubtask);
    const liveFooterText = activeThread?.activeOperation
      ? activeThread.activeOperation
      : activeThread
        ? language === 'en'
          ? `${normalizeOwnerLabel(activeThread.botName, language)} is actively working on ${activeThread.title}…`
          : `${normalizeOwnerLabel(activeThread.botName, language)} 正在实时推进「${activeThread.title}」…`
        : activeRunningSubtask
          ? language === 'en'
            ? `${activeRunningSubtask.owner} is executing ${activeRunningSubtask.code} ${activeRunningSubtask.title}…`
            : `${activeRunningSubtask.owner} 正在执行「${activeRunningSubtask.code ? `${activeRunningSubtask.code} ` : ''}${activeRunningSubtask.title}」…`
          : activeStatus === 'done'
            ? language === 'en'
              ? 'All mission subtasks completed · ready for follow-up review…'
              : '大任务全部子项已完成，可随时在主对话中继续迭代…'
            : language === 'en'
              ? 'Tracking related subtasks and live progress for this mission…'
              : '正在实时同步此大任务的关联子任务与后续进展…';

    return {
      id: `mission:${sessionId ?? plan?.changeId ?? title}`,
      title,
      editableTask: null,
      sessionId,
      properties: {
        status: activeStatus,
        statusLabel,
        priority,
        priorityLabel: formatPriorityLabel(priority, language),
        assignee:
          uniqueAssignees.length > 1
            ? language === 'en'
              ? `${primaryAssignee} +${uniqueAssignees.length - 1}`
              : `${primaryAssignee} 等 ${uniqueAssignees.length} 位`
            : primaryAssignee,
        assigneeVendor,
        collaboratorCount: uniqueAssignees.length,
        reporter,
        dateLabel: formatQuietDate(updatedIso, language, true),
        projectLabel,
        completedCount: doneCount,
        totalCount: subtasks.length,
      },
      activities,
      liveFooterText,
      isLiveRunning,
    };
  }

  // Mode 2: Standalone single task rendered with the exact same unified document grammar
  const task = input.standaloneTask;
  if (!task) return null;

  const liveExec = buildTaskLiveExecution(task, liveThreads, language);
  const parsedDoc = parseTaskDocumentBody(task.description);
  const running =
    task.dispatchStatus === 'queued' || task.dispatchStatus === 'running';
  const statusKind = mapTaskStatus(task.status, running);
  const createdMs = toTimestamp(task.createdAt, Date.now() - 60_000);
  const updatedMs = toTimestamp(task.updatedAt, createdMs + 5000);
  const assignee = normalizeOwnerLabel(liveExec.agentName, language);
  const activities: MissionActivityEntry[] = [
    {
      id: `ev-created-${task.id}`,
      kind: 'created',
      actor: reporter,
      actorBotId: 'chief',
      actorVendor: 'master',
      verb:
        task.linkedEntityType === 'thread'
          ? language === 'en'
            ? 'created the task from an active thread'
            : '从编排线程创建了此任务'
          : language === 'en'
            ? 'created this task'
            : '创建了此任务',
      dateLabel: formatQuietDate(task.createdAt, language),
      sortKey: createdMs,
    },
  ];

  if (task.priority === 'urgent' || task.priority === 'high') {
    activities.push({
      id: `ev-prio-${task.id}-${task.priority}`,
      kind: 'priority',
      priority: task.priority,
      actor: reporter,
      actorBotId: 'chief',
      verb:
        language === 'en'
          ? `set the priority to ${formatPriorityLabel(task.priority, language)}`
          : `将优先级设为 ${formatPriorityLabel(task.priority, language)}`,
      dateLabel: formatQuietDate(task.createdAt, language),
      sortKey: createdMs + 1000,
    });
  }

  if (assignee) {
    activities.push({
      id: `ev-assign-${task.id}`,
      kind: 'assigned',
      actor: reporter,
      actorBotId: 'chief',
      verb:
        language === 'en'
          ? `assigned the task to ${assignee}`
          : `将任务分配给 ${assignee}`,
      dateLabel: formatQuietDate(task.createdAt, language),
      sortKey: createdMs + 2000,
    });
  }

  if (parsedDoc.prose) {
    activities.push({
      id: `ev-prose-${task.id}`,
      kind: 'comment',
      actor: assignee,
      actorVendor: liveExec.vendor,
      verb: language === 'en' ? 'commented' : '评论了',
      dateLabel: formatQuietDate(task.createdAt, language),
      sortKey: createdMs + 3000,
      comment: summarizeComment(parsedDoc.prose, 360),
    });
  }

  for (const note of parsedDoc.notes) {
    activities.push({
      id: `ev-note-${note.id}`,
      kind: 'comment',
      actor: normalizeOwnerLabel(note.author, language),
      verb: language === 'en' ? 'commented' : '评论了',
      dateLabel:
        formatQuietDate(note.timestamp, language) ||
        formatQuietDate(task.updatedAt, language),
      sortKey: toTimestamp(note.timestamp, updatedMs - 1000),
      comment: summarizeComment(note.text, 360),
    });
  }

  if (running || task.status !== 'open') {
    const movedLabel = formatStatusLabel(statusKind, language);
    const receipt = summarizeComment(
      liveExec.linkedThread?.error ||
        (task.status === 'blocked' ? task.dispatchOutput : ''),
      260,
    );
    activities.push({
      id: `ev-status-${task.id}-${statusKind}`,
      kind: 'status',
      statusKind,
      actor: assignee,
      actorVendor: liveExec.vendor,
      verb:
        language === 'en'
          ? `moved the status to ${movedLabel}`
          : `将状态更新为 ${movedLabel}`,
      dateLabel: formatQuietDate(task.updatedAt, language),
      sortKey: updatedMs,
      comment: receipt || undefined,
    });
  }

  const liveFooterText =
    liveExec.state === 'working'
      ? liveExec.linkedThread?.activeOperation ||
        (language === 'en'
          ? `${assignee} is working and updating this record…`
          : `${assignee} 正在实时执行并更新记录…`)
      : language === 'en'
        ? 'Suggesting tasks related to this record…'
        : '正在关联此记录的上下文与后续任务…';

  return {
    id: task.id,
    title: task.title,
    editableTask: task,
    sessionId: task.sessionId,
    properties: {
      status: statusKind,
      statusLabel: formatStatusLabel(statusKind, language),
      priority: task.priority,
      priorityLabel: formatPriorityLabel(task.priority, language),
      assignee,
      assigneeVendor: liveExec.vendor,
      collaboratorCount: 1,
      reporter,
      dateLabel: formatQuietDate(task.updatedAt, language, true),
      projectLabel:
        cleanTaskRepoName(task.repoLabel) ||
        input.workspaceName ||
        (language === 'en' ? 'Workspace' : '当前项目'),
      completedCount: task.status === 'done' ? 1 : 0,
      totalCount: 1,
    },
    activities,
    liveFooterText,
    isLiveRunning: running || liveExec.state === 'working',
  };
}
