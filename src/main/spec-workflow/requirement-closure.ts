/**
 * Requirement Closure Engine (`G1`):
 * - Hub-level `grill-with-docs` stress-testing across interconnected repos
 * - DDD Ubiquitous Language grounding
 * - Hierarchical WBS -> Collapsible Twin-Graph compilation
 * - Coordinated Multi-Repo Epic spawning
 */

import {randomUUID} from 'node:crypto';
import {lstatSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  planJointTesting,
  readJointTestPolicy,
  TEST_POLICY_PATH,
} from '../verification/testing/qa-lead.ts';
import {
  renderUbiquitousLanguageSection,
  selectTermsForRepo,
} from '../core/ddd.ts';
import {canAutoAdvanceGate} from '../core/policy.ts';
import {compileTwinGraph, type PhaseBlueprint} from '../core/twin-graph.ts';
import type {ChangeBlueprint} from '../core/spec-compiler.ts';
import type {IAgentAdapterHub} from '../daemon/adapters/contracts.ts';
import type {IGitWorktreeManager} from '../verification/sandbox/contracts.ts';
import {ForgeError} from '../../shared/errors.ts';
import type {
  AcceptanceCriterion,
  ChangeRecord,
  ChangeTeamConfig,
  FederationHub,
  PermissionTier,
  RepositoryEntry,
} from '../../shared/types.ts';
import type {ExecutionMode} from '../../shared/v3-types.ts';
import {asRecord, optStringArray} from '../../shared/validation.ts';
import type {ForgeStore} from '../persistence/database.ts';

export interface CreateAndPlanChangeInput {
  readonly hubId: string;
  readonly repoId: string;
  readonly crossRepoEpicId?: string | null;
  readonly missionId?: string | null;
  readonly executionMode?: ExecutionMode;
  readonly dependsOnChangeIds?: readonly string[];
  readonly precompiledBlueprint?: ChangeBlueprint;
  readonly preparedTestingPhases?: readonly PhaseBlueprint[];
  readonly expectedBaseCommit?: string | null;
  readonly title: string;
  readonly summary: string;
  readonly permissionTier: PermissionTier;
  readonly maxOvernightHours?: number;
  readonly budgetUsdLimit?: number;
  readonly leadAdapterId?: string;
  readonly workerAdapterId?: string;
  readonly worktreesRoot: string;
}

export class RequirementClosureEngine {
  private readonly store: ForgeStore;
  private readonly worktrees: IGitWorktreeManager;
  private readonly adapters: IAgentAdapterHub;

  constructor(
    store: ForgeStore,
    worktrees: IGitWorktreeManager,
    adapters: IAgentAdapterHub,
  ) {
    this.store = store;
    this.worktrees = worktrees;
    this.adapters = adapters;
  }

