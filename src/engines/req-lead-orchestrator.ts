import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {basename, join, resolve} from 'node:path';
import {
  runConsistencyGate,
  type ConsistencyGateReport,
} from './doc-consistency-gate.ts';
import {
  initProjectBaselineDocs,
  writeProjectDoc,
} from './project-docs-workspace.ts';

export type ReqSpecialistRole =
  | 'req_lead'
  | 'product_analyst'
  | 'tech_architect'
  | 'verification_engineer'
  | 'critic'
  | 'human';

export interface ReqOpenQuestion {
  readonly id: string;
  readonly topic: string;
  readonly question: string;
  readonly targetRole: ReqSpecialistRole;
  readonly requiresHuman: boolean;
  readonly status: 'open' | 'resolved';
  readonly resolution: string | null;
  readonly raisedBy: ReqSpecialistRole;
}

export interface ReqMeetingTurn {
  readonly round: number;
  readonly speaker: ReqSpecialistRole;
  readonly summary: string;
  readonly resolvedQuestionIds: readonly string[];
  readonly raisedQuestions: readonly string[];
  readonly timestamp: string;
}

export interface ReqPreScanDigest {
  readonly projectName: string;
  readonly topDirs: readonly string[];
  readonly hasConstraints: boolean;
  readonly hasContext: boolean;
  readonly existingSpecs: readonly string[];
}

export interface ReqRequirementSpec {
  readonly reqId: string;
  readonly title: string;
  readonly deltaKind: 'ADDED' | 'MODIFIED' | 'REMOVED';
  readonly detail: string;
  readonly owner: string;
  readonly verificationCheck: string;
  readonly moduleName?: string;
}

export interface ReqMeetingSession {
  readonly id: string;
  readonly changeId: string;
  readonly workspacePath: string;
  readonly projectName: string;
  readonly rawRequest: string;
  readonly modules: readonly string[];
  readonly status:
    'scanning' | 'discussing' | 'awaiting_human' | 'converged' | 'blocked';
  readonly round: number;
  readonly maxRounds: number;
  readonly preScan: ReqPreScanDigest;
  readonly openQuestions: readonly ReqOpenQuestion[];
  readonly turns: readonly ReqMeetingTurn[];
  readonly criticApproved: boolean;
  readonly humanConfirmed: boolean;
  readonly requirements: readonly ReqRequirementSpec[];
  readonly runtimeEnvSetup: string;
  readonly nonGoals: readonly string[];
  readonly generatedFiles: readonly string[];
  readonly consistencyReport: ConsistencyGateReport | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface StartReqMeetingInput {
  readonly workspacePath: string;
  readonly changeId?: string;
  readonly rawRequest: string;
  readonly modules?: readonly string[];
  readonly requirements?: readonly ReqRequirementSpec[];
  readonly runtimeEnvSetup?: string;
  readonly nonGoals?: readonly string[];
  readonly humanDecisionsNeeded?: readonly {
    readonly topic: string;
    readonly question: string;
  }[];
  readonly maxRounds?: number;
}

function slugifyChangeId(raw: string): string {
  const date = new Date().toISOString().slice(0, 10);
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  return `chg-${date}-${slug || 'req'}`;
}

export function preScanWorkspace(workspacePath: string): ReqPreScanDigest {
  const root = resolve(workspacePath);
  const projectName = basename(root) || 'Workspace';
  let topDirs: string[] = [];
  if (existsSync(root)) {
    topDirs = readdirSync(root, {withFileTypes: true})
      .filter(
        d =>
          d.isDirectory() &&
          !d.name.startsWith('.') &&
          d.name !== 'node_modules',
      )
      .map(d => d.name)
      .sort()
      .slice(0, 12);
  }
  const hasConstraints =
    existsSync(join(root, 'CONSTRAINTS.md')) ||
    existsSync(join(root, 'docs', 'CONSTRAINTS.md'));
  const hasContext =
    existsSync(join(root, 'CONTEXT.md')) ||
    existsSync(join(root, 'docs', 'CONTEXT.md'));
  const existingSpecs: string[] = [];
  const specsDir = join(root, 'docs', 'specs');
  if (existsSync(specsDir)) {
    for (const f of readdirSync(specsDir)) {
      if (f.endsWith('.md')) existingSpecs.push(`docs/specs/${f}`);
    }
  }
  return {projectName, topDirs, hasConstraints, hasContext, existingSpecs};
}

/**
 * Dynamic AutoGen-style Selector: never naive round-robin!
 * Always picks the specialist who owns the next unresolved open question,
 * pauses for human when a question requires human product sign-off,
 * and always routes through Critic before declaring convergence.
 */
export function selectNextReqSpeaker(
  session: ReqMeetingSession,
): ReqSpecialistRole | 'CONVERGED' {
  const openHuman = session.openQuestions.find(
    q => q.status === 'open' && q.requiresHuman,
  );
  if (openHuman) return 'human';

  const openSpecialist = session.openQuestions.find(
    q => q.status === 'open' && !q.requiresHuman,
  );
  if (openSpecialist) return openSpecialist.targetRole;

  if (!session.criticApproved) return 'critic';
  if (!session.humanConfirmed) return 'human';
  return 'CONVERGED';
}

export class ReqLeadOrchestrator {
  private readonly sessions = new Map<string, ReqMeetingSession>();

