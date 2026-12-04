import type {IAgentAdapterHub} from '../../daemon/adapters/contracts.ts';
import {sha256Canonical} from '../../core/canonical-json.ts';
import {analyzeBaselineImpact} from '../../core/impact-analyzer.ts';
import type {ChangeBlueprint} from '../../core/spec-compiler.ts';
import {
  invokePlanningModel,
  planningList,
  planningText,
} from '../../orchestration/planning-model.ts';
import {ForgeError} from '../../../shared/errors.ts';
import type {ChangeRecord, RepositoryEntry} from '../../../shared/types.ts';
import {asRecord} from '../../../shared/validation.ts';
import type {
  ApprovedRequirementsBaseline,
  HamaArtifactRecord,
  MissionRecord,
  ValidationReport,
} from '../../../shared/v3-types.ts';
import type {ForgeStore} from '../../persistence/database.ts';
import {
  artifactRef,
  documentKind,
  planFingerprint,
  PLANNING_DOCUMENTS,
} from './admission.ts';
import {checkStructure} from './checker.ts';
import {checkHistoricalSource} from './code-checker.ts';
import {
  CONSISTENCY_POLICY,
  type ConsistencyFinding,
  type ConsistencyReport,
} from './contracts.ts';
import {
  applyEngineeringDesign,
  developmentEntries,
  parseEngineeringDesign,
  simulationDesign,
  type EngineeringDesign,
} from './design.ts';
import {
  evidenceIsCurrent,
  graphPlan,
  renderConsistency,
  renderDesign,
  writeDocument,
  type EngineeringDocument,
} from './documents.ts';
import {
  gitRead,
  inspectSource,
  type SourceBaseline,
} from './source-baseline.ts';

type Evidence = Readonly<Record<string, unknown>>;
const revisions = (sources: readonly SourceBaseline[]) =>
  Object.fromEntries(sources.map(source => [source.repoId, source.revision]));
const baselineFinding = (
  id: string,
  description: string,
  evidenceRefs: string[],
  severity: ConsistencyFinding['severity'] = 'warning',
): ConsistencyFinding => ({
  id,
  category: 'source',
  description,
  evidenceRefs,
  severity,
  owner: 'human',
  action:
    'Confirm the authoritative source, correct drift or record the uncertainty.',
  confidence: 'high',
});

export class ConsistencyCapability {
  private readonly store: ForgeStore;
  private readonly adapters: IAgentAdapterHub;
  private readonly signal?: AbortSignal;

  constructor(
    store: ForgeStore,
    adapters: IAgentAdapterHub,
    signal?: AbortSignal,
  ) {
    this.store = store;
    this.adapters = adapters;
    this.signal = signal;
  }

  private parent(mission: MissionRecord) {
    const parent = mission.parentBaselineId
      ? this.store.hama.getBaseline(mission.parentBaselineId)
      : this.store.hama
          .listBaselines(mission.projectId)
          .find(
            item =>
              item.mode === mission.executionMode &&
              item.missionId !== mission.id,
          );
    return parent?.projectId === mission.projectId &&
      parent.mode === mission.executionMode
      ? parent
      : null;
  }

  private async semantic(
    mission: MissionRecord,
    cwd: string,
    evidence: Evidence,
    baselineMode: boolean,
  ) {
    const evidenceKeys = Object.keys(evidence);
    if (evidenceKeys.length === 0) return [];
    return invokePlanningModel({
      store: this.store,
      adapters: this.adapters,
      mission,
      capability: 'consistency_semantic',
      role: 'evaluator',
      cwd,
      signal: this.signal,
      instruction: [
        'Check semantic agreement across the supplied evidence. Return {findings:[{severity,evidenceRefs,description,owner,action,confidence}]}.',
        'Only report conflicts or omissions supported by at least two distinct top-level JSON property names from the supplied evidence. Copy the whole property name into evidenceRefs, not a nested task ID, requirement ID, file name, or path into a value. Use findings:[] if there is no supported conflict.',
        'Severity is blocking, warning or info. Use blocking for contradictions that invalidate behavior, required verification or an interface. For uncertain conclusions use warning.',
        'Owner is requirements, software_design, dev_lead, pm, qa_lead or human. Confidence is high, medium or low.',
        baselineMode
          ? 'Compare historic statements with committed source. When they diverge, explain both possibilities and request confirmation of the authority.'
          : 'Compare approved behavior with proposed design, development and test tasks. For new/modified/deleted functionality, the current absence of proposed behavior in source is expected.',
      ].join('\n'),
      outputExample: {
        findings:
          evidenceKeys.length < 2
            ? []
            : [
                {
                  severity: 'warning',
                  evidenceRefs: evidenceKeys.slice(0, 2),
                  description: 'Describe the supported disagreement.',
                  owner: 'software_design',
                  action: 'Describe a specific correction.',
                  confidence: 'medium',
                },
              ],
      },
      context: evidence,
      validate(raw) {
        return planningList<Omit<ConsistencyFinding, 'id'>>(
          raw['findings'],
          'semantic findings',
          20,
          item => {
            const row = asRecord(item, 'semantic finding');
            const suppliedSeverity = row['severity'];
            const owner = row['owner'];
            const confidence = row['confidence'];
            if (
              suppliedSeverity !== 'blocking' &&
              suppliedSeverity !== 'warning' &&
              suppliedSeverity !== 'info'
            )
              throw new Error('Invalid severity');
            if (
              owner !== 'requirements' &&
              owner !== 'software_design' &&
              owner !== 'dev_lead' &&
              owner !== 'pm' &&
              owner !== 'qa_lead' &&
              owner !== 'human'
            )
              throw new Error('Invalid owner');
            if (
              confidence !== 'high' &&
              confidence !== 'medium' &&
              confidence !== 'low'
            )
              throw new Error('Invalid confidence');
            const refs = planningList(
              row['evidenceRefs'],
              'evidence references',
              12,
              item => planningText(item, 'evidence reference', 400),
            );
            if (new Set(refs).size < 2)
              throw new Error(
                'A finding requires at least two distinct evidenceRefs.',
              );
            if (refs.some(key => !Object.hasOwn(evidence, key)))
              throw new Error(
                'Every evidenceRef must exactly match a top-level property of the supplied evidence JSON.',
              );
            return {
              category: 'semantic' as const,
              severity:
                suppliedSeverity === 'blocking' && confidence !== 'high'
                  ? ('warning' as const)
                  : suppliedSeverity,
              owner,
              confidence,
              evidenceRefs: refs,
              description: planningText(row['description'], 'description'),
              action: planningText(row['action'], 'action', 800),
            };
          },
        );
      },
    });
  }