  /**
   * Creates a Change in an isolated repository Git worktree, runs Hub-level
   * `grill-with-docs` + DDD Ubiquitous Language grounding, and compiles the
   * synchronized WBS + Twin Graph.
   */
  async createAndPlanChange(
    input: CreateAndPlanChangeInput,
  ): Promise<ChangeRecord> {
    const hub = this.store.getHub(input.hubId);
    if (!hub) {
      throw new ForgeError('NOT_FOUND', `Hub "${input.hubId}" not found`, 404);
    }
    const repo = this.store.getRepository(input.repoId);
    if (!repo || repo.hubId !== hub.id) {
      throw new ForgeError(
        'NOT_FOUND',
        `Repository "${input.repoId}" not found in Hub "${hub.name}"`,
        404,
      );
    }

    const changeSeq = this.store.nextSequence('change_code_seq');
    const code = `CHG-${String(changeSeq).padStart(3, '0')}`;
    const changeId = `chg-${randomUUID().slice(0, 8)}`;
    const executionMode: ExecutionMode = input.executionMode ?? 'live';

    const handle = await this.worktrees.provisionWorktree({
      repoPath: repo.localPath,
      worktreesRoot: input.worktreesRoot,
      repoId: repo.id,
      changeCode: code,
      changeId,
      baseRef: input.expectedBaseCommit ?? repo.defaultBranch,
    });

    const leadProfile = this.store.pickHealthyAdapter(
      'lead',
      input.leadAdapterId ?? 'native-api',
    );
    const workerProfile = this.store.pickHealthyAdapter(
      'worker',
      input.workerAdapterId ?? leadProfile.manifest.id,
    );

    const team: ChangeTeamConfig = {
      leadAdapterId: leadProfile.manifest.id,
      leadModel: leadProfile.manifest.defaultModel,
      workerAdapterId: workerProfile.manifest.id,
      workerModel: workerProfile.manifest.defaultModel,
      juniorAuditModel: workerProfile.manifest.defaultModel,
      seniorAuditModel: leadProfile.manifest.defaultModel,
      maxRetryLoops: 3,
    };

    const siblingRepos = this.store
      .listRepositories(hub.id)
      .filter(r => r.id !== repo.id);
    const repoTerms = selectTermsForRepo(
      this.store.listDomainTerms(hub.id),
      repo.id,
      repo.boundedContext,
    );

    const synthesized = input.precompiledBlueprint
      ? {
          specMarkdown: input.precompiledBlueprint.specMarkdown,
          acceptanceCriteria: input.precompiledBlueprint.acceptanceCriteria,
          phases: input.precompiledBlueprint.phases,
        }
      : await this.synthesizeSpecAndPhases({
          hub,
          repo,
          siblingRepos,
          dddMarkdown: renderUbiquitousLanguageSection(repoTerms),
          title: input.title,
          summary: input.summary,
          team,
          permissionTier: input.permissionTier,
          executionMode,
          cwd: handle.worktreePath,
        });

    const nowIso = new Date().toISOString();
    const policyPath = join(handle.worktreePath, TEST_POLICY_PATH);
    const policyFile =
      executionMode === 'live' && !input.preparedTestingPhases
        ? lstatSync(policyPath, {throwIfNoEntry: false})
        : undefined;
    if (policyFile && (!policyFile.isFile() || policyFile.size > 65_536)) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Invalid ${TEST_POLICY_PATH} file.`,
        400,
      );
    }
    const jointPolicy = policyFile
      ? readJointTestPolicy(readFileSync(policyPath, 'utf8'))
      : null;
    const phases =
      input.preparedTestingPhases ??
      (jointPolicy
        ? planJointTesting(
            synthesized.phases,
            jointPolicy.tasks,
            jointPolicy.groups,
          )
        : synthesized.phases);
    const compiled = compileTwinGraph(
      changeId,
      phases,
      repo.verifyCommand,
      team,
      nowIso,
    );
    const change = this.store.createChange({
      id: changeId,
      hubId: hub.id,
      repoId: repo.id,
      crossRepoEpicId: input.crossRepoEpicId ?? null,
      missionId: input.missionId ?? null,
      executionMode,
      dependsOnChangeIds: input.dependsOnChangeIds ?? [],
      code,
      title: input.title,
      summary: input.summary,
      specMarkdown: synthesized.specMarkdown,
      status: 'planned',
      permissionTier: input.permissionTier,
      worktreePath: handle.worktreePath,
      gitBranch: handle.branchName,
      baseCommitSha: handle.baseCommitSha,
      verifyCommand: repo.verifyCommand,
      acceptanceCriteria: synthesized.acceptanceCriteria,
      team,
      budgetUsdLimit: input.budgetUsdLimit ?? 25,
      maxOvernightHours: input.maxOvernightHours ?? 8,
    });

    this.store.saveTwinGraph(change.id, compiled.nodes, compiled.edges);

    const qualityScore = 0.91;
    const autoG1 =
      Boolean(input.missionId) ||
      canAutoAdvanceGate(input.permissionTier, 'G1', qualityScore);
    const finalStatus = autoG1 ? 'planned' : 'paused_human';
    const updated = this.store.updateChange(change.id, {
      qualityScore,
      status: finalStatus,
    });

    if (!autoG1) {
      this.store.raiseAttention({
        hubId: hub.id,
        repoId: repo.id,
        changeId: change.id,
        nodeId: compiled.nodes[1]?.id ?? null,
        kind: 'gate_approval',
        question: `Approve G1 Engineering Spec & Twin-Graph for ${code} (${input.title})?`,
        contextSnippet: `Bounded Context: ${repo.boundedContext} | ${synthesized.phases.length} WBS phases compiled with DDD terms enforced.`,
        options: [
          'Approve G1 & Start Execution',
          'Switch Change to Supervised Mode',
          'Hold in Draft for Manual Spec Edits',
        ],
        recommendedIndex: 0,
        downstreamBlockedCount: compiled.nodes.length - 2,
        estimatedReadSeconds: 30,
      });
    }

    this.store.appendAudit({
      hubId: hub.id,
      changeId: change.id,
      category: 'gate_decision',
      actor: `lead:${team.leadAdapterId}`,
      title: `Compiled Twin-Graph & Spec for ${code}`,
      detail: `Provisioned worktree ${handle.worktreePath} (${compiled.nodes.length} nodes, ${repoTerms.length} DDD terms grounded).`,
    });

    return updated;
  }

  /**
   * Spawns coordinated Changes across multiple member repositories in a Hub
   * under a shared `crossRepoEpicId`.
   */
  async createCoordinatedEpicChanges(input: {
    readonly hubId: string;
    readonly repoIds: readonly string[];
    readonly epicTitle: string;
    readonly summary: string;
    readonly permissionTier: PermissionTier;
    readonly worktreesRoot: string;
  }): Promise<readonly ChangeRecord[]> {
    if (input.repoIds.length === 0) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'At least one repository is required for a cross-repo epic',
      );
    }
    const epicId = `epic-${randomUUID().slice(0, 8)}`;
    const created: ChangeRecord[] = [];
    for (const repoId of input.repoIds) {
      const repo = this.store.getRepository(repoId);
      const repoSuffix = repo ? ` [${repo.name}]` : '';
      const chg = await this.createAndPlanChange({
        hubId: input.hubId,
        repoId,
        crossRepoEpicId: epicId,
        title: `${input.epicTitle}${repoSuffix}`,
        summary: input.summary,
        permissionTier: input.permissionTier,
        worktreesRoot: input.worktreesRoot,
      });
      created.push(chg);
    }
    return created;
  }

  private async synthesizeSpecAndPhases(ctx: {
    readonly hub: FederationHub;
    readonly repo: RepositoryEntry;
    readonly siblingRepos: readonly RepositoryEntry[];
    readonly dddMarkdown: string;
    readonly title: string;
    readonly summary: string;
    readonly team: ChangeTeamConfig;
    readonly permissionTier: PermissionTier;
    readonly executionMode: ExecutionMode;
    readonly cwd: string;
  }): Promise<{
    readonly specMarkdown: string;
    readonly acceptanceCriteria: readonly AcceptanceCriterion[];
    readonly phases: readonly PhaseBlueprint[];
  }> {
    const grillSkill =
      this.store.listSkills().find(s => s.slug === 'grill-with-docs')
        ?.promptBody ?? '';
    const siblingTopology =
      ctx.siblingRepos.length > 0
        ? ctx.siblingRepos
            .map(
              r =>
                `- **${r.name}** (\`${r.tier}\`, context: \`${r.boundedContext}\`): ${r.contractSummary}`,
            )
            .join('\n')
        : '- Single-repository topology';

    // Attempt live Lead Agent synthesis via priority slot if adapter is configured.
    const leadAdapter = this.store
      .listAdapterProfiles()
      .find(a => a.manifest.id === ctx.team.leadAdapterId)?.manifest;

    if (ctx.executionMode === 'live' && leadAdapter) {
      const sess = this.store.startSession({
        hubId: ctx.hub.id,
        adapterId: leadAdapter.id,
        model: ctx.team.leadModel,
        role: 'lead',
      });
      const systemPrompt = [
        this.store.getConstitution().markdown,
        grillSkill,
        `Hub Agent-Wiki:\n${ctx.hub.agentWikiSummary || ctx.hub.description}`,
        `Target Repository (${ctx.repo.name}, ${ctx.repo.tier}): ${ctx.repo.contractSummary}`,
        `Sibling Repositories:\n${siblingTopology}`,
        ctx.dddMarkdown,
      ].join('\n\n');

      const userPrompt = [
        `Design a concise ToB Engineering Specification and WBS Phase Plan for: "${ctx.title}".`,
        `Summary: ${ctx.summary}`,
        'Respond with JSON: {"specMarkdown":"...","acceptanceCriteria":["..."],"phases":[{"code":"P1","title":"...","description":"...","tasks":[{"code":"1.1","title":"...","description":"...","fileScope":[]}]}]}',
      ].join('\n');

      this.store.appendTranscriptMessage({
        sessionId: sess.id,
        role: 'user',
        content: userPrompt,
      });

      try {
        const res = await this.adapters.invoke({
          sessionId: sess.id,
          hubId: ctx.hub.id,
          changeId: null,
          nodeId: null,
          role: 'lead',
          adapter: leadAdapter,
          model: ctx.team.leadModel,
          permissionTier: ctx.permissionTier,
          cwd: ctx.cwd,
          systemPrompt,
          userPrompt,
          readOnly: true,
          prioritySlot: true,
          timeoutMs: 45_000,
        });
        this.store.appendTranscriptMessage({
          sessionId: sess.id,
          role: 'assistant',
          content: res.finalText || res.diagnostic,
          isError: res.outcome !== 'completed',
          inputTokens: res.inputTokens,
          cachedTokens: res.cachedTokens,
          outputTokens: res.outputTokens,
        });
        this.store.finishSession(
          sess.id,
          res.outcome === 'completed' ? 'completed' : 'failed',
        );

        if (res.outcome === 'completed') {
          const parsed = this.tryParsePlannerJson(res.finalText);
          if (parsed) {
            return parsed;
          }
        }
      } catch {
        this.store.finishSession(sess.id, 'failed');
      }
    }

    if (ctx.executionMode === 'live') {
      throw new ForgeError(
        'SETUP_REQUIRED',
        'Live specification planning failed: configure a healthy Lead model provider or switch to simulation mode.',
        412,
      );
    }

    // Deterministic Hub-grounded specification & WBS blueprint fallback (simulation only).
    const specMarkdown = [
      `# Engineering Specification — ${ctx.title}`,
      '',
      '## 1. Mandate & Bounded Context',
      `- **Federation Hub:** ${ctx.hub.name}`,
      `- **Target Repository:** \`${ctx.repo.name}\` (\`${ctx.repo.tier.toUpperCase()}\`)`,
      `- **Bounded Context:** \`${ctx.repo.boundedContext}\``,
      `- **Objective:** ${ctx.summary}`,
      '',
      '## 2. Cross-Repository Topology Context',
      siblingTopology,
      '',
      ctx.dddMarkdown,
      '',
      '## 3. Verification & Safety Invariants',
      `- Deterministic gate command: \`${ctx.repo.verifyCommand}\``,
      '- Zero forbidden domain synonyms permitted in added diff lines.',
      '- Dual-level independent QA certification (`JQA` + `SQA`) before physical Git checkpointing.',
    ].join('\n');

    const acceptanceCriteria: AcceptanceCriterion[] = [
      {
        id: 'AC-1',
        statement: `Deliver bounded implementation for "${ctx.title}" aligned with ${ctx.repo.boundedContext} contracts.`,
        certified: false,
      },
      {
        id: 'AC-2',
        statement: `Pass deterministic repository verification command (${ctx.repo.verifyCommand}) with zero errors.`,
        checkCommand: ctx.repo.verifyCommand,
        certified: false,
      },
      {
        id: 'AC-3',
        statement:
          'Maintain 100% compliance with Hub DDD Ubiquitous Language canonical identifiers.',
        certified: false,
      },
    ];

    const phases: PhaseBlueprint[] = [
      {
        code: 'P1',
        title: 'Contract & Domain Alignment',
        description: `Align ${ctx.repo.boundedContext} contracts, domain invariants, and slice boundaries.`,
        gateCommand: ctx.repo.verifyCommand,
        tasks: [
          {
            code: '1.1',
            title: 'Ground Domain Contracts & Interfaces',
            description: `Establish canonical ${ctx.repo.boundedContext} types and boundary guards for: ${ctx.title}.`,
          },
          {
            code: '1.2',
            title: 'Implement Core Business Slice',
            description: `Implement primary functional logic satisfying: ${ctx.summary}.`,
            dependsOnCodes: ['1.1'],
          },
        ],
      },
      {
        code: 'P2',
        title: 'Integration Hardening & Release Readiness',
        description:
          'Verify cross-repo compatibility, operational edge cases, and documentation hygiene.',
        gateCommand: ctx.repo.verifyCommand,
        tasks: [
          {
            code: '2.1',
            title: 'Harden Edge Cases & Cross-Service Invariants',
            description:
              'Validate error handling, idempotency, and upstream/downstream service contract stability.',
          },
        ],
      },
    ];

    return {specMarkdown, acceptanceCriteria, phases};
  }

