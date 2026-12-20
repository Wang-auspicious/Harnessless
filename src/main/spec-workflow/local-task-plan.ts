import {existsSync, readFileSync} from 'node:fs';
import {delimitedTable} from '../core/delimited-table.ts';
import {verifiedWorker} from '../verification/independent-review.ts';
import {basename, join, posix} from 'node:path';
import type {RequirementSpecWorkflow} from '../../shared/spec-workflow.ts';
import {sha256Canonical, sha256Text} from '../core/canonical-json.ts';
import {scopesOverlap} from '../core/glob-scope.ts';
import type {ForgeStore} from '../persistence/database.ts';
import {sameWorkspacePath} from '../persistence/workspace-path.ts';
import {inWorkflowScope} from '../session/workflow-scope.ts';
import {
  type ParsedTaskMdItem,
  parseTasksMarkdown,
  taskCardFile,
} from '../orchestration/spec-task-graph.ts';
import {
  currentSpecificationApproved,
  listChangePackageFiles,
  reviewDocuments,
} from './change-package-documents.ts';
import {
  permittedSource,
  eligibleData,
  mentionsFile,
  permittedBuildPath,
  readLocalSource,
  readLocalInput,
  referencedCheckFiles,
  readCheckSource,
  MAX_BUILD_FILE_BYTES,
  indexedImages,
} from './local-task-files.ts';
import {localBuildPlan} from './task-plan.ts';
import {sourceMessages} from './user-input.ts';
import {taskFindingScope} from './review-scope.ts';
import {localCheckCommands} from './local-task-command.ts';
import {checkInputStamp} from './local-task-source.ts';
import {buildInputStamp, documentedBuildData} from './local-build-inputs.ts';

interface FileAccess {
  readonly paths: readonly string[];
  readonly readPaths?: readonly string[];
  readonly generatedPaths?: readonly string[];
}

function writes(access: FileAccess) {
  return [...access.paths, ...(access.generatedPaths ?? [])];
}

function readsFrom(reader: FileAccess, writer: FileAccess) {
  return (
    !!reader.readPaths?.length &&
    scopesOverlap(reader.readPaths, writes(writer))
  );
}

export function fileAccessConflicts(left: FileAccess, right: FileAccess) {
  return (
    scopesOverlap(writes(left), writes(right)) ||
    readsFrom(left, right) ||
    readsFrom(right, left)
  );
}

export interface LocalTaskBinding extends FileAccess {
  readonly workflowId: string;
  readonly code: string;
  readonly revision: string;
}

export interface LocalTaskOutput extends LocalTaskBinding {
  readonly fingerprint?: string;
  readonly boundAt?: string;
  readonly threadId?: string;
  readonly publicationId?: number;
  readonly active?: boolean;
  readonly paused?: boolean;
  readonly receipt?: {
    readonly threadId?: string;
    readonly workflowId?: string;
    readonly task?: string;
    readonly screenshots?: readonly {name: string; sha256: string}[];
    readonly passed: boolean;
    readonly diagnosisRequired?: boolean;
    readonly command: string;
    readonly generated?: Readonly<Record<string, string>>;
    readonly buildStamp?: string;
    readonly reportDigest?: string;
    readonly siteDigest?: string;
    readonly inputStamp?: string;
    readonly sourceStamp?: string;
    readonly publication?: number;
    readonly timedOut?: boolean;
    readonly exitCode?: number | null;
    readonly stdout?: string;
    readonly stderr?: string;
    readonly inputs: Readonly<Record<string, string>>;
  };
  readonly inputHashes?: Readonly<Record<string, string>>;
  readonly files: Readonly<Record<string, string>>;
}

function jsonLayout(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== 'object')
    return value === null ? 'null' : typeof value;
  if (depth >= 4) return Array.isArray(value) ? 'array' : 'object';
  if (Array.isArray(value))
    return value.length ? [jsonLayout(value[0], depth + 1)] : [];
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 48)
      .map(([name, item]) => [name.slice(0, 80), jsonLayout(item, depth + 1)]),
  );
}
function collectionCounts(value: unknown) {
  if (value === null || typeof value !== 'object') return [];
  const collections = Array.isArray(value)
    ? [['', value] as const]
    : Object.entries(value).slice(0, 48);
  const summary = [];
  for (const [name, rows] of collections) {
    if (!Array.isArray(rows) || !rows.length) continue;
    const first = rows[0];
    const fields =
      first && typeof first === 'object' && !Array.isArray(first)
        ? Object.keys(first).slice(0, 48)
        : [];
    const empty: Record<string, number> = Object.create(null);
    const missing: Record<string, number> = Object.create(null);
    for (const field of fields) {
      let absent = 0;
      let blank = 0;
      for (const row of rows) {
        if (!row || typeof row !== 'object' || !Object.hasOwn(row, field)) {
          absent++;
          continue;
        }
        const cell: unknown = row[field];
        if (
          cell === null ||
          (typeof cell === 'string' && !cell.trim()) ||
          (Array.isArray(cell) && !cell.length)
        )
          blank++;
      }
      if (absent) missing[field.slice(0, 80)] = absent;
      if (blank) empty[field.slice(0, 80)] = blank;
    }
    summary.push({name: name.slice(0, 80), rows: rows.length, empty, missing});
  }
  return summary;
}
function taskInstructions(content: string) {
  return content
    .replace(
      /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/,
      (_, header: string) =>
        header
          .split(/\r?\n/)
          .filter(line => !/^(?:updated_at|version):/.test(line))
          .map(line => line.replace(/(\btasks@)\d+\.\d+\.\d+\b/g, '$1'))
          .join('\n') + '\n',
    )
    .replace(/\r\n/g, '\n');
}

function inputDigests(
  root: string,
  inputs: readonly string[],
  reasons: string[],
  generated: Readonly<Record<string, string>> = {},
) {
  const digests: Record<string, string> = {};
  let size = 0;
  for (const path of inputs) {
    try {
      const content = readLocalInput(root, path, generated[path]);
      if (content === null) throw Error('Missing task input: ' + path);
      size += Buffer.byteLength(content);
      if (size > 64 * 1024 * 1024) {
        reasons.push('Split the read-only inputs into smaller tasks.');
        break;
      }
      digests[path] = generated[path] ?? sha256Text(content);
    } catch (error) {
      reasons.push(
        error instanceof Error ? error.message : 'Invalid task input: ' + path,
      );
    }
  }
  return digests;
}

