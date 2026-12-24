import {createHash} from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import {renderDefaultPrototype} from '../../spec-workflow/ui-mock-prototype.ts';
import {projectEntry} from '../../spec-workflow/spec-workflow-store.ts';
import type {ForgeStore} from '../../persistence/database.ts';
import type {QualityExecution} from '../../../shared/quality-acceptance.ts';
import {basename, join, relative} from 'node:path';
import type {RequirementSpecWorkflow} from '../../../shared/spec-workflow.ts';
import {BASELINE_FILENAMES} from '../../spec-workflow/doc-consistency-gate.ts';
import {buildBaselineTemplate} from '../../spec-workflow/project-docs-workspace.ts';
import {listDocAnnotations} from '../../spec-workflow/doc-review-annotations.ts';
import type {TaskGitCandidate} from '../../git/task-git-candidate.ts';
import {recordedBootstrapReadme} from '../../codex/recorded-bootstrap-readme.ts';
import {sha256Text} from '../../core/canonical-json.ts';
import {sameWorkspacePath} from '../../persistence/workspace-path.ts';
import {readLocalSource} from '../../spec-workflow/local-task-files.ts';
import {
  publicationCurrent,
  type FrozenPublication,
} from '../../spec-workflow/frozen-publication.ts';
import {
  bootstrapIgnore,
  bootstrapReadme,
} from '../../git/bootstrap-templates.ts';

// Only the untracked planning sidecars written by the host can accompany an integrated Git candidate.
export function frozenProjectRecord(
  wf: RequirementSpecWorkflow,
  status: string,
  hasArchive = false,
  projectFiles: readonly string[] = [],
): boolean {
  const manifest = wf.freezeManifest;
  if (
    !status.startsWith('?? docs/') ||
    !manifest?.sourceDigest ||
    manifest.sourceDigest !== wf.userInput?.digest ||
    !wf.integrity?.ok
  )
    return false;
  const file = status.slice(3);
  const kind = BASELINE_FILENAMES.find(name => file === 'docs/' + name);
  const change = `docs/changes/${wf.changeId}`;
  const preview = file === `${change}/prototype/index.html`;
  if (!kind && !preview && file !== 'docs/.review-annotations.json')
    return false;
  const root = realpathSync(wf.workspacePath);
  if (projectEntry(root, file, false) !== 'available') return false;
  const path = join(root, file);
  const stat = lstatSync(path, {throwIfNoEntry: false});
  if (
    !stat?.isFile() ||
    stat.nlink !== 1 ||
    stat.size > 1024 * 1024 ||
    relative(root, realpathSync(path)).replaceAll('\\', '/') !== file
  )
    return false;
  if (preview) {
    const prd = `${change}/prd.md`;
    const frozen = manifest.files.find(item => item.relPath === prd);
    if (!frozen || projectEntry(root, prd, false) !== 'available') return false;
    const bytes = readFileSync(join(root, prd));
    if (digest(bytes) !== frozen.sha256) return false;
    const expected = renderDefaultPrototype(
      basename(root),
      wf.changeId,
      bytes.toString('utf8'),
    );
    return readFileSync(path).equals(Buffer.from(expected));
  }
  const content = readFileSync(path, 'utf8');
  if (kind) {
    const stamp = /^updated_at: (\d{4}-\d\d-\d\dT[\d:.]+Z)$/m.exec(
      content,
    )?.[1];
    if (!stamp || !(Date.parse(stamp) <= Date.parse(manifest.frozenAt)))
      return false;
    const template = buildBaselineTemplate(
      kind,
      basename(root),
      root,
      new Date(stamp),
      !projectFiles.includes('package.json') ||
        wf.grounding.probes.structure.configFiles.includes('package.json'),
    );
    if (content === template || kind !== 'CONTEXT.md')
      return content === template;
    const added = new Set(hasArchive ? ['artifacts'] : []);
    for (const file of projectFiles) {
      const dir = file.split('/')[0]!;
      if (
        file.includes('/') &&
        !wf.grounding.probes.structure.topDirs.includes(dir)
      )
        added.add(dir);
    }
    return (
      content ===
      template.replace(/^- ([^/\n]+)\/\n/gm, (line, dir) =>
        added.has(dir) ? '' : line,
      )
    );
  }
  const {gate, annotations} = listDocAnnotations(root);
  return (
    gate.ok &&
    annotations.length > 0 &&
    annotations.every(
      item =>
        item.updatedAt <= manifest.frozenAt &&
        manifest.files.some(f => f.relPath === item.filePath) &&
        wf.critiqueFindings.some(
          f =>
            f.annotationId === item.id &&
            f.authorBotId === item.raisedById &&
            f.status === 'resolved' &&
            item.status === 'resolved',
        ),
    )
  );
}

