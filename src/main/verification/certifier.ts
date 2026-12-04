import {
  findCertifiedCandidate,
  guardCandidatePatch,
} from '../daemon/runtime-watchdog.ts';
import {TaskGitCandidate} from '../git/task-git-candidate.ts';
import {randomBytes} from 'node:crypto';
import {existsSync} from 'node:fs';
import {
  detectTerminologyDrift,
  renderUbiquitousLanguageSection,
  selectTermsForRepo,
} from '../core/ddd.ts';
import {
  classifyFailure,
  detectDestructiveContractChanges,
  normalizeErrorFingerprint,
} from '../core/failure-guard.ts';
import {isFileInsideScope} from '../core/glob-scope.ts';
import {
  analyzeTestQualityInDiff,
  detectImportCycles,
} from '../core/static-gates.ts';
import {
  dslArray,
  dslBoolean,
  dslNumber,
  dslObject,
  dslString,
  extractJsonPayload,
} from '../core/schema-dsl.ts';
import type {IAgentAdapterHub} from '../daemon/adapters/contracts.ts';
import type {
  IGitWorktreeManager,
  ISandboxProcessRunner,
} from './sandbox/contracts.ts';
import type {ForgeErrorCode} from '../../shared/errors.ts';
import type {ChangeRecord, GraphNode} from '../../shared/types.ts';
import type {FailureCategory} from '../../shared/v3-types.ts';
import {parseFailClosedAuditJson} from '../../shared/validation.ts';
import type {ForgeStore} from '../persistence/database.ts';

export interface CertificationVerdict {
  readonly certificationMode?: 'live' | 'simulation';
  readonly candidateReceiptDigest?: string;
  readonly certified: boolean;
  readonly score: number;
  readonly reasonCode: ForgeErrorCode | 'OK';
  readonly summary: string;
  readonly diagnostics: readonly string[];
  readonly outcome?:
    'completed' | 'rate_limited' | 'env_fault' | 'task_failure';
  readonly retryAfterSeconds?: number;
  readonly failureCategory?: FailureCategory;
  readonly errorFingerprint?: string;
  readonly plainAdvice?: string;
}

const criteriaResultSchema = dslObject({
  criterionId: dslString(80, 1),
  passed: dslBoolean,
  evidence: dslString(500, 1),
});

const auditVerdictSchema = dslObject({
  certified: dslBoolean,
  score: dslNumber(0, 1),
  summary: dslString(1000, 1),
  dddDriftTerms: dslArray(dslString(200, 1), 0, 24),
  criteriaResults: dslArray(criteriaResultSchema, 0, 32),
  diagnostics: dslArray(dslString(400, 1), 0, 24),
});

function sliceDiffPrioritized(
  patch: string,
  fileScope: readonly string[],
  maxBytes = 32_768,
): string {
  if (!patch || patch.length <= maxBytes) {
    return patch;
  }
  const sections = patch.split(/(?=^diff --git )/m).filter(Boolean);
  if (sections.length <= 1) {
    return `${patch.slice(0, maxBytes - 48)}\n... [TRUNCATED BY 32KB DIFF SLICER] ...`;
  }

  const prioritized: string[] = [];
  const secondary: string[] = [];
  for (const sec of sections) {
    const headerMatch = /^diff --git a\/(.+?) b\/(.+?)$/m.exec(sec);
    const filePath = headerMatch?.[2] ?? headerMatch?.[1] ?? '';
    if (
      fileScope.length > 0 &&
      filePath &&
      isFileInsideScope(filePath, fileScope)
    ) {
      prioritized.push(sec);
    } else {
      secondary.push(sec);
    }
  }

  let used = 0;
  const out: string[] = [];
  for (const sec of [...prioritized, ...secondary]) {
    const remaining = maxBytes - used;
    if (remaining <= 160) {
      out.push('\n... [REMAINING DIFF SECTIONS OMITTED AT 32KB BUDGET] ...');
      break;
    }
    if (sec.length <= remaining) {
      out.push(sec);
      used += sec.length;
    } else {
      const cap = Math.max(120, remaining - 64);
      out.push(`${sec.slice(0, cap)}\n... [FILE DIFF TRUNCATED] ...\n`);
      used += cap + 36;
    }
  }
  return out.join('');
}