function referencedInputs(
  sources: readonly string[],
  readOnly: readonly string[],
  declared: ReadonlySet<string>,
  steps: string,
) {
  const inputs = new Set(readOnly);
  const folders = new Set(sources.map(posix.dirname));
  for (const file of declared) {
    if (sources.includes(file) || !folders.has(posix.dirname(file))) continue;
    const name = basename(file);
    const referenced = eligibleData(file)
      ? steps
          .split(/[。；;\n]/)
          .some(
            part =>
              !/(?:禁止|不得|不读取|不依赖|must not|do not|exclude)/i.test(
                part,
              ) &&
              (mentionsFile(part, file) || mentionsFile(part, name)),
          )
      : steps.split('\n').some(line => {
          const input =
            /^[-*]\s+(?:复用|只读输入[:：]|reuse\b|read-only input:)\s*(.*)$/i.exec(
              line.trim(),
            )?.[1];
          if (!input) return false;
          const reference = input
            .split(/[\s,，、;；。]/, 1)[0]
            ?.replace(/^`|`$/g, '');
          return (
            reference === file ||
            (reference === name &&
              [...declared].filter(other => basename(other) === name).length ===
                1)
          );
        });
    if (referenced) inputs.add(file);
  }
  return [...inputs];
}

function sourceExcerpts(files: ReadonlyMap<string, string>, budget: number) {
  const excerpts = new Map<string, string>();
  const marker = '\n[... source omitted ...]\n';
  const bySize = [...files].sort(
    (a, b) => a[1].length - b[1].length || a[0].localeCompare(b[0]),
  );
  for (const [file, content] of bySize) {
    const share = Math.floor(budget / (files.size - excerpts.size));
    let text = content;
    if (text.length > share) {
      const available = share - marker.length;
      if (available < 2) {
        text = marker.slice(0, share);
      } else {
        const tail = Math.ceil(available / 3);
        const start = content.slice(0, available - tail);
        const end = content.slice(-tail);
        const lastLine = start.lastIndexOf('\n');
        const firstLine = end.indexOf('\n');
        const head =
          lastLine >= start.length / 2 ? start.slice(0, lastLine) : start;
        const suffix =
          firstLine >= 0 && firstLine < end.length / 2
            ? end.slice(firstLine + 1)
            : end;
        text =
          head.replace(/[\uD800-\uDBFF]$/, '') +
          marker +
          suffix.replace(/^[\uDC00-\uDFFF]/, '');
      }
    }
    excerpts.set(file, text);
    budget -= text.length;
  }
  return excerpts;
}

export function dependencySources(
  root: string,
  files: Readonly<Record<string, string>>,
) {
  const sources = new Map<string, string>();
  for (const [file, hash] of Object.entries(files)) {
    const content = readCheckSource(root, file);
    if (content === null || sha256Text(content) !== hash)
      throw Error('Dependency changed during dispatch: ' + file);
    sources.set(file, content);
  }
  return Object.fromEntries(sourceExcerpts(sources, 64_000));
}

export function localReadContext(
  root: string,
  inputs: readonly string[],
  build?: ReturnType<typeof localBuildPlan>,
  authorizedSources: ReadonlyMap<string, string | null> = new Map(),
  generated: Readonly<Record<string, string>> = {},
) {
  const summaries = [];
  const sources = new Map<string, string>();
  const documented = build
    ? documentedBuildData(root, build, new Set(inputs), authorizedSources)
    : [];
  for (const file of [...inputs, ...documented]) {
    if (Object.hasOwn(generated, file)) {
      summaries.push({file, generated: true});
      continue;
    }
    try {
      const content = readLocalInput(root, file);
      if (!content) continue;
      if (!eligibleData(file)) {
        sources.set(file, content);
        continue;
      }
      if (/\.(?:tsv|csv)$/i.test(file)) {
        const delimiter = /\.tsv$/i.test(file) ? '\t' : ',';
        const {columns, records} = delimitedTable(
          content.replace(/^\uFEFF/, ''),
          delimiter,
        );
        let rows = 0;
        for (const _record of records) rows++;
        let length = 0;
        const end = columns.findIndex(
          name => (length += name.length + 1) > 1000,
        );
        summaries.push({
          file,
          rows,
          columns: end < 0 ? columns : columns.slice(0, end),
          truncated: end >= 0,
        });
        continue;
      }
      if (/\.jsonl$/i.test(file)) {
        const lines = content.trimEnd().split(/\r?\n/);
        summaries.push({
          file,
          rows: lines.length,
          layout: JSON.stringify(
            jsonLayout(JSON.parse(lines[0] ?? 'null')),
          ).slice(0, 6000),
        });
        continue;
      }
      const data: unknown = JSON.parse(content);
      const shape = JSON.stringify(jsonLayout(data));
      const counts = collectionCounts(data);
      const media = [
        ...indexedImages(root, new Map([[file, content]]), [file]),
      ].filter(permittedBuildPath);

      summaries.push({
        file,
        layout: shape.slice(0, 6000),
        ...(media.length ? {indexedImages: media.slice(0, 400)} : {}),
        counts:
          JSON.stringify(counts).length <= 6000
            ? counts
            : counts.map(({name, rows}) => ({name, rows})),
      });
    } catch {
      continue;
    }
  }
  for (const [file, source] of sourceExcerpts(sources, 48_000)) {
    summaries.push({file, source, truncated: source !== sources.get(file)});
  }
  return summaries;
}

function currentCheck(
  root: string,
  paths: readonly string[],
  command: string,
  receipt: LocalTaskOutput['receipt'],
  build: ReturnType<typeof localBuildPlan>,
  hashes: Readonly<Record<string, string>>,
): 'pending' | 'passed' | 'failed' {
  if (
    !receipt ||
    receipt.command !== command ||
    (receipt.passed && (receipt.exitCode !== 0 || receipt.timedOut !== false))
  )
    return 'pending';
  if (
    Object.entries(hashes).some(
      ([file, hash]) => receipt.inputs?.[file] !== hash,
    )
  )
    return 'pending';
  try {
    if (build) {
      if (
        receipt.siteDigest !== build.siteInput?.digest ||
        receipt.buildStamp !== buildInputStamp(root, build)
      )
        return 'pending';
      if (
        receipt.passed &&
        !build.outputs.every(file => {
          const content = readLocalSource(root, file, MAX_BUILD_FILE_BYTES);
          return (
            content !== null &&
            receipt.generated?.[file] === sha256Text(content)
          );
        })
      )
        return 'pending';
    } else if (
      receipt.inputStamp !==
      checkInputStamp(root, receipt.inputs, paths, command)
    ) {
      return 'pending';
    }
  } catch {
    return 'pending';
  }
  return receipt.passed ? 'passed' : 'failed';
}

function commonInputDirectory(files: readonly string[]) {
  if (!files.length) return;
  let root = posix.dirname(files[0]!);
  for (const file of files) {
    while (root !== '.' && !file.startsWith(root + '/'))
      root = posix.dirname(root);
    if (root === '.') return;
  }
  return root;
}