  private record(mission: MissionRecord, report: ConsistencyReport) {
    return this.store.atomic(() => {
      const artifact = this.store.hama.writeArtifact(
        mission.id,
        'engineering_consistency',
        report,
        report.phase,
      );
      writeDocument(
        this.store,
        mission.id,
        'consistency-report',
        'recorded',
        [artifactRef(artifact), ...report.documents],
        report.sourceRevisions,
        report,
        renderConsistency(report),
      );
      this.store.missions.appendEvent(
        mission.id,
        'consistency.checked',
        'master.consistency',
        {
          id: artifact.id,
          phase: report.phase,
          decision: report.decision,
          fingerprint: report.fingerprint,
          structural: report.structural,
          semantic: report.semantic,
          findingIds: report.findings.map(finding => finding.id),
        },
      );
      return artifact;
    });
  }

  async checkBaseline(
    mission: MissionRecord,
    repos: readonly RepositoryEntry[],
    force = false,
  ) {
    const parent = this.parent(mission);
    const oldDocs = parent
      ? [
          'requirement',
          'spec',
          'task',
          'test',
          'test-report',
          'traceability',
        ].flatMap(name => {
          const artifact = this.store.hama.latestArtifact<EngineeringDocument>(
            parent.missionId,
            documentKind(name),
          );
          return artifact ? [artifact] : [];
        })
      : [];
    const oldDesign = (oldDocs.find(d => d.data.name === 'spec')?.data
      .structured ?? []) as readonly EngineeringDesign[];
    const run = this.store.hama.getRun(mission.id);
    const attachments = run
      ? ((
          JSON.parse(run.inputJson) as {
            documents?: readonly {title: string; content: string}[];
          }
        ).documents ?? [])
      : [];
    const historicalCandidates = attachments
      .filter(doc =>
        /(?:^|[/\\])(?:requirement|spec|task|test|test-report|traceability)\.md$/i.test(
          doc.title,
        ),
      )
      .slice(0, 8);
    const anchors = [
      mission.rawIntent.slice(0, 800),
      ...oldDesign.flatMap(d => d.elements.flatMap(e => e.files)),
    ];
    const sources = repos.map(repo => inspectSource(repo, anchors));
    const sourceRevisions = revisions(sources);
    const fingerprint = sha256Canonical({
      policy: CONSISTENCY_POLICY,
      mode: mission.executionMode,
      sources: sources.map(source => [
        source.repoId,
        source.revision,
        source.uncommittedPaths,
      ]),
      parent: parent?.sha256,
      documents: oldDocs.map(artifactRef),
      candidates: historicalCandidates.map(doc => [
        doc.title,
        sha256Canonical(doc.content),
      ]),
    });
    const prior = this.store.hama.latestArtifact<ConsistencyReport>(
      mission.id,
      'engineering_consistency',
      'baseline',
    );
    if (!force && prior?.data.fingerprint === fingerprint) return prior;
    const incremental =
      parent ||
      historicalCandidates.length > 0 ||
      sources.some(
        source =>
          source.sourceFiles > 0 ||
          source.uncommittedPaths.length > 0 ||
          !source.inspected,
      );
    const findings: ConsistencyFinding[] = [];
    let semantic: ConsistencyReport['semantic'] = 'NOT_RUN';
    const limits = [
      'Inspection uses committed Git source and selected Python and JS/TS excerpts. Static observations require verification for runtime behavior.',
    ];
    if (incremental) {
      for (const name of [
        'requirement',
        'spec',
        'task',
        'test',
        'test-report',
        'traceability',
      ]) {
        if (!oldDocs.some(doc => doc.data.name === name))
          findings.push(
            baselineFinding(
              'BASE-' + (findings.length + 1),
              'Historical artifact unavailable: ' + name + '.md',
              ['history/' + name],
            ),
          );
      }
      for (const doc of oldDocs) {
        if (
          doc.hash !== sha256Canonical(doc.data) ||
          doc.data.upstream.some(ref => {
            const upstream = this.store.hama.getArtifactById(
              doc.missionId,
              ref.id,
            );
            return (
              !upstream ||
              sha256Canonical(upstream.data) !== ref.hash ||
              upstream.revision !== ref.revision
            );
          })
        ) {
          findings.push(
            baselineFinding(
              'BASE-' + (findings.length + 1),
              'Invalid historical artifact or source reference.',
              [doc.id],
            ),
          );
        }
      }
      for (const source of sources) {
        if (!source.revision || !source.inspected)
          findings.push(
            baselineFinding(
              'BASE-' + (findings.length + 1),
              'Git baseline unavailable.',
              [source.repoId],
              'blocking',
            ),
          );
        if (source.uncommittedPaths.length)
          findings.push(
            baselineFinding(
              'BASE-' + (findings.length + 1),
              'Uncommitted paths are outside the committed baseline.',
              source.uncommittedPaths.map(path => source.repoId + '/' + path),
            ),
          );
        const repo = repos.find(r => r.id === source.repoId)!;
        if (!source.revision) continue;
        const testFiles = parent
          ? this.store
              .listChangesForMission(parent.missionId)
              .filter(change => change.repoId === repo.id)
              .flatMap(change => {
                const evidence = this.store
                  .listTestExecutions(change.id)
                  .filter(report => report.cases.length);
                return [
                  ...new Map(
                    evidence.flatMap(report =>
                      report.cases.map(
                        test =>
                          [
                            test.file,
                            {path: test.file, id: report.id},
                          ] as const,
                      ),
                    ),
                  ).values(),
                ].filter(
                  test =>
                    /^(?:tests?|e2e|__tests__)\/[\w./-]+$/.test(test.path) &&
                    test.path
                      .split('/')
                      .every(part => part && !part.startsWith('.')),
                );
              })
          : [];
        for (const finding of checkHistoricalSource(
          repo,
          source.revision,
          oldDesign.find(d => d.repoId === source.repoId),
          testFiles,
        )) {
          findings.push({...finding, id: 'BASE-' + (findings.length + 1)});
        }
      }
      if (parent) {
        const oldMission = this.store.missions.getMission(parent.missionId);
        for (const change of this.store.listChangesForMission(
          parent.missionId,
        )) {
          const source = sources.find(item => item.repoId === change.repoId);
          if (!source?.revision || !oldMission) continue;
          const repo = repos.find(r => r.id === change.repoId)!;
          const tree = gitRead(repo.localPath, [
            'rev-parse',
            source.revision + '^{tree}',
          ])?.trim();
          const nodes = this.store.listGraphNodes(change.id);
          for (const report of this.store.listTestExecutions(change.id)) {
            if (
              report.tree !== tree ||
              !evidenceIsCurrent(
                report,
                change,
                nodes.find(n => n.id === report.nodeId),
                oldMission,
                parent,
              )
            ) {
              findings.push({
                ...baselineFinding(
                  'BASE-' + (findings.length + 1),
                  'Historical test evidence requires a fresh run for this baseline.',
                  [report.id, source.revision],
                  'info',
                ),
                category: 'evidence',
              });
            }
          }
        }
      }
      if (
        mission.executionMode === 'live' &&
        (oldDocs.length || historicalCandidates.length)
      ) {
        for (const source of sources) {
          if (!source.excerpts.length) {
            findings.push(
              baselineFinding(
                'BASE-' + (findings.length + 1),
                'Source excerpts for historical semantic verification are unavailable for this repository.',
                [source.repoId],
              ),
            );
            continue;
          }
          try {
            const evidence = Object.fromEntries([
              ...source.excerpts.map(e => [
                e.ref,
                {excerpt: e.text, exports: e.exports, imports: e.imports},
              ]),
              ...historicalCandidates.map((doc, index) => [
                'candidate/' + index + '/' + doc.title,
                doc.content.slice(0, 5200),
              ]),
              ...oldDocs.map(doc => [
                'history/' + doc.data.name,
                doc.data.markdown.slice(0, 5200),
              ]),
            ]);
            const result = await this.semantic(
              mission,
              repos.find(repo => repo.id === source.repoId)!.localPath,
              evidence,
              true,
            );
            semantic = 'PASS';
            for (const item of result)
              findings.push({...item, id: 'BASE-' + (findings.length + 1)});
          } catch (error) {
            semantic = 'BLOCKED';
            limits.push(error instanceof Error ? error.message : String(error));
            break;
          }
        }
      }
      if (
        semantic === 'PASS' &&
        findings.some(
          f => f.category === 'semantic' && f.severity === 'blocking',
        )
      ) {
        semantic = 'FAIL';
      }
      if (!oldDocs.length)
        limits.push(
          'Supplied historical text and source excerpts are candidate context. Approved historical artifacts are unavailable.',
        );
      const impact = {
        stage: 'candidate',
        userIntent: mission.rawIntent,
        history: parent?.id ?? null,
        sourceChanges: sources.map(source => {
          const repo = repos.find(r => r.id === source.repoId)!;
          const before = oldDocs.find(doc => doc.data.name === 'spec')?.data
            .sourceRevisions[source.repoId];
          const diff =
            before &&
            source.revision &&
            gitRead(repo.localPath, [
              'diff',
              '--name-status',
              before,
              source.revision,
              '--',
            ]);
          return {
            repository: source.repoId,
            revision: source.revision,
            files: source.excerpts.map(e => e.ref),
            gitDiff:
              typeof diff === 'string'
                ? diff.trim().split('\n').filter(Boolean).slice(0, 80)
                : null,
            uncommittedPaths: source.uncommittedPaths,
          };
        }),
        risks: findings
          .filter(f => f.severity !== 'info')
          .map(f => f.description),
        invalidatedEvidence: findings
          .filter(f => f.category === 'evidence')
          .map(f => f.evidenceRefs[0]),
        regressionScope:
          'Check related modules and contracts. When history is incomplete, retain the full repository regression suite.',
      };
      const sourceArtifact = this.store.hama.writeArtifact(
        mission.id,
        'engineering_baseline_context',
        {
          sourceRevisions,
          incremental: true,
          candidatePaths: impact.sourceChanges,
        },
      );
      writeDocument(
        this.store,
        mission.id,
        'change-impact-report',
        'proposed',
        [artifactRef(sourceArtifact)],
        sourceRevisions,
        impact,
        '# Change impact report\n\nCandidate scope for ' +
          mission.rawIntent +
          '\n\nRepository and Git evidence:\n\n' +
          impact.sourceChanges
            .map(
              change =>
                '- ' +
                change.repository +
                ' ' +
                change.revision +
                '\n  - Paths: ' +
                change.files.join(', ') +
                '\n  - Git diff: ' +
                (change.gitDiff?.join(', ') || 'Unavailable or empty'),
            )
            .join('\n') +
          '\n\nRisks:\n\n' +
          impact.risks.map(risk => '- ' + risk).join('\n') +
          '\n\n' +
          impact.regressionScope,
      );
    }
    const decision = !incremental
      ? 'NOT_RUN'
      : semantic === 'BLOCKED' ||
          findings.some(
            f => f.severity === 'blocking' && f.category !== 'semantic',
          )
        ? 'BLOCKED'
        : findings.some(f => f.severity !== 'info')
          ? 'REVIEW_REQUIRED'
          : 'PASS';
    return this.record(mission, {
      phase: 'baseline',
      policy: CONSISTENCY_POLICY,
      executionMode: mission.executionMode,
      decision,
      fingerprint,
      checkedAt: new Date().toISOString(),
      documents: oldDocs.map(artifactRef),
      sourceRevisions,
      structural: !incremental
        ? 'NOT_RUN'
        : decision === 'BLOCKED'
          ? 'FAIL'
          : 'PASS',
      semantic,
      findings,
      limits,
    });
  }

