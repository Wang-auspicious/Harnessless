/**
 * SQLite Repository for the Harnessless Software-Engineering Workspace Suite.
 * Provides full CRUD + instant default SE seed data (zero external network calls).
 */

import {randomUUID} from 'node:crypto';
import type {
  AppCategory,
  AppIntegrationRecord,
  AutomationRunRecord,
  AutomationWorkflowRecord,
  DashboardPerspectiveId,
  DashboardViewLayout,
  DashboardWidgetConfig,
  DocumentFormat,
  EngineeringTaskPriority,
  EngineeringTaskContext,
  EngineeringTaskDispatchRun,
  EngineeringTaskDispatchStatus,
  EngineeringTaskRecord,
  EngineeringTaskStatus,
  InboxCategory,
  InboxItemRecord,
  InboxSeverity,
  MeetingAgendaItem,
  MeetingDetailPayload,
  MeetingKind,
  MeetingOutputs,
  MeetingParticipant,
  MeetingRecord,
  MeetingStatus,
  MeetingTurnRecord,
  MemoryKind,
  MessageItemRecord,
  MessageThreadDetail,
  MessageThreadRecord,
  NoteKind,
  VendorBrandId,
  WhiteboardElement,
  WhiteboardEmbeddedEntity,
  WhiteboardRecord,
  WhiteboardTemplate,
  WorkspaceMemoryRecord,
  WorkspaceNoteRecord,
  WorkspaceThemePrefs,
  WorkflowStep,
  WorkflowTriggerType,
} from '../../shared/workspace-suite-types.ts';
import {ForgeStore} from './database.ts';
import {markLegacyDemoRecords} from './legacy-suite-samples.ts';
import type {StoreContext} from './repo-helpers.ts';

type Row = Record<string, unknown>;

function str(row: Row, k: string): string {
  const v = row[k];
  return typeof v === 'string'
    ? v
    : v === null || v === undefined
      ? ''
      : String(v);
}