async function matchesBootstrapOrigin(
  git: TaskGitCandidate,
  wf: RequirementSpecWorkflow,
  origin: string,
  originalReadme: boolean,
) {
  const {testsAndVcs: vcs, docsAndBaseline} = wf.grounding.probes;
  const root = wf.workspacePath;
  if (
    !vcs.isGitRepo ||
    vcs.branch !== 'harnessless/bootstrap' ||
    !vcs.headSha ||
    !origin.startsWith(vcs.headSha) ||
    vcs.statusUnavailable ||
    vcs.otherFileCount !== 0 ||
    vcs.dirtyCount !== 2 ||
    docsAndBaseline.hasReadme !== originalReadme ||
    (await git.git(root, ['branch', '--show-current'])).trim() !== vcs.branch ||
    (
      await git.git(root, [
        '--no-replace-objects',
        'rev-list',
        '--parents',
        '-1',
        origin,
      ])
    ).trim() !== origin ||
    (await git.git(root, [
      '--no-replace-objects',
      'ls-tree',
      '-z',
      '--name-only',
      origin,
      ...(originalReadme ? ['--', '.gitignore', 'README.md'] : []),
    ])) !== (originalReadme ? '.gitignore\0' : '.gitignore\0README.md\0')
  )
    return false;
  const read = async (file: string) =>
    (await git.readTreeFile(root, origin, file, 1024)).toString('utf8');
  return (
    (await read('.gitignore')) === bootstrapIgnore &&
    (originalReadme ||
      (await read('README.md')) === bootstrapReadme(basename(root)))
  );
}

async function originalBootstrapReadme(
  wf: RequirementSpecWorkflow,
  store?: ForgeStore,
) {
  if (
    wf.status !== 'handed_off' ||
    !wf.humanConfirmed ||
    !wf.integrity?.ok ||
    !wf.userInput?.digest ||
    wf.freezeManifest?.sourceDigest !== wf.userInput.digest ||
    !sameWorkspacePath(wf.workspacePath, wf.grounding.workspacePath) ||
    !(wf.grounding.collectedAt <= wf.freezeManifest.frozenAt)
  )
    return false;
  try {
    const text = readLocalSource(wf.workspacePath, 'README.md');
    if (!text) return false;
    const expected = wf.grounding.probes.testsAndVcs.bootstrapReadmeSha256;
    if (expected !== undefined)
      return !!expected && sha256Text(text) === expected;
    return !!store && (await recordedBootstrapReadme(store, wf, text));
  } catch {
    return false;
  }
}

export async function matchesFrozenProject(
  git: TaskGitCandidate,
  wf: RequirementSpecWorkflow,
  origin: string,
  dirty: string,
  archived: readonly string[],
  projectFiles: readonly string[] = [],
  candidate?: string,
  workspace?: FrozenPublication,
  store?: ForgeStore,
) {
  if (workspace && !publicationCurrent(wf.workspacePath, workspace))
    return false;
  const published = Object.keys(workspace?.files ?? {});
  const delivered = [...projectFiles, ...published];
  const allowed = new Set(
    [
      ...(wf.freezeManifest?.files.map(f => f.relPath) ?? []),
      ...archived,
      ...delivered,
    ].map(file => '?? ' + file),
  );
  for (const file of published) allowed.add(' M ' + file);
  const extra = dirty
    .split(/\r?\n/)
    .filter(
      line =>
        line &&
        !allowed.has(line) &&
        !frozenProjectRecord(wf, line, !!archived.length, delivered),
    );
  if (candidate && extra.length)
    await git.assertVerificationIdle(wf.workspacePath, candidate, extra);
  const {testsAndVcs: vcs, docsAndBaseline} = wf.grounding.probes;
  const pinned = vcs.bootstrapReadmeSha256 !== undefined;
  if (!extra.length) {
    if (pinned) return false;
    if (
      vcs.branch === 'harnessless/bootstrap' &&
      vcs.dirtyCount === 2 &&
      docsAndBaseline.hasReadme
    )
      return projectEntry(wf.workspacePath, 'README.md', false) === 'available';
    return true;
  }
  if (
    !delivered.length ||
    extra.length !== 2 ||
    !extra.includes(' D .gitignore')
  )
    return false;
  if (!pinned && extra.includes(' D README.md'))
    return matchesBootstrapOrigin(git, wf, origin, false);
  return (
    !!candidate &&
    !!workspace?.complete &&
    extra.includes('?? README.md') &&
    (await matchesBootstrapOrigin(git, wf, origin, true)) &&
    (await originalBootstrapReadme(wf, store))
  );
}

