import {createHash} from 'node:crypto';
import {stripVTControlCharacters} from 'node:util';
import {
  checkDiagnostic,
  checkExcerpt,
} from '../verification/testing/check-diagnostic.ts';
import {checkInlineScripts} from './inline-script-check.ts';
import {assertCompleteNodeTests} from './frozen-checks.ts';
import {
  checkGeneratedPage,
  checkIsolatedSite,
  stageBuildInputs,
} from './local-build-inputs.ts';
import {isSafeRelativeFilePath} from './scoped-file-path.ts';
import type {LocalBuild} from './task-plan.ts';
import {
  lstatSync,
  unlinkSync,
  mkdtempSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import {withVerificationDirectory} from '../verification/sandbox/verification-directory.ts';
import {dirname, join, posix, relative, resolve} from 'node:path';
import {
  backgroundTestEnv,
  browserCheckRuntime,
  checkBackgroundTests,
} from '../verification/sandbox/chromium.ts';
import {reviewGeneratedPages} from '../verification/testing/generated-page-review.ts';
import {browserArtifacts} from '../verification/testing/executor.ts';
import {localCheckCommands} from './local-task-command.ts';
import {atomicWriteFileSync} from '../persistence/atomic-file-write.ts';
import {sha256Canonical, sha256Text} from '../core/canonical-json.ts';
import type {ISandboxProcessRunner} from '../verification/sandbox/contracts.ts';
import {
  InvalidFileContentError,
  readLocalSource,
  localInputStamp,
  readLocalInput,
  MAX_BUILD_FILE_BYTES,
  readCheckSource,
  readIndexedImage,
  indexedImages,
  permittedSource,
  eligibleData,
} from './local-task-files.ts';
import {
  type LocalTaskBinding,
  type LocalTaskOutput,
} from './local-task-plan.ts';

type LocalCheck = LocalTaskBinding & {
  readonly inputs: readonly string[];
  readonly readFiles?: readonly string[];
  readonly generatedInputs?: Readonly<Record<string, string>>;
  readonly verify: string;
  readonly build?: LocalBuild;
  readonly supportingFiles?: Readonly<Record<string, string>>;
};

function checkFiles(
  root: string,
  task: LocalCheck,
  output: LocalTaskOutput,
  script: string,
) {
  if (
    task.workflowId !== output.workflowId ||
    task.code !== output.code ||
    task.revision !== output.revision ||
    Object.keys(output.files).length !== task.paths.length
  )
    throw Error('The task or its published output changed.');
  const files = new Map<string, string>();
  for (const file of task.paths) {
    const content = readLocalSource(root, file);
    if (content === null || sha256Text(content) !== output.files[file])
      throw Error('Published file changed: ' + file);
    files.set(file, content);
  }
  const inputs: Record<string, string> = {};
  let inputBytes = 0;
  const extra = (task.readFiles ?? []).filter(
    path => permittedSource(path) || eligibleData(path),
  );
  for (const file of new Set([...task.inputs, ...extra])) {
    const generated = task.inputs.includes(file)
      ? task.generatedInputs?.[file]
      : undefined;
    const content = readLocalInput(root, file, generated);
    if (content === null) throw Error('Missing task input: ' + file);
    inputBytes += Buffer.byteLength(content);
    if (inputBytes > 64 * 1024 * 1024)
      throw Error('Narrow the read-only task inputs.');
    files.set(file, content);
    inputs[file] = generated ?? sha256Text(content);
  }
  for (const [file, hash] of Object.entries(task.supportingFiles ?? {})) {
    const content = readCheckSource(root, file);
    if (content === null || sha256Text(content) !== hash)
      throw Error('Shared check source changed: ' + file);
    files.set(file, content);
    inputs[file] = hash;
  }
  if (!files.has(script)) {
    const content = readCheckSource(root, script);
    if (content === null)
      throw Error('Missing registered check script: ' + script);
    files.set(script, content);
    inputs[script] = sha256Text(content);
  }
  return {files, inputs};
}

const MAX_IMAGE_BYTES = 512 * 1024 * 1024;

function stageImages(
  root: string,
  cwd: string,
  files: ReadonlyMap<string, string>,
  inputs: readonly string[],
  direct: readonly string[],
  generated?: Readonly<Record<string, string>>,
) {
  const images = new Map<string, string>();
  let size = 0;
  const refs = indexedImages(root, files, inputs, generated);
  for (const path of direct) {
    if (!files.has(path)) refs.add(path);
  }
  for (const file of refs) {
    const bytes = readIndexedImage(root, file);
    if (!bytes) throw Error('Missing indexed image: ' + file);
    size += bytes.length;
    if (size > MAX_IMAGE_BYTES)
      throw Error('Indexed image inputs exceed the check budget.');
    const path = join(cwd, file);
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(path, bytes, {flag: 'wx'});
    images.set(file, createHash('sha256').update(bytes).digest('hex'));
  }
  return images;
}

function moduleTypes(root: string, paths: readonly string[]) {
  const manifests = new Map<string, string>();
  for (const file of paths) {
    if (!/\.(?:[cm]?js|ts)$/i.test(file)) continue;
    let dir = dirname(file);
    while (true) {
      const path = posix.join(dir.replaceAll('\\', '/'), 'package.json');
      if (manifests.has(path)) break;
      const content = readLocalSource(root, path);
      if (content !== null || dir === '.') {
        const type: unknown =
          content === null ? undefined : JSON.parse(content).type;
        manifests.set(
          path,
          JSON.stringify({
            type: type === 'commonjs' || type === 'module' ? type : undefined,
          }),
        );
        break;
      }
      dir = dirname(dir);
    }
  }
  return manifests;
}

function failedStepDetails(steps: unknown) {
  if (!Array.isArray(steps)) return;
  let completed = false;
  let failedAfterProgress = false;
  const causes = new Map<string, Set<string>>();
  for (const [index, item] of steps.entries()) {
    if (!item || typeof item !== 'object') continue;
    const step = item as Record<string, unknown>;
    const assertionFailed =
      step.status === 'fail' ||
      step.status === 'failed' ||
      (step.passed === false && !step.status);
    if (
      !assertionFailed &&
      step.passed !== false &&
      step.status !== 'error' &&
      step.status !== 'timed_out'
    ) {
      if (
        step.passed === true ||
        step.status === 'pass' ||
        step.status === 'passed'
      )
        completed = true;
      continue;
    }
    if (completed && assertionFailed) failedAfterProgress = true;
    const name = typeof step.name === 'string' ? step.name.trim() : '';
    const reason = [step.reason, step.error, step.message].find(
      (s): s is string => typeof s === 'string' && !!s.trim(),
    );

    const detail = stripVTControlCharacters(reason ?? '').trim();
    const first = detail.split('\n', 1)[0] ?? '';
    const action = detail
      .match(
        /^.*(?:intercepts pointer events|element is not (?:visible|enabled|stable)|strict mode violation|[Ff]ile not found).*$/m,
      )?.[0]
      ?.trim();
    const outcome =
      action && !first.includes(action) ? first + ' ' + action : detail;
    const why = checkExcerpt(outcome || 'Failed', 330);
    const names = causes.get(why) ?? new Set<string>();
    names.add(
      checkExcerpt(stripVTControlCharacters(name) || 'Step ' + (index + 1), 96),
    );
    causes.set(why, names);
  }
  if (!causes.size) return;
  const detail = [...causes]
    .slice(0, 4)
    .map(([why, names]) => [...names].slice(0, 4).join(', ') + ': ' + why)
    .join('\n');
  return {detail, failedAfterProgress};
}

function reportFailure(
  value: Record<string, unknown>,
  steps = failedStepDetails(value.steps),
) {
  if (steps) return checkExcerpt('Failed steps: ' + steps.detail, 1200);
  if (value.passed === false && typeof value.error === 'string') {
    const message = stripVTControlCharacters(value.error).trim();
    if (message) return checkExcerpt(message, 1200);
  }
  const missing = value.missing_inputs ?? value.missingInputs;
  if (Array.isArray(missing) && missing.length)
    return (
      'Missing verification inputs: ' + JSON.stringify(missing).slice(0, 1200)
    );
  if (Array.isArray(value.errors) && value.errors.length) {
    return 'Reported errors: ' + JSON.stringify(value.errors).slice(0, 1200);
  }
  if (value.checks && typeof value.checks === 'object') {
    const failures = Object.entries(value.checks).filter(([, item]) => {
      if (!item || typeof item !== 'object') return false;
      const check = item as Record<string, unknown>;
      return (
        check.passed === false ||
        ['missing_evidence', 'failed', 'blocked', 'not_run'].includes(
          String(check.status),
        )
      );
    });
    if (failures.length)
      return 'Unmet checks: ' + JSON.stringify(failures).slice(0, 1200);
  }
  return value.passed === false
    ? 'The registered report recorded a failure.'
    : undefined;
}

interface LocalCheckReport {
  readonly error?: string;
  readonly digest?: string;
  readonly images?: ReturnType<typeof browserArtifacts>;
  readonly failedAfterProgress?: boolean;
}

function readCheckReport(cwd: string, file: string): LocalCheckReport {
  let text: string | null;
  try {
    text = readLocalSource(cwd, file, MAX_BUILD_FILE_BYTES);
  } catch {
    return {
      error:
        'The registered report must be a single unlinked UTF-8 JSON file of at most ' +
        MAX_BUILD_FILE_BYTES +
        ' bytes. Preserve all evidence and omit redundant formatting. Check ' +
        file,
    };
  }
  if (!text)
    return {error: 'The registered check did not produce its JSON report.'};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return {error: 'The registered check produced invalid JSON.'};
  }
  if (!value || typeof value !== 'object')
    return {error: 'Expected a structured report.'};
  const report = value as Record<string, unknown>;
  const folder = dirname(join(cwd, file));
  const requested = new Set<string>();
  if (Array.isArray(report.screenshots)) {
    for (const item of report.screenshots) {
      if (typeof item !== 'string' || !item.endsWith('.png')) continue;
      const path = relative(folder, resolve(cwd, item)).replaceAll('\\', '/');
      if (isSafeRelativeFilePath(path)) requested.add(path);
    }
  }
  const steps = failedStepDetails(report.steps);
  return {
    error: reportFailure(report, steps),
    failedAfterProgress: steps?.failedAfterProgress,
    digest: sha256Text(text),
    images: requested.size ? browserArtifacts(folder, requested) : [],
  };
}