function optStr(row: Row, k: string): string | null {
  const v = row[k];
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function num(row: Row, k: string): number {
  const v = row[k];
  return typeof v === 'number' ? v : Number(v ?? 0);
}

function bool(row: Row, k: string): boolean {
  return num(row, k) === 1;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function buildDefaultDashboardLayouts(
  now: string,
): Record<DashboardPerspectiveId, DashboardViewLayout> {
  return {
    overview: {
      viewId: 'overview',
      title: 'Overview',
      updatedAt: now,
      widgets: [
        {
          id: 'w-kpi-pipelines',
          type: 'kpi_active_pipelines',
          title: 'Active Parallel Pipelines',
          size: 'sm',
          visible: true,
          order: 0,
        },
        {
          id: 'w-kpi-passrate',
          type: 'kpi_checkpoint_pass_rate',
          title: 'Checkpoint Pass Rate',
          size: 'sm',
          visible: true,
          order: 1,
        },
        {
          id: 'w-kpi-decisions',
          type: 'kpi_pending_decisions',
          title: 'Pending Decisions',
          size: 'sm',
          visible: true,
          order: 2,
        },
        {
          id: 'w-kpi-cli',
          type: 'kpi_cli_invocations',
          title: 'Model CLI Calls (7d)',
          size: 'sm',
          visible: true,
          order: 3,
        },
        {
          id: 'w-chart-throughput',
          type: 'chart_throughput_7d',
          title: '7-Day Delivery Throughput',
          size: 'md',
          visible: true,
          order: 4,
          metricWindow: '7d',
        },
        {
          id: 'w-chart-gates',
          type: 'chart_gate_breakdown',
          title: 'Checkpoint & Gate Health',
          size: 'md',
          visible: true,
          order: 5,
        },
        {
          id: 'w-list-pipelines',
          type: 'list_active_pipelines',
          title: 'Parallel Engineering Flows',
          size: 'md',
          visible: true,
          order: 6,
        },
        {
          id: 'w-chart-fleet',
          type: 'chart_vendor_fleet',
          title: 'Multi-Vendor Agent Fleet',
          size: 'md',
          visible: true,
          order: 7,
        },
      ],
    },
    delivery: {
      viewId: 'delivery',
      title: 'Delivery & Velocity',
      updatedAt: now,
      widgets: [
        {
          id: 'wd-kpi-pipelines',
          type: 'kpi_active_pipelines',
          title: 'Active Pipelines',
          size: 'sm',
          visible: true,
          order: 0,
        },
        {
          id: 'wd-kpi-passrate',
          type: 'kpi_checkpoint_pass_rate',
          title: 'Checkpoint Pass Rate',
          size: 'sm',
          visible: true,
          order: 1,
        },
        {
          id: 'wd-chart-throughput',
          type: 'chart_throughput_7d',
          title: 'Checkpoints vs Tasks Closed',
          size: 'full',
          visible: true,
          order: 2,
          metricWindow: '7d',
        },
        {
          id: 'wd-list-tasks',
          type: 'list_open_tasks',
          title: 'Open Engineering Tasks',
          size: 'md',
          visible: true,
          order: 3,
        },
        {
          id: 'wd-list-meetings',
          type: 'list_upcoming_meetings',
          title: 'Engineering Reviews & Meetings',
          size: 'md',
          visible: true,
          order: 4,
        },
      ],
    },
    quality: {
      viewId: 'quality',
      title: 'Quality & Gates',
      updatedAt: now,
      widgets: [
        {
          id: 'wq-kpi-passrate',
          type: 'kpi_checkpoint_pass_rate',
          title: 'Gate Pass Rate',
          size: 'sm',
          visible: true,
          order: 0,
        },
        {
          id: 'wq-kpi-decisions',
          type: 'kpi_pending_decisions',
          title: 'Human Escalations',
          size: 'sm',
          visible: true,
          order: 1,
        },
        {
          id: 'wq-chart-gates',
          type: 'chart_gate_breakdown',
          title: 'TQLA Gate Distribution',
          size: 'md',
          visible: true,
          order: 2,
        },
        {
          id: 'wq-list-workflows',
          type: 'list_recent_workflows',
          title: 'Automated Verification Rules',
          size: 'lg',
          visible: true,
          order: 3,
        },
      ],
    },
    pipelines: {
      viewId: 'pipelines',
      title: 'Parallel Pipelines',
      updatedAt: now,
      widgets: [
        {
          id: 'wp-list-pipelines',
          type: 'list_active_pipelines',
          title: 'All Active Twin Pipelines',
          size: 'full',
          visible: true,
          order: 0,
        },
        {
          id: 'wp-list-tasks',
          type: 'list_open_tasks',
          title: 'Linked Execution Tasks',
          size: 'md',
          visible: true,
          order: 1,
        },
        {
          id: 'wp-list-meetings',
          type: 'list_upcoming_meetings',
          title: 'Architecture & Release Rooms',
          size: 'md',
          visible: true,
          order: 2,
        },
      ],
    },
    fleet: {
      viewId: 'fleet',
      title: 'Agent Fleet',
      updatedAt: now,
      widgets: [
        {
          id: 'wf-kpi-cli',
          type: 'kpi_cli_invocations',
          title: 'Total Local CLI Invocations',
          size: 'sm',
          visible: true,
          order: 0,
        },
        {
          id: 'wf-kpi-passrate',
          type: 'kpi_checkpoint_pass_rate',
          title: 'Cross-Model Pass Rate',
          size: 'sm',
          visible: true,
          order: 1,
        },
        {
          id: 'wf-chart-fleet',
          type: 'chart_vendor_fleet',
          title: 'Vendor CLI Throughput & Reliability',
          size: 'full',
          visible: true,
          order: 2,
        },
        {
          id: 'wf-list-workflows',
          type: 'list_recent_workflows',
          title: 'Proactive Fleet Automations',
          size: 'full',
          visible: true,
          order: 3,
        },
      ],
    },
  };
}

export const DEFAULT_THEME_PREFS: WorkspaceThemePrefs = {
  appearance: 'light',
  accent: 'neutral',
  density: 'comfortable',
  updatedAt: new Date(0).toISOString(),
};

export function deriveTaskGroupTitle(
  memberTitles: readonly string[],
  sessionTitle: string,
  fallbackPrompt: string,
): string {
  const cleaned = memberTitles.map(title => title.trim()).filter(Boolean);
  if (cleaned.length === 1) {
    return cleaned[0]!;
  }
  if (cleaned.length >= 2) {
    const prefixes = cleaned
      .map(title => title.split(/[｜|:：—]| - /u)[0]?.trim() ?? '')
      .filter(p => p.length >= 4);
    if (prefixes.length === cleaned.length) {
      const counts = new Map<string, number>();
      for (const prefix of prefixes) {
        counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
      }
      const [topPrefix, topCount] = [...counts.entries()].sort(
        (a, b) => b[1] - a[1],
      )[0]!;
      if (topCount >= Math.max(2, Math.ceil(cleaned.length / 2))) {
        return topPrefix;
      }
    }
  }
  const cleanSession = sessionTitle.trim();
  if (cleanSession) return cleanSession;
  if (cleaned[0]) return cleaned[0];
  const firstClause = fallbackPrompt
    .trim()
    .split(/[。！？!?\n]/u)[0]
    ?.trim();
  return firstClause ? firstClause.slice(0, 42) : '工程任务组';
}

export class WorkspaceSuiteRepository {
  private readonly ctx: StoreContext;
  private seeded = false;

  constructor(ctx: StoreContext) {
    this.ctx = ctx;
  }

  private nowIso(): string {
    return new Date().toISOString();
  }

  ensureSeeded(): void {
    if (this.seeded) return;
    const now = this.nowIso();
    this.ctx.atomic(() => {
      const layoutCount = num(
        this.ctx.db
          .prepare('SELECT COUNT(*) AS c FROM v4_dashboard_layouts')
          .get() as Row,
        'c',
      );
      if (layoutCount === 0) {
        const defaults = buildDefaultDashboardLayouts(now);
        for (const layout of Object.values(defaults)) {
          this.saveDashboardLayout(layout);
        }
      }

      // Previous versions installed the integration catalog as the last step
      // of loading all samples. Preserve that fact even if the user has since
      // deleted or edited individual demo records.
      this.ctx.db
        .prepare(
          `
        INSERT OR IGNORE INTO v4_settings_kv (key, value_json, updated_at)
        SELECT 'workspace_suite_demo_loaded',
          CASE WHEN EXISTS (SELECT 1 FROM v4_app_integrations WHERE id = 'app-github')
            THEN 'true' ELSE 'false' END, ?`,
        )
        .run(now);
      const scan = this.ctx.db
        .prepare(
          `INSERT OR IGNORE INTO v4_settings_kv(key, value_json, updated_at)
        VALUES ('workspace_suite_samples_isolated_v1', 'true', ?)`,
        )
        .run(now);
      if (
        scan.changes &&
        this.ctx.db
          .prepare(
            "SELECT 1 FROM v4_settings_kv WHERE key='workspace_suite_demo_loaded' AND value_json='true'",
          )
          .get()
      ) {
        const reference = new ForgeStore(':memory:');
        try {
          reference.suite.loadDemoWorkspace();
          markLegacyDemoRecords(this.ctx.db, reference.db);
        } finally {
          reference.close();
        }
      }
      this.seedAppCatalog(now);
    });
    this.seeded = true;
  }

  loadDemoWorkspace(): void {
    this.ensureSeeded();
    const now = this.nowIso();
    this.ctx.atomic(() => {
      const loaded = this.ctx.db
        .prepare(
          "SELECT 1 FROM v4_settings_kv WHERE key = 'workspace_suite_demo_loaded' AND value_json = 'true'",
        )
        .get();
      if (loaded) return;
      this.seedInitialWorkspaceData(now);
      this.ctx.db
        .prepare(
          "UPDATE v4_settings_kv SET value_json = 'true', updated_at = ? WHERE key = 'workspace_suite_demo_loaded'",
        )
        .run(now);
    });
  }

  deleteSessionRecords(sessionId: string): void {
    for (const table of [
      'v4_meetings',
      'v4_whiteboards',
      'v4_notes',
      'v4_engineering_tasks',
      'v4_inbox_items',
      'v4_message_threads',
      'v4_workspace_memories',
    ]) {
      this.ctx.db
        .prepare(`DELETE FROM ${table} WHERE session_id = ?`)
        .run(sessionId);
    }
  }

  private seedInitialWorkspaceData(now: string): void {
    const today = now.slice(0, 10);

    // 1. Seed Meetings + Initial Multi-Agent Turns
    const m1Id = 'mtg-arch-review-01';
    this.createMeeting({
      id: m1Id,
      title: 'Twin-Graph Checkpoint Rollback & Spec IR Architecture Review',
      kind: 'architecture_review',
      status: 'live',
      scheduledStart: `${today}T10:00:00.000Z`,
      scheduledEnd: `${today}T10:45:00.000Z`,
      repoLabel: 'Wang-auspicious/Harnessless',
      participants: [
        {
          id: 'p-claude',
          displayName: 'Claude Architect',
          role: 'Architecture Lead',
          vendorBrand: 'anthropic',
          cliId: 'claude',
          modelLabel: 'claude-sonnet-4.5',
        },
        {
          id: 'p-codex',
          displayName: 'Codex Implementer',
          role: 'Core Implementation',
          vendorBrand: 'codex',
          cliId: 'codex',
          modelLabel: 'gpt-5.3-codex',
        },
        {
          id: 'p-pi',
          displayName: 'Pi · DeepSeek Critic',
          role: 'Independent Reviewer',
          vendorBrand: 'deepseek',
          cliId: 'pi',
          modelLabel: 'pi · opencode-go/deepseek-v4.1-flash',
        },
        {
          id: 'p-gemini',
          displayName: 'Gemini QA',
          role: 'Test & Verification',
          vendorBrand: 'gemini',
          cliId: 'gemini',
          modelLabel: 'gemini-2.5-pro',
        },
      ],
      agenda: [
        {
          id: 'ag-1',
          title: 'Lock single-worker checkpoint isolation boundaries',
          done: true,
        },
        {
          id: 'ag-2',
          title: 'Confirm Ghost revision retention & restore edge semantics',
          done: true,
        },
        {
          id: 'ag-3',
          title: 'Agree on deterministic gate commands before release',
          done: false,
        },
      ],
      summaryMarkdown:
        'Aligned on keeping single-executor checkpoint hashes immutable while projecting rolled-back nodes onto a parallel Ghost lane.',
    });

    this.appendMeetingTurn({
      meetingId: m1Id,
      speakerId: 'p-claude',
      speakerName: 'Claude Architect',
      speakerRole: 'Architecture Lead',
      vendorBrand: 'anthropic',
      modelLabel: 'claude-sonnet-4.5',
      kind: 'agent',
      content:
        'Proposing we keep `v4_master_sessions` and `TwinWorkflowGraph` revision numbers strictly monotonic. On rollback, archive superseded nodes as `status: "ghost"` linked via `ghost_branch` edges so postmortems remain lossless.',
      mentionedAgents: ['Codex Implementer', 'Pi · DeepSeek Critic'],
      latencyMs: 640,
      liveCliUsed: false,
    });
    this.appendMeetingTurn({
      meetingId: m1Id,
      speakerId: 'p-codex',
      speakerName: 'Codex Implementer',
      speakerRole: 'Core Implementation',
      vendorBrand: 'codex',
      modelLabel: 'gpt-5.3-codex',
      kind: 'agent',
      content:
        'Agreed. In `TwinGraphView.tsx` we can separate the live horizontal wave spine from the secondary Ghost/Restore lane and render deterministic SHA-256 checkpoint hashes plus file-scope diffs inside the floating inspector.',
      mentionedAgents: ['Gemini QA'],
      latencyMs: 520,
      liveCliUsed: false,
    });
    this.appendMeetingTurn({
      meetingId: m1Id,
      speakerId: 'p-pi',
      speakerName: 'Pi · DeepSeek Critic',
      speakerRole: 'Independent Reviewer',
      vendorBrand: 'deepseek',
      modelLabel: 'pi · opencode-go/deepseek-v4.1-flash',
      kind: 'agent',
      content:
        'Risk check: ensure anti-self-approval stays enforced when a rollback re-opens an already certified phase. Recommend attaching a mandatory cross-model review gate whenever `rollbackHistory.length > 0`.',
      mentionedAgents: [],
      latencyMs: 410,
      liveCliUsed: false,
    });

    this.createMeeting({
      id: 'mtg-pr-triage-02',
      title: 'PR #418 Risk Triage: ConPTY Resize & Multi-Tab Focus',
      kind: 'pr_triage',
      status: 'scheduled',
      scheduledStart: `${today}T14:00:00.000Z`,
      scheduledEnd: `${today}T14:30:00.000Z`,
      repoLabel: 'Wang-auspicious/Harnessless',
      participants: [
        {
          id: 'p-pi-2',
          displayName: 'Pi · DeepSeek Reviewer',
          role: 'Security & Concurrency',
          vendorBrand: 'pi',
          cliId: 'pi',
          modelLabel: 'pi · opencode-go/deepseek-v4.1-flash',
        },
        {
          id: 'p-codex-2',
          displayName: 'Codex Implementer',
          role: 'PTY Runtime',
          vendorBrand: 'codex',
          cliId: 'codex',
          modelLabel: 'gpt-5.3-codex',
        },
      ],
      agenda: [
        {
          id: 'ag-21',
          title: 'Audit Windows ConPTY cleanup on tab close',
          done: false,
        },
        {
          id: 'ag-22',
          title: 'Verify ResizeObserver debounce under rapid splits',
          done: false,
        },
      ],
      summaryMarkdown: '',
    });

    this.createMeeting({
      id: 'mtg-release-03',
      title: 'Release Go / No-Go: Harnessless Workspace Suite v4.3',
      kind: 'release_go_nogo',
      status: 'scheduled',
      scheduledStart: `${today}T16:30:00.000Z`,
      scheduledEnd: `${today}T17:15:00.000Z`,
      repoLabel: 'Wang-auspicious/Harnessless',
      participants: [
        {
          id: 'p-claude-3',
          displayName: 'Claude Release Lead',
          role: 'Release Captain',
          vendorBrand: 'anthropic',
          cliId: 'claude',
          modelLabel: 'claude-opus-4.5',
        },
        {
          id: 'p-gemini-3',
          displayName: 'Gemini QA',
          role: 'E2E Verification',
          vendorBrand: 'gemini',
          cliId: 'gemini',
          modelLabel: 'gemini-2.5-pro',
        },
        {
          id: 'p-opencode-3',
          displayName: 'OpenCode Steward',
          role: 'Infra & Packaging',
          vendorBrand: 'opencode',
          cliId: 'opencode',
          modelLabel: 'opencode/deepseek-v4.1',
        },
      ],
      agenda: [
        {id: 'ag-31', title: 'Verify cold boot latency < 1.0s', done: true},
        {
          id: 'ag-32',
          title: 'Sign off zero console errors in headless Chromium',
          done: false,
        },
      ],
      summaryMarkdown: '',
    });

    // 2. Seed Whiteboards with Live Embedded SE Entity Cards
    this.createWhiteboard({
      id: 'wb-arch-warroom-01',
      title: 'Harnessless Multi-Agent Control Plane Topology',
      template: 'architecture',
      summary:
        'Live architecture board pairing Spec IR contracts, Twin checkpoints, PR diffs, and heterogeneous vendor agents.',
      collaborators: ['anthropic', 'codex', 'deepseek', 'gemini'],
      elements: [
        {
          id: 'el-frame-1',
          kind: 'frame',
          x: 32,
          y: 28,
          width: 320,
          height: 220,
          title: 'Specification & Consensus Layer',
          text: 'Intent → Quantitative Spec IR → Frozen ADR',
          tone: 'neutral',
        },
        {
          id: 'el-sticky-1',
          kind: 'sticky',
          x: 52,
          y: 74,
          width: 132,
          height: 112,
          text: 'Cold start < 1.0s\nZero spawnSync\nZero cmd flash',
          tone: 'blue',
        },
        {
          id: 'el-sticky-2',
          kind: 'sticky',
          x: 198,
          y: 74,
          width: 132,
          height: 112,
          text: 'Anti-self-approval:\nCross-vendor review\nrequired on merge',
          tone: 'green',
        },
        {
          id: 'el-frame-2',
          kind: 'frame',
          x: 382,
          y: 28,
          width: 320,
          height: 220,
          title: 'Single-Worker Twin Execution',
          text: 'Atomic checkpoints + Ghost rollback branch',
          tone: 'slate',
        },
        {
          id: 'el-sticky-3',
          kind: 'sticky',
          x: 402,
          y: 74,
          width: 280,
          height: 112,
          text: 'Each checkpoint writes an immutable git tree hash.\nRollback preserves Ghost nodes for audit & diff.',
          tone: 'amber',
        },
      ],
      embeddedEntities: [
        {
          id: 'ent-spec-1',
          entityType: 'spec_ir',
          entityId: 'spec-ir-core',
          title: 'Spec IR · Multi-Agent Workspace Suite',
          subtitle: 'rev 4 · 11 SQLite tables · REST closed-loop',
          status: 'Frozen',
          vendorBrand: 'anthropic',
          x: 736,
          y: 28,
          width: 268,
        },
        {
          id: 'ent-cp-1',
          entityType: 'twin_checkpoint',
          entityId: 'cp-wave-2',
          title: 'CP-2 · Twin Graph Wave Topology',
          subtitle: 'sha:ba4e57c · ctx 34% · 12/12 checks passed',
          status: 'Passed',
          vendorBrand: 'pi',
          x: 736,
          y: 132,
          width: 268,
        },
        {
          id: 'ent-pr-1',
          entityType: 'pr_diff',
          entityId: 'pr-418',
          title: 'PR #418 · Native ConPTY + Tab Persistence',
          subtitle: '+412 / -84 lines · reviewer: DeepSeek Critic',
          status: 'In Review',
          vendorBrand: 'deepseek',
          x: 736,
          y: 236,
          width: 268,
        },
        {
          id: 'ent-dec-1',
          entityType: 'meeting_decision',
          entityId: m1Id,
          title: 'ADR-014 · Immutable Ghost Rollback Lane',
          subtitle: 'Ratified in Architecture Review · 4 models',
          status: 'Approved',
          vendorBrand: 'codex',
          x: 32,
          y: 274,
          width: 320,
        },
      ],
    });

    this.createWhiteboard({
      id: 'wb-incident-02',
      title: 'Incident Postmortem: Windows PTY Pipe Inheritance Hang',
      template: 'postmortem',
      summary:
        'Root-cause timeline and detached-spawn fix verification for background worker tasks.',
      collaborators: ['codex', 'deepseek', 'gemini'],
      elements: [
        {
          id: 'el-pm-1',
          kind: 'sticky',
          x: 40,
          y: 44,
          width: 220,
          height: 118,
          text: 'Symptom: Background task stuck at Empty log after PowerShell Start-Process.',
          tone: 'amber',
        },
        {
          id: 'el-pm-2',
          kind: 'sticky',
          x: 288,
          y: 44,
          width: 220,
          height: 118,
          text: 'Fix: Node detached spawn with stdio: ignore + unref() and hard timeout guard.',
          tone: 'green',
        },
      ],
      embeddedEntities: [
        {
          id: 'ent-task-pm',
          entityType: 'task',
          entityId: 'task-eng-03',
          title: 'Harden PTY teardown on Windows Electron exit',
          subtitle: 'Owner: Codex · High priority',
          status: 'In Review',
          vendorBrand: 'codex',
          x: 540,
          y: 44,
          width: 264,
        },
      ],
    });

    // 3. Seed Notes & Formal Documents
    this.createNote({
      id: 'note-adr-014',
      meetingId: m1Id,
      kind: 'adr',
      docFormat: 'spec',
      title:
        'ADR-014: Single-Worker Twin Checkpoints with Lossless Ghost Rollback',
      contentMarkdown:
        '# ADR-014: Single-Worker Twin Checkpoints\n\n## Context\nSpawning separate stateless agents per micro-task causes context thrash and inconsistent file edits.\n\n## Decision\n- A single persistent worker traverses atomic checkpoints grouped inside Phase Waves.\n- Rolling back to checkpoint `CP-k` preserves superseded nodes on a parallel Ghost lane.\n- Cross-vendor reviewer (`pi · opencode-go/deepseek-v4.1-flash`) audits any re-opened phase.\n\n## Verification\n- `npm run typecheck`\n- `node --experimental-strip-types --test verify/twin-checkpoint-engine.verify.ts`',
      authorName: 'Claude Architect',
      vendorBrand: 'anthropic',
      workflowLabel: 'Harnessless Core v4',
      tags: ['ADR', 'Twin-Graph', 'Architecture'],
      pinned: true,
      fileSizeLabel: '12 KB',
    });

    this.createNote({
      id: 'note-minutes-01',
      meetingId: m1Id,
      kind: 'meeting_minutes',
      docFormat: 'markdown',
      title: 'Architecture Review · Minutes & Action Items',
      contentMarkdown:
        '# Architecture Review Minutes\n\n**Participants:** Claude Architect, Codex Implementer, Pi · DeepSeek Critic, Gemini QA\n\n## Decisions\n1. Horizontal Wave DAG is the default Twin Graph topology.\n2. Every UI surface displays real model vendor logos rather than synthetic gradients.\n\n## Action Items\n- [ ] Wire live SQLite persistence for Dashboard custom layouts\n- [ ] Enforce cross-model review workflow trigger on PR changes',
      authorName: 'Pi · DeepSeek Critic',
      vendorBrand: 'deepseek',
      workflowLabel: 'Harnessless Core v4',
      tags: ['Minutes', 'Review'],
      pinned: false,
      fileSizeLabel: '8 KB',
    });

    this.createNote({
      id: 'doc-spec-suite',
      kind: 'document',
      docFormat: 'pdf',
      title: 'Harnessless SE Workspace Suite — API & Schema Contract v4.3',
      contentMarkdown:
        '# API & Schema Contract v4.3\n\nCovers 11 SQLite tables and REST endpoints for Dashboard, Meetings, Whiteboards, Notes, Tasks, Workflows, Inbox, Messages, Memory, App Library, and Live Themes.',
      authorName: 'OpenAI Codex',
      vendorBrand: 'codex',
      workflowLabel: 'Workspace Suite',
      tags: ['Spec', 'API', 'SQLite'],
      pinned: true,
      fileSizeLabel: '148 KB',
    });

    this.createNote({
      id: 'doc-bench-perf',
      kind: 'document',
      docFormat: 'sheet',
      title: 'Cold-Start & Local CLI Latency Benchmark Matrix (Q4)',
      contentMarkdown:
        '# Latency Matrix\n\n| Metric | Before | After (Current) |\n| --- | --- | --- |\n| Cold Boot | 17,400 ms | 620 ms |\n| CLI Discovery | 4,100 ms (blocking) | 42 ms (async cache) |\n| ConPTY Attach | 310 ms | 68 ms |',
      authorName: 'Gemini QA',
      vendorBrand: 'gemini',
      workflowLabel: 'Startup Performance',
      tags: ['Benchmark', 'Perf'],
      pinned: false,
      fileSizeLabel: '64 KB',
    });

    // 4. Seed Engineering Tasks
    this.createTask({
      id: 'task-eng-01',
      title: 'Implement SQLite persistence for customizable Dashboard layouts',
      description:
        'Persist widget order, visibility, size, and metric windows per Dashboard perspective via GET/PUT /api/v4/dashboard/layout.',
      status: 'open',
      priority: 'high',
      assigneeName: 'OpenAI Codex',
      assigneeVendor: 'codex',
      linkedEntityType: 'workflow',
      linkedEntityId: 'wf-suite-core',
      linkedEntityLabel: 'Workspace Suite',
      repoLabel: 'Wang-auspicious/Harnessless',
      dueLabel: 'Today',
    });

    this.createTask({
      id: 'task-eng-02',
      title: 'Add heterogeneous cross-model PR audit gate on rollback reopen',
      description:
        'Ensure DeepSeek Critic independently audits any Twin checkpoint phase reopened after a rollback event.',
      status: 'in_review',
      priority: 'urgent',
      assigneeName: 'Pi · DeepSeek',
      assigneeVendor: 'deepseek',
      linkedEntityType: 'checkpoint',
      linkedEntityId: 'cp-wave-2',
      linkedEntityLabel: 'CP-2 · Twin Graph',
      repoLabel: 'Wang-auspicious/Harnessless',
      dueLabel: 'Today',
    });

    this.createTask({
      id: 'task-eng-03',
      title: 'Harden ConPTY teardown on Windows Electron exit',
      description:
        'Verify zero orphaned child shells when closing multi-tab terminal workspaces.',
      status: 'blocked',
      priority: 'high',
      assigneeName: 'Claude Code',
      assigneeVendor: 'claude-code',
      linkedEntityType: 'whiteboard',
      linkedEntityId: 'wb-incident-02',
      linkedEntityLabel: 'WB · PTY Postmortem',
      repoLabel: 'Wang-auspicious/Harnessless',
      dueLabel: 'Tomorrow',
    });

    this.createTask({
      id: 'task-eng-04',
      title:
        'Run headless Chromium visual regression across all 7 workspace views',
      description:
        'Capture screenshots of Dashboard Edit Mode, Meetings Room, Whiteboards, Twin Graph, Tasks Kanban, Workflows, and Themes modal with zero console errors.',
      status: 'open',
      priority: 'medium',
      assigneeName: 'Gemini QA',
      assigneeVendor: 'gemini',
      linkedEntityType: 'meeting',
      linkedEntityId: 'mtg-release-03',
      linkedEntityLabel: 'Release Go / No-Go',
      repoLabel: 'Wang-auspicious/Harnessless',
      dueLabel: 'This week',
    });

    this.createTask({
      id: 'task-eng-05',
      title: 'Eliminate synchronous CLI discovery blocking cold startup',
      description:
        'Replaced spawnSync with non-blocking async binary probes and cached model registry.',
      status: 'done',
      priority: 'high',
      assigneeName: 'OpenCode Steward',
      assigneeVendor: 'opencode',
      linkedEntityType: 'repo',
      linkedEntityId: 'repo-harnessless',
      linkedEntityLabel: 'cd6f028',
      repoLabel: 'Wang-auspicious/Harnessless',
      dueLabel: 'Completed',
    });

    // 5. Seed Automation Workflows
    this.createWorkflow({
      id: 'auto-pr-cross-review',
      name: 'Heterogeneous PR Cross-Model Review',
      description:
        'When a PR diff lands, automatically assign an independent vendor model (DeepSeek / Claude) to run an anti-self-approval audit and notify Inbox.',
      triggerType: 'pr_changed',
      triggerExpr: 'github.pull_request.synchronize',
      scheduleLabel: 'When it happens',
      steps: [
        {
          kind: 'cross_review',
          label: 'DeepSeek Independent Audit',
          vendorBrand: 'deepseek',
        },
        {
          kind: 'notify_inbox',
          label: 'Post Verdict to Reviews Inbox',
          vendorBrand: 'pi',
        },
      ],
      enabled: true,
    });

    this.createWorkflow({
      id: 'auto-test-fail-incident',
      name: 'CI Failure → Incident Triage Meeting',
      description:
        'When deterministic verification tests fail on main, spin up an Incident Postmortem meeting room with Codex + Gemini and file an escalation in Inbox.',
      triggerType: 'test_failed',
      triggerExpr: 'ci.gate.failed (verify:gates)',
      scheduleLabel: 'When it happens',
      steps: [
        {
          kind: 'create_meeting',
          label: 'Open Incident Triage Room',
          vendorBrand: 'anthropic',
        },
        {
          kind: 'create_task',
          label: 'Create Urgent Fix Task',
          vendorBrand: 'codex',
        },
        {
          kind: 'notify_inbox',
          label: 'Escalate to CI & Tests Inbox',
          vendorBrand: 'gemini',
        },
      ],
      enabled: true,
    });

    this.createWorkflow({
      id: 'auto-cp-memory-archive',
      name: 'Checkpoint Sealed → Archive Engineering Memory',
      description:
        'Whenever a Twin Checkpoint passes all gates, distill its verified contract and SHA hash into the vendor-agent Memory library.',
      triggerType: 'checkpoint_passed',
      triggerExpr: 'twin.checkpoint.sealed',
      scheduleLabel: 'When it happens',
      steps: [
        {
          kind: 'archive_memory',
          label: 'Distill into Memory Archive',
          vendorBrand: 'pi',
        },
      ],
      enabled: true,
    });

    this.createWorkflow({
      id: 'auto-nightly-spec-drift',
      name: 'Nightly Spec-vs-Code Drift Scan',
      description:
        'Scan frozen Spec IR contracts against recent commits daily at 08:30 and flag terminology or boundary drift.',
      triggerType: 'schedule',
      triggerExpr: 'cron(30 8 * * *)',
      scheduleLabel: 'Daily 08:30',
      steps: [
        {
          kind: 'cross_review',
          label: 'Claude Spec Drift Audit',
          vendorBrand: 'anthropic',
        },
        {
          kind: 'notify_inbox',
          label: 'Report Drift in Inbox',
          vendorBrand: 'anthropic',
        },
      ],
      enabled: false,
    });

    // 6. Seed Categorized Inbox Items
    this.createInboxItem({
      id: 'inb-01',
      category: 'approvals',
      severity: 'high',
      title: 'Approve ADR-014 Ghost Rollback Schema Migration',
      body: 'Claude Architect and Codex Implementer reached quorum on immutable Ghost checkpoint retention. Needs final human sign-off before release tag.',
      sourceLabel: 'Twin-Graph · CP-2',
      vendorBrand: 'anthropic',
      entityType: 'meeting',
      entityId: m1Id,
    });
    this.createInboxItem({
      id: 'inb-02',
      category: 'reviews',
      severity: 'high',
      title: 'PR #418 requires independent cross-model review sign-off',
      body: 'ConPTY multi-tab resize handler passed unit tests; DeepSeek Critic flagged one edge case on rapid window minimize.',
      sourceLabel: 'GitHub PR #418',
      vendorBrand: 'deepseek',
      entityType: 'task',
      entityId: 'task-eng-02',
    });
    this.createInboxItem({
      id: 'inb-03',
      category: 'ci_tests',
      severity: 'normal',
      title: 'Cold-start budget verified at 620ms (target < 1000ms)',
      body: 'Async local CLI discovery reduced boot time by 96.4%. Zero cmd.exe flash detected on Windows 11.',
      sourceLabel: 'verify:gates',
      vendorBrand: 'gemini',
      entityType: 'note',
      entityId: 'doc-bench-perf',
    });
    this.createInboxItem({
      id: 'inb-04',
      category: 'meetings',
      severity: 'normal',
      title: 'Live now: Twin-Graph Checkpoint Rollback Architecture Review',
      body: '4 vendor agents are active in the room with 1 open agenda item remaining.',
      sourceLabel: 'Meetings',
      vendorBrand: 'pi',
      entityType: 'meeting',
      entityId: m1Id,
    });
    this.createInboxItem({
      id: 'inb-05',
      category: 'escalations',
      severity: 'critical',
      title: 'Task blocked: ConPTY teardown on Windows Electron exit',
      body: 'Claude Code reported an intermittent handle lock when closing 3+ concurrent PTY tabs.',
      sourceLabel: 'Tasks · Blocked',
      vendorBrand: 'claude-code',
      entityType: 'task',
      entityId: 'task-eng-03',
    });

    // 7. Seed Threaded Engineering Messages
    const th1 = this.createMessageThread({
      id: 'msg-thread-01',
      title: 'Spec IR Contract Alignment · Workspace Suite API',
      channelTag: 'architecture',
      workflowLabel: 'Harnessless v4.3',
      specLabel: 'ADR-014',
      participants: ['anthropic', 'codex', 'deepseek'],
      initialMessage: {
        authorName: 'Claude Architect',
        authorKind: 'agent',
        vendorBrand: 'anthropic',
        modelLabel: 'claude-sonnet-4.5',
        content:
          'Locked the 11 SQLite table definitions for Dashboard, Meetings, Whiteboards, Notes, Tasks, Workflows, Inbox, Messages, Memories, and Apps. Ready for Codex to wire the REST endpoints.',
      },
    });
    this.appendMessageToThread(th1.id, {
      authorName: 'OpenAI Codex',
      authorKind: 'agent',
      vendorBrand: 'codex',
      modelLabel: 'gpt-5.3-codex',
      content:
        'Endpoints mounted under `/api/v4/*` with full persistence and deterministic fallback when local CLIs are offline. Want me to convert the remaining verification items into Tasks?',
    });

    this.createMessageThread({
      id: 'msg-thread-02',
      title: 'UI Design Review · Zero Purple Gradient & Vendor Icons',
      channelTag: 'design-review',
      workflowLabel: 'Accordee Craft',
      specLabel: 'Design System',
      participants: ['pi', 'gemini'],
      initialMessage: {
        authorName: 'Gemini QA',
        authorKind: 'agent',
        vendorBrand: 'gemini',
        modelLabel: 'gemini-2.5-pro',
        content:
          'Verified zero `#d97757` terracotta and zero synthetic purple gradients across CSS tokens. All avatars now resolve cleanly through `AgentBrandIcon` vendor SVGs.',
      },
    });

    // 8. Seed Vendor-Agent Memories
    this.createMemory({
      id: 'mem-01',
      agentName: 'Claude Architect',
      vendorBrand: 'anthropic',
      kind: 'rule',
      title: 'Anti-Self-Approval Mandate',
      summary:
        'No model vendor may certify its own code changes. Every PR or reopened Twin checkpoint phase must be reviewed by a distinct vendor model.',
      pinned: true,
    });
    this.createMemory({
      id: 'mem-02',
      agentName: 'OpenAI Codex',
      vendorBrand: 'codex',
      kind: 'architecture',
      title: 'Zero Blocking spawnSync on Cold Startup',
      summary:
        'Local CLI probing must run asynchronously via non-blocking execFile and cached snapshots to keep Electron cold boot under 1 second on Windows.',
      pinned: true,
    });
    this.createMemory({
      id: 'mem-03',
      agentName: 'Pi · DeepSeek',
      vendorBrand: 'deepseek',
      kind: 'checkpoint',
      title: 'Default Ready Local CLI: pi · opencode-go/deepseek-v4.1-flash',
      summary:
        'Confirmed fast headless print invocation via local `pi` CLI session with zero manual API key setup required.',
      pinned: false,
    });
    this.createMemory({
      id: 'mem-04',
      agentName: 'Gemini QA',
      vendorBrand: 'gemini',
      kind: 'incident',
      title: 'Avoid PowerShell Start-Process Pipe Inheritance',
      summary:
        'Always launch detached daemons with Node stdio: ignore + unref() so background tasks receive EOF cleanly.',
      pinned: false,
    });
  }

  private seedAppCatalog(now: string): void {
    const defaultApps: Pick<
      AppIntegrationRecord,
      'id' | 'name' | 'category' | 'iconKey' | 'description' | 'essential'
    >[] = [
      {
        id: 'app-github',
        name: 'GitHub',
        category: 'vcs',
        iconKey: 'github',
        description:
          'Sync PR diffs, branch protection checks, commit statuses, and review threads.',
        essential: true,
      },
      {
        id: 'app-linear',
        name: 'Linear',
        category: 'issues',
        iconKey: 'linear',
        description:
          'Bi-directional sync between Engineering Tasks, cycles, and Linear issue states.',
        essential: true,
      },
      {
        id: 'app-slack',
        name: 'Slack',
        category: 'comms',
        iconKey: 'slack',
        description:
          'Route Escalation Inbox alerts, meeting digests, and CI verdicts to engineering channels.',
        essential: false,
      },
      {
        id: 'app-figma',
        name: 'Figma',
        category: 'design',
        iconKey: 'figma',
        description:
          'Embed design frames directly onto Engineering Whiteboards and link UI specs.',
        essential: false,
      },
      {
        id: 'app-vscode',
        name: 'VS Code',
        category: 'ide',
        iconKey: 'vscode',
        description:
          'Open isolated Git worktrees and jump straight to checkpoint diff lines.',
        essential: true,
      },
      {
        id: 'app-cursor',
        name: 'Cursor',
        category: 'ide',
        iconKey: 'cursor',
        description:
          'Launch worktrees in Cursor IDE or delegate composer sessions via local CLI.',
        essential: false,
      },
      {
        id: 'app-antigravity',
        name: 'Antigravity',
        category: 'cli',
        iconKey: 'antigravity',
        description:
          'Native multi-agent orchestration bridge and browser verification runtime.',
        essential: true,
      },
      {
        id: 'app-mcp-sqlite',
        name: 'SQLite & Schema MCP',
        category: 'mcp',
        iconKey: 'pi',
        description:
          'Read-only schema introspection and query explain plans for architecture reviews.',
        essential: false,
      },
      {
        id: 'app-mcp-playwright',
        name: 'Playwright Visual QA MCP',
        category: 'mcp',
        iconKey: 'gemini',
        description:
          'Automated headless Chromium screenshot diffs and console error audits.',
        essential: false,
      },
    ];

    for (const app of defaultApps) {
      this.ctx.db
        .prepare(
          `INSERT OR IGNORE INTO v4_app_integrations
           (id, name, category, icon_key, description, connected, essential, config_summary, status_text, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          app.id,
          app.name,
          app.category,
          app.iconKey,
          app.description,
          0,
          app.essential ? 1 : 0,
          '',
          'Not configured',
          now,
        );
    }
  }

  /* --------------------------- Dashboard Layouts -------------------------- */

  listDashboardLayouts(): DashboardViewLayout[] {
    this.ensureSeeded();
    const rows = this.ctx.db
      .prepare('SELECT * FROM v4_dashboard_layouts ORDER BY view_id ASC')
      .all() as Row[];
    return rows.map(r => ({
      viewId: str(r, 'view_id') as DashboardPerspectiveId,
      title: str(r, 'title'),
      widgets: parseJson<DashboardWidgetConfig[]>(str(r, 'widgets_json'), []),
      updatedAt: str(r, 'updated_at'),
    }));
  }

  saveDashboardLayout(layout: DashboardViewLayout): DashboardViewLayout {
    const now = this.nowIso();
    const normalized: DashboardViewLayout = {
      ...layout,
      widgets: [...layout.widgets]
        .sort((a, b) => a.order - b.order)
        .map((w, idx) => ({...w, order: idx})),
      updatedAt: now,
    };
    this.ctx.db
      .prepare(
        `INSERT INTO v4_dashboard_layouts (view_id, title, widgets_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(view_id) DO UPDATE SET
           title = excluded.title,
           widgets_json = excluded.widgets_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        normalized.viewId,
        normalized.title,
        JSON.stringify(normalized.widgets),
        now,
      );
    return normalized;
  }

  resetDashboardLayouts(): DashboardViewLayout[] {
    const now = this.nowIso();
    const defaults = buildDefaultDashboardLayouts(now);
    for (const layout of Object.values(defaults)) {
      this.saveDashboardLayout(layout);
    }
    return this.listDashboardLayouts();
  }

  /* ------------------------------- Meetings ------------------------------- */

  private mapMeeting(r: Row): MeetingRecord {
    return {
      id: str(r, 'id'),
      sessionId: optStr(r, 'session_id'),
      title: str(r, 'title'),
      kind: str(r, 'kind') as MeetingKind,
      status: str(r, 'status') as MeetingStatus,
      scheduledStart: str(r, 'scheduled_start'),
      scheduledEnd: str(r, 'scheduled_end'),
      repoLabel: str(r, 'repo_label'),
      participants: parseJson<MeetingParticipant[]>(
        str(r, 'participants_json'),
        [],
      ),
      agenda: parseJson<MeetingAgendaItem[]>(str(r, 'agenda_json'), []),
      summaryMarkdown: str(r, 'summary_markdown'),
      linkedNoteId: optStr(r, 'linked_note_id'),
      linkedAdrNoteId: optStr(r, 'linked_adr_note_id'),
      linkedTaskIds: parseJson<string[]>(str(r, 'linked_task_ids_json'), []),
      createdAt: str(r, 'created_at'),
      updatedAt: str(r, 'updated_at'),
    };
  }

  private mapMeetingTurn(r: Row): MeetingTurnRecord {
    return {
      id: str(r, 'id'),
      meetingId: str(r, 'meeting_id'),
      seq: num(r, 'seq'),
      speakerId: str(r, 'speaker_id'),
      speakerName: str(r, 'speaker_name'),
      speakerRole: str(r, 'speaker_role'),
      vendorBrand: str(r, 'vendor_brand') as VendorBrandId,
      modelLabel: str(r, 'model_label'),
      kind: str(r, 'kind') as MeetingTurnRecord['kind'],
      content: str(r, 'content'),
      mentionedAgents: parseJson<string[]>(str(r, 'mentioned_agents_json'), []),
      latencyMs: num(r, 'latency_ms'),
      liveCliUsed: bool(r, 'live_cli_used'),
      createdAt: str(r, 'created_at'),
    };
  }

  listMeetings(): MeetingRecord[] {
    this.ensureSeeded();
    const rows = this.ctx.db
      .prepare(
        "SELECT * FROM v4_meetings WHERE id NOT IN (SELECT record_id FROM v4_suite_legacy_samples WHERE table_name='v4_meetings') ORDER BY scheduled_start ASC, updated_at DESC",
      )
      .all() as Row[];
    return rows.map(r => this.mapMeeting(r));
  }

  getMeetingDetail(id: string): MeetingDetailPayload | null {
    this.ensureSeeded();
    const row = this.ctx.db
      .prepare('SELECT * FROM v4_meetings WHERE id = ?')
      .get(id) as Row | undefined;
    if (!row) return null;
    const turns = (
      this.ctx.db
        .prepare(
          'SELECT * FROM v4_meeting_turns WHERE meeting_id = ? ORDER BY seq ASC',
        )
        .all(id) as Row[]
    ).map(r => this.mapMeetingTurn(r));
    return {meeting: this.mapMeeting(row), turns};
  }

  getMeetingOutputs(meeting: MeetingRecord): MeetingOutputs {
    const notes = this.ctx.db
      .prepare(
        "SELECT * FROM v4_notes WHERE meeting_id = ? AND (id IN (?, ?) OR kind IN ('meeting_minutes', 'adr')) ORDER BY created_at, id",
      )
      .all(meeting.id, meeting.linkedNoteId, meeting.linkedAdrNoteId) as Row[];
    const minutes =
      notes.find(row => str(row, 'id') === meeting.linkedNoteId) ??
      notes.find(row => str(row, 'kind') === 'meeting_minutes');
    const adr =
      notes.find(row => str(row, 'id') === meeting.linkedAdrNoteId) ??
      notes.find(row => str(row, 'kind') === 'adr' && row !== minutes);
    const linked = this.ctx.db
      .prepare(
        "SELECT * FROM v4_engineering_tasks WHERE linked_entity_type = 'meeting' AND linked_entity_id = ? ORDER BY created_at, id",
      )
      .all(meeting.id) as Row[];
    const tasks = new Map<string, EngineeringTaskRecord>();
    for (const id of meeting.linkedTaskIds) {
      const task = this.getTask(id);
      if (task) tasks.set(id, task);
    }
    for (const row of linked) {
      const task = this.mapTask(row);
      tasks.set(task.id, task);
    }
    return {
      note: minutes ? this.mapNote(minutes) : null,
      adrNote: adr ? this.mapNote(adr) : null,
      tasks: [...tasks.values()],
    };
  }

  createMeeting(input: {
    id?: string;
    sessionId?: string | null;
    title: string;
    kind: MeetingKind;
    status?: MeetingStatus;
    scheduledStart?: string;
    scheduledEnd?: string;
    repoLabel?: string;
    participants: readonly MeetingParticipant[];
    agenda?: readonly MeetingAgendaItem[];
    summaryMarkdown?: string;
  }): MeetingRecord {
    const now = this.nowIso();
    const id = input.id ?? `mtg-${randomUUID().slice(0, 8)}`;
    const start = input.scheduledStart ?? now;
    const end =
      input.scheduledEnd ??
      new Date(Date.parse(start) + 45 * 60 * 1000).toISOString();
    this.ctx.db
      .prepare(
        `INSERT INTO v4_meetings
         (id, session_id, title, kind, status, scheduled_start, scheduled_end, repo_label,
          participants_json, agenda_json, summary_markdown, linked_note_id, linked_task_ids_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '[]', ?, ?)`,
      )
      .run(
        id,
        input.sessionId ?? null,
        input.title,
        input.kind,
        input.status ?? 'scheduled',
        start,
        end,
        input.repoLabel ?? 'Wang-auspicious/Harnessless',
        JSON.stringify(input.participants),
        JSON.stringify(input.agenda ?? []),
        input.summaryMarkdown ?? '',
        now,
        now,
      );
    return this.getMeetingDetail(id)!.meeting;
  }

  updateMeeting(
    id: string,
    patch: Partial<{
      title: string;
      status: MeetingStatus;
      agenda: readonly MeetingAgendaItem[];
      participants: readonly MeetingParticipant[];
      scheduledStart: string;
      scheduledEnd: string;
      summaryMarkdown: string;
      linkedNoteId: string | null;
      linkedAdrNoteId: string | null;
      linkedTaskIds: readonly string[];
    }>,
  ): MeetingRecord | null {
    const existing = this.getMeetingDetail(id)?.meeting;
    if (!existing) return null;
    const now = this.nowIso();
    this.ctx.db
      .prepare(
        `UPDATE v4_meetings
         SET title = ?, status = ?, agenda_json = ?, participants_json = ?, scheduled_start = ?, scheduled_end = ?,
             summary_markdown = ?, linked_note_id = ?, linked_adr_note_id = ?, linked_task_ids_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.title ?? existing.title,
        patch.status ?? existing.status,
        JSON.stringify(patch.agenda ?? existing.agenda),
        JSON.stringify(patch.participants ?? existing.participants),
        patch.scheduledStart ?? existing.scheduledStart,
        patch.scheduledEnd ?? existing.scheduledEnd,
        patch.summaryMarkdown ?? existing.summaryMarkdown,
        patch.linkedNoteId !== undefined
          ? patch.linkedNoteId
          : existing.linkedNoteId,
        patch.linkedAdrNoteId !== undefined
          ? patch.linkedAdrNoteId
          : existing.linkedAdrNoteId,
        JSON.stringify(patch.linkedTaskIds ?? existing.linkedTaskIds),
        now,
        id,
      );
    return this.getMeetingDetail(id)?.meeting ?? null;
  }

  deleteMeeting(id: string): boolean {
    const res = this.ctx.db
      .prepare('DELETE FROM v4_meetings WHERE id = ?')
      .run(id);
    return Number(res.changes) > 0;
  }

  appendMeetingTurn(input: {
    meetingId: string;
    speakerId: string;
    speakerName: string;
    speakerRole: string;
    vendorBrand: VendorBrandId;
    modelLabel: string;
    kind: MeetingTurnRecord['kind'];
    content: string;
    mentionedAgents?: readonly string[];
    latencyMs?: number;
    liveCliUsed?: boolean;
  }): MeetingTurnRecord {
    const now = this.nowIso();
    const maxRow = this.ctx.db
      .prepare(
        'SELECT COALESCE(MAX(seq), 0) AS m FROM v4_meeting_turns WHERE meeting_id = ?',
      )
      .get(input.meetingId) as Row;
    const seq = num(maxRow, 'm') + 1;
    const id = `mturn-${randomUUID().slice(0, 8)}`;
    this.ctx.db
      .prepare(
        `INSERT INTO v4_meeting_turns
         (id, meeting_id, seq, speaker_id, speaker_name, speaker_role, vendor_brand,
          model_label, kind, content, mentioned_agents_json, latency_ms, live_cli_used, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.meetingId,
        seq,
        input.speakerId,
        input.speakerName,
        input.speakerRole,
        input.vendorBrand,
        input.modelLabel,
        input.kind,
        input.content,
        JSON.stringify(input.mentionedAgents ?? []),
        input.latencyMs ?? 0,
        input.liveCliUsed ? 1 : 0,
        now,
      );
    this.ctx.db
      .prepare('UPDATE v4_meetings SET updated_at = ? WHERE id = ?')
      .run(now, input.meetingId);
    const row = this.ctx.db
      .prepare('SELECT * FROM v4_meeting_turns WHERE id = ?')
      .get(id) as Row;
    return this.mapMeetingTurn(row);
  }

  /* ------------------------------ Whiteboards ----------------------------- */

  private mapWhiteboard(r: Row): WhiteboardRecord {
    return {
      id: str(r, 'id'),
      sessionId: optStr(r, 'session_id'),
      title: str(r, 'title'),
      template: str(r, 'template') as WhiteboardTemplate,
      summary: str(r, 'summary'),
      collaborators: parseJson<VendorBrandId[]>(
        str(r, 'collaborators_json'),
        [],
      ),
      elements: parseJson<WhiteboardElement[]>(str(r, 'elements_json'), []),
      embeddedEntities: parseJson<WhiteboardEmbeddedEntity[]>(
        str(r, 'embedded_entities_json'),
        [],
      ),
      excalidrawJson: optStr(r, 'excalidraw_json'),
      createdAt: str(r, 'created_at'),
      updatedAt: str(r, 'updated_at'),
    };
  }

  listWhiteboards(): WhiteboardRecord[] {
    this.ensureSeeded();
    const rows = this.ctx.db
      .prepare(
        "SELECT * FROM v4_whiteboards WHERE id NOT IN (SELECT record_id FROM v4_suite_legacy_samples WHERE table_name='v4_whiteboards') ORDER BY updated_at DESC",
      )
      .all() as Row[];
    return rows.map(r => this.mapWhiteboard(r));
  }

  getWhiteboard(id: string): WhiteboardRecord | null {
    this.ensureSeeded();
    const row = this.ctx.db
      .prepare('SELECT * FROM v4_whiteboards WHERE id = ?')
      .get(id) as Row | undefined;
    return row ? this.mapWhiteboard(row) : null;
  }

  createWhiteboard(input: {
    id?: string;
    sessionId?: string | null;
    title: string;
    template?: WhiteboardTemplate;
    summary?: string;
    collaborators?: readonly VendorBrandId[];
    elements?: readonly WhiteboardElement[];
    embeddedEntities?: readonly WhiteboardEmbeddedEntity[];
    excalidrawJson?: string | null;
  }): WhiteboardRecord {
    const now = this.nowIso();
    const id = input.id ?? `wb-${randomUUID().slice(0, 8)}`;
    this.ctx.db
      .prepare(
        `INSERT INTO v4_whiteboards
         (id, session_id, title, template, summary, collaborators_json, elements_json, embedded_entities_json, excalidraw_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.sessionId ?? null,
        input.title,
        input.template ?? 'architecture',
        input.summary ?? '',
        JSON.stringify(input.collaborators ?? ['anthropic', 'codex', 'pi']),
        JSON.stringify(input.elements ?? []),
        JSON.stringify(input.embeddedEntities ?? []),
        input.excalidrawJson ?? null,
        now,
        now,
      );
    return this.getWhiteboard(id)!;
  }

  updateWhiteboard(
    id: string,
    patch: Partial<{
      title: string;
      summary: string;
      collaborators: readonly VendorBrandId[];
      elements: readonly WhiteboardElement[];
      embeddedEntities: readonly WhiteboardEmbeddedEntity[];
      excalidrawJson: string | null;
    }>,
  ): WhiteboardRecord | null {
    const existing = this.getWhiteboard(id);
    if (!existing) return null;
    const now = new Date(
      Math.max(Date.now(), Date.parse(existing.updatedAt) + 1),
    ).toISOString();
    this.ctx.db
      .prepare(
        `UPDATE v4_whiteboards
         SET title = ?, summary = ?, collaborators_json = ?, elements_json = ?,
             embedded_entities_json = ?, excalidraw_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.title ?? existing.title,
        patch.summary ?? existing.summary,
        JSON.stringify(patch.collaborators ?? existing.collaborators),
        JSON.stringify(patch.elements ?? existing.elements),
        JSON.stringify(patch.embeddedEntities ?? existing.embeddedEntities),
        patch.excalidrawJson !== undefined
          ? patch.excalidrawJson
          : existing.excalidrawJson,
        now,
        id,
      );
    return this.getWhiteboard(id);
  }

  deleteWhiteboard(id: string): boolean {
    const res = this.ctx.db
      .prepare('DELETE FROM v4_whiteboards WHERE id = ?')
      .run(id);
    return Number(res.changes) > 0;
  }

  /* --------------------------- Notes & Documents -------------------------- */

  private mapNote(r: Row): WorkspaceNoteRecord {
    return {
      id: str(r, 'id'),
      sessionId: optStr(r, 'session_id'),
      meetingId: optStr(r, 'meeting_id'),
      kind: str(r, 'kind') as NoteKind,
      docFormat: str(r, 'doc_format') as DocumentFormat,
      title: str(r, 'title'),
      contentMarkdown: str(r, 'content_markdown'),
      authorName: str(r, 'author_name'),
      vendorBrand: str(r, 'vendor_brand') as VendorBrandId,
      workflowLabel: str(r, 'workflow_label'),
      tags: parseJson<string[]>(str(r, 'tags_json'), []),
      pinned: bool(r, 'pinned'),
      fileSizeLabel: str(r, 'file_size_label'),
      createdAt: str(r, 'created_at'),
      updatedAt: str(r, 'updated_at'),
    };
  }

  listNotes(filter?: {kind?: NoteKind; q?: string}): WorkspaceNoteRecord[] {
    this.ensureSeeded();
    const rows = this.ctx.db
      .prepare(
        "SELECT * FROM v4_notes WHERE id NOT IN (SELECT record_id FROM v4_suite_legacy_samples WHERE table_name='v4_notes') ORDER BY pinned DESC, updated_at DESC",
      )
      .all() as Row[];
    let items = rows.map(r => this.mapNote(r));
    if (filter?.kind) {
      items = items.filter(n => n.kind === filter.kind);
    }
    if (filter?.q) {
      const q = filter.q.toLowerCase();
      items = items.filter(
        n =>
          n.title.toLowerCase().includes(q) ||
          n.contentMarkdown.toLowerCase().includes(q) ||
          n.tags.some(tag => tag.toLowerCase().includes(q)),
      );
    }
    return items;
  }

  createNote(input: {
    id?: string;
    sessionId?: string | null;
    meetingId?: string | null;
    kind?: NoteKind;
    docFormat?: DocumentFormat;
    title: string;
    contentMarkdown?: string;
    authorName?: string;
    vendorBrand?: VendorBrandId;
    workflowLabel?: string;
    tags?: readonly string[];
    pinned?: boolean;
    fileSizeLabel?: string;
  }): WorkspaceNoteRecord {
    const now = this.nowIso();
    const id = input.id ?? `note-${randomUUID().slice(0, 8)}`;
    const content = input.contentMarkdown ?? '';
    const kb = Math.max(
      1,
      Math.round(Buffer.byteLength(content, 'utf8') / 1024),
    );
    this.ctx.db
      .prepare(
        `INSERT INTO v4_notes
         (id, session_id, meeting_id, kind, doc_format, title, content_markdown, author_name,
          vendor_brand, workflow_label, tags_json, pinned, file_size_label, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.sessionId ?? null,
        input.meetingId ?? null,
        input.kind ?? 'manual',
        input.docFormat ?? 'markdown',
        input.title,
        content,
        input.authorName ?? 'Engineer',
        input.vendorBrand ?? 'human',
        input.workflowLabel ?? 'Harnessless',
        JSON.stringify(input.tags ?? []),
        input.pinned ? 1 : 0,
        input.fileSizeLabel ?? `${kb} KB`,
        now,
        now,
      );
    const row = this.ctx.db
      .prepare('SELECT * FROM v4_notes WHERE id = ?')
      .get(id) as Row;
    return this.mapNote(row);
  }

  updateNote(
    id: string,
    patch: Partial<{
      title: string;
      contentMarkdown: string;
      kind: NoteKind;
      tags: readonly string[];
      pinned: boolean;
      workflowLabel: string;
    }>,
  ): WorkspaceNoteRecord | null {
    const row = this.ctx.db
      .prepare('SELECT * FROM v4_notes WHERE id = ?')
      .get(id) as Row | undefined;
    if (!row) return null;
    const existing = this.mapNote(row);
    const now = this.nowIso();
    const nextContent = patch.contentMarkdown ?? existing.contentMarkdown;
    const kb = Math.max(
      1,
      Math.round(Buffer.byteLength(nextContent, 'utf8') / 1024),
    );
    this.ctx.db
      .prepare(
        `UPDATE v4_notes
         SET title = ?, content_markdown = ?, kind = ?, tags_json = ?, pinned = ?,
             workflow_label = ?, file_size_label = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.title ?? existing.title,
        nextContent,
        patch.kind ?? existing.kind,
        JSON.stringify(patch.tags ?? existing.tags),
        patch.pinned !== undefined
          ? patch.pinned
            ? 1
            : 0
          : existing.pinned
            ? 1
            : 0,
        patch.workflowLabel ?? existing.workflowLabel,
        `${kb} KB`,
        now,
        id,
      );
    const updated = this.ctx.db
      .prepare('SELECT * FROM v4_notes WHERE id = ?')
      .get(id) as Row;
    return this.mapNote(updated);
  }

  deleteNote(id: string): boolean {
    const res = this.ctx.db
      .prepare('DELETE FROM v4_notes WHERE id = ?')
      .run(id);
    return Number(res.changes) > 0;
  }

  /* --------------------------- Engineering Tasks -------------------------- */

  private mapTask(r: Row): EngineeringTaskRecord {
    const dispatchRun = parseJson<EngineeringTaskDispatchRun | null>(
      optStr(r, 'dispatch_run_json'),
      null,
    );
    const context = parseJson<EngineeringTaskContext | null>(
      optStr(r, 'context_json'),
      null,
    );
    const storedStatus = str(r, 'dispatch_status');
    let dispatchStatus: EngineeringTaskDispatchStatus = 'idle';
    if (
      storedStatus === 'queued' ||
      storedStatus === 'running' ||
      storedStatus === 'failed' ||
      storedStatus === 'verified'
    ) {
      dispatchStatus =
        dispatchRun && (storedStatus !== 'verified' || dispatchRun.artifact)
          ? storedStatus
          : 'historical_unverified';
    } else if (storedStatus !== 'idle') {
      dispatchStatus = 'historical_unverified';
    }
    return {
      id: str(r, 'id'),
      sessionId: optStr(r, 'session_id'),
      title: str(r, 'title'),
      description: str(r, 'description'),
      status: str(r, 'status') as EngineeringTaskStatus,
      priority: str(r, 'priority') as EngineeringTaskPriority,
      assigneeName: str(r, 'assignee_name'),
      assigneeVendor: str(r, 'assignee_vendor') as VendorBrandId,
      linkedEntityType: optStr(
        r,
        'linked_entity_type',
      ) as EngineeringTaskRecord['linkedEntityType'],
      linkedEntityId: optStr(r, 'linked_entity_id'),
      linkedEntityLabel: str(r, 'linked_entity_label'),
      repoLabel: str(r, 'repo_label'),
      dueLabel: str(r, 'due_label'),
      repoPath: context?.repoPath ?? null,
      verifyCommand:
        context?.verifyCommand ??
        dispatchRun?.artifact?.verification.command ??
        null,
      proposedPaths: context?.proposedPaths ?? [],
      authorizedPaths: context?.authorizedPaths ?? dispatchRun?.fileScope ?? [],
      dispatchStatus,
      dispatchOutput:
        dispatchStatus === 'historical_unverified'
          ? ''
          : str(r, 'dispatch_output'),
      dispatchRun,
      createdAt: str(r, 'created_at'),
      updatedAt: str(r, 'updated_at'),
    };
  }

  listTasks(): EngineeringTaskRecord[] {
    this.ensureSeeded();
    const rows = this.ctx.db
      .prepare(
        `SELECT task.*, th.bot_id AS group_owner,
           CASE WHEN th.source_post_id <> '' THEN 'turn/' || th.source_post_id
                WHEN plan.id IS NOT NULL THEN 'plan/' || plan.id END AS group_id,
           coalesce(s.title, '') AS session_title,
           coalesce(substr(trim(p.content), 1, 140), '') AS prompt_excerpt
         FROM v4_engineering_tasks task
         LEFT JOIN chief_threads th ON task.linked_entity_type='thread' AND th.id=task.linked_entity_id
         LEFT JOIN v4_collab_posts p ON p.id=th.source_post_id
         LEFT JOIN v4_master_sessions s ON s.id=task.session_id
         LEFT JOIN v4_task_plans plan ON task.linked_entity_type='plan' AND plan.session_id=task.session_id
           AND (EXISTS (SELECT 1 FROM v4_suite_projection_state ps WHERE ps.record_id=task.id
                AND ps.source_key='wbs/' || task.session_id || '/' || plan.id || '/' || task.linked_entity_id)
             OR (plan.id=s.active_plan_id AND NOT EXISTS (SELECT 1 FROM v4_suite_projection_state ps WHERE ps.record_id=task.id)
                AND EXISTS (SELECT 1 FROM json_each(plan.tasks_json) n WHERE json_extract(n.value,'$.id')=task.linked_entity_id)))
         WHERE task.id NOT IN (SELECT record_id FROM v4_suite_legacy_samples WHERE table_name='v4_engineering_tasks')
           AND task.id NOT IN (SELECT task_id FROM v4_suite_archived_tasks)
         ORDER BY task.updated_at DESC, task.id`,
      )
      .all() as Row[];
    const titlesByGroup = new Map<string, string[]>();
    const metaByGroup = new Map<
      string,
      {sessionTitle: string; promptExcerpt: string}
    >();
    for (const r of rows) {
      if (!r.group_id) continue;
      const gid = String(r.group_id);
      const list = titlesByGroup.get(gid) ?? [];
      list.push(String(r.title || ''));
      titlesByGroup.set(gid, list);
      if (!metaByGroup.has(gid)) {
        metaByGroup.set(gid, {
          sessionTitle: String(r.session_title || ''),
          promptExcerpt: String(r.prompt_excerpt || ''),
        });
      }
    }
    const resolvedTitleByGroup = new Map<string, string>();
    for (const [gid, memberTitles] of titlesByGroup.entries()) {
      const meta = metaByGroup.get(gid)!;
      resolvedTitleByGroup.set(
        gid,
        deriveTaskGroupTitle(
          memberTitles,
          meta.sessionTitle,
          meta.promptExcerpt,
        ),
      );
    }
    return rows.map(r => ({
      ...this.mapTask(r),
      ...(r.group_id
        ? {
            group: {
              id: String(r.group_id),
              title:
                resolvedTitleByGroup.get(String(r.group_id)) ??
                String(r.session_title || r.title),
              owner: String(r.group_owner || r.assignee_name),
            },
          }
        : {}),
    }));
  }

  getTask(id: string): EngineeringTaskRecord | null {
    this.ensureSeeded();
    const row = this.ctx.db
      .prepare('SELECT * FROM v4_engineering_tasks WHERE id = ?')
      .get(id) as Row | undefined;
    return row ? this.mapTask(row) : null;
  }

  createTask(input: {
    context?: EngineeringTaskContext;
    id?: string;
    sessionId?: string | null;
    title: string;
    description?: string;
    status?: EngineeringTaskStatus;
    priority?: EngineeringTaskPriority;
    assigneeName?: string;
    assigneeVendor?: VendorBrandId;
    linkedEntityType?: EngineeringTaskRecord['linkedEntityType'];
    linkedEntityId?: string | null;
    linkedEntityLabel?: string;
    repoLabel?: string;
    dueLabel?: string;
  }): EngineeringTaskRecord {
    const now = this.nowIso();
    const id = input.id ?? `task-${randomUUID().slice(0, 8)}`;
    this.ctx.db
      .prepare(
        `INSERT INTO v4_engineering_tasks
         (id, session_id, title, description, status, priority, assignee_name, assignee_vendor,
          linked_entity_type, linked_entity_id, linked_entity_label, repo_label, due_label,
          dispatch_status, dispatch_output, created_at, updated_at, context_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', '', ?, ?, ?)`,
      )
      .run(
        id,
        input.sessionId ?? null,
        input.title,
        input.description ?? '',
        input.status ?? 'open',
        input.priority ?? 'medium',
        input.assigneeName ?? 'Unassigned',
        input.assigneeVendor ?? 'unassigned',
        input.linkedEntityType ?? null,
        input.linkedEntityId ?? null,
        input.linkedEntityLabel ?? '',
        input.repoLabel ?? 'Wang-auspicious/Harnessless',
        input.dueLabel ?? 'This week',
        now,
        now,
        input.context ? JSON.stringify(input.context) : null,
      );
    return this.getTask(id)!;
  }

  setTaskContext(
    id: string,
    sessionId: string,
    repoLabel: string,
    context: EngineeringTaskContext,
  ): EngineeringTaskRecord | null {
    const changed = this.ctx.db
      .prepare(
        `
      UPDATE v4_engineering_tasks SET session_id = ?, repo_label = ?, context_json = ?, updated_at = ?
      WHERE id = ? AND dispatch_status NOT IN ('queued','running','verified')
    `,
      )
      .run(sessionId, repoLabel, JSON.stringify(context), this.nowIso(), id);
    return changed.changes ? this.getTask(id) : null;
  }

  updateTask(
    id: string,
    patch: Partial<{
      title: string;
      description: string;
      status: EngineeringTaskStatus;
      priority: EngineeringTaskPriority;
      assigneeName: string;
      assigneeVendor: VendorBrandId;
      dueLabel: string;
    }>,
  ): EngineeringTaskRecord | null {
    const existing = this.getTask(id);
    if (!existing) return null;
    const now = this.nowIso();
    this.ctx.db
      .prepare(
        `UPDATE v4_engineering_tasks
         SET title = ?, description = ?, status = ?, priority = ?, assignee_name = ?,
             assignee_vendor = ?, due_label = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.title ?? existing.title,
        patch.description ?? existing.description,
        patch.status ?? existing.status,
        patch.priority ?? existing.priority,
        patch.assigneeName ?? existing.assigneeName,
        patch.assigneeVendor ?? existing.assigneeVendor,
        patch.dueLabel ?? existing.dueLabel,
        now,
        id,
      );
    return this.getTask(id);
  }

  claimTaskDispatch(
    id: string,
    expectedRunId: string | null,
    run: EngineeringTaskDispatchRun,
  ): boolean {
    const result = this.ctx.db
      .prepare(
        `UPDATE v4_engineering_tasks
       SET session_id = ?, dispatch_status = 'queued', dispatch_output = '',
           dispatch_run_id = ?, dispatch_run_json = ?, updated_at = ?,
           context_json = json_set(COALESCE(context_json, '{}'), '$.authorizedPaths', json(?))
       WHERE id = ? AND dispatch_run_id IS ?
         AND (session_id IS NULL OR session_id = ?)
         AND (dispatch_run_id IS NULL OR dispatch_status NOT IN ('queued', 'running', 'verified'))`,
      )
      .run(
        run.sessionId,
        run.id,
        JSON.stringify(run),
        run.createdAt,
        JSON.stringify(run.fileScope),
        id,
        expectedRunId,
        run.sessionId,
      );
    return Number(result.changes) === 1;
  }

  advanceTaskDispatch(
    id: string,
    run: EngineeringTaskDispatchRun,
    status: 'running' | 'verified' | 'failed',
    output = '',
  ): boolean {
    const result = this.ctx.db
      .prepare(
        `UPDATE v4_engineering_tasks SET dispatch_status = ?, dispatch_output = ?,
         dispatch_run_json = ?, updated_at = ?,
         status = CASE WHEN ? = 'verified' AND status = 'open' THEN 'in_review' ELSE status END
       WHERE id = ? AND dispatch_run_id = ? AND (
         (dispatch_status = 'queued' AND ? IN ('running', 'failed')) OR
         (dispatch_status = 'running' AND ? IN ('running', 'verified', 'failed'))
       )`,
      )
      .run(
        status,
        output,
        JSON.stringify(run),
        this.nowIso(),
        status,
        id,
        run.id,
        status,
        status,
      );
    return Number(result.changes) === 1;
  }

  recoverInterruptedTaskDispatches(): void {
    const now = this.nowIso();
    this.ctx.db
      .prepare(
        `UPDATE v4_engineering_tasks SET dispatch_status = 'failed',
         dispatch_output = '运行因应用重启而中断，可重新派工。 / The application restarted during dispatch. Retry the task.',
         dispatch_run_json = json_set(dispatch_run_json, '$.finishedAt', ?), updated_at = ?
       WHERE dispatch_run_id IS NOT NULL AND dispatch_status IN ('queued', 'running')`,
      )
      .run(now, now);
  }

  deleteTask(id: string): boolean {
    const res = this.ctx.db
      .prepare(
        `DELETE FROM v4_engineering_tasks WHERE id = ?
        AND (dispatch_run_id IS NULL OR dispatch_status NOT IN ('queued', 'running'))`,
      )
      .run(id);
    return Number(res.changes) > 0;
  }

  /* ------------------------- Automation Workflows ------------------------- */

  private mapWorkflow(r: Row): AutomationWorkflowRecord {
    return {
      id: str(r, 'id'),
      name: str(r, 'name'),
      description: str(r, 'description'),
      triggerType: str(r, 'trigger_type') as WorkflowTriggerType,
      triggerExpr: str(r, 'trigger_expr'),
      scheduleLabel: str(r, 'schedule_label'),
      steps: parseJson<WorkflowStep[]>(str(r, 'steps_json'), []),
      enabled: bool(r, 'enabled'),
      runCount: num(r, 'run_count'),
      lastRunAt: optStr(r, 'last_run_at'),
      lastStatus: str(
        r,
        'last_status',
      ) as AutomationWorkflowRecord['lastStatus'],
      createdAt: str(r, 'created_at'),
      updatedAt: str(r, 'updated_at'),
    };
  }

  listWorkflows(): AutomationWorkflowRecord[] {
    this.ensureSeeded();
    const rows = this.ctx.db
      .prepare(
        "SELECT * FROM v4_automation_workflows WHERE id NOT IN (SELECT record_id FROM v4_suite_legacy_samples WHERE table_name='v4_automation_workflows') ORDER BY enabled DESC, updated_at DESC",
      )
      .all() as Row[];
    return rows.map(r => this.mapWorkflow(r));
  }

  getWorkflow(id: string): AutomationWorkflowRecord | null {
    this.ensureSeeded();
    const row = this.ctx.db
      .prepare('SELECT * FROM v4_automation_workflows WHERE id = ?')
      .get(id) as Row | undefined;
    return row ? this.mapWorkflow(row) : null;
  }

  createWorkflow(input: {
    id?: string;
    name: string;
    description?: string;
    triggerType: WorkflowTriggerType;
    triggerExpr: string;
    scheduleLabel?: string;
    steps: readonly WorkflowStep[];
    enabled?: boolean;
  }): AutomationWorkflowRecord {
    const now = this.nowIso();
    const id = input.id ?? `auto-${randomUUID().slice(0, 8)}`;
    this.ctx.db
      .prepare(
        `INSERT INTO v4_automation_workflows
         (id, name, description, trigger_type, trigger_expr, schedule_label, steps_json,
          enabled, run_count, last_run_at, last_status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 'never', ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.description ?? '',
        input.triggerType,
        input.triggerExpr,
        input.scheduleLabel ?? 'When it happens',
        JSON.stringify(input.steps),
        input.enabled === false ? 0 : 1,
        now,
        now,
      );
    return this.getWorkflow(id)!;
  }

  updateWorkflow(
    id: string,
    patch: Partial<{
      name: string;
      description: string;
      triggerExpr: string;
      scheduleLabel: string;
      steps: readonly WorkflowStep[];
      enabled: boolean;
      runCount: number;
      lastRunAt: string | null;
      lastStatus: AutomationWorkflowRecord['lastStatus'];
    }>,
  ): AutomationWorkflowRecord | null {
    const existing = this.getWorkflow(id);
    if (!existing) return null;
    const now = this.nowIso();
    this.ctx.db
      .prepare(
        `UPDATE v4_automation_workflows
         SET name = ?, description = ?, trigger_expr = ?, schedule_label = ?, steps_json = ?,
             enabled = ?, run_count = ?, last_run_at = ?, last_status = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.description ?? existing.description,
        patch.triggerExpr ?? existing.triggerExpr,
        patch.scheduleLabel ?? existing.scheduleLabel,
        JSON.stringify(patch.steps ?? existing.steps),
        patch.enabled !== undefined
          ? patch.enabled
            ? 1
            : 0
          : existing.enabled
            ? 1
            : 0,
        patch.runCount ?? existing.runCount,
        patch.lastRunAt !== undefined ? patch.lastRunAt : existing.lastRunAt,
        patch.lastStatus ?? existing.lastStatus,
        now,
        id,
      );
    return this.getWorkflow(id);
  }

  deleteWorkflow(id: string): boolean {
    const res = this.ctx.db
      .prepare('DELETE FROM v4_automation_workflows WHERE id = ?')
      .run(id);
    return Number(res.changes) > 0;
  }

  recordWorkflowRun(input: {
    workflowId: string;
    workflowName: string;
    triggerSource: string;
    status: AutomationRunRecord['status'];
    summary: string;
    createdEntities: AutomationRunRecord['createdEntities'];
    durationMs: number;
  }): AutomationRunRecord {
    const now = this.nowIso();
    const id = `arun-${randomUUID().slice(0, 8)}`;
    this.ctx.db
      .prepare(
        `INSERT INTO v4_automation_runs
         (id, workflow_id, workflow_name, trigger_source, status, summary, created_entities_json, duration_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.workflowId,
        input.workflowName,
        input.triggerSource,
        input.status,
        input.summary,
        JSON.stringify(input.createdEntities),
        input.durationMs,
        now,
      );
    const wf = this.getWorkflow(input.workflowId);
    if (wf) {
      this.updateWorkflow(wf.id, {
        runCount: wf.runCount + 1,
        lastRunAt: now,
        lastStatus: input.status,
      });
    }
    return {
      id,
      workflowId: input.workflowId,
      workflowName: input.workflowName,
      triggerSource: input.triggerSource,
      status: input.status,
      summary: input.summary,
      createdEntities: input.createdEntities,
      durationMs: input.durationMs,
      createdAt: now,
    };
  }

  listWorkflowRuns(workflowId?: string): AutomationRunRecord[] {
    this.ensureSeeded();
    const rows = (
      workflowId
        ? this.ctx.db
            .prepare(
              'SELECT * FROM v4_automation_runs WHERE workflow_id = ? ORDER BY created_at DESC LIMIT 30',
            )
            .all(workflowId)
        : this.ctx.db
            .prepare(
              'SELECT * FROM v4_automation_runs ORDER BY created_at DESC LIMIT 40',
            )
            .all()
    ) as Row[];
    return rows.map(r => ({
      id: str(r, 'id'),
      workflowId: str(r, 'workflow_id'),
      workflowName: str(r, 'workflow_name'),
      triggerSource: str(r, 'trigger_source'),
      status: str(r, 'status') as AutomationRunRecord['status'],
      summary: str(r, 'summary'),
      createdEntities: parseJson<AutomationRunRecord['createdEntities']>(
        str(r, 'created_entities_json'),
        [],
      ),
      durationMs: num(r, 'duration_ms'),
      createdAt: str(r, 'created_at'),
    }));
  }

  /* --------------------------------- Inbox -------------------------------- */

  private mapInbox(r: Row): InboxItemRecord {
    return {
      id: str(r, 'id'),
      sessionId: optStr(r, 'session_id'),
      category: str(r, 'category') as InboxCategory,
      severity: str(r, 'severity') as InboxSeverity,
      title: str(r, 'title'),
      body: str(r, 'body'),
      sourceLabel: str(r, 'source_label'),
      vendorBrand: str(r, 'vendor_brand') as VendorBrandId,
      entityType: optStr(r, 'entity_type'),
      entityId: optStr(r, 'entity_id'),
      read: bool(r, 'read'),
      resolved: bool(r, 'resolved'),
      resolutionNote: optStr(r, 'resolution_note'),
      createdAt: str(r, 'created_at'),
    };
  }

  listInbox(category?: InboxCategory): InboxItemRecord[] {
    this.ensureSeeded();
    const rows = (
      category
        ? this.ctx.db
            .prepare(
              "SELECT * FROM v4_visible_inbox_items WHERE category = ? AND id NOT IN (SELECT record_id FROM v4_suite_legacy_samples WHERE table_name='v4_inbox_items') ORDER BY resolved ASC, read ASC, created_at DESC",
            )
            .all(category)
        : this.ctx.db
            .prepare(
              "SELECT * FROM v4_visible_inbox_items WHERE id NOT IN (SELECT record_id FROM v4_suite_legacy_samples WHERE table_name='v4_inbox_items') ORDER BY resolved ASC, read ASC, created_at DESC",
            )
            .all()
    ) as Row[];
    return rows.map(r => this.mapInbox(r));
  }

  getInboxItem(id: string): InboxItemRecord | null {
    this.ensureSeeded();
    const row = this.ctx.db
      .prepare('SELECT * FROM v4_inbox_items WHERE id = ?')
      .get(id) as Row | undefined;
    return row ? this.mapInbox(row) : null;
  }

  createInboxItem(input: {
    id?: string;
    sessionId?: string | null;
    category: InboxCategory;
    severity?: InboxSeverity;
    title: string;
    body: string;
    sourceLabel?: string;
    vendorBrand?: VendorBrandId;
    entityType?: string | null;
    entityId?: string | null;
  }): InboxItemRecord {
    const now = this.nowIso();
    const id = input.id ?? `inb-${randomUUID().slice(0, 8)}`;
    this.ctx.db
      .prepare(
        `INSERT INTO v4_inbox_items
         (id, session_id, category, severity, title, body, source_label, vendor_brand,
          entity_type, entity_id, read, resolved, resolution_note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL, ?)`,
      )
      .run(
        id,
        input.sessionId ?? null,
        input.category,
        input.severity ?? 'normal',
        input.title,
        input.body,
        input.sourceLabel ?? 'Harnessless',
        input.vendorBrand ?? 'pi',
        input.entityType ?? null,
        input.entityId ?? null,
        now,
      );
    return this.getInboxItem(id)!;
  }

  updateInboxItem(
    id: string,
    patch: Partial<{
      read: boolean;
      resolved: boolean;
      resolutionNote: string | null;
    }>,
  ): InboxItemRecord | null {
    const existing = this.getInboxItem(id);
    if (!existing) return null;
    this.ctx.db
      .prepare(
        'UPDATE v4_inbox_items SET read = ?, resolved = ?, resolution_note = ? WHERE id = ?',
      )
      .run(
        patch.read !== undefined ? (patch.read ? 1 : 0) : existing.read ? 1 : 0,
        patch.resolved !== undefined
          ? patch.resolved
            ? 1
            : 0
          : existing.resolved
            ? 1
            : 0,
        patch.resolutionNote !== undefined
          ? patch.resolutionNote
          : existing.resolutionNote,
        id,
      );
    return this.getInboxItem(id);
  }

  markAllInboxRead(): number {
    const res = this.ctx.db
      .prepare(
        "UPDATE v4_inbox_items SET read = 1 WHERE read = 0 AND id NOT IN (SELECT record_id FROM v4_suite_legacy_samples WHERE table_name='v4_inbox_items')",
      )
      .run();
    return Number(res.changes);
  }

  /* ------------------------------- Messages ------------------------------- */

  private mapThread(r: Row): MessageThreadRecord {
    return {
      id: str(r, 'id'),
      sessionId: optStr(r, 'session_id'),
      title: str(r, 'title'),
      channelTag: str(r, 'channel_tag'),
      workflowLabel: str(r, 'workflow_label'),
      specLabel: str(r, 'spec_label'),
      participants: parseJson<VendorBrandId[]>(str(r, 'participants_json'), []),
      unreadCount: num(r, 'unread_count'),
      status: str(r, 'status') as 'open' | 'resolved',
      lastPreview: str(r, 'last_preview'),
      updatedAt: str(r, 'updated_at'),
      createdAt: str(r, 'created_at'),
    };
  }

  listMessageThreads(): MessageThreadRecord[] {
    this.ensureSeeded();
    const rows = this.ctx.db
      .prepare(
        "SELECT * FROM v4_message_threads WHERE id NOT IN (SELECT record_id FROM v4_suite_legacy_samples WHERE table_name='v4_message_threads') ORDER BY updated_at DESC",
      )
      .all() as Row[];
    return rows.map(r => this.mapThread(r));
  }

  getMessageThreadDetail(id: string): MessageThreadDetail | null {
    this.ensureSeeded();
    const row = this.ctx.db
      .prepare('SELECT * FROM v4_message_threads WHERE id = ?')
      .get(id) as Row | undefined;
    if (!row) return null;
    const msgs = (
      this.ctx.db
        .prepare(
          'SELECT * FROM v4_message_items WHERE thread_id = ? ORDER BY created_at ASC',
        )
        .all(id) as Row[]
    ).map(m => ({
      id: str(m, 'id'),
      threadId: str(m, 'thread_id'),
      authorName: str(m, 'author_name'),
      authorKind: str(m, 'author_kind') as 'human' | 'agent',
      vendorBrand: str(m, 'vendor_brand') as VendorBrandId,
      modelLabel: str(m, 'model_label'),
      content: str(m, 'content'),
      createdAt: str(m, 'created_at'),
    }));
    return {thread: this.mapThread(row), messages: msgs};
  }

  createMessageThread(input: {
    id?: string;
    sessionId?: string | null;
    title: string;
    channelTag?: string;
    workflowLabel?: string;
    specLabel?: string;
    participants?: readonly VendorBrandId[];
    initialMessage?: {
      authorName: string;
      authorKind: 'human' | 'agent';
      vendorBrand: VendorBrandId;
      modelLabel?: string;
      content: string;
    };
  }): MessageThreadRecord {
    const now = this.nowIso();
    const id = input.id ?? `mth-${randomUUID().slice(0, 8)}`;
    this.ctx.db
      .prepare(
        `INSERT INTO v4_message_threads
         (id, session_id, title, channel_tag, workflow_label, spec_label, participants_json,
          unread_count, status, last_preview, updated_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'open', ?, ?, ?)`,
      )
      .run(
        id,
        input.sessionId ?? null,
        input.title,
        input.channelTag ?? 'engineering',
        input.workflowLabel ?? 'Harnessless',
        input.specLabel ?? 'Spec IR',
        JSON.stringify(input.participants ?? ['anthropic', 'codex']),
        input.initialMessage?.content.slice(0, 120) ?? '',
        now,
        now,
      );
    if (input.initialMessage) {
      this.appendMessageToThread(id, input.initialMessage);
    }
    return this.getMessageThreadDetail(id)!.thread;
  }

  appendMessageToThread(
    threadId: string,
    input: {
      authorName: string;
      authorKind: 'human' | 'agent';
      vendorBrand: VendorBrandId;
      modelLabel?: string;
      content: string;
    },
  ): MessageItemRecord {
    const now = this.nowIso();
    const id = `mitem-${randomUUID().slice(0, 8)}`;
    this.ctx.db
      .prepare(
        `INSERT INTO v4_message_items
         (id, thread_id, author_name, author_kind, vendor_brand, model_label, content, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        threadId,
        input.authorName,
        input.authorKind,
        input.vendorBrand,
        input.modelLabel ?? '',
        input.content,
        now,
      );
    this.ctx.db
      .prepare(
        'UPDATE v4_message_threads SET last_preview = ?, updated_at = ? WHERE id = ?',
      )
      .run(input.content.slice(0, 120), now, threadId);
    return {
      id,
      threadId,
      authorName: input.authorName,
      authorKind: input.authorKind,
      vendorBrand: input.vendorBrand,
      modelLabel: input.modelLabel ?? '',
      content: input.content,
      createdAt: now,
    };
  }

  /* ------------------------------- Memories ------------------------------- */

  private mapMemory(r: Row): WorkspaceMemoryRecord {
    return {
      id: str(r, 'id'),
      sessionId: optStr(r, 'session_id'),
      agentName: str(r, 'agent_name'),
      vendorBrand: str(r, 'vendor_brand') as VendorBrandId,
      kind: str(r, 'kind') as MemoryKind,
      title: str(r, 'title'),
      summary: str(r, 'summary'),
      pinned: bool(r, 'pinned'),
      retentionDays: num(r, 'retention_days'),
      createdAt: str(r, 'created_at'),
      updatedAt: str(r, 'updated_at'),
    };
  }

  listMemories(filter?: {
    vendorBrand?: string;
    kind?: MemoryKind;
    q?: string;
  }): WorkspaceMemoryRecord[] {
    this.ensureSeeded();
    const rows = this.ctx.db
      .prepare(
        "SELECT * FROM v4_workspace_memories WHERE id NOT IN (SELECT record_id FROM v4_suite_legacy_samples WHERE table_name='v4_workspace_memories') ORDER BY pinned DESC, updated_at DESC",
      )
      .all() as Row[];
    let items = rows.map(r => this.mapMemory(r));
    if (filter?.vendorBrand && filter.vendorBrand !== 'all') {
      items = items.filter(m => m.vendorBrand === filter.vendorBrand);
    }
    if (filter?.kind) {
      items = items.filter(m => m.kind === filter.kind);
    }
    if (filter?.q) {
      const q = filter.q.toLowerCase();
      items = items.filter(
        m =>
          m.title.toLowerCase().includes(q) ||
          m.summary.toLowerCase().includes(q) ||
          m.agentName.toLowerCase().includes(q),
      );
    }
    return items;
  }

  createMemory(input: {
    id?: string;
    sessionId?: string | null;
    agentName: string;
    vendorBrand: VendorBrandId;
    kind: MemoryKind;
    title: string;
    summary: string;
    pinned?: boolean;
    retentionDays?: number;
  }): WorkspaceMemoryRecord {
    const now = this.nowIso();
    const id = input.id ?? `mem-${randomUUID().slice(0, 8)}`;
    this.ctx.db
      .prepare(
        `INSERT INTO v4_workspace_memories
         (id, session_id, agent_name, vendor_brand, kind, title, summary, pinned, retention_days, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.sessionId ?? null,
        input.agentName,
        input.vendorBrand,
        input.kind,
        input.title,
        input.summary,
        input.pinned ? 1 : 0,
        input.retentionDays ?? 90,
        now,
        now,
      );
    const row = this.ctx.db
      .prepare('SELECT * FROM v4_workspace_memories WHERE id = ?')
      .get(id) as Row;
    return this.mapMemory(row);
  }

  updateMemory(
    id: string,
    patch: Partial<{pinned: boolean; title: string; summary: string}>,
  ): WorkspaceMemoryRecord | null {
    const row = this.ctx.db
      .prepare('SELECT * FROM v4_workspace_memories WHERE id = ?')
      .get(id) as Row | undefined;
    if (!row) return null;
    const existing = this.mapMemory(row);
    const now = this.nowIso();
    this.ctx.db
      .prepare(
        'UPDATE v4_workspace_memories SET pinned = ?, title = ?, summary = ?, updated_at = ? WHERE id = ?',
      )
      .run(
        patch.pinned !== undefined
          ? patch.pinned
            ? 1
            : 0
          : existing.pinned
            ? 1
            : 0,
        patch.title ?? existing.title,
        patch.summary ?? existing.summary,
        now,
        id,
      );
    const updated = this.ctx.db
      .prepare('SELECT * FROM v4_workspace_memories WHERE id = ?')
      .get(id) as Row;
    return this.mapMemory(updated);
  }

  deleteMemory(id: string): boolean {
    const res = this.ctx.db
      .prepare('DELETE FROM v4_workspace_memories WHERE id = ?')
      .run(id);
    return Number(res.changes) > 0;
  }

  pruneUnpinnedMemories(): number {
    const res = this.ctx.db
      .prepare('DELETE FROM v4_workspace_memories WHERE pinned = 0')
      .run();
    return Number(res.changes);
  }

  /* ------------------------------ App Library ----------------------------- */

  listApps(): AppIntegrationRecord[] {
    this.ensureSeeded();
    const rows = this.ctx.db
      .prepare(
        'SELECT * FROM v4_app_integrations ORDER BY essential DESC, connected DESC, name ASC',
      )
      .all() as Row[];
    return rows.map(r => ({
      id: str(r, 'id'),
      name: str(r, 'name'),
      category: str(r, 'category') as AppCategory,
      iconKey: str(r, 'icon_key'),
      description: str(r, 'description'),
      connected: bool(r, 'connected'),
      essential: bool(r, 'essential'),
      configSummary: str(r, 'config_summary'),
      statusText: str(r, 'status_text'),
      updatedAt: str(r, 'updated_at'),
    }));
  }

  updateApp(
    id: string,
    patch: Partial<{
      connected: boolean;
      configSummary: string;
      statusText: string;
    }>,
  ): AppIntegrationRecord | null {
    this.ensureSeeded();
    const row = this.ctx.db
      .prepare('SELECT * FROM v4_app_integrations WHERE id = ?')
      .get(id) as Row | undefined;
    if (!row) return null;
    const now = this.nowIso();
    const nextConnected =
      patch.connected !== undefined ? patch.connected : bool(row, 'connected');
    const nextStatus =
      patch.statusText ??
      (nextConnected ? 'Connected · Ready' : 'Disconnected');
    this.ctx.db
      .prepare(
        'UPDATE v4_app_integrations SET connected = ?, config_summary = ?, status_text = ?, updated_at = ? WHERE id = ?',
      )
      .run(
        nextConnected ? 1 : 0,
        patch.configSummary ?? str(row, 'config_summary'),
        nextStatus,
        now,
        id,
      );
    return this.listApps().find(a => a.id === id) ?? null;
  }

  /* ------------------------------ Theme Prefs ----------------------------- */

  getThemePrefs(): WorkspaceThemePrefs {
    const row = this.ctx.db
      .prepare(
        "SELECT value_json, updated_at FROM v4_settings_kv WHERE key = 'workspace_theme_prefs'",
      )
      .get() as Row | undefined;
    if (!row) {
      return {...DEFAULT_THEME_PREFS, updatedAt: this.nowIso()};
    }
    const parsed = parseJson<Partial<WorkspaceThemePrefs>>(
      str(row, 'value_json'),
      {},
    );
    return {
      appearance: parsed.appearance ?? 'light',
      accent: parsed.accent ?? 'neutral',
      density: parsed.density ?? 'comfortable',
      updatedAt: str(row, 'updated_at') || this.nowIso(),
    };
  }

  saveThemePrefs(patch: Partial<WorkspaceThemePrefs>): WorkspaceThemePrefs {
    const current = this.getThemePrefs();
    const now = this.nowIso();
    const next: WorkspaceThemePrefs = {
      appearance: patch.appearance ?? current.appearance,
      accent: patch.accent ?? current.accent,
      density: patch.density ?? current.density,
      updatedAt: now,
    };
    this.ctx.db
      .prepare(
        `INSERT INTO v4_settings_kv (key, value_json, updated_at)
         VALUES ('workspace_theme_prefs', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(JSON.stringify(next), now);
    return next;
  }
}