function requestsFrozenHandoff(workflow: RequirementSpecWorkflow) {
  return sourceMessages(workflow).some(({text}) =>
    text.split(/[。！？；;\n]/).some(clause => {
      const affirmative = clause.replace(
        /(?:无需|无须|不要|不必|不需要|禁止|不要求)\s*(?:正式)?(?:冻结交接|冻结规格|规格冻结|正式交接)|\b(?:without|no|skip)\s+(?:a\s+)?formal hand[ -]?off\b/gi,
        '',
      );
      return /冻结(?:后|并|与|和|、|再|并且)?交接|(?:规格冻结|冻结规格)(?:后|完成后)(?:再|才|方可)?(?:派工|交接|开发|实现|编码)|正式交接|\bformal hand[ -]?off\b|\bfreeze (?:the )?(?:specs?|specifications?) (?:and hand off|before (?:dispatch|implementation|coding))\b/i.test(
        affirmative,
      );
    }),
  );
}

function independentCheck(
  paths: readonly string[],
  inputs: readonly string[],
  verify: string,
) {
  try {
    const steps = localCheckCommands({paths, inputs, verify}, verify);
    const [step] = steps;
    return (
      steps.length === 1 && !!step && !step.site && paths.includes(step.script)
    );
  } catch {
    return false;
  }
}

function downstreamCheckScripts(
  tasks: readonly ParsedTaskMdItem[],
  producer: string,
  inputs: readonly string[],
  outputs: readonly string[],
) {
  return tasks.flatMap(next => {
    if (
      !next.deps.includes(producer) ||
      next.scope?.length !== 1 ||
      !next.verifyCommand
    )
      return [];
    const script = next.scope[0]!;
    if (!permittedSource(script) || inputs.includes(script)) return [];
    const readsPage = outputs.some(
      file => /\.html?$/i.test(file) && next.inputs?.includes(file),
    );
    if (outputs.length && !readsPage) return [];
    try {
      const steps = localCheckCommands(
        {paths: [script], inputs: [], verify: next.verifyCommand},
        next.verifyCommand,
      );
      const [check] = steps;
      return steps.length === 1 &&
        check?.script === script &&
        (readsPage || check.report)
        ? [script]
        : [];
    } catch {
      return [];
    }
  });
}