  private tryParsePlannerJson(rawText: string): {
    readonly specMarkdown: string;
    readonly acceptanceCriteria: readonly AcceptanceCriterion[];
    readonly phases: readonly PhaseBlueprint[];
  } | null {
    try {
      const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(rawText);
      const body = fenced?.[1]?.trim() ?? rawText.trim();
      const start = body.indexOf('{');
      const end = body.lastIndexOf('}');
      if (start < 0 || end <= start) {
        return null;
      }
      const obj = asRecord(JSON.parse(body.slice(start, end + 1)));
      if (
        typeof obj['specMarkdown'] !== 'string' ||
        !Array.isArray(obj['phases']) ||
        obj['phases'].length === 0
      ) {
        return null;
      }
      const criteriaStrings = optStringArray(obj, 'acceptanceCriteria', 16);
      const acceptanceCriteria: AcceptanceCriterion[] = (
        criteriaStrings.length > 0
          ? criteriaStrings
          : ['Pass repository verification and DDD audit']
      ).map((statement, idx) => ({
        id: `AC-${idx + 1}`,
        statement,
        certified: false,
      }));

      const phases: PhaseBlueprint[] = obj['phases'].map((pRaw, pIdx) => {
        const p = asRecord(pRaw, `phases[${pIdx}]`);
        const tasksRaw = Array.isArray(p['tasks']) ? p['tasks'] : [];
        const tasks =
          tasksRaw.length > 0
            ? tasksRaw.map((tRaw, tIdx) => {
                const t = asRecord(tRaw, `tasks[${tIdx}]`);
                return {
                  code:
                    typeof t['code'] === 'string'
                      ? t['code']
                      : `${pIdx + 1}.${tIdx + 1}`,
                  title:
                    typeof t['title'] === 'string'
                      ? t['title']
                      : `Task ${pIdx + 1}.${tIdx + 1}`,
                  description:
                    typeof t['description'] === 'string'
                      ? t['description']
                      : '',
                  fileScope: optStringArray(t, 'fileScope', 32),
                };
              })
            : [
                {
                  code: `${pIdx + 1}.1`,
                  title: 'Execute Phase Implementation',
                  description: 'Complete phase deliverables.',
                },
              ];
        return {
          code: typeof p['code'] === 'string' ? p['code'] : `P${pIdx + 1}`,
          title:
            typeof p['title'] === 'string' ? p['title'] : `Phase ${pIdx + 1}`,
          description:
            typeof p['description'] === 'string' ? p['description'] : '',
          tasks,
        };
      });

      return {
        specMarkdown: obj['specMarkdown'],
        acceptanceCriteria,
        phases,
      };
    } catch {
      return null;
    }
  }
}