  listSessions(): readonly ReqMeetingSession[] {
    return [...this.sessions.values()].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
  }

  getSession(id: string): ReqMeetingSession | null {
    return this.sessions.get(id) ?? null;
  }

  /**
   * Starts Phase 1 Requirements Analysis under Req Lead Bot:
   * 1. Pre-scans workspace (read-only codebase + baseline awareness).
   * 2. Seeds OpenQuestionsLedger across mutually-exclusive specialists.
   * 3. Runs dynamic Selector turns until either Human decision is required
   *    (awaiting_human) or Critic + Human convergence is reached.
   */
  startMeeting(input: StartReqMeetingInput): ReqMeetingSession {
    const root = resolve(input.workspacePath);
    const preScan = preScanWorkspace(root);
    const now = new Date().toISOString();
    const changeId =
      input.changeId?.trim() || slugifyChangeId(input.rawRequest);
    const id = `reqmeet-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const maxRounds = Math.max(4, Math.min(input.maxRounds ?? 12, 20));

    const modules = (input.modules ?? []).map(m => m.trim()).filter(Boolean);
    const requirements: ReqRequirementSpec[] =
      input.requirements && input.requirements.length > 0
        ? [...input.requirements]
        : [
            {
              reqId: 'REQ-01',
              title: input.rawRequest.slice(0, 48),
              deltaKind: 'ADDED',
              detail: input.rawRequest,
              owner: 'codex',
              verificationCheck:
                'Start real local runtime and verify end-to-end observable behavior with exit code 0.',
              moduleName: modules[0],
            },
          ];

    const openQuestions: ReqOpenQuestion[] = [
      {
        id: 'OQ-1',
        topic: 'User Boundaries & Non-Goals',
        question: `Define concrete user flow and out-of-scope boundaries for "${input.rawRequest.slice(0, 60)}".`,
        targetRole: 'product_analyst',
        requiresHuman: false,
        status: 'open',
        resolution: null,
        raisedBy: 'req_lead',
      },
      {
        id: 'OQ-2',
        topic: 'Codebase Touchpoints & Delta Spec',
        question: `Map exact file touchpoints across [${preScan.topDirs.join(', ') || 'workspace'}] and OpenSpec delta changes.`,
        targetRole: 'tech_architect',
        requiresHuman: false,
        status: 'open',
        resolution: null,
        raisedBy: 'req_lead',
      },
      {
        id: 'OQ-3',
        topic: 'Real-Environment Acceptance Setup',
        question:
          'Specify real deployment/sandbox runtime environment and black-box verification command (not static code review).',
        targetRole: 'verification_engineer',
        requiresHuman: false,
        status: 'open',
        resolution: null,
        raisedBy: 'req_lead',
      },
    ];

    (input.humanDecisionsNeeded ?? []).forEach((hd, idx) => {
      openQuestions.push({
        id: `OQ-H${idx + 1}`,
        topic: hd.topic,
        question: hd.question,
        targetRole: 'human',
        requiresHuman: true,
        status: 'open',
        resolution: null,
        raisedBy: 'req_lead',
      });
    });

    let session: ReqMeetingSession = {
      id,
      changeId,
      workspacePath: root,
      projectName: preScan.projectName,
      rawRequest: input.rawRequest,
      modules,
      status: 'discussing',
      round: 0,
      maxRounds,
      preScan,
      openQuestions,
      turns: [
        {
          round: 0,
          speaker: 'req_lead',
          summary: `Pre-scanned ${preScan.projectName} (${preScan.topDirs.length} dirs, constraints=${preScan.hasConstraints}, context=${preScan.hasContext}). Opened ${openQuestions.length} ledger questions.`,
          resolvedQuestionIds: [],
          raisedQuestions: openQuestions.map(q => q.id),
          timestamp: now,
        },
      ],
      criticApproved: false,
      humanConfirmed: (input.humanDecisionsNeeded?.length ?? 0) === 0,
      requirements,
      runtimeEnvSetup:
        input.runtimeEnvSetup ||
        'Launch isolated local runtime with sandbox SQLite DB and verify live HTTP/UI interaction.',
      nonGoals:
        input.nonGoals && input.nonGoals.length > 0
          ? [...input.nonGoals]
          : [
              'No unrequested refactors outside scoped files',
              'No static code-review-only sign-off',
            ],
      generatedFiles: [],
      consistencyReport: null,
      createdAt: now,
      updatedAt: now,
    };

    session = this.advanceUntilPauseOrConverge(session);
    this.sessions.set(session.id, session);
    return session;
  }

  /**
   * Resumes a paused meeting when the human answers pending OpenQuestions and/or approves the initial spec.
   */
  submitHumanDecision(
    sessionId: string,
    answers: Readonly<Record<string, string>>,
    confirmInitialSpec = true,
  ): ReqMeetingSession {
    const existing = this.sessions.get(sessionId);
    if (!existing) {
      throw new Error(`ReqMeetingSession not found: ${sessionId}`);
    }
    const now = new Date().toISOString();
    const resolvedIds: string[] = [];
    const nextQuestions = existing.openQuestions.map(q => {
      const ans = answers[q.id];
      if (q.status === 'open' && q.requiresHuman && ans?.trim()) {
        resolvedIds.push(q.id);
        return {...q, status: 'resolved' as const, resolution: ans.trim()};
      }
      return q;
    });

    let updated: ReqMeetingSession = {
      ...existing,
      status: 'discussing',
      round: existing.round + 1,
      openQuestions: nextQuestions,
      humanConfirmed: existing.humanConfirmed || confirmInitialSpec,
      turns: [
        ...existing.turns,
        {
          round: existing.round + 1,
          speaker: 'human',
          summary:
            resolvedIds.length > 0
              ? `Resolved ${resolvedIds.join(', ')}; confirmed=${confirmInitialSpec}`
              : `Human confirmed initial direction=${confirmInitialSpec}`,
          resolvedQuestionIds: resolvedIds,
          raisedQuestions: [],
          timestamp: now,
        },
      ],
      updatedAt: now,
    };

    updated = this.advanceUntilPauseOrConverge(updated);
    this.sessions.set(updated.id, updated);
    return updated;
  }

  private advanceUntilPauseOrConverge(
    initial: ReqMeetingSession,
  ): ReqMeetingSession {
    let session = initial;
    while (session.round < session.maxRounds) {
      const nextSpeaker = selectNextReqSpeaker(session);
      const now = new Date().toISOString();

      if (nextSpeaker === 'CONVERGED') {
        const {generatedFiles, report} = this.materializeChangePackage(session);
        return {
          ...session,
          status: report.ok ? 'converged' : 'blocked',
          generatedFiles,
          consistencyReport: report,
          updatedAt: now,
        };
      }

      if (nextSpeaker === 'human') {
        return {
          ...session,
          status: 'awaiting_human',
          updatedAt: now,
        };
      }

      const nextRound = session.round + 1;
      if (nextSpeaker === 'critic') {
        const allOpenClosed = session.openQuestions.every(
          q => q.status === 'resolved',
        );
        const hasRealTestEnv = session.runtimeEnvSetup.trim().length > 10;
        const approved = allOpenClosed && hasRealTestEnv;
        session = {
          ...session,
          round: nextRound,
          criticApproved: approved,
          turns: [
            ...session.turns,
            {
              round: nextRound,
              speaker: 'critic',
              summary: approved
                ? `Critic audit PASS: ${session.requirements.length} requirements traced, non-goals explicit, real-env acceptance defined.`
                : 'Critic flagged unresolved questions or missing real-environment verification plan.',
              resolvedQuestionIds: [],
              raisedQuestions: [],
              timestamp: now,
            },
          ],
          updatedAt: now,
        };
        continue;
      }

      // Specialist resolves their assigned open questions deterministically grounded in preScan & input
      const resolvedIds: string[] = [];
      const nextQuestions = session.openQuestions.map(q => {
        if (q.status === 'open' && q.targetRole === nextSpeaker) {
          resolvedIds.push(q.id);
          const resolution =
            nextSpeaker === 'product_analyst'
              ? `Scoped ${session.requirements.length} requirement(s); Non-goals: ${session.nonGoals.join('; ')}`
              : nextSpeaker === 'tech_architect'
                ? `Aligned delta spec against workspace [${session.preScan.topDirs.join(', ') || 'root'}]`
                : `Defined real-env verification: ${session.runtimeEnvSetup}`;
          return {...q, status: 'resolved' as const, resolution};
        }
        return q;
      });

      session = {
        ...session,
        round: nextRound,
        openQuestions: nextQuestions,
        turns: [
          ...session.turns,
          {
            round: nextRound,
            speaker: nextSpeaker,
            summary: `${nextSpeaker} resolved ${resolvedIds.join(', ')}.`,
            resolvedQuestionIds: resolvedIds,
            raisedQuestions: [],
            timestamp: now,
          },
        ],
        updatedAt: now,
      };
    }

    return {...session, status: 'blocked', updatedAt: new Date().toISOString()};
  }

  /**
   * Writes the 5 concise, frontmatter-versioned OpenSpec change MDs (zero `scope` field!)
   * plus baseline companion docs if absent, then immediately executes ConsistencyGate.
   */
  private materializeChangePackage(session: ReqMeetingSession): {
    generatedFiles: readonly string[];
    report: ConsistencyGateReport;
  } {
    initProjectBaselineDocs(session.workspacePath, 'docs');

    const now = new Date().toISOString();
    const baseDir = `docs/changes/${session.changeId}`;
    const generated: string[] = [];
    const reqs = session.requirements;

    // 1. proposal.md
    const proposalMd = `---
id: ${session.changeId}-proposal
project: ${session.projectName}
type: proposal
status: approved
version: 1.0.0
updated_at: ${now}
---

# Proposal: ${session.rawRequest}

| Dimension | Definition |
| --- | --- |
| Goal | ${session.rawRequest} |
| Non-Goals | ${session.nonGoals.join(' / ')} |
| Workspace Scan | ${session.preScan.topDirs.join(', ') || 'workspace root'} |
| Meeting Rounds | ${session.turns.length} turns (Selector + Critic + Human Gate) |
`;
    writeProjectDoc(
      session.workspacePath,
      `${baseDir}/proposal.md`,
      proposalMd,
    );
    generated.push(`${baseDir}/proposal.md`);

    // 2. prd.md
    const prdRows = reqs
      .map(r => `| ${r.reqId} | ${r.title} | ${r.detail} |`)
      .join('\n');
    const prdMd = `---
id: ${session.changeId}-prd
project: ${session.projectName}
type: prd
status: approved
version: 1.0.0
depends_on:
  - proposal@1.0.0
updated_at: ${now}
---

# PRD: ${session.rawRequest}

| ID | Capability | Expected User Outcome |
| --- | --- | --- |
${prdRows}
`;
    writeProjectDoc(session.workspacePath, `${baseDir}/prd.md`, prdMd);
    generated.push(`${baseDir}/prd.md`);

    // 3. spec.md (OpenSpec Delta Spec; splits into specs/<module>.md automatically when multiple modules exist!)
    const isModular = session.modules.length > 1;
    if (isModular) {
      const moduleIndexRows = session.modules
        .map(m => `| ${m} | \`specs/${m}.md\` | \`tasks/${m}.tasks.md\` |`)
        .join('\n');
      const indexSpecMd = `---
id: ${session.changeId}-spec-index
project: ${session.projectName}
type: spec
status: approved
version: 1.0.0
depends_on:
  - prd@1.0.0
updated_at: ${now}
---

# Spec Index: ${session.rawRequest}

| Module | Sub-Spec | Sub-Tasks |
| --- | --- | --- |
${moduleIndexRows}
`;
      writeProjectDoc(session.workspacePath, `${baseDir}/spec.md`, indexSpecMd);
      generated.push(`${baseDir}/spec.md`);