export function localTaskPlan(
  wf: RequirementSpecWorkflow,
  history: readonly LocalTaskOutput[] = [],
  scheduled: ReadonlySet<string> = new Set(),
  replacement?: (file: string, after: number) => string | undefined,
  publishedPage?: (file: string) => string | undefined,
) {
  if (
    wf.triage?.tier !== 'T1' ||
    wf.triage.requiresHumanSignOff ||
    wf.triage.requiresDesignDoc ||
    wf.freezeManifest ||
    wf.pendingAnnotationFreeze ||
    wf.pendingReview ||
    wf.handedOffTaskIds.length ||
    !['drafting', 'changes_requested', 'ready_to_freeze'].includes(wf.status) ||
    wf.openQuestions.some(q => q.status === 'open') ||
    !/^[\w-][\w.-]*$/.test(wf.changeId) ||
    requestsFrozenHandoff(wf)
  )
    return [];
  const root = wf.workspacePath;
  const dir = 'docs/changes/' + wf.changeId + '/';
  if (!existsSync(join(root, dir, 'tasks.md'))) return [];
  const documents =
    wf.status === 'ready_to_freeze' ? reviewDocuments(wf) : undefined;
  if (!currentSpecificationApproved(wf, documents)) return [];
  if (documents) {
    const latest = wf.reviewRounds.at(-1);
    if (
      latest?.outcome !== 'approved' ||
      latest.reviewStage === 'spec' ||
      latest.documentDigest !== sha256Canonical(documents)
    )
      return [];
  }
  const reviewed = wf.reviewRounds
    .filter(r => r.reviewStage === 'spec' || r.reviewStage === 'full')
    .at(-1)!;
  const files = listChangePackageFiles(root, wf.changeId);
  const text = readFileSync(join(root, dir, 'tasks.md'), 'utf8');
  const parsed = parseTasksMarkdown(text, wf.changeId);
  const lines = text.split(/\r?\n/);
  const roots = parsed.tasks.filter(t => !t.parentId);
  const issues = wf.critiqueFindings.filter(
    f => f.status === 'open' && f.severity === 'blocking',
  );
  if (issues.some(i => i.summary.startsWith('[VETO]'))) return [];
  const blockers = issues.map(issue => taskFindingScope(wf, issue));
  const pageOwners = new Map<string, ParsedTaskMdItem | null>();
  for (const task of roots) {
    for (const file of task.generated ?? []) {
      if (!/\.html?$/i.test(file)) continue;
      const key = file.toLowerCase();
      pageOwners.set(key, pageOwners.has(key) ? null : task);
    }
  }
  const generatedPage = (file: string) => pageOwners.has(file.toLowerCase());
  const declared = new Set(
    roots
      .flatMap(task => task.scope ?? [])
      .filter(
        file =>
          !generatedPage(file) && (eligibleData(file) || permittedSource(file)),
      ),
  );
  const tasks = roots.map(task => {
    const reasons: string[] = [];
    const paths: string[] = [];
    const excluded: string[] = [];
    const scope = task.scope ?? [];
    const readOnly = [...(task.inputs ?? [])];
    if (readOnly.length && scopesOverlap(scope, readOnly))
      reasons.push('An input is also in the write scope.');
    const card = dir + taskCardFile(task.id, task.specFile);
    if (
      !task.owner ||
      !task.reqIds.length ||
      !task.verifyCommand ||
      !task.checkpointId ||
      !scope.length
    )
      reasons.push(
        'Missing owner, requirement, checkpoint, scope or verification.',
      );
    if (
      roots.filter(r => r.id === task.id).length !== 1 ||
      !/^[\w.-]+$/.test(task.id)
    )
      reasons.push('Ambiguous task code.');
    const instructionsOnDisk = files.includes(card)
      ? readFileSync(join(root, card), 'utf8')
      : undefined;
    let build = localBuildPlan(task, instructionsOnDisk ?? '');
    const verify = build?.command ?? task.verifyCommand ?? '';
    if (task.generated?.length && !build)
      reasons.push('Invalid generated output or build command.');
    for (const file of scope) {
      if (generatedPage(file) && pageOwners.get(file.toLowerCase()) !== task) {
        reasons.push('A generated page must have one writer: ' + file);
        continue;
      }
      if (build?.outputs.includes(file)) {
        if (!permittedBuildPath(file))
          reasons.push('Unsafe build output: ' + file);
        continue;
      }
      try {
        if (!permittedSource(file)) {
          excluded.push(file);
          continue;
        }
        readLocalSource(root, file);
        paths.push(file);
      } catch {
        // Legacy plans also list existing oversized data files in the source scope.
        if (eligibleData(file) && /\.json$/i.test(file)) {
          readOnly.push(file);
        } else excluded.push(file);
      }
    }
    if (!paths.length) reasons.push('No eligible local source files.');
    const steps: string[] = [];
    for (
      let i = task.lineNumber;
      i < lines.length && /^\s+- /.test(lines[i]!);
      i++
    )
      steps.push(lines[i]!.trim());
    const instructions = instructionsOnDisk ?? steps.join('\n');
    if (!instructions.trim()) reasons.push('Missing task instructions.');
    const detail = steps.join('\n') || instructions;
    const inputs = referencedInputs(paths, readOnly, declared, detail);
    if (
      blockers.some(({file, requirement, script}) => {
        if (file === card) return true;
        if (requirement && !task.reqIds.includes(requirement)) return false;
        if (file === dir + 'tasks.md') return true;
        if (file !== dir + 'test.md') return false;
        return (
          !script ||
          !!build ||
          !!task.deps.length ||
          !!task.generated?.length ||
          scopesOverlap([...scope, ...inputs], [script]) ||
          !independentCheck(paths, inputs, verify)
        );
      })
    )
      reasons.push('Resolve the blocking finding on this task first.');
    const generatedInputs: Record<string, string> = {};
    if (
      publishedPage &&
      !build &&
      !task.generated?.length &&
      !reasons.length &&
      !task.deps.length &&
      task.inputs?.some(file => /\.html?$/i.test(file)) &&
      independentCheck(paths, inputs, verify)
    ) {
      for (const file of task.inputs) {
        if (
          !/\.html?$/i.test(file) ||
          !permittedBuildPath(file) ||
          generatedPage(file) ||
          roots.some(
            other => other.scope?.length && scopesOverlap(other.scope, [file]),
          )
        )
          continue;
        const digest = publishedPage(file);
        if (digest) generatedInputs[file] = digest;
      }
    }
    const inputHashes = inputs.some(generatedPage)
      ? {}
      : inputDigests(root, inputs, reasons, generatedInputs);
    const facts = [
      reviewed.specDigest,
      reviewed.requirementDigest,
      task.id,
      task.title,
      task.owner,
      task.reqIds,
      task.deps,
      scope,
      task.verifyCommand,
      steps,
    ];
    const normalized = taskInstructions(instructions);
    const fingerprintFor = (content: string) =>
      sha256Canonical([
        ...facts,
        content,
        task.checkpointId,
        task.specFile,
        inputs,
        ...(task.generated?.length ? [task.generated] : []),
      ]);
    const fingerprint = fingerprintFor(normalized);
    const latest = history.find(
      h => h.workflowId === wf.id && h.code === task.id,
    );
    const compatible = (output: LocalTaskOutput) => {
      if (output.fingerprint) {
        if (output.fingerprint === fingerprint) return true;
        // Older dispatches missed named cards and hashed the inline steps alone.
        if (
          task.specFile ||
          !/^T/i.test(task.id) ||
          !steps.length ||
          !instructionsOnDisk ||
          !output.boundAt ||
          output.revision !== output.fingerprint ||
          output.fingerprint !==
            fingerprintFor(taskInstructions(steps.join('\n')))
        )
          return false;
        const boundAt = Date.parse(output.boundAt);
        const review = wf.reviewRounds
          .filter(
            round =>
              (round.reviewStage === 'tasks_and_test' ||
                round.reviewStage === 'full') &&
              !!round.completedAt &&
              Date.parse(round.completedAt) <= boundAt,
          )
          .at(-1);
        return (
          review?.outcome === 'approved' &&
          !!review.baseline?.some(
            doc =>
              doc.file === card && taskInstructions(doc.content) === normalized,
          )
        );
      }
      if (task.inputs?.length) return false;
      const matches = (prior: string) =>
        taskInstructions(prior) === normalized &&
        sha256Canonical([...facts, prior]) === output.revision;
      return (
        matches(instructions) ||
        wf.reviewRounds.some(round =>
          round.baseline?.some(
            doc => doc.file === card && matches(doc.content),
          ),
        )
      );
    };
    const output = latest && compatible(latest) ? latest : undefined;
    const revision = output?.revision ?? fingerprint;
    const sources = {...output?.files};
    const current = Boolean(
      output &&
      paths.length &&
      Object.keys(output.files).length === paths.length &&
      paths.every(file => Object.hasOwn(output.files, file)) &&
      Object.entries(output.files).every(([file, hash]) => {
        if (!paths.includes(file)) return false;
        const value = readLocalSource(root, file);
        if (value === null) return false;
        const actual = sha256Text(value);
        if (hash === actual) return true;
        if (
          !output.publicationId ||
          replacement?.(file, output.publicationId) !== actual
        )
          return false;
        sources[file] = actual;
        return true;
      }),
    );
    const sourceStamp =
      current &&
      output &&
      Object.keys(sources).some(file => sources[file] !== output.files[file])
        ? sha256Canonical(sources)
        : undefined;
    const receipt =
      current && output?.receipt?.sourceStamp === sourceStamp
        ? output?.receipt
        : undefined;
    let readFiles: string[] = [];
    if (
      current &&
      !build &&
      /\s--(?:out|site-out|self-test|[a-z]+-check)\b/.test(verify)
    ) {
      try {
        // A selected subcommand shares its script with unrelated build steps.
        const mode = /\s--[a-z]+-check$/.test(verify.trim())
          ? 'assets'
          : /\s--site-out\s/.test(verify)
            ? 'site'
            : 'dependencies';
        readFiles = referencedCheckFiles(root, paths, inputs, mode);
        if (mode === 'site' && (readFiles.length || inputs.length)) {
          const folder = commonInputDirectory([
            ...paths,
            ...inputs,
            ...readFiles,
          ]);
          if (folder && permittedBuildPath(folder)) {
            const downstreamChecks = downstreamCheckScripts(
              roots,
              task.id,
              [...paths, ...inputs, ...readFiles],
              [],
            );
            build = {
              root: folder,
              command: verify,
              outputs: [],
              downstreamChecks,
            };
            readFiles = [];
          }
        }
      } catch (error) {
        reasons.push(
          error instanceof Error ? error.message : 'Invalid check input.',
        );
      }
    }
    if (build?.outputs.length) {
      const downstreamChecks = downstreamCheckScripts(
        roots,
        task.id,
        [...scope, ...inputs],
        build.outputs,
      );
      if (downstreamChecks.length) build = {...build, downstreamChecks};
    }
    const check = readFiles.some(file => !receipt?.inputs?.[file])
      ? ('pending' as const)
      : currentCheck(root, paths, verify, receipt, build, inputHashes);
    return {
      workflowId: wf.id,
      code: task.id,
      revision,
      check,
      active: scheduled.has(task.id) || Boolean(output?.active),
      paused: current && Boolean(output?.paused),
      threadId: current ? output?.threadId : undefined,
      publicationId: current ? output?.publicationId : undefined,
      owner: task.owner,
      title: task.title,
      requirements: task.reqIds,
      paths,
      excluded,
      readFiles,
      inputs,
      inputHashes,
      generatedInputs,
      fingerprint,
      dependencies: task.deps,
      instructions: detail,
      build,
      verify,
      reasons,
      current,
      sourceStamp,
      refreshedFiles: sourceStamp ? sources : undefined,
      published: current ? sources : undefined,
      receipt,
      dependencyFiles: {} as Record<string, string>,
      checkFiles: {} as Record<string, string>,
      checked: task.checked,
    };
  });
  for (const task of tasks) {
    for (const other of tasks) {
      if (!other.published || other.code === task.code || other.reasons.length)
        continue;
      const dependency = task.dependencies.includes(other.code);
      const sharedCheck =
        task.published && task.verify && task.verify === other.verify;
      if (!dependency && !sharedCheck) continue;
      for (const [file, digest] of Object.entries(other.published)) {
        if (task.paths.includes(file)) continue;
        const files = dependency ? task.dependencyFiles : task.checkFiles;
        files[file] = digest;
        if (task.receipt?.inputs?.[file] !== digest) task.check = 'pending';
      }
    }
  }
  for (const task of tasks) {
    if (!task.current || task.build || !/\s--out\s/.test(task.verify)) continue;
    const sites = tasks.filter(
      parent =>
        task.dependencies.includes(parent.code) &&
        parent.current &&
        parent.build?.outputs.length === 0 &&
        !parent.build.siteInput &&
        /\s--site-out\s/.test(parent.verify),
    );
    if (sites.length > 1) {
      task.reasons.push('Specify one isolated site for this check.');
      continue;
    }
    const site = sites[0];
    const digest = site?.receipt?.reportDigest;
    if (!site?.build || !digest || site.check !== 'passed') continue;
    const command = site.verify + ' && ' + task.verify;
    task.build = {
      ...site.build,
      command,
      siteInput: {command: site.verify, digest},
    };
    task.verify = command;
    task.check = currentCheck(
      root,
      task.paths,
      command,
      task.receipt,
      task.build,
      {...task.inputHashes, ...task.dependencyFiles, ...task.checkFiles},
    );
  }
  const byCode = new Map(tasks.map(task => [task.code, task]));
  function bindGeneratedInputs(task: (typeof tasks)[number], waiting: boolean) {
    const pages = task.inputs.filter(generatedPage);
    if (!pages.length) return;
    for (const file of pages) {
      const owner = pageOwners.get(file.toLowerCase());
      if (
        !owner ||
        !task.dependencies.includes(owner.id) ||
        !owner.generated?.includes(file)
      ) {
        task.reasons.push('Specify a unique direct producer for ' + file);
        continue;
      }
      if (waiting || task.reasons.length) continue;
      const producer = byCode.get(owner.id);
      const digest = producer?.receipt?.generated?.[file];
      if (
        !digest ||
        !producer?.build?.outputs.includes(file) ||
        !producer.publicationId ||
        producer.receipt?.publication !== producer.publicationId
      ) {
        task.reasons.push('Missing checked output: ' + file);
        continue;
      }
      task.generatedInputs[file] = digest;
    }
    if (!waiting && !task.reasons.length)
      task.inputHashes = inputDigests(
        root,
        task.inputs,
        task.reasons,
        task.generatedInputs,
      );
    if (
      waiting ||
      task.reasons.length ||
      Object.entries(task.inputHashes).some(
        ([file, digest]) => task.receipt?.inputs?.[file] !== digest,
      )
    )
      task.check = 'pending';
  }

  const visiting = new Set<string>();
  const waiting = new Map<string, string[]>();
  function unresolved(task: (typeof tasks)[number]): string[] {
    const known = waiting.get(task.code);
    if (known) return known;
    visiting.add(task.code);
    const missing = task.dependencies.filter(id => {
      const dep = byCode.get(id);
      return (
        !dep ||
        !dep.current ||
        dep.active ||
        dep.paused ||
        dep.excluded.length > 0 ||
        visiting.has(id) ||
        unresolved(dep).length > 0 ||
        dep.reasons.length > 0 ||
        dep.check !== 'passed'
      );
    });
    bindGeneratedInputs(task, !!missing.length);
    visiting.delete(task.code);
    waiting.set(task.code, missing);
    return missing;
  }
  for (const task of tasks) {
    const missing = unresolved(task);
    if (missing.length)
      task.reasons.push('Waiting for dependencies: ' + missing.join(', '));
  }
  function prerequisites(codes: readonly string[]) {
    const result = new Set(codes);
    for (const code of result) {
      for (const parent of byCode.get(code)?.dependencies ?? [])
        result.add(parent);
    }
    return [...result];
  }
  return tasks.map(({published: _files, receipt, checkFiles, ...task}) => ({
    prerequisites: prerequisites(task.dependencies),
    ...task,
    supportingFiles: {...checkFiles, ...task.dependencyFiles},
    reviewStamp:
      task.check === 'passed' &&
      !task.active &&
      !task.paused &&
      !task.reasons.length &&
      !task.excluded.length &&
      task.threadId &&
      task.publicationId &&
      receipt?.publication === task.publicationId
        ? sha256Canonical([
            task.workflowId,
            task.code,
            task.revision,
            task.threadId,
            receipt,
          ])
        : undefined,
    waitingFor: waiting.get(task.code) ?? [],
    ready: Boolean(
      task.owner &&
      !task.checked &&
      !task.current &&
      !task.active &&
      !task.reasons.length &&
      task.paths.length &&
      !task.excluded.length,
    ),
    previousCheck:
      task.check !== 'pending' &&
      receipt?.publication &&
      !receipt.timedOut &&
      task.threadId
        ? {
            threadId: task.threadId,
            publication: receipt.publication,
            command: receipt.command,
            passed: receipt.passed,
            ...(receipt.diagnosisRequired ? {diagnosisRequired: true} : {}),
            exitCode: receipt.exitCode,
            stdout: receipt.stdout,
            stderr: receipt.stderr,
            generated: receipt.generated,
            scope: 'local-source' as const,
            reused: true,
          }
        : undefined,
  }));
}