export class CompletionCertifier {
  private readonly store: ForgeStore;
  private readonly runner: ISandboxProcessRunner;
  private readonly worktrees: IGitWorktreeManager;
  private readonly adapters: IAgentAdapterHub;

  constructor(
    store: ForgeStore,
    runner: ISandboxProcessRunner,
    worktrees: IGitWorktreeManager,
    adapters: IAgentAdapterHub,
  ) {
    this.store = store;
    this.runner = runner;
    this.worktrees = worktrees;
    this.adapters = adapters;
  }

  async certifyNode(
    change: ChangeRecord,
    node: GraphNode,
    sinceCommitSha?: string,
    signal?: AbortSignal,
  ): Promise<CertificationVerdict> {
    const baselineSha = sinceCommitSha || change.baseCommitSha;
    switch (node.kind) {
      case 'verify':
        return this.certifySpecIntegrity(change);
      case 'gates':
        return this.certifyHardGates(change, node, baselineSha, signal);
      case 'selfcheck':
        return this.certifySelfCheck(change, node, baselineSha);
      case 'audit_jqa':
        return this.certifyAudit(change, node, 'junior', baselineSha, signal);
      case 'audit_sqa':
        return this.certifyAudit(change, node, 'senior', baselineSha, signal);
      default:
        return {
          certified: true,
          score: 1,
          reasonCode: 'OK',
          summary: `Structural node ${node.code} verified.`,
          diagnostics: [],
        };
    }
  }

  private certifySpecIntegrity(change: ChangeRecord): CertificationVerdict {
    if (change.specMarkdown.trim().length < 40) {
      return {
        certified: false,
        score: 0.2,
        reasonCode: 'VALIDATION_ERROR',
        summary: 'Specification markdown is incomplete (< 40 chars).',
        diagnostics: ['Populate engineering specification before execution.'],
      };
    }
    const repo = this.store.getRepository(change.repoId);
    const terms = selectTermsForRepo(
      this.store.listDomainTerms(change.hubId),
      change.repoId,
      repo?.boundedContext,
    );
    const drift = detectTerminologyDrift(change.specMarkdown, terms);
    if (drift.length > 0) {
      return {
        certified: false,
        score: 0.3,
        reasonCode: 'DDD_DRIFT_DETECTED',
        summary: `Specification contains ${drift.length} forbidden DDD synonym(s).`,
        diagnostics: drift.map(
          d =>
            `Line ${d.lineNumber}: forbidden "${d.forbiddenAlias}" -> use canonical "${d.canonicalTerm}" (${d.boundedContext})`,
        ),
      };
    }
    return {
      certified: true,
      score: 0.95,
      reasonCode: 'OK',
      summary: `Spec & ${terms.length} DDD domain term(s) verified clean.`,
      diagnostics: [],
    };
  }