export function checkInputStamp(
  workspace: string,
  inputs: Readonly<Record<string, string>>,
  paths: readonly string[],
  command: string,
) {
  const check = localCheckCommands(
    {paths, inputs: Object.keys(inputs), verify: command},
    command,
  ).at(-1);
  const runtime =
    check?.executable === 'node'
      ? browserCheckRuntime(readCheckSource(workspace, check.script) ?? '')
      : undefined;
  const files = Object.keys(inputs);
  const manifests = moduleTypes(workspace, [...paths, ...files]);
  return sha256Text(
    JSON.stringify([
      localInputStamp(workspace, files),
      ...(files.some(file => /\.html?$/i.test(file))
        ? ['page-image-inputs']
        : []),
      ...(runtime ? [runtime.identity] : []),
      [...manifests].sort(([a], [b]) => a.localeCompare(b)),
    ]),
  );
}

export async function verifyPublishedTask(
  runner: ISandboxProcessRunner,
  workspace: string,
  task: LocalCheck,
  output: LocalTaskOutput,
  command: string,
  timeoutMs?: number,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const commands = localCheckCommands(task, command);
  const budget = timeoutMs ?? 60_000 * commands.length;
  const script = commands.at(-1)!.script;
  const {files, inputs} = checkFiles(workspace, task, output, script);
  const paths = [...files.keys()];
  const manifests = moduleTypes(workspace, paths);
  return withVerificationDirectory(
    'task-check',
    async cwd => {
      for (const [file, content] of [...files, ...manifests]) {
        const path = join(cwd, file);
        mkdirSync(dirname(path), {recursive: true});
        writeFileSync(path, content, {flag: 'wx'});
      }
      const build = task.build
        ? stageBuildInputs(
            workspace,
            cwd,
            task.build,
            new Set([...paths, ...manifests.keys()]),
          )
        : undefined;
      const images = build
        ? new Map<string, string>()
        : stageImages(
            workspace,
            cwd,
            files,
            task.inputs,
            task.readFiles ?? [],
            task.generatedInputs,
          );
      for (const {report} of commands) {
        if (report) mkdirSync(dirname(join(cwd, report)), {recursive: true});
      }
      checkBackgroundTests(
        cwd,
        commands.map(c => c.script),
      );
      const browser =
        commands.at(-1)?.executable === 'node'
          ? browserCheckRuntime(files.get(script)!)
          : undefined;
      const scratch = mkdtempSync(join(cwd, 'tmp-'));
      const siteInput = task.build?.siteInput;
      const location = siteInput && commands[0]?.site;
      const checkSite = () => {
        if (!siteInput) return;
        try {
          if (
            location &&
            checkIsolatedSite(cwd, location).digest === siteInput.digest
          )
            return;
          return 'The rebuilt pages differ from the checked dependency.';
        } catch (error) {
          return String(error);
        }
      };
      const extraEnv = {
        ...backgroundTestEnv,
        ...(location ? {HARNESSLESS_TEST_SITE_DIR: join(cwd, location)} : {}),
        TMPDIR: scratch,
        TEMP: scratch,
        TMP: scratch,
        ...browser?.stage(cwd),
      };
      const started = Date.now();
      const run = ({
        executable,
        args,
      }: ReturnType<typeof localCheckCommands>[number]) =>
        runner.run({
          executable,
          args,
          cwd,
          extraEnv,
          signal,
          timeoutMs: Math.max(1, budget - (Date.now() - started)),
        });
      const checkError = (
        step: (typeof commands)[number],
        result: Awaited<ReturnType<typeof run>>,
      ) => {
        if (result.timedOut || result.exitCode !== 0) return;
        if (step.executable === 'node' && step.args[0] === '--test') {
          try {
            assertCompleteNodeTests(
              'node --test ' + step.script,
              result.stdout,
            );
          } catch (error) {
            return String(error);
          }
        }
        return checkSite();
      };
      let result = await run(commands[0]!);
      let changes: Map<string, string> | undefined;
      let error = checkError(commands[0]!, result);
      const preparationFailed = Boolean(
        siteInput && (error || result.timedOut || result.exitCode !== 0),
      );
      const firstPassed = !result.timedOut && result.exitCode === 0;
      let outputRejected = false;
      if (firstPassed && !error && build && task.build?.outputs.length) {
        try {
          changes = build.outputs();
        } catch (reason) {
          if (!(reason instanceof InvalidFileContentError)) throw reason;
          error = reason.message + ' The follow-up check did not run.';
          outputRejected = true;
        }
      }
      if (commands[1] && firstPassed && !error) {
        const checked = await run(commands[1]!);
        error = checkError(commands[1], checked);
        result = {
          ...checked,
          stdout: [result.stdout, checked.stdout]
            .filter(text => text.trim())
            .join('\n'),
          stderr: [result.stderr, checked.stderr]
            .filter(text => text.trim())
            .join('\n'),
          durationMs: result.durationMs + checked.durationMs,
        };
        if (build && changes) {
          const after = build.outputs();
          for (const [file, content] of changes) {
            if (after.get(file) !== content)
              throw Error('Verification changed the generated file: ' + file);
          }
        }
      }
      const {report: reportFile, site} = commands.at(-1)!;
      let report: LocalCheckReport | undefined = error
        ? {error}
        : reportFile
          ? readCheckReport(cwd, reportFile)
          : undefined;
      const browserStepFailed = Boolean(
        siteInput &&
        browser &&
        !preparationFailed &&
        report?.failedAfterProgress,
      );
      if (
        !report &&
        result.exitCode === 0 &&
        result.stdout.trim().startsWith('{')
      ) {
        try {
          const value: unknown = JSON.parse(result.stdout);
          if (value && typeof value === 'object' && !Array.isArray(value)) {
            const error = reportFailure(value as Record<string, unknown>);
            if (error)
              report = {error, digest: sha256Text(result.stdout), images: []};
          }
        } catch {
          // Ordinary console output need not be JSON.
        }
      }
      if (
        (site || changes) &&
        !report?.error &&
        result.exitCode === 0 &&
        !result.timedOut
      ) {
        try {
          const inputs = new Set(
            build?.inputs ?? [...paths, ...images.keys(), ...manifests.keys()],
          );
          const pages: string[] = [];
          let digest: string | undefined;
          if (site) {
            const output = checkIsolatedSite(cwd, site);
            digest = output.digest;
            pages.push(...output.pages);
            for (const file of output.resources) inputs.add(file);
          } else if (changes) {
            const hashes = new Map<string, string>();
            for (const [file, content] of changes) {
              if (
                /\.html?$/i.test(file) &&
                checkGeneratedPage(cwd, file, content)
              )
                hashes.set(file, sha256Text(content));
            }
            if (hashes.size) {
              digest = sha256Canonical([...hashes]);
              pages.push(...hashes.keys());
            }
          }
          if (digest) {
            if (pages.length)
              await reviewGeneratedPages(
                cwd,
                inputs,
                pages,
                started + budget,
                site,
              );
            report = {digest};
          }
        } catch (error) {
          report = {error: String(error)};
        }
      }
      build?.validate();

      for (const [file, digest] of images) {
        for (const root of [workspace, cwd]) {
          const bytes = readIndexedImage(root, file);
          if (
            !bytes ||
            createHash('sha256').update(bytes).digest('hex') !== digest
          )
            throw Error('Image input changed during the check: ' + file);
        }
        inputs[file] = digest;
      }
      const current = checkFiles(workspace, task, output, script);
      const types = moduleTypes(workspace, paths);
      if (
        manifests.size !== types.size ||
        [...manifests].some(
          ([name, type]) =>
            types.get(name) !== type || readLocalSource(cwd, name) !== type,
        ) ||
        [...files].some(
          ([name, content]) =>
            current.files.get(name) !== content ||
            readLocalSource(cwd, name, Buffer.byteLength(content)) !== content,
        )
      )
        throw Error('Task inputs changed during the check.');
      return {
        ...result,
        report,
        preparationFailed,
        outputRejected,
        browserStepFailed,
        inputs,
        inputStamp: build
          ? undefined
          : checkInputStamp(workspace, inputs, task.paths, command),
        buildDigest: build?.digest,
        buildStamp: build?.stamp,
        publish:
          build &&
          changes &&
          !report?.error &&
          !result.timedOut &&
          result.exitCode === 0
            ? () =>
                publishLocalSources(
                  workspace,
                  build.original,
                  changes,
                  MAX_BUILD_FILE_BYTES,
                )
            : undefined,
      };
    },
    workspace,
  );
}