// A check in another workflow can inspect the delivered bytes, not claim the producer's approval.
function publishedPageDigest(
  store: ForgeStore,
  scope: {
    sessionId: string;
    repoId: string;
    channelId: string;
    workflowId: string;
  },
  file: string,
) {
  const row = store.db
    .prepare(
      `SELECT g.data_json AS receipt, p.data_json AS publication, t.id AS thread,
      t.status,t.operation,page.value AS digest
     FROM v4_visible_chief_threads t
     JOIN chief_thread_events g ON g.thread_id=t.id AND g.kind='gate'
     JOIN json_each(g.data_json,'$.generated') page ON page.key=?
     LEFT JOIN chief_thread_events p ON p.id=json_extract(g.data_json,'$.publication')
       AND p.thread_id=t.id AND p.id<g.id AND p.kind='local-source-checked'
     WHERE t.repo_id=? AND t.session_id=? AND t.source_session_id=? AND t.channel_id=?
     ORDER BY g.id DESC LIMIT 1`,
    )
    .get(file, scope.repoId, scope.sessionId, scope.sessionId, scope.channelId);
  if (
    !row?.publication ||
    row.operation ||
    !['ready', 'done'].includes(String(row.status)) ||
    typeof row.digest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(row.digest)
  )
    return;
  const receipt = JSON.parse(String(row.receipt)) as NonNullable<
    LocalTaskOutput['receipt']
  > & {scope?: string};
  const publication = JSON.parse(String(row.publication)) as LocalTaskOutput & {
    checkCommand?: string;
    build?: ReturnType<typeof localBuildPlan>;
  };
  if (
    receipt.scope !== 'local-source' ||
    receipt.passed !== true ||
    receipt.exitCode !== 0 ||
    receipt.timedOut !== false ||
    receipt.threadId !== row.thread ||
    !receipt.workflowId ||
    receipt.workflowId === scope.workflowId ||
    receipt.workflowId !== publication.workflowId ||
    receipt.task !== publication.code ||
    !receipt.command ||
    receipt.command !== publication.checkCommand ||
    receipt.command !== publication.build?.command ||
    !Array.isArray(publication.build?.outputs) ||
    !publication.build.outputs.includes(file)
  )
    return;
  return row.digest;
}