const archiveKey = (sessionId: string, workflowId: string) =>
  'system-browser-archive:' + sessionId + ':' + workflowId;
const digest = (bytes: Buffer) =>
  createHash('sha256').update(bytes).digest('hex');
const archivePath =
  /^artifacts\/verification\/task-[\w.-]+\/qa-[a-f0-9-]{36}\/[\w.-]+\.(?:png|json)$/;

export function verifiedArchive(
  store: ForgeStore,
  sessionId: string,
  workflowId: string,
  root: string,
) {
  const files =
    store.getMeta<Record<string, string>>(archiveKey(sessionId, workflowId)) ??
    {};
  for (const [file, sha] of Object.entries(files)) {
    const path = join(root, file);
    if (
      !archivePath.test(file) ||
      projectEntry(root, file, false) !== 'available' ||
      lstatSync(path).size > 8 * 1024 * 1024 ||
      digest(readFileSync(path)) !== sha
    )
      throw Error('QA archive missing or changed: ' + file);
  }
  return files;
}

export function browserArchiveTarget(
  store: ForgeStore,
  sessionId: string,
  wf: RequirementSpecWorkflow,
  task: string,
  path: string,
  directory: boolean,
) {
  const latest = store.db
    .prepare(
      `SELECT a.id, a.decision, t.status FROM orch_quality_attempts a
       JOIN orch_tasks t ON t.id=a.task_id JOIN orch_runs r ON r.id=t.run_id
       JOIN orch_task_quality q ON q.task_id=t.id
       WHERE r.session_id=? AND r.status='active'
         AND json_extract(q.binding_json,'$.stage')='system'
         AND json_extract(q.binding_json,'$.workflowId')=?
       ORDER BY a.rowid DESC LIMIT 1`,
    )
    .get(sessionId, wf.id);
  if (
    latest?.decision !== 'PASS' ||
    latest.status !== 'completed' ||
    typeof latest.id !== 'string'
  )
    return;
  const folder = 'artifacts/verification/task-' + task;
  const dir = folder + '/' + latest.id;
  if (
    directory
      ? path !== folder && path !== dir
      : !path.startsWith(dir + '/') ||
        !/^(?:testpilot|test-report|test-report-supplement|review-[a-f0-9-]{36})\.json$/.test(
          path.slice(dir.length + 1),
        )
  )
    return;
  const registered = verifiedArchive(store, sessionId, wf.id, wf.workspacePath);
  if (!registered[dir + '/testpilot.json']) return;
  if (directory) {
    const entries =
      path === folder
        ? [dir + '/']
        : Object.keys(registered)
            .filter(p => p.startsWith(dir + '/'))
            .sort();
    return {file: path, archive: latest.id, entries};
  }
  const sha256 = registered[path];
  if (sha256) return {file: path, archive: latest.id, sha256};
}

type ReturnedChecks = NonNullable<
  ReturnType<typeof import('./qa-report-revision.ts').returnedBrowserChecks>
>;

type ReportIntegration = Pick<
  ReturnedChecks['repairs'][number],
  'task' | 'lane' | 'base' | 'commit' | 'tree' | 'event'
> & {precedingImplementation?: {commit: string}};