  async design(
    mission: MissionRecord,
    baseline: ApprovedRequirementsBaseline,
    blueprints: readonly ChangeBlueprint[],
    repos: readonly RepositoryEntry[],
    requirement: HamaArtifactRecord,
    revisionFeedback?: string,
    resumeDesignId?: string,
  ) {
    const designs: EngineeringDesign[] = [];
    const sources = blueprints.map(bp => {
      const repo = repos.find(repo => repo.id === bp.repoId)!;
      const entries = developmentEntries(bp);
      const source = inspectSource(repo, [
        mission.rawIntent,
        ...entries.map(([, task]) => task.title),
      ]);
      return {bp, repo, entries, source};
    });
    const sourceRevisions = Object.fromEntries(
      sources.map(({repo, source}) => [repo.id, source.revision]),
    );
    const priorSpec = resumeDesignId
      ? this.store.hama.getArtifactById<EngineeringDocument>(
          mission.id,
          resumeDesignId,
        )
      : null;
    const prior = priorSpec?.data;
    const reusable =
      prior?.name === 'spec' &&
      prior.upstream.length === 1 &&
      prior.upstream[0]?.id === requirement.id &&
      prior.upstream[0].hash === requirement.hash &&
      Object.values(sourceRevisions).every(Boolean) &&
      sha256Canonical(prior.sourceRevisions) ===
        sha256Canonical(sourceRevisions) &&
      Array.isArray(prior.structured)
        ? (prior.structured as EngineeringDesign[])
        : [];
    const impact = this.store.hama.latestArtifact<EngineeringDocument>(
      mission.id,
      documentKind('change-impact-report'),
    );
    const handoff = new Map<string, unknown>();
    const attachments = this.store.hama.getRun(mission.id)?.inputJson;
    const documents = attachments
      ? (
          JSON.parse(attachments) as {
            documents?: readonly {title: string; content: string}[];
          }
        ).documents
      : undefined;
    for (const {bp, repo, entries, source} of sources) {
      const relevantReqs = new Set(
        entries.flatMap(([, task]) => task.requirementRefs ?? []),
      );
      const context = {
        userGoal: mission.rawIntent,
        repository: {
          name: repo.name,
          context: repo.boundedContext,
          contract: repo.contractSummary,
          verify: repo.verifyCommand,
        },
        requirements: baseline.prd.requirements.filter(req =>
          relevantReqs.has(req.id),
        ),
        businessRules: baseline.prd.businessRules,
        constraints: baseline.prd.constraints,
        source: {...source, files: source.files.slice(0, 90)},
        impact: impact?.data.markdown.slice(0, 5500),
        revisionFeedback,
        suppliedDocuments: documents?.slice(0, 5).map(doc => ({
          title: doc.title,
          content: doc.content.slice(0, 3600),
        })),
        recalled: this.store.hama.latestArtifact<{recalledMemories: unknown}>(
          mission.id,
          'codebase_probe',
        )?.data.recalledMemories,
      };
      const design =
        mission.executionMode === 'simulation'
          ? simulationDesign(bp)
          : (reusable.find(
              design =>
                design.repoId === repo.id &&
                design.origin === 'software_design_model' &&
                design.elements.length === entries.length &&
                entries.every(([key]) =>
                  design.elements.some(element => element.taskKey === key),
                ),
            ) ??
            (await invokePlanningModel({
              store: this.store,
              adapters: this.adapters,
              mission,
              capability: 'software_design',
              role: 'lead',
              cwd: repo.localPath,
              signal: this.signal,
              instruction: [
                'Develop a software design from the approved requirements, existing repository, and engineering task outline. Specify stable module boundaries, technology, interface contracts, data shape, workflows, error paths and non-functional constraints.',
                'Return {architecture,stack,dataModel,workflows,errorHandling,nonFunctionalDesign,elements:[{taskKey,module,responsibility,contract,files,sourceContracts}]}.',
                'All six narrative fields are required, including stack. Use nonempty strings for module and taskKey. Files and sourceContracts are arrays.',
                'Supply one element per taskKey. File scopes are repository-relative paths or globs. Keep scopes precise, preserve unaffected code, avoid test files reserved for independent QA, and reuse existing source paths for incremental changes.',
                'For an identifiable Python or JS/TS interface, add sourceContracts entries {path,kind,name,operation,symbol?,method?}. Kinds are symbol, parameter, route, field. Parameter entries need a function symbol and route entries need an uppercase HTTP method and literal route path. Operations are retain, add, modify, remove. Only supply concrete references that can be checked after delivery.',
              ].join('\n'),
              outputExample: {
                architecture:
                  'A small module exposes a synchronous validation API.',
                stack: {language: 'JavaScript', runtime: 'Node.js'},
                dataModel: 'Input is a string. Return a validation result.',
                workflows: ['Trim the input.', 'Validate its length.'],
                errorHandling: 'Reject an empty input.',
                nonFunctionalDesign: 'Use built-in runtime capabilities.',
                elements: [
                  {
                    taskKey: entries[0]?.[0] ?? 'P1/1.1',
                    module: 'validation',
                    responsibility: 'Normalize and validate the input.',
                    contract: 'Check the input before accepting it.',
                    files: ['src/validation.mjs'],
                    sourceContracts: [],
                  },
                ],
              },
              context: {...context, developmentOutline: entries},
              validate: raw => parseEngineeringDesign(raw, bp),
            })));
      designs.push(design);
      handoff.set(repo.id, {...context, design});
    }
    const spec = writeDocument(
      this.store,
      mission.id,
      'spec',
      'proposed',
      [artifactRef(requirement)],
      sourceRevisions,
      designs,
      '# Software design\n\n' + designs.map(renderDesign).join('\n\n'),
    );
    return {
      spec,
      sourceRevisions,
      handoff,
      blueprints: blueprints.map((bp, index) =>
        applyEngineeringDesign(
          bp,
          designs[index]!,
          renderDesign(designs[index]!),
        ),
      ),
    };
  }