export function availableLocalTasks(
  store: ForgeStore,
  sessionId: string,
  channelId: string,
  wf: RequirementSpecWorkflow,
) {
  const session = store.v4.getSession(sessionId);
  if (
    !session ||
    session.sessionKind !== 'workspace' ||
    !session.repoId ||
    !sameWorkspacePath(wf.workspacePath, session.workspacePath) ||
    !inWorkflowScope(store, sessionId, session.repoId)(wf)
  )
    return [];
  const pageScope = {
    sessionId,
    repoId: session.repoId,
    channelId,
    workflowId: wf.id,
  };
  const previous = store.db
    .prepare(
      `SELECT e.id AS publication, e.data_json, t.id, t.status, t.operation,
      (SELECT b.created_at FROM chief_thread_events b WHERE b.thread_id=t.id
        AND b.kind='local-task-binding' AND b.id<e.id
        AND json_extract(b.data_json,'$.revision')=json_extract(e.data_json,'$.revision')
        ORDER BY b.id DESC LIMIT 1) AS bound_at,
      (SELECT g.data_json FROM chief_thread_events g WHERE g.thread_id=t.id
        AND g.kind='gate' AND g.id>e.id AND json_extract(g.data_json,'$.scope')='local-source'
        AND json_extract(g.data_json,'$.publication')=e.id ORDER BY g.id DESC LIMIT 1) AS receipt
    FROM chief_thread_events e JOIN chief_threads t ON t.id=e.thread_id
    WHERE t.repo_id=? AND t.session_id=? AND t.source_session_id=?
    AND t.channel_id=? AND e.kind='local-source-checked' AND json_extract(e.data_json,'$.workflowId')=? ORDER BY e.id DESC`,
    )
    .all(session.repoId, sessionId, sessionId, channelId, wf.id)
    .map(row => ({
      ...(JSON.parse(String(row.data_json)) as LocalTaskOutput),
      threadId: String(row.id),
      publicationId: Number(row.publication),
      boundAt: typeof row.bound_at === 'string' ? row.bound_at : undefined,
      paused: row.status === 'paused',
      active: Boolean(
        row.operation ||
        ['starting', 'running', 'queued'].includes(String(row.status)),
      ),
      receipt: row.receipt
        ? (JSON.parse(String(row.receipt)) as LocalTaskOutput['receipt'])
        : undefined,
    }));
  const scheduled = store.db
    .prepare(
      `SELECT DISTINCT json_extract(e.data_json, '$.code') AS code
     FROM v4_visible_chief_threads t JOIN chief_thread_events e ON e.thread_id=t.id
     WHERE t.repo_id=? AND t.session_id=? AND t.source_session_id=? AND t.channel_id=?
       AND (t.status IN ('starting','running','queued') OR t.operation IS NOT NULL)
       AND e.kind='local-task-binding' AND json_extract(e.data_json,'$.workflowId')=?`,
    )
    .all(session.repoId, sessionId, sessionId, channelId, wf.id);
  return localTaskPlan(
    wf,
    previous,
    new Set(scheduled.map(row => String(row.code))),
    (file, after) => {
      const row = store.db
        .prepare(
          `SELECT f.value AS digest
         FROM chief_thread_events e
         JOIN v4_visible_chief_threads t ON t.id=e.thread_id
         JOIN json_each(e.data_json, '$.files') f
         WHERE e.id>? AND e.kind='local-source-checked'
           AND t.session_id=? AND t.source_session_id=? AND t.channel_id=? AND t.repo_id=?
           AND f.key=? AND f.key IN (SELECT value FROM json_each(e.data_json,'$.changed'))
         ORDER BY e.id DESC LIMIT 1`,
        )
        .get(after, sessionId, sessionId, channelId, session.repoId, file);
      return typeof row?.digest === 'string' ? row.digest : undefined;
    },
    file => publishedPageDigest(store, pageScope, file),
  );
}