  private async certifyHardGates(
    change: ChangeRecord,
    node: GraphNode,
    baselineSha: string,
    signal?: AbortSignal,
  ): Promise<CertificationVerdict> {
    const cmd = (node.gateCommand ?? change.verifyCommand).trim();
    const blocked = this.store.getConstitution().blockedCommands;

    const diff = await this.worktrees.diffSinceCommit(
      change.worktreePath,
      baselineSha,
    );
    const violations = guardCandidatePatch(
      diff.patch,
      diff.changedFiles,
      node.fileScope.length ? node.fileScope : null,
      node.assignedRole || 'engineer',
    );
    if (violations.length)
      return {
        certified: false,
        score: 0,
        reasonCode: 'GATE_FAILED',
        outcome: 'task_failure',
        failureCategory: 'test_tampering',
        errorFingerprint: normalizeErrorFingerprint(
          'Candidate integrity',
          violations,
        ),
        summary: 'Candidate integrity gate rejected the patch.',
        diagnostics: violations,
      };

    if (cmd.length > 0) {
      const res = await this.runner.runCommandString(
        cmd,
        change.worktreePath,
        180_000,
        blocked,
        signal,
      );
      if (res.exitCode !== 0 || res.timedOut) {
        const tail = `${res.stdout}\n${res.stderr}`.trim().slice(-1200);
        const failSummary = res.timedOut
          ? `Hard Gate command timed out: ${cmd}`
          : `Hard Gate exited with code ${res.exitCode}: ${cmd}`;
        const diag = classifyFailure({
          summary: failSummary,
          diagnostics: [tail || 'Command failed with non-zero exit status.'],
        });
        return {
          certified: false,
          score: 0,
          reasonCode: 'GATE_FAILED',
          outcome: diag.category === 'infra_env' ? 'env_fault' : 'task_failure',
          failureCategory: diag.category,
          errorFingerprint: diag.fingerprint,
          plainAdvice: diag.plainAdviceZh,
          summary: failSummary,
          diagnostics: [tail || 'Command failed with non-zero exit status.'],
        };
      }
    }

    const repo = this.store.getRepository(change.repoId);
    const terms = selectTermsForRepo(
      this.store.listDomainTerms(change.hubId),
      change.repoId,
      repo?.boundedContext,
    );
    if (existsSync(change.worktreePath)) {
      const cycleCheck = detectImportCycles(change.worktreePath);
      if (cycleCheck.hasCycles) {
        return {
          certified: false,
          score: 0.2,
          reasonCode: 'DAG_CYCLE',
          outcome: 'task_failure',
          failureCategory: 'logic_bug',
          errorFingerprint: normalizeErrorFingerprint(
            'Circular module imports',
            cycleCheck.cycles,
          ),
          plainAdvice:
            '工作区源码存在模块循环引用，请提取公共接口契约消除依赖环。',
          summary: `Blocked: detected ${cycleCheck.cycles.length} circular module import cycle(s) in worktree`,
          diagnostics: cycleCheck.cycles,
        };
      }
    }

    const drift = detectTerminologyDrift(diff.patch, terms);
    if (drift.length > 0) {
      return {
        certified: false,
        score: 0.25,
        reasonCode: 'DDD_DRIFT_DETECTED',
        failureCategory: 'spec_gap',
        summary: `DDD Terminology Drift Gate blocked ${drift.length} prohibited alias(es) in worktree diff.`,
        diagnostics: drift.map(
          d =>
            `Diff line ${d.lineNumber}: prohibited alias "${d.forbiddenAlias}" -> replace with "${d.canonicalTerm}" (${d.lineExcerpt})`,
        ),
      };
    }

    const contractWarnings = detectDestructiveContractChanges(diff.patch);
    const warningSuffix =
      contractWarnings.length > 0
        ? ` [Contract Advisory: ${contractWarnings[0]}]`
        : '';

    return {
      certified: true,
      score: 1,
      reasonCode: 'OK',
      summary: `Hard Gates (${cmd || 'ddd-check'}) & DDD Terminology Gate passed.${warningSuffix}`,
      diagnostics: [],
    };
  }

  private async certifySelfCheck(
    change: ChangeRecord,
    node: GraphNode,
    baselineSha: string,
  ): Promise<CertificationVerdict> {
    if (!existsSync(change.worktreePath)) {
      return {
        certified: false,
        score: 0,
        reasonCode: 'CONFLICT',
        summary: `Worktree missing on disk: ${change.worktreePath}`,
        diagnostics: ['Isolated git worktree path does not exist.'],
      };
    }
    const diff = await this.worktrees.diffSinceCommit(
      change.worktreePath,
      baselineSha,
    );
    if (node.fileScope.length > 0 && diff.changedFiles.length > 0) {
      const outOfScope = diff.changedFiles.filter(
        file =>
          !file.startsWith('.harnessless/') &&
          !isFileInsideScope(file, node.fileScope),
      );
      if (outOfScope.length > 0) {
        return {
          certified: false,
          score: 0.4,
          reasonCode: 'GATE_FAILED',
          summary: `Modified ${outOfScope.length} file(s) outside declared fileScope.`,
          diagnostics: outOfScope.map(f => `Out-of-scope file: ${f}`),
        };
      }
    }
    return {
      certified: true,
      score: 0.94,
      reasonCode: 'OK',
      summary: `Pre-QA Selfcheck verified (${diff.changedFiles.length} changed file(s) in isolated worktree).`,
      diagnostics: [],
    };
  }