export function returnedReportMatches(
  task: string,
  evidence: Pick<
    QualityExecution,
    'id' | 'revision' | 'tree' | 'testOnlyParent'
  >,
  checks: {
    execution: string;
    repairs: readonly ReportIntegration[];
    testGap?: {rejection: string};
    original?: {revision: string; evidenceId: string};
  },
) {
  const [source, test] = checks.repairs;
  if (checks.testGap)
    return (
      !!checks.testGap.rejection &&
      checks.execution === evidence.id &&
      !!checks.original &&
      evidence.testOnlyParent === checks.original.evidenceId &&
      checks.repairs.length === 1 &&
      source?.lane === 'acceptance' &&
      source.task === task &&
      source.event > 0 &&
      source.base === checks.original.revision &&
      source.base !== source.commit &&
      source.commit === evidence.revision &&
      source.tree === evidence.tree
    );
  if (
    checks.execution !== evidence.id ||
    checks.repairs.length !== 2 ||
    source?.lane !== 'business' ||
    test?.lane !== 'acceptance' ||
    test.task !== task ||
    source.task === task
  )
    return false;
  // The repair list follows ownership order, which can differ from integration order.
  const last = source.precedingImplementation ? source : test;
  return (
    last.commit === evidence.revision &&
    last.tree === evidence.tree &&
    (last === test ||
      (source.base === test.commit &&
        source.tree !== test.tree &&
        test.event > 0 &&
        source.event > test.event))
  );
}

type Capture = {name: string; sha256: string};

export function screenshotCitations(
  captures: readonly Capture[],
  archived?: readonly (Capture & {file: string})[],
) {
  if (archived && archived.length !== captures.length)
    throw Error('截图归档与本次执行数量不一致。');
  const names = new Map<string, number>();
  const pairs = captures.map(({name, sha256}, index) => {
    const entry = archived?.[index];
    if (archived && (entry?.name !== name || entry.sha256 !== sha256))
      throw Error('截图归档与本次执行的顺序或内容不一致。');
    const aliases = [name, entry?.file].flatMap(file =>
      file ? [file.split('/').at(-1)!] : [],
    );
    for (const alias of new Set(aliases))
      names.set(alias, names.has(alias) ? -1 : index);
    return aliases;
  });
  return pairs.map((aliases, i) =>
    [...new Set(aliases)].filter(
      alias => names.get(alias) === i && alias.endsWith('.png'),
    ),
  );
}

export function citedScreenshot(reason: string, names: readonly string[]) {
  return names.find(name => {
    let offset = reason.indexOf(name);
    while (offset >= 0) {
      if (
        !/[\w.-]/.test(reason.charAt(offset - 1)) &&
        !/^[\w-]|^\.[\w-]/.test(reason.slice(offset + name.length))
      )
        return true;
      offset = reason.indexOf(name, offset + 1);
    }
    return false;
  });
}