export function reviewedLocalWork(
  store: ForgeStore,
  sessionId: string,
  channelId: string,
  workflows: readonly RequirementSpecWorkflow[],
) {
  return workflows.flatMap(workflow => {
    try {
      return availableLocalTasks(store, sessionId, channelId, workflow).flatMap(
        task => {
          const {code, workflowId, title, owner, ready, waitingFor} = task;
          if (
            !owner ||
            task.checked ||
            task.excluded.length ||
            task.reasons.length > (waitingFor.length ? 1 : 0)
          )
            return [];
          return [
            {
              workflowId,
              code,
              title,
              owner,
              ready,
              ...(task.active ? {active: true} : {}),
              ...(task.paused ? {paused: true} : {}),
              ...(waitingFor.length ? {waitingFor} : {}),
              ...(task.current
                ? {
                    threadId: task.threadId,
                    publication: task.publicationId,
                    check: task.check,
                    paths: [...task.paths, ...(task.build?.outputs ?? [])],
                  }
                : {}),
            },
          ];
        },
      );
    } catch {
      // A stale package must not authorize an edit or hide unrelated tasks.
      return [];
    }
  });
}

export function independentAssignments(
  store: ForgeStore,
  sessionId: string,
  channelId: string,
  workflow: RequirementSpecWorkflow,
  owner: unknown,
  assignments: readonly LocalTaskReference[],
) {
  if (workflow.reviewRounds.at(-1)?.reviewStage !== 'tasks_and_test')
    return false;
  const ready = reviewedLocalWork(store, sessionId, channelId, [
    workflow,
  ]).filter(task => task.ready);
  return assignments
    .filter(ref => ref.workflowId === workflow.id)
    .every(ref => ready.some(t => t.owner === owner && t.code === ref.code));
}

export function localCheckRequest(
  task: {
    verify: string;
    readFiles?: readonly string[];
    build?: {root: string; outputs: readonly string[]} | undefined;
  },
  threadId: string,
) {
  return {
    threadId,
    command: task.verify,
    ...(task.readFiles?.length ? {readFiles: task.readFiles} : {}),
    ...(task.build ? {buildRoot: task.build.root} : {}),
    ...(task.build?.outputs.length ? {outputs: task.build.outputs} : {}),
  };
}

class WaitingForSources extends Error {
  readonly dependencies: string[];

  constructor(code: string, dependencies: string[]) {
    super(
      'Local task ' +
        code +
        ' is waiting for dependencies: ' +
        dependencies.join(', '),
    );
    this.dependencies = dependencies;
  }
}

export function requireLocalTask(
  store: ForgeStore,
  sessionId: string,
  channelId: string,
  workflow: RequirementSpecWorkflow,
  reference: {workflowId: string; code: string},
  botId: string,
  publicationThread?: string,
) {
  const task = availableLocalTasks(store, sessionId, channelId, workflow).find(
    t => t.code === reference.code,
  );
  if (
    task &&
    !task.active &&
    !task.checked &&
    task.owner === botId &&
    workflow.id === reference.workflowId &&
    !task.excluded.length &&
    task.waitingFor.length &&
    task.reasons.length === 1
  ) {
    if (
      publicationThread &&
      task.current &&
      task.threadId === publicationThread
    )
      return task;
    throw new WaitingForSources(task.code, task.waitingFor);
  }
  if (
    !task ||
    task.checked ||
    task.owner !== botId ||
    workflow.id !== reference.workflowId ||
    task.reasons.length
  )
    throw Error(
      'Local task is not ready: ' +
        reference.code +
        ' ' +
        (task?.reasons.join(' ') ||
          'Check current project, owner and specification approval.'),
    );
  return task;
}

export class LocalTaskChanged extends Error {
  readonly workflowId: string;
  readonly code: string;
  readonly owner: string;
  readonly channelId: string;

  constructor(binding: LocalTaskBinding, owner: string, channelId: string) {
    super(
      JSON.stringify({
        code: 'LOCAL_TASK_CHANGED',
        retryable: false,
        next: 'Read the new task before dispatch. Never reuse this thread.',
        assignment: {workflowId: binding.workflowId, code: binding.code},
      }),
    );
    this.workflowId = binding.workflowId;
    this.code = binding.code;
    this.owner = owner;
    this.channelId = channelId;
  }
}

export function boundLocalTask(
  store: ForgeStore,
  threadId: string,
  sessionId: string,
  repoId: string,
  workflow: (id: string) => RequirementSpecWorkflow | null | undefined,
  purpose: 'execution' | 'publication' = 'execution',
) {
  const row = store.db
    .prepare(
      `SELECT t.session_id,t.repo_id,t.source_session_id,t.channel_id,t.bot_id,t.scope_json,e.data_json
     FROM v4_visible_chief_threads t JOIN chief_thread_events e ON t.id=e.thread_id
     WHERE t.id=? AND e.kind='local-task-binding' ORDER BY e.id DESC LIMIT 1`,
    )
    .get(threadId);
  if (!row) return;
  if (
    row.session_id !== sessionId ||
    row.source_session_id !== sessionId ||
    row.repo_id !== repoId
  )
    throw Error('The task belongs to another project or conversation.');
  const binding = JSON.parse(String(row.data_json)) as LocalTaskBinding;
  const current = workflow(binding.workflowId);
  if (!current) throw Error('The local task is no longer available.');
  const task = requireLocalTask(
    store,
    sessionId,
    String(row.channel_id),
    current,
    binding,
    String(row.bot_id),
    purpose === 'publication' ? threadId : undefined,
  );
  if (
    JSON.stringify(binding.paths) !==
    JSON.stringify(JSON.parse(String(row.scope_json)))
  )
    throw Error('The saved task does not match its authorized file scope.');
  if (
    task.revision !== binding.revision ||
    JSON.stringify(task.paths) !== JSON.stringify(binding.paths)
  )
    throw new LocalTaskChanged(
      binding,
      String(row.bot_id),
      String(row.channel_id),
    );
  return task;
}

export type LocalTaskReference = Pick<
  LocalTaskBinding,
  'workflowId' | 'code'
> & {
  readonly correction?: {
    readonly threadId: string;
    readonly publication: number;
    readonly instruction: string;
  };
};
export type SourceTask = ReturnType<typeof requireLocalTask>;
export function localTaskAuthor(
  store: ForgeStore,
  task: Pick<
    SourceTask,
    | 'publicationId'
    | 'threadId'
    | 'owner'
    | 'revision'
    | 'workflowId'
    | 'code'
    | 'paths'
  >,
) {
  if (!task.threadId || !task.publicationId) return;
  const row = store.db
    .prepare(
      `SELECT w.data_json AS worker, p.data_json AS published
     FROM chief_thread_events p JOIN chief_thread_events w ON w.id=(
       SELECT MAX(id) FROM chief_thread_events
       WHERE thread_id=p.thread_id AND id<p.id AND kind='worker-end'
     )
     WHERE p.thread_id=? AND p.id=? AND p.kind='local-source-checked'`,
    )
    .get(task.threadId, task.publicationId);
  if (!row) return;
  const worker = JSON.parse(String(row.worker));
  const published = JSON.parse(String(row.published));
  if (
    published.workflowId !== task.workflowId ||
    published.code !== task.code ||
    published.revision !== task.revision ||
    !task.owner ||
    worker?.artifact?.builderBotId !== task.owner ||
    JSON.stringify(worker.fileScope) !== JSON.stringify(task.paths)
  )
    return;
  const executor = verifiedWorker(worker, task.owner, published.candidate);
  if (!executor) return;
  return {executor, files: published.files as Record<string, string>};
}