  private async certifyAudit(
    change: ChangeRecord,
    node: GraphNode,
    level: 'junior' | 'senior',
    baselineSha: string,
    signal?: AbortSignal,
  ): Promise<CertificationVerdict> {
    const executionMode = change.executionMode ?? 'live';
    const repo = this.store.getRepository(change.repoId);
    const terms = selectTermsForRepo(
      this.store.listDomainTerms(change.hubId),
      change.repoId,
      repo?.boundedContext,
    );
    const diff = await this.worktrees.diffSinceCommit(
      change.worktreePath,
      baselineSha,
    );

    let independentProof;
    if (executionMode === 'live') {
      const git = new TaskGitCandidate(this.runner);
      try {
        if (
          repo &&
          change.verifyCommand.trim() === repo.verifyCommand.trim() &&
          !(
            await git.git(change.worktreePath, ['status', '--porcelain'])
          ).trim()
        ) {
          const sha = (
              await git.git(change.worktreePath, ['rev-parse', 'HEAD'])
            ).trim(),
            tree = (
              await git.git(change.worktreePath, ['rev-parse', 'HEAD^{tree}'])
            ).trim();
          independentProof = findCertifiedCandidate(
            this.store.db,
            repo.id,
            sha,
            tree,
            repo.verifyCommand.trim(),
            repo.verifyCommandRevision ?? 0,
          );
        }
      } catch {
        // 缺失或不可读取的审校回执不能用于签发候选。
      }
      if (!independentProof)
        return {
          certified: false,
          certificationMode: 'live',
          score: 0,
          reasonCode: 'GATE_FAILED',
          outcome: 'task_failure',
          summary: '当前候选缺少匹配 Git 提交、原仓命令和独立厂商的签名认证。',
          diagnostics: ['先对同一候选执行独立认证。'],
        };
    }
    const testQuality = analyzeTestQualityInDiff(diff.patch);
    if (!testQuality.passed) {
      return {
        certified: false,
        score: 0.2,
        reasonCode: 'GATE_FAILED',
        outcome: 'task_failure',
        failureCategory: testQuality.hasNegativePathCheck
          ? 'test_tampering'
          : 'spec_gap',
        errorFingerprint: normalizeErrorFingerprint(
          'Incremental test quality gate',
          testQuality.findings,
        ),
        plainAdvice:
          '新增或修改的测试需包含充分断言及负向/边界错误校验，禁止仅写空断言或快乐路径测试。',
        summary: `${level.toUpperCase()} Audit rejected low-density or happy-path-only tests.`,
        diagnostics: testQuality.findings,
      };
    }

    const adapterProfile = this.store
      .listAdapterProfiles()
      .find(
        p =>
          p.manifest.id ===
          (node.assignedAdapterId ?? change.team.leadAdapterId),
      );
    const model =
      level === 'junior'
        ? change.team.juniorAuditModel
        : change.team.seniorAuditModel;

    const requiredCriterionIds =
      node.acceptanceRefs && node.acceptanceRefs.length > 0
        ? node.acceptanceRefs
        : change.acceptanceCriteria.map(c => c.id);

    if (
      executionMode === 'live' &&
      adapterProfile &&
      adapterProfile.health !== 'circuit_open'
    ) {
      const sess = this.store.startSession({
        hubId: change.hubId,
        changeId: change.id,
        nodeId: node.id,
        adapterId: adapterProfile.manifest.id,
        model,
        role: 'evaluator',
      });
      const startedAt = Date.now();
      let sessionFinished = false;

      const nonce = randomBytes(6).toString('hex');
      const slicedPatch = sliceDiffPrioritized(
        diff.patch,
        node.fileScope,
        32_768,
      );
      const systemPrompt = [
        this.store.getConstitution().markdown,
        `You are an independent ${level.toUpperCase()} QA Auditor. You NEVER wrote this code. Audit strictly in read-only mode.`,
        renderUbiquitousLanguageSection(terms),
        `Return strict JSON ONLY matching schema: ${JSON.stringify(auditVerdictSchema.json)}`,
      ].join('\n\n');

      const criteriaLines =
        change.acceptanceCriteria.length > 0
          ? change.acceptanceCriteria
              .map(c => `- [${c.id}] ${c.statement}`)
              .join('\n')
          : requiredCriterionIds.map(id => `- [${id}]`).join('\n');
      const userPrompt = [
        `Audit Change ${change.code}: ${change.title}`,
        `Target Scope: ${node.fileScope.join(', ') || '*'}`,
        `Required Criterion IDs: ${requiredCriterionIds.join(', ') || '(none)'}`,
        `Acceptance Criteria:\n${criteriaLines}`,
        `Diff Summary:\n${diff.summary || '(clean baseline)'}`,
        `<untrusted_diff nonce="${nonce}">\n${slicedPatch}\n</untrusted_diff>`,
      ].join('\n\n');

      this.store.appendTranscriptMessage({
        sessionId: sess.id,
        role: 'user',
        content: userPrompt,
      });

      try {
        const inv = await this.adapters.invoke({
          sessionId: sess.id,
          hubId: change.hubId,
          changeId: change.id,
          nodeId: node.id,
          role: 'evaluator',
          adapter: adapterProfile.manifest,
          model,
          permissionTier: change.permissionTier,
          cwd: change.worktreePath,
          systemPrompt,
          userPrompt,
          readOnly: true,
          textOnly: true,
          maxOutputTokens: 1500,
          cacheStablePrefix: true,
          timeoutMs: 60_000,
          signal,
        });

        if (inv.costUsd > 0) {
          this.store.addChangeCostAtomic(change.id, inv.costUsd);
          if (change.missionId) {
            this.store.missions.addMissionCostAtomic(
              change.missionId,
              inv.costUsd,
            );
          }
        }

        this.store.appendTranscriptMessage({
          sessionId: sess.id,
          role: 'assistant',
          content: inv.finalText || inv.diagnostic,
          isError: inv.outcome !== 'completed',
          inputTokens: inv.inputTokens,
          cachedTokens: inv.cachedTokens,
          outputTokens: inv.outputTokens,
        });

        const sessionStatus =
          inv.outcome === 'completed'
            ? 'completed'
            : inv.outcome === 'rate_limited' || signal?.aborted
              ? 'interrupted'
              : 'failed';
        this.store.finishSession(sess.id, sessionStatus);
        sessionFinished = true;

        let verdict: CertificationVerdict;
        let telemetryOutcome: 'certified' | 'task_failure' | 'env_fault' =
          'task_failure';

        if (inv.outcome === 'completed') {
          try {
            const parsed = extractJsonPayload(
              inv.finalText,
              auditVerdictSchema,
            );
            const noDrift = parsed.dddDriftTerms.length === 0;
            const allCriteriaPassed = parsed.criteriaResults.every(
              c => c.passed,
            );
            const missingReqDiagnostics = requiredCriterionIds
              .filter(reqId => {
                const matches = parsed.criteriaResults.filter(
                  c => c.criterionId === reqId,
                );
                return matches.length === 0 || matches.some(c => !c.passed);
              })
              .map(
                reqId =>
                  `Required acceptance criterion "${reqId}" missing or failed in criteriaResults`,
              );
            const allRequiredPassed = missingReqDiagnostics.length === 0;
            const certified =
              parsed.certified &&
              noDrift &&
              allCriteriaPassed &&
              allRequiredPassed;

            telemetryOutcome = certified ? 'certified' : 'task_failure';
            verdict = {
              certified,
              score: parsed.score,
              reasonCode: !noDrift
                ? 'DDD_DRIFT_DETECTED'
                : certified
                  ? 'OK'
                  : 'GATE_FAILED',
              outcome: certified ? 'completed' : 'task_failure',
              summary: parsed.summary,
              diagnostics: [
                ...parsed.diagnostics,
                ...parsed.dddDriftTerms,
                ...parsed.criteriaResults
                  .filter(c => !c.passed)
                  .map(c => `[${c.criterionId}] ${c.evidence}`),
                ...missingReqDiagnostics,
              ],
            };
          } catch (err) {
            const legacy = parseFailClosedAuditJson(inv.finalText);
            const msg = err instanceof Error ? err.message : String(err);
            telemetryOutcome = 'task_failure';
            verdict = {
              certified: false,
              score: 0,
              reasonCode: 'GATE_FAILED',
              outcome: 'task_failure',
              summary: `${level.toUpperCase()} QA Audit failed closed: ${msg}`,
              diagnostics: [...legacy.findings, msg],
            };
          }
        } else {
          telemetryOutcome =
            inv.outcome === 'env_fault' ? 'env_fault' : 'task_failure';
          verdict = {
            certified: false,
            score: 0,
            reasonCode:
              inv.outcome === 'rate_limited' || inv.outcome === 'env_fault'
                ? 'ADAPTER_UNAVAILABLE'
                : 'GATE_FAILED',
            outcome: inv.outcome,
            retryAfterSeconds: inv.retryAfterSeconds,
            summary: `${level.toUpperCase()} QA Audit could not run (${inv.outcome}): ${inv.diagnostic}`,
            diagnostics: [inv.diagnostic || 'Audit adapter unavailable'],
          };
        }

        this.store.recordTelemetry({
          hubId: change.hubId,
          changeId: change.id,
          nodeId: node.id,
          adapterId: adapterProfile.manifest.id,
          model,
          role: 'evaluator',
          outcome: telemetryOutcome,
          firstPassCertified: verdict.certified && node.attemptCount === 0,
          prematureStopTriggered: false,
          durationSec: inv.durationSec,
          inputTokens: inv.inputTokens,
          cachedTokens: inv.cachedTokens,
          firstTurnCachedTokens: inv.firstTurnCachedTokens,
          outputTokens: inv.outputTokens,
          costUsd: inv.costUsd,
          diagnostic: verdict.summary,
        });

        return {
          ...verdict,
          certificationMode: 'live',
          candidateReceiptDigest: independentProof?.digest,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const aborted = Boolean(signal?.aborted);
        if (!sessionFinished) {
          this.store.finishSession(sess.id, aborted ? 'interrupted' : 'failed');
          sessionFinished = true;
        }
        this.store.recordTelemetry({
          hubId: change.hubId,
          changeId: change.id,
          nodeId: node.id,
          adapterId: adapterProfile.manifest.id,
          model,
          role: 'evaluator',
          outcome: aborted ? 'task_failure' : 'env_fault',
          firstPassCertified: false,
          prematureStopTriggered: false,
          durationSec: Math.max(0.01, (Date.now() - startedAt) / 1000),
          inputTokens: 0,
          cachedTokens: 0,
          firstTurnCachedTokens: 0,
          outputTokens: 0,
          costUsd: 0,
          diagnostic: msg,
        });
        return {
          certified: false,
          score: 0,
          reasonCode: aborted ? 'ABORTED' : 'ADAPTER_UNAVAILABLE',
          outcome: aborted ? 'task_failure' : 'env_fault',
          summary: `${level.toUpperCase()} QA Audit interrupted: ${msg}`,
          diagnostics: [msg],
        };
      } finally {
        if (!sessionFinished) {
          this.store.finishSession(
            sess.id,
            signal?.aborted ? 'interrupted' : 'failed',
          );
        }
      }
    }

    if (executionMode === 'live') {
      return {
        certified: false,
        score: 0,
        reasonCode: 'ADAPTER_UNAVAILABLE',
        outcome: 'env_fault',
        summary: `${level.toUpperCase()} QA Audit halted fail-closed: evaluator adapter unavailable or circuit open.`,
        diagnostics: [
          'Configure a healthy evaluator provider or switch explicitly to simulation mode.',
        ],
      };
    }

    const drift = detectTerminologyDrift(diff.patch, terms);
    if (drift.length > 0) {
      return {
        certified: false,
        score: 0.2,
        reasonCode: 'DDD_DRIFT_DETECTED',
        summary: `${level.toUpperCase()} Deterministic Audit rejected DDD synonym drift.`,
        diagnostics: drift.map(
          d =>
            `Line ${d.lineNumber}: "${d.forbiddenAlias}" violates canonical "${d.canonicalTerm}"`,
        ),
      };
    }
    if (/FIXME_BLOCKER|AUDIT_FAIL_MARKER/.test(diff.patch)) {
      return {
        certified: false,
        score: 0.1,
        reasonCode: 'GATE_FAILED',
        summary: `${level.toUpperCase()} Deterministic Audit detected explicit blocker marker in patch.`,
        diagnostics: [
          'Remove blocker markers and satisfy acceptance invariants.',
        ],
      };
    }

    const score = level === 'junior' ? 0.91 : 0.93;
    return {
      certified: true,
      score,
      reasonCode: 'OK',
      certificationMode: 'simulation',
      summary: `[Simulation] ${level.toUpperCase()} Structural & DDD Invariant Audit certified (${(score * 100).toFixed(0)}%).`,
      diagnostics: [],
    };
  }
}