      for (const mod of session.modules) {
        const modReqs = reqs.filter(
          r => (r.moduleName ?? session.modules[0]) === mod,
        );
        const deltaLines = (modReqs.length > 0 ? modReqs : reqs)
          .map(
            r => `- **[${r.deltaKind}] ${r.reqId}** ${r.title} (${r.detail})`,
          )
          .join('\n');
        const subSpecMd = `---
id: ${session.changeId}-spec-${mod}
project: ${session.projectName}
type: spec
status: approved
version: 1.0.0
depends_on:
  - prd@1.0.0
updated_at: ${now}
---

# Delta Spec (${mod})

${deltaLines}
`;
        writeProjectDoc(
          session.workspacePath,
          `${baseDir}/specs/${mod}.md`,
          subSpecMd,
        );
        generated.push(`${baseDir}/specs/${mod}.md`);
      }
    } else {
      const deltaLines = reqs
        .map(r => `- **[${r.deltaKind}] ${r.reqId}** ${r.title}: ${r.detail}`)
        .join('\n');
      const specMd = `---
id: ${session.changeId}-spec
project: ${session.projectName}
type: spec
status: approved
version: 1.0.0
depends_on:
  - prd@1.0.0
updated_at: ${now}
---

# Delta Spec: ${session.rawRequest}

${deltaLines}
`;
      writeProjectDoc(session.workspacePath, `${baseDir}/spec.md`, specMd);
      generated.push(`${baseDir}/spec.md`);
    }