export function boundLocalCheck(
  store: ForgeStore,
  workflow: (id: string) => RequirementSpecWorkflow | null | undefined,
  request: {
    sessionId: string;
    channelId: string;
    repoId: string;
    threadId: string;
  },
  workspace: string,
  reviewerId: string,
) {
  const {sessionId, channelId, repoId, threadId} = request;
  const session = store.v4.getSession(sessionId);
  if (
    !session ||
    session.repoId !== repoId ||
    !sameWorkspacePath(session.workspacePath, workspace)
  )
    throw Error('Review workspace changed.');
  const task = boundLocalTask(store, threadId, sessionId, repoId, workflow);
  if (
    !task?.current ||
    task.active ||
    task.paused ||
    task.threadId !== threadId ||
    task.owner === reviewerId ||
    task.excluded.length ||
    !task.previousCheck ||
    !task.publicationId
  )
    throw Error(
      'Independent review requires a current completed check from another worker.',
    );

  const row = store.db
    .prepare(
      `SELECT e.id,e.data_json FROM chief_thread_events e
    JOIN chief_threads t ON t.id=e.thread_id
    WHERE e.thread_id=? AND t.channel_id=? AND e.kind='gate' AND e.id>?
      AND json_extract(e.data_json,'$.publication')=? AND json_extract(e.data_json,'$.scope')='local-source'
    ORDER BY e.id DESC LIMIT 1`,
    )
    .get(threadId, channelId, task.publicationId, task.publicationId);
  if (!row) throw Error('Missing local verification receipt.');
  const receipt = JSON.parse(String(row.data_json)) as NonNullable<
    LocalTaskOutput['receipt']
  >;
  if (
    receipt.workflowId !== task.workflowId ||
    receipt.task !== task.code ||
    receipt.command !== task.verify.trim() ||
    receipt.threadId !== threadId
  )
    throw Error('Local verification receipt no longer matches this task.');
  return {task, receipt, gateId: Number(row.id)};
}

export function localTaskBinding(task: SourceTask): LocalTaskBinding {
  return {
    workflowId: task.workflowId,
    code: task.code,
    revision: task.revision,
    paths: task.paths,
    readPaths: [
      ...new Set([...task.inputs, ...Object.keys(task.dependencyFiles)]),
    ],
    generatedPaths: task.build?.outputs ?? [],
  };
}

export async function dispatchLocalTasks<T>(
  requests: readonly LocalTaskReference[],
  lookup: (ref: LocalTaskReference) => SourceTask,
  start: (task: SourceTask, ref: LocalTaskReference) => Promise<T>,
  capacity: number,
) {
  const waiting = new Map<string, LocalTaskReference>();
  const feedback = new Map<string, Set<string>>();
  const invalid = new Set<string>();
  for (const ref of requests) {
    const key = JSON.stringify([ref.workflowId, ref.code]);
    const prior = waiting.get(key)?.correction;
    if (!prior) waiting.set(key, ref);
    if (!ref.correction) continue;
    const {threadId, publication, instruction} = ref.correction;
    if (
      prior &&
      (prior.threadId !== threadId || prior.publication !== publication)
    ) {
      invalid.add(key);
      continue;
    }
    const notes = feedback.get(key) ?? new Set<string>();
    notes.add(instruction.trim());
    feedback.set(key, notes);
    waiting.set(key, {
      ...ref,
      correction: {...ref.correction, instruction: [...notes].join('\n')},
    });
  }
  const running = new Map<
    string,
    {access: FileAccess; result: Promise<void>}
  >();
  const output = new Map<
    string,
    | T
    | {workflowId: string; task: string; error: string}
    | {
        workflowId: string;
        task: string;
        status: 'waiting';
        waitingFor: string[];
      }
  >();
  const order = [...waiting.keys()];
  while (waiting.size || running.size) {
    const candidates: {
      key: string;
      ref: LocalTaskReference;
      task: SourceTask;
      access: FileAccess;
    }[] = [];
    for (const [key, ref] of waiting) {
      let task: SourceTask;
      try {
        if (invalid.has(key))
          throw Error(
            'Corrections refer to different publications. Refresh the task.',
          );
        task = lookup(ref);
        const repair = ref.correction;
        if (
          repair &&
          (!repair.instruction ||
            !task.current ||
            task.active ||
            task.paused ||
            task.excluded.length ||
            task.threadId !== repair.threadId ||
            task.publicationId !== repair.publication)
        )
          throw Error(
            'Refresh the task and submit feedback only for the current idle publication.',
          );
        const dependencies = task.prerequisites.filter(
          code =>
            task.waitingFor.includes(code) ||
            feedback.has(JSON.stringify([ref.workflowId, code])),
        );
        if (dependencies.length) {
          waiting.delete(key);
          output.set(key, {
            workflowId: ref.workflowId,
            task: ref.code,
            status: 'waiting',
            waitingFor: dependencies,
          });
          continue;
        }
      } catch (error) {
        output.set(key, {
          workflowId: ref.workflowId,
          task: ref.code,
          ...(error instanceof WaitingForSources && !ref.correction
            ? {status: 'waiting' as const, waitingFor: error.dependencies}
            : {error: String(error)}),
        });
        continue;
      }
      candidates.push({key, ref, task, access: localTaskBinding(task)});
    }
    while (candidates.length && running.size < Math.max(1, capacity)) {
      // Prefer pending producers, even if a consumer was requested first.
      const next = candidates.findIndex(
        item =>
          ![...running.values()].some(other =>
            fileAccessConflicts(other.access, item.access),
          ) &&
          !candidates.some(
            other => item !== other && readsFrom(item.access, other.access),
          ),
      );
      if (next < 0 && running.size) break;
      const {key, ref, task, access} = candidates.splice(
        Math.max(next, 0),
        1,
      )[0]!;
      waiting.delete(key);
      const result = start(task, ref)
        .then(
          value => {
            output.set(key, value);
          },
          (error: unknown) => {
            output.set(key, {
              workflowId: ref.workflowId,
              task: ref.code,
              error: String(error),
            });
          },
        )
        .finally(() => {
          running.delete(key);
        });
      running.set(key, {access, result});
    }
    if (!running.size) break;
    await Promise.race([...running.values()].map(r => r.result));
  }
  return order.map(k => output.get(k)!);
}