export async function checkLocalSources(
  runner: ISandboxProcessRunner,
  sources: ReadonlyMap<string, string>,
) {
  return withVerificationDirectory('source-check', async cwd => {
    for (const [file, content] of sources) {
      if (!permittedSource(file)) throw Error('Unsafe source path: ' + file);
      const path = join(cwd, file);
      mkdirSync(dirname(path), {recursive: true});
      writeFileSync(path, content, {flag: 'wx'});
    }
    return await checkSourceSyntax(runner, cwd, sources);
  });
}

async function checkSourceSyntax(
  runner: ISandboxProcessRunner,
  cwd: string,
  files: ReadonlyMap<string, string>,
) {
  const start = Date.now();
  const checked: string[] = [];
  const errors: string[] = [];
  for (const [file, content] of files) {
    try {
      if (
        !content.trim() ||
        content.includes('\u0000') ||
        /^(?:<<<<<<< |=======|>>>>>>> )/m.test(content)
      )
        throw Error('Empty file or unresolved merge conflict.');
      const python = /\.py$/i.test(file);
      if (python || /\.(?:[cm]?js|ts)$/i.test(file)) {
        const result = await runner.run({
          cwd,
          executable: python
            ? process.platform === 'win32'
              ? 'python'
              : 'python3'
            : 'node',
          args: python
            ? [
                '-I',
                '-S',
                '-c',
                'import ast,sys; ast.parse(open(sys.argv[1],encoding="utf-8-sig").read(),sys.argv[1])',
                file,
              ]
            : ['--check', './' + file],
          timeoutMs: 15_000,
        });
        if (result.timedOut || result.exitCode !== 0)
          throw Error(checkDiagnostic(result, 1200) || 'Syntax check failed.');
        checked.push(file + ' (syntax)');
      } else if (/\.html?$/i.test(file)) {
        checkInlineScripts(file, content);
        checked.push(file + ' (inline scripts)');
      } else if (/\.json$/i.test(file)) {
        JSON.parse(content);
        checked.push(file + ' (JSON)');
      } else checked.push(file + ' (text integrity only)');
    } catch (error) {
      errors.push(file + ': ' + String(error));
    }
  }
  return {
    exitCode: errors.length ? 1 : 0,
    stdout: checked.join('\n'),
    stderr: errors.join('\n'),
    timedOut: false,
    durationMs: Date.now() - start,
  };
}

