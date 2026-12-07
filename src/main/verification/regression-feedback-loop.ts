import {randomUUID} from 'node:crypto';
import {appendFileSync, existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import type {SignalIntakeService} from '../core/signal-intake.ts';
import {resolveCustomSpecRoot} from '../spec-workflow/brownfield-onboarder.ts';
import type {ObjectiveRiskGrade} from './write-isolation-and-risk.ts';

export type EarnedAutonomyLevel = 'Strict' | 'Supervised' | 'Guided';

export interface MergedDeliveryRecord {
  readonly deliveryId: string;
  readonly projectPath: string;
  readonly changeId: string;
  readonly commitSha: string;
  readonly reqIds: readonly string[];
  readonly evidenceId: string;
  readonly riskLevel: ObjectiveRiskGrade;
  readonly mergedAt: string;
}

export interface PostMergeRegressionRecord {
  readonly regressionId: string;
  readonly projectPath: string;
  readonly attributedDeliveryId: string | null;
  readonly attributedChangeId: string | null;
  readonly attributedCommitSha: string | null;
  readonly attributedReqId: string | null;
  readonly attributedEvidenceId: string | null;
  readonly symptom: string;
  readonly reproductionCommand: string;
  readonly generatedSignalId: string;
  readonly constraintGuardAdded: string;
  readonly recordedAt: string;
}

export interface RegretFreeMetricsReport {
  readonly projectPath: string;
  readonly totalDeliveries: number;
  readonly regressedDeliveries: number;
  readonly regretFreeRatePct: number;
  readonly autonomyLevel: EarnedAutonomyLevel;
  readonly recentDeliveries: readonly MergedDeliveryRecord[];
  readonly recentRegressions: readonly PostMergeRegressionRecord[];
}

export class RegressionFeedbackLoopService {
  private readonly db: DatabaseSync;
  private readonly signals: SignalIntakeService;

  constructor(db: DatabaseSync, signals: SignalIntakeService) {
    this.db = db;
    this.signals = signals;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS verification_merged_deliveries (
        delivery_id TEXT PRIMARY KEY,
        project_path TEXT NOT NULL,
        change_id TEXT NOT NULL,
        commit_sha TEXT NOT NULL,
        req_ids_json TEXT NOT NULL,
        evidence_id TEXT NOT NULL,
        risk_level TEXT NOT NULL,
        merged_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS verification_regressions (
        regression_id TEXT PRIMARY KEY,
        project_path TEXT NOT NULL,
        attributed_delivery_id TEXT,
        attributed_change_id TEXT,
        attributed_commit_sha TEXT,
        attributed_req_id TEXT,
        attributed_evidence_id TEXT,
        symptom TEXT NOT NULL,
        reproduction_command TEXT NOT NULL,
        generated_signal_id TEXT NOT NULL,
        constraint_guard_added TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );
    `);
  }

  recordMergedDelivery(input: {
    readonly projectPath: string;
    readonly changeId: string;
    readonly commitSha: string;
    readonly reqIds: readonly string[];
    readonly evidenceId: string;
    readonly riskLevel: ObjectiveRiskGrade;
  }): MergedDeliveryRecord {
    const deliveryId = `DLV-${randomUUID().slice(0, 8)}`;
    const mergedAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO verification_merged_deliveries (
          delivery_id, project_path, change_id, commit_sha, req_ids_json,
          evidence_id, risk_level, merged_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        deliveryId,
        input.projectPath,
        input.changeId,
        input.commitSha,
        JSON.stringify(input.reqIds),
        input.evidenceId,
        input.riskLevel,
        mergedAt,
      );
    return {
      deliveryId,
      projectPath: input.projectPath,
      changeId: input.changeId,
      commitSha: input.commitSha,
      reqIds: input.reqIds,
      evidenceId: input.evidenceId,
      riskLevel: input.riskLevel,
      mergedAt,
    };
  }

  /**
   * 3-step post-merge regression closure:
   * 1. Attribute failure back to originating delivery (changeId/commitSha/REQ-ID/evidenceId).
   * 2. Auto-emit critical remediation Signal into SignalIntakeService.
   * 3. Append missing regression guard constraint into docs/CONSTRAINTS.md.
   */
  recordPostMergeRegression(input: {
    readonly projectPath: string;
    readonly symptom: string;
    readonly reproductionCommand: string;
    readonly suspectCommitSha?: string;
    readonly suspectChangeId?: string;
    readonly suspectReqId?: string;
  }): PostMergeRegressionRecord {
    const deliveries = this.listDeliveries(input.projectPath);
    const matched =
      deliveries.find(
        d =>
          (input.suspectCommitSha && d.commitSha === input.suspectCommitSha) ||
          (input.suspectChangeId && d.changeId === input.suspectChangeId) ||
          (input.suspectReqId && d.reqIds.includes(input.suspectReqId)),
      ) ??
      deliveries[0] ??
      null;

    const regressionId = `REG-${randomUUID().slice(0, 8)}`;
    const recordedAt = new Date().toISOString();

    const sig = this.signals.ingest({
      source: 'post_merge_regression',
      projectPath: input.projectPath,
      severity: 'critical',
      entryMode: 'workstream',
      title: `[线上回归 ${regressionId}] ${input.symptom.trim().slice(0, 80)}`,
      payload: {
        regressionId,
        attributedDeliveryId: matched?.deliveryId ?? null,
        attributedChangeId: matched?.changeId ?? input.suspectChangeId ?? null,
        attributedCommitSha:
          matched?.commitSha ?? input.suspectCommitSha ?? null,
        attributedEvidenceId: matched?.evidenceId ?? null,
        reproductionCommand: input.reproductionCommand,
      },
      dedupeKey: `reg:${input.projectPath}:${input.symptom.trim().slice(0, 60)}`,
    });

    const guardLine = `- [${recordedAt.slice(0, 10)} · ${regressionId}] 回归防线（归因 ${matched?.changeId ?? 'unknown'} @ ${matched?.commitSha ?? 'HEAD'}）：${input.symptom.trim()}。合并前必跑复现命令：\`${input.reproductionCommand.trim()}\`。`;
    if (existsSync(input.projectPath)) {
      const specRoot = resolveCustomSpecRoot(input.projectPath);
      const constraintsPath = join(
        input.projectPath,
        specRoot,
        'CONSTRAINTS.md',
      );
      mkdirSync(dirname(constraintsPath), {recursive: true});
      if (!existsSync(constraintsPath)) {
        writeFileSync(constraintsPath, '# Engineering Constraints\n\n', 'utf8');
      }
      appendFileSync(constraintsPath, `\n${guardLine}\n`, 'utf8');
    }

    this.db
      .prepare(
        `INSERT INTO verification_regressions (
          regression_id, project_path, attributed_delivery_id, attributed_change_id,
          attributed_commit_sha, attributed_req_id, attributed_evidence_id,
          symptom, reproduction_command, generated_signal_id, constraint_guard_added, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        regressionId,
        input.projectPath,
        matched?.deliveryId ?? null,
        matched?.changeId ?? input.suspectChangeId ?? null,
        matched?.commitSha ?? input.suspectCommitSha ?? null,
        input.suspectReqId ?? matched?.reqIds[0] ?? null,
        matched?.evidenceId ?? null,
        input.symptom.trim(),
        input.reproductionCommand.trim(),
        sig.signal.id,
        guardLine,
        recordedAt,
      );

    return {
      regressionId,
      projectPath: input.projectPath,
      attributedDeliveryId: matched?.deliveryId ?? null,
      attributedChangeId: matched?.changeId ?? input.suspectChangeId ?? null,
      attributedCommitSha: matched?.commitSha ?? input.suspectCommitSha ?? null,
      attributedReqId: input.suspectReqId ?? matched?.reqIds[0] ?? null,
      attributedEvidenceId: matched?.evidenceId ?? null,
      symptom: input.symptom.trim(),
      reproductionCommand: input.reproductionCommand.trim(),
      generatedSignalId: sig.signal.id,
      constraintGuardAdded: guardLine,
      recordedAt,
    };
  }

  private listDeliveries(projectPath: string): MergedDeliveryRecord[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM verification_merged_deliveries WHERE LOWER(REPLACE(project_path, '\\', '/')) = LOWER(REPLACE(?, '\\', '/')) ORDER BY merged_at DESC LIMIT 50",
      )
      .all(projectPath) as Record<string, unknown>[];
    return rows.map(r => ({
      deliveryId: String(r.delivery_id),
      projectPath: String(r.project_path),
      changeId: String(r.change_id),
      commitSha: String(r.commit_sha),
      reqIds: JSON.parse(String(r.req_ids_json ?? '[]')) as string[],
      evidenceId: String(r.evidence_id),
      riskLevel: String(r.risk_level) as ObjectiveRiskGrade,
      mergedAt: String(r.merged_at),
    }));
  }

  private listRegressions(projectPath: string): PostMergeRegressionRecord[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM verification_regressions WHERE LOWER(REPLACE(project_path, '\\', '/')) = LOWER(REPLACE(?, '\\', '/')) ORDER BY recorded_at DESC LIMIT 30",
      )
      .all(projectPath) as Record<string, unknown>[];
    return rows.map(r => ({
      regressionId: String(r.regression_id),
      projectPath: String(r.project_path),
      attributedDeliveryId: r.attributed_delivery_id
        ? String(r.attributed_delivery_id)
        : null,
      attributedChangeId: r.attributed_change_id
        ? String(r.attributed_change_id)
        : null,
      attributedCommitSha: r.attributed_commit_sha
        ? String(r.attributed_commit_sha)
        : null,
      attributedReqId: r.attributed_req_id ? String(r.attributed_req_id) : null,
      attributedEvidenceId: r.attributed_evidence_id
        ? String(r.attributed_evidence_id)
        : null,
      symptom: String(r.symptom),
      reproductionCommand: String(r.reproduction_command),
      generatedSignalId: String(r.generated_signal_id),
      constraintGuardAdded: String(r.constraint_guard_added),
      recordedAt: String(r.recorded_at),
    }));
  }

  computeRegretFreeMetrics(projectPath: string): RegretFreeMetricsReport {
    const deliveries = this.listDeliveries(projectPath);
    const regressions = this.listRegressions(projectPath);
    const regressedDeliveryIds = new Set(
      regressions
        .map(r => r.attributedDeliveryId)
        .filter((id): id is string => Boolean(id)),
    );
    const totalDeliveries = deliveries.length;
    const regressedDeliveries =
      regressedDeliveryIds.size > 0
        ? regressedDeliveryIds.size
        : Math.min(totalDeliveries, regressions.length);
    const regretFreeRatePct =
      totalDeliveries === 0
        ? 100
        : Number(
            (
              ((totalDeliveries - regressedDeliveries) / totalDeliveries) *
              100
            ).toFixed(1),
          );

    // Earned autonomy: starts Supervised; unlocks Guided at >=5 deliveries & >=95% regret-free; demotes to Strict if <80%
    const autonomyLevel: EarnedAutonomyLevel =
      totalDeliveries >= 5 && regretFreeRatePct >= 95
        ? 'Guided'
        : totalDeliveries > 0 && regretFreeRatePct < 80
          ? 'Strict'
          : 'Supervised';

    return {
      projectPath,
      totalDeliveries,
      regressedDeliveries,
      regretFreeRatePct,
      autonomyLevel,
      recentDeliveries: deliveries.slice(0, 10),
      recentRegressions: regressions.slice(0, 10),
    };
  }
}