  writeImpact(
    mission: MissionRecord,
    baseline: ApprovedRequirementsBaseline,
    changes: readonly ChangeRecord[],
  ) {
    const candidate = this.store.hama.latestArtifact<EngineeringDocument>(
      mission.id,
      documentKind('change-impact-report'),
    );
    if (!candidate) return;
    const initial = this.store.hama
      .listArtifacts(mission.id)
      .filter(
        a =>
          a.kind === candidate.kind &&
          (a.data as EngineeringDocument).approval === 'proposed',
      )
      .at(-1);
    if (!initial) return;
    const parent = this.parent(mission);
    const prior = parent
      ? this.store.listChangesForMission(parent.missionId)
      : [];
    const delta = parent
      ? analyzeBaselineImpact({
          parentBaseline: parent,
          nextBaseline: baseline,
          activeChanges: prior,
          nodesByChangeId: new Map(
            prior.map(c => [c.id, this.store.listGraphNodes(c.id)]),
          ),
        })
      : null;
    const affectedScopes = new Set([
      ...(delta?.addedScopeKeys ?? []),
      ...(delta?.modifiedScopeKeys ?? []),
      ...(delta?.removedScopeKeys ?? []),
      ...(delta?.renamedScopeCandidates.map(
        candidate => candidate.fromScopeKey,
      ) ?? []),
    ]);
    const affectedIds = new Set<string>();
    const requirements = [
      ...baseline.prd.requirements,
      ...(parent?.prd.requirements ?? []),
    ];
    const idToScope = new Map(requirements.map(req => [req.id, req.scopeKey]));
    // Follow requirement dependencies in both baselines so a removal also
    // reaches consumers that referenced the previous requirement ID.
    if (delta) {
      let previousSize = -1;
      while (affectedScopes.size !== previousSize) {
        previousSize = affectedScopes.size;
        for (const req of requirements) {
          if (
            req.dependencies.some(dep =>
              affectedScopes.has(idToScope.get(dep) ?? dep),
            )
          ) {
            affectedScopes.add(req.scopeKey);
          }
        }
      }
    }
    for (const req of requirements) {
      if (!delta || affectedScopes.has(req.scopeKey)) affectedIds.add(req.id);
    }
    const invalidatedEvidence = prior.flatMap(change => {
      const impactedNodes = new Set(
        this.store
          .listGraphNodes(change.id)
          .filter(node => node.requirementRefs?.some(id => affectedIds.has(id)))
          .map(node => node.id),
      );
      return this.store
        .listTestExecutions(change.id)
        .filter(run => impactedNodes.has(run.nodeId))
        .map(run => run.id);
    });
    const spec = this.store.hama.latestArtifact<EngineeringDocument>(
      mission.id,
      documentKind('spec'),
    )!;
    const designs = spec.data.structured as readonly EngineeringDesign[];
    const plan = graphPlan(this.store, changes);
    const directChangeIds = new Set(
      plan
        .filter(c =>
          c.tasks.some(t => t.requirementIds.some(id => affectedIds.has(id))),
        )
        .map(c => c.changeId),
    );
    const impactedChangeIds = new Set(directChangeIds);
    let previouslyImpacted = -1;
    while (previouslyImpacted !== impactedChangeIds.size) {
      previouslyImpacted = impactedChangeIds.size;
      for (const change of plan) {
        if (change.changeDependencies.some(id => impactedChangeIds.has(id)))
          impactedChangeIds.add(change.changeId);
      }
    }
    const rows = plan
      .filter(c => impactedChangeIds.has(c.changeId))
      .map(change => ({
        repository: change.repoId,
        inheritedImpact: !directChangeIds.has(change.changeId),
        downstreamChanges: changes
          .filter(c => c.dependsOnChangeIds?.includes(change.changeId))
          .map(c => c.id),
        design: designs
          .find(d => d.repoId === change.repoId)
          ?.elements.filter(e =>
            e.requirementIds.some(id => affectedIds.has(id)),
          ),
        development: change.tasks.filter(
          task =>
            !task.testing &&
            task.requirementIds.some(id => affectedIds.has(id)),
        ),
        regression: change.tasks.filter(
          task =>
            task.testing?.role === 'regression' ||
            (task.testing &&
              (!directChangeIds.has(change.changeId) ||
                task.requirementIds.some(id => affectedIds.has(id)))),
        ),
      }));
    const task = this.store.hama.latestArtifact(
      mission.id,
      documentKind('task'),
    )!;
    const test = this.store.hama.latestArtifact(
      mission.id,
      documentKind('test'),
    )!;
    writeDocument(
      this.store,
      mission.id,
      'change-impact-report',
      'recorded',
      [
        artifactRef(initial),
        artifactRef(spec),
        artifactRef(task),
        artifactRef(test),
      ],
      spec.data.sourceRevisions,
      {
        initial: initial.data,
        delta,
        affectedScopeKeys: [...affectedScopes],
        invalidatedEvidence,
        rows,
      },
      (initial.data as EngineeringDocument).markdown +
        '\n\n## Confirmed requirements comparison\n\n' +
        (delta
          ? [
              'Added: ' + delta.addedScopeKeys.join(', '),
              'Modified: ' + delta.modifiedScopeKeys.join(', '),
              'Removed: ' + delta.removedScopeKeys.join(', '),
              'Unchanged: ' + delta.unchangedScopeKeys.join(', '),
            ].join('\n\n')
          : 'Historical approved baseline unavailable. Requirement change classification is pending review.') +
        '\n\nAffected requirement scope, including dependants: ' +
        ([...affectedScopes].join(', ') || 'Unavailable') +
        '\n\nHistorical evidence to rerun after the requirement change: ' +
        (invalidatedEvidence.join(', ') || 'None identified') +
        '\n\n## Implementation and regression impact\n\n' +
        rows
          .map(row =>
            [
              '### ' + row.repository,
              row.inheritedImpact
                ? 'Downstream dependency requires regression.'
                : 'Requirement scope is directly affected.',
              'Design, interface and files: ' +
                row.design
                  ?.map(
                    d =>
                      d.id +
                      ' · ' +
                      d.module +
                      ' · ' +
                      d.contract +
                      ' · ' +
                      d.files.join(', ') +
                      (d.sourceContracts?.length
                        ? ' · ' + JSON.stringify(d.sourceContracts)
                        : ''),
                  )
                  .join(' | '),
              'Data model: ' +
                designs.find(d => d.repoId === row.repository)?.dataModel,
              'Development: ' + row.development.map(t => t.id).join(', '),
              'Tests and regression: ' +
                row.regression.map(t => t.id).join(', '),
              'Direct downstream Changes: ' + row.downstreamChanges.join(', '),
            ].join('\n\n'),
          )
          .join('\n\n'),
    );
  }