export function archiveBrowserRun(
  store: ForgeStore,
  sessionId: string,
  workflow: RequirementSpecWorkflow,
  task: string,
  evidence: QualityExecution,
  command: string,
  captures: readonly {name: string; sha256: string; base64: string}[],
  testSources: readonly {file: string; source: string}[] = [],
) {
  const root = workflow.workspacePath;
  const folder = 'artifacts/verification/task-' + task + '/';
  const manifest = workflow.freezeManifest;
  const binding = workflow.taskBindings?.find(b => b.code === task);
  const plan = 'docs/changes/' + workflow.changeId + '/test.md';
  const frozen = manifest?.files.find(f => f.relPath === plan);
  if (
    !/^[\w.-]{1,40}$/.test(task) ||
    !/^qa-[a-f0-9-]{36}$/.test(evidence.id) ||
    workflow.userInput?.sessionId !== sessionId ||
    !workflow.integrity?.ok ||
    !manifest?.sourceDigest ||
    !frozen ||
    !binding ||
    binding.frozenAt !== manifest.frozenAt ||
    evidence.decision !== 'PASS' ||
    !captures.length ||
    projectEntry(root, plan, false) !== 'available'
  )
    throw Error('Missing frozen browser archive authorization.');
  const bytes = readFileSync(join(root, plan));
  if (
    digest(bytes) !== frozen.sha256 ||
    !bytes.toString('utf8').includes('`' + folder + '`')
  )
    throw Error('Browser evidence location is not in the frozen test plan.');
  const dir = folder + evidence.id;
  let segment = '';
  for (const part of dir.split('/')) {
    segment += (segment ? '/' : '') + part;
    if (projectEntry(root, segment, true) === 'missing')
      mkdirSync(join(root, segment));
    if (projectEntry(root, segment, true) !== 'available')
      throw Error('Unsafe browser evidence directory.');
  }
  const registered = verifiedArchive(store, sessionId, workflow.id, root);
  const saved: Record<string, string> = {};
  function archive(name: string, content: Buffer) {
    const file = dir + '/' + name;
    if (
      !archivePath.test(file) ||
      content.length > 8 * 1024 * 1024 ||
      projectEntry(root, dir, true) !== 'available'
    )
      throw Error('Invalid evidence path or size.');
    const sha = digest(content);
    const state = projectEntry(root, file, false);
    if (state === 'missing')
      writeFileSync(join(root, file), content, {flag: 'wx'});
    else if (
      state !== 'available' ||
      lstatSync(join(root, file)).size !== content.length ||
      digest(readFileSync(join(root, file))) !== sha
    )
      throw Error('Cannot replace existing browser evidence.');
    saved[file] = sha;
    store.atomic(() => {
      const key = archiveKey(sessionId, workflow.id);
      const active = store.getMeta<Record<string, string>>(key) ?? {};
      if (active[file] && active[file] !== sha)
        throw Error('Browser evidence has changed.');
      if (!active[file]) store.setMeta(key, {...active, [file]: sha});
    });
    return file;
  }
  const images = captures.map(({name, base64, sha256}, i) => {
    const bytes = Buffer.from(base64, 'base64');
    const label = name
      .split('/')
      .at(-1)
      ?.replace(/(?:-[a-f0-9]{40})?\.png$/i, '')
      .replace(/[^\w.-]/g, '_')
      .slice(0, 56);
    if (
      digest(bytes) !== sha256 ||
      bytes.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452' ||
      !evidence.files.some(
        f =>
          f.name === name && f.sha256 === sha256 && f.mediaType === 'image/png',
      )
    )
      throw Error('Screenshot content does not match the system evidence.');
    return {
      file: archive(i + 1 + '-' + label + '.png', bytes),
      name,
      sha256,
      width: bytes.readUInt32BE(16),
      height: bytes.readUInt32BE(20),
    };
  });
  const suites = evidence.reports
    .filter(x => x.report.framework === 'playwright')
    .map(({key, report}) => ({
      key,
      command: report.command,
      browserUserAgent: report.browserUserAgent,
      exitCode: report.exitCode,
      durationMs: report.durationMs,
      passed: report.cases.filter(c => c.status === 'passed').length,
      failed: report.cases.filter(c => c.status === 'failed').length,
      cases: report.cases,
      acceptance: report.acceptance,
    }));
  if (!suites.length) throw Error('Missing independent browser execution.');
  const report = {
    workflowId: workflow.id,
    task,
    execution: evidence.id,
    revision: evidence.revision,
    tree: evidence.tree,
    startedAt: evidence.startedAt,
    finishedAt: evidence.finishedAt,
    requestedCommand: command,
    suites,
    images,
  };
  const json = (item: unknown) =>
    Buffer.from(JSON.stringify(item, null, 2) + '\n');
  const file = archive('testpilot.json', json(report));
  const writeReport = (
    fields: Record<string, unknown>,
    includeProcedures: boolean,
  ) => {
    const data = {
      type: 'QA test report',
      workflowId: workflow.id,
      task,
      archive: dir,
      testpilot: {file, sha256: saved[file]},
      previousFailedCheck: fields.previousFailedCheck,
      independentRerun: report,
      ...fields,
    };
    const procedureSources =
      includeProcedures &&
      testSources.filter(s =>
        suites.some(suite =>
          suite.cases.some(c => c.file === s.file && c.status === 'passed'),
        ),
      );
    const detailed =
      procedureSources && procedureSources.length
        ? json({...data, procedureSources})
        : undefined;
    const bytes = detailed && detailed.length <= 48000 ? detailed : json(data);
    const encoded =
      bytes.length > 48000 ? Buffer.from(JSON.stringify(data)) : bytes;
    if (encoded.length > 48000)
      throw Error('QA report exceeds review input limit.');
    const target = archive('test-report.json', encoded);
    return {
      file: target,
      sha256: saved[target]!,
      excerpt: encoded.toString('utf8'),
    };
  };
  const checkReturnedReport = (checks: ReturnedChecks) => {
    if (
      !returnedReportMatches(task, evidence, checks) ||
      verifiedArchive(store, sessionId, workflow.id, root)[file] !== saved[file]
    )
      throw Error('QA 报告与本次系统验收或修订不一致。');
    return (
      !!checks.repairs[0]?.precedingImplementation &&
      !registered[dir + '/test-report.json'] &&
      projectEntry(root, dir + '/test-report.json', false) === 'missing'
    );
  };
  return {
    report: {...report, file},
    checkReturnedReport,
    saved,
    qaReport: (
      reviews: readonly {file: string; sha256: string}[],
      failedCheck?: {
        dispatch: unknown;
        tree: unknown;
        excerpt: string;
        browserRepair?: ReturnType<
          typeof import('./qa-report-revision.ts').browserRepairRecord
        >;
      },
    ) => {
      if (!reviews.length || reviews.length > 2)
        throw Error('Missing QA observations.');
      const observations = reviews.map(ref => {
        if (
          !ref.file.startsWith(dir + '/review-') ||
          !archivePath.test(ref.file) ||
          (saved[ref.file] ?? registered[ref.file]) !== ref.sha256 ||
          projectEntry(root, ref.file, false) !== 'available' ||
          lstatSync(join(root, ref.file)).size > 1024 * 1024
        )
          throw Error('Missing bound QA receipt.');
        const bytes = readFileSync(join(root, ref.file));
        if (digest(bytes) !== ref.sha256) throw Error('Changed QA receipt.');
        const data = JSON.parse(bytes.toString('utf8'));
        const row = data.verdicts?.find((r: {task: string}) => r.task === task);
        const qa = row?.verdicts?.find((v: {role: string}) => v.role === 'qa');
        const author = row?.reviewers?.find(
          (r: {role: string}) => r.role === 'qa',
        );
        if (
          data.execution !== evidence.id ||
          data.revision !== evidence.revision ||
          data.tree !== evidence.tree ||
          !author?.requestId ||
          !author.botId ||
          !author.model ||
          qa?.result !== 'passed' ||
          typeof qa.reason !== 'string' ||
          !qa.reason.trim() ||
          !data.reviewedAt ||
          ref.file !== dir + '/review-' + row.receipt + '.json'
        )
          throw Error('Unverified QA observation.');
        return {
          ...ref,
          reviewedAt: data.reviewedAt,
          author,
          observation: qa.reason,
          source: qa.source,
          output: qa.output,
        };
      });
      return writeReport(
        {
          previousFailedCheck: failedCheck && {
            dispatch: failedCheck.dispatch,
            tree: failedCheck.tree,
            excerpt: failedCheck.excerpt,
            browserRepair: failedCheck.browserRepair,
          },
          observations,
        },
        true,
      );
    },
    returnedReport: (
      returnedChecks: ReturnedChecks,
      author: ReturnType<
        typeof import('./qa-report-revision.ts').verifiedObservations
      >,
    ) => {
      checkReturnedReport(returnedChecks);
      return writeReport(
        {
          returnedChecks,
          author: author.receipt,
          observations: author.observations,
        },
        false,
      );
    },
    supplement: (item: {
      revision: import('../../../shared/quality-acceptance.ts').ReportRevision;
      author: ReturnType<
        typeof import('./qa-report-revision.ts').reportObservations
      >;
      changes: unknown;
      additionalBrowserChecks?: import('./return-observation.ts').ReportEvidence;
    }) => {
      const original = dir + '/test-report.json';
      const refusal = dir + '/review-' + item.revision.rejected + '.json';
      const current = verifiedArchive(store, sessionId, workflow.id, root);
      if (
        !current[refusal] ||
        item.revision.report !== current[original] ||
        item.revision.code !== task ||
        item.revision.evidenceId !== evidence.id ||
        item.revision.tree !== evidence.tree ||
        item.revision.revision !== evidence.revision ||
        current[file] !== saved[file]
      )
        throw Error('QA 补证的来源或候选已变化。');
      const bytes = json({
        type: 'Independent QA report supplement',
        workflowId: workflow.id,
        task,
        archive: dir,
        original: {file: original, sha256: current[original]},
        refusal: {file: refusal, sha256: current[refusal]},
        testpilot: {file, sha256: saved[file]},
        independentRerun: report,
        testChanges: item.changes,
        additionalBrowserChecks: item.additionalBrowserChecks,
        observedAt: new Date().toISOString(),
        author: item.author.receipt,
        observations: item.author.observations,
      });
      if (bytes.length > 48000) throw Error('QA 补证超过复核输入限制。');
      const target = archive('test-report-supplement.json', bytes);
      return {
        file: target,
        sha256: saved[target]!,
        excerpt: bytes.toString('utf8'),
      };
    },
    review: (id: string, verdicts: unknown) =>
      archive(
        'review-' + id + '.json',
        json({
          execution: evidence.id,
          revision: evidence.revision,
          tree: evidence.tree,
          reviewedAt: new Date().toISOString(),
          verdicts,
        }),
      ),
  };
}