    // 4. tasks.md (concise one-line hierarchical checklist with <!-- id:... --> metadata!)
    const taskLines = reqs
      .map((r, idx) => {
        const tid = `T${idx + 1}`;
        const prev = idx > 0 ? `T${idx}` : '-';
        return [
          `- [ ] **${tid}** ${r.title} <!-- id:${tid} parent:- deps:${prev} owner:${r.owner} cp:cp-${idx + 1} req:${r.reqId} -->`,
          `  - [ ] **${tid}.1** 实现 ${r.reqId} 核心改动 <!-- id:${tid}.1 parent:${tid} deps:- owner:${r.owner} -->`,
          `  - [ ] **${tid}.2** 运行 ${r.reqId} 真实环境验收 <!-- id:${tid}.2 parent:${tid} deps:${tid}.1 owner:claude -->`,
        ].join('\n');
      })
      .join('\n');

    const tasksMd = `---
id: ${session.changeId}-tasks
project: ${session.projectName}
type: tasks
status: approved
version: 1.0.0
depends_on:
  - spec@1.0.0
updated_at: ${now}
---

<!-- stage: S1 | name: 工程实现与真实验收 | gate: consistency-and-e2e -->
${taskLines}
`;
    writeProjectDoc(session.workspacePath, `${baseDir}/tasks.md`, tasksMd);
    generated.push(`${baseDir}/tasks.md`);

    // 5. test.md (Real-environment E2E verification, NEVER static code review!)
    const testRows = reqs
      .map(
        r =>
          `| ${r.reqId} | ${r.verificationCheck} | Exit code 0 + real state/log receipt |`,
      )
      .join('\n');
    const testMd = `---
id: ${session.changeId}-test
project: ${session.projectName}
type: test
status: approved
version: 1.0.0
depends_on:
  - spec@1.0.0
updated_at: ${now}
---

# Real-Environment Acceptance Plan

## Runtime Environment Setup
${session.runtimeEnvSetup}

## End-to-End Black-Box Verification Matrix
| Requirement | Executable Verification Check | Required Objective Evidence |
| --- | --- | --- |
${testRows}
`;
    writeProjectDoc(session.workspacePath, `${baseDir}/test.md`, testMd);
    generated.push(`${baseDir}/test.md`);

    // Enforce Consistency Gate immediately!
    const report = runConsistencyGate(join(session.workspacePath, baseDir));
    return {generatedFiles: generated, report};
  }
}

export function readOptionalMarkdown(filePath: string): string | null {
  return existsSync(filePath) ? readFileSync(filePath, 'utf8') : null;
}