  async checkPlan(
    mission: MissionRecord,
    baseline: ApprovedRequirementsBaseline,
    changes: readonly ChangeRecord[],
    validation: ValidationReport,
    feasible: boolean,
    revisionFeedback?: string,
  ) {
    const fingerprint = planFingerprint(this.store, mission);
    const prior = this.store.hama.latestArtifact<ConsistencyReport>(
      mission.id,
      'engineering_consistency',
      'pre_coding',
    );
    if (
      !revisionFeedback &&
      prior?.data.fingerprint === fingerprint &&
      prior.data.decision === 'PASS'
    )
      return prior;
    const findings = checkStructure({
      store: this.store,
      mission,
      baseline,
      changes,
      validation,
      feasible,
    });
    const structural = findings.some(f => f.severity === 'blocking')
      ? 'FAIL'
      : 'PASS';
    const limits = [
      'Semantic evidence is scoped per repository with a cross-repository contract pass.',
    ];
    let semantic: ConsistencyReport['semantic'] = 'NOT_RUN';
    const spec = this.store.hama.latestArtifact<EngineeringDocument>(
      mission.id,
      documentKind('spec'),
    );
    const designs = spec?.data.structured as
      readonly EngineeringDesign[] | undefined;
    const graph = graphPlan(this.store, changes);
    if (structural === 'PASS' && mission.executionMode === 'live') {
      try {
        const scopes: {cwd: string; evidence: Evidence}[] = [];
        for (const change of graph) {
          const record = changes.find(c => c.id === change.changeId)!;
          const design = designs?.find(d => d.repoId === change.repoId);
          const requirementIds = new Set(
            change.tasks.flatMap(task => task.requirementIds),
          );
          const relevant = baseline.prd.requirements.filter(req =>
            requirementIds.has(req.id),
          );
          for (let i = 0; i < relevant.length; i += 8) {
            const batch = relevant.slice(i, i + 8);
            const refs = new Set(batch.map(req => req.id));
            const evidence = Object.fromEntries([
              ['requirements/business_rules', baseline.prd.businessRules],
              ['requirements/global_constraints', baseline.prd.constraints],
              [
                'design/' + change.repoId,
                design && {
                  architecture: design.architecture,
                  dataModel: design.dataModel,
                  workflows: design.workflows,
                  errorHandling: design.errorHandling,
                  nonFunctionalDesign: design.nonFunctionalDesign,
                },
              ],
              ...batch.map(req => ['requirements/' + req.id, req] as const),
              ...(design?.elements ?? [])
                .filter(e => e.requirementIds.some(id => refs.has(id)))
                .map(e => ['design/' + e.id, e] as const),
              ...change.tasks
                .filter(task => task.requirementIds.some(id => refs.has(id)))
                .map(
                  task =>
                    [
                      (task.testing ? 'testing/' : 'development/') + task.id,
                      task,
                    ] as const,
                ),
            ]);
            scopes.push({cwd: record.worktreePath, evidence});
          }
        }
        if (graph.length > 1)
          scopes.push({
            cwd: changes[0]!.worktreePath,
            evidence: Object.fromEntries(
              graph.map(change => [
                'contracts/' + change.repoId,
                {
                  dependencies: change.changeDependencies,
                  contracts: designs
                    ?.find(d => d.repoId === change.repoId)
                    ?.elements.map(e => [e.id, e.contract]),
                },
              ]),
            ),
          });
        if (!scopes.length || scopes.length > 12)
          throw new Error(
            'Semantic scope is empty or exceeds the 12-chunk Mission budget.',
          );
        for (const {cwd, evidence} of scopes) {
          for (const item of await this.semantic(mission, cwd, evidence, false))
            findings.push({...item, id: 'SEM-' + (findings.length + 1)});
        }
        semantic = findings.some(
          f => f.category === 'semantic' && f.severity === 'blocking',
        )
          ? 'FAIL'
          : 'PASS';
      } catch (error) {
        semantic = 'BLOCKED';
        limits.push(error instanceof Error ? error.message : String(error));
      }
    } else if (mission.executionMode === 'simulation') {
      limits.push(
        'Live semantic and QA model checks are outside simulation policy.',
      );
    }
    const documents = PLANNING_DOCUMENTS.flatMap(name => {
      const doc = this.store.hama.latestArtifact(
        mission.id,
        documentKind(name),
      );
      return doc ? [artifactRef(doc)] : [];
    });
    const current = this.store.missions.getMission(mission.id)!;
    const invalidated = fingerprint !== planFingerprint(this.store, current);
    if (invalidated)
      limits.push('Planning inputs changed while the check was running.');
    return this.record(mission, {
      phase: 'pre_coding',
      decision:
        semantic === 'BLOCKED' || invalidated
          ? 'BLOCKED'
          : structural === 'FAIL' || semantic === 'FAIL'
            ? 'FAIL'
            : 'PASS',
      policy: CONSISTENCY_POLICY,
      executionMode: mission.executionMode,
      fingerprint,
      checkedAt: new Date().toISOString(),
      documents,
      sourceRevisions: spec?.data.sourceRevisions ?? {},
      structural,
      semantic,
      findings,
      limits,
      revisionFeedback,
    });
  }