export function publishLocalSources(
  workspace: string,
  original: ReadonlyMap<string, string | null>,
  changes: ReadonlyMap<string, string>,
  maxBytes?: number,
  record?: (files: Record<string, string>) => void,
) {
  const installed: string[] = [];
  const modes = new Map<string, number>();
  const checkOriginal = (file: string) => {
    if (
      !original.has(file) ||
      readLocalSource(workspace, file, maxBytes) !== original.get(file)
    )
      throw Error(
        'Local source changed. Retain the isolated candidate and refresh ' +
          file,
      );
  };
  for (const file of original.keys()) checkOriginal(file);
  try {
    for (const [file, content] of changes) {
      checkOriginal(file);
      const path = join(workspace, file);
      const mode =
        (lstatSync(path, {throwIfNoEntry: false})?.mode ?? 0o644) & 0o777;
      modes.set(file, mode);
      atomicWriteFileSync(path, content, {mode});
      installed.push(file);
    }
    const files = Object.fromEntries(
      [...original.keys()].map(file => {
        const content = readLocalSource(workspace, file, maxBytes);
        if (
          content === null ||
          content !== (changes.get(file) ?? original.get(file))
        )
          throw Error('Missing or changed task output: ' + file);
        return [file, sha256Text(content)];
      }),
    );
    record?.(files);
    return files;
  } catch (error) {
    const failures: unknown[] = [error];
    for (const file of installed.reverse()) {
      try {
        if (readLocalSource(workspace, file, maxBytes) !== changes.get(file))
          continue;
        const path = join(workspace, file);
        const before = original.get(file);
        if (before === null) unlinkSync(path);
        else if (before !== undefined)
          atomicWriteFileSync(path, before, {mode: modes.get(file)});
      } catch (rollback) {
        failures.push(rollback);
      }
    }
    if (failures.length > 1)
      throw new AggregateError(
        failures,
        'Could not restore every local source.',
      );
    throw error;
  }
}