  approvePlan(mission: MissionRecord, reportId: string, actor: string) {
    return this.store.atomic(() => {
      const report = this.store.hama.latestArtifact<ConsistencyReport>(
        mission.id,
        'engineering_consistency',
        'pre_coding',
      );
      if (
        !report ||
        report.id !== reportId ||
        report.data.decision !== 'PASS' ||
        report.data.fingerprint !== planFingerprint(this.store, mission)
      ) {
        throw new Error(
          'Plan approval requires a current passing consistency report.',
        );
      }
      const remapped = new Map<
        string,
        HamaArtifactRecord<EngineeringDocument>
      >();
      const documents = PLANNING_DOCUMENTS.map(name => {
        const prior = this.store.hama.latestArtifact<EngineeringDocument>(
          mission.id,
          documentKind(name),
        )!;
        const approved = writeDocument(
          this.store,
          mission.id,
          name,
          'approved',
          prior.data.upstream.map(ref =>
            remapped.has(ref.id) ? artifactRef(remapped.get(ref.id)!) : ref,
          ),
          prior.data.sourceRevisions,
          prior.data.structured,
          prior.data.markdown,
        );
        remapped.set(prior.id, approved);
        return artifactRef(approved);
      });
      const approvedReport = this.record(mission, {
        ...report.data,
        documents,
        fingerprint: planFingerprint(this.store, mission),
      });
      this.store.hama.writeArtifact(mission.id, 'engineering_admission', {
        reportId: approvedReport.id,
        actor,
      });
      this.store.missions.appendEvent(
        mission.id,
        'consistency.admitted',
        actor,
        {reportId: approvedReport.id},
      );
      return approvedReport;
    });
  }

  recordPlanningFailure(
    mission: MissionRecord,
    error: unknown,
    revisionFeedback?: string,
  ) {
    return this.record(mission, {
      phase: 'pre_coding',
      policy: CONSISTENCY_POLICY,
      decision: 'BLOCKED',
      executionMode: mission.executionMode,
      fingerprint: planFingerprint(this.store, mission),
      checkedAt: new Date().toISOString(),
      documents: PLANNING_DOCUMENTS.flatMap(name => {
        const doc = this.store.hama.latestArtifact(
          mission.id,
          documentKind(name),
        );
        return doc ? [artifactRef(doc)] : [];
      }),
      sourceRevisions: {},
      structural: 'NOT_RUN',
      semantic: 'NOT_RUN',
      findings: [],
      limits: [error instanceof Error ? error.message : String(error)],
      ...(error instanceof ForgeError &&
      error.details?.planningCapability === 'qa_lead'
        ? {planningFailure: 'qa_lead'}
        : {}),
      revisionFeedback,
    });
  }
}
