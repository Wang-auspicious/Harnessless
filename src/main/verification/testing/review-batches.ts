import type {
  QualityExecution,
  QualityFinding,
} from '../../../shared/quality-acceptance.ts';
import type {TestPlan} from '../../../shared/testing-types.ts';
import {
  reviewFindings,
  redactEvidence,
  type SourceDispute,
} from './quality-findings.ts';
import type {RunAcceptance} from './run-acceptance.ts';
type Review = NonNullable<Awaited<ReturnType<RunAcceptance['reviewInput']>>>;
export type BatchReply = {sessionHash: string; text: string};
const limit = 30000;
export async function reviewParts(
  git: (args: string[]) => Promise<string>,
  base: string,
  head: string,
) {
  const flags = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames'];
  const raw = await git([...flags, base, head, '--']);
  if (
    raw.startsWith('diff --git ') &&
    raw.length <= limit &&
    redactEvidence(raw).length <= limit &&
    !/output truncated/i.test(raw)
  )
    return [redactEvidence(raw)];
  const names = await git([...flags, '--name-only', '-z', base, head, '--']);
  if (!names.endsWith('\0') || /output truncated/i.test(names))
    throw Error('Incomplete change inventory');
  const paths = names.slice(0, -1).split('\0');
  if (paths.length > 64 || new Set(paths).size !== paths.length)
    throw Error('Split this candidate before review');
  const parts: string[] = [];
  for (const path of paths) {
    if (!path || /[\r\n]/.test(path)) throw Error('Invalid change inventory');
    const section = await git([
      '--literal-pathspecs',
      ...flags,
      base,
      head,
      '--',
      path,
    ]);
    if (
      !section.startsWith('diff --git ') ||
      section.length > limit ||
      /output truncated/i.test(section)
    )
      throw Error('Missing or oversized file diff');
    const safe = redactEvidence(section);
    if (safe.length > limit) throw Error('Oversized redacted diff');
    const prev = parts.at(-1);
    if (!prev || prev.length + safe.length + 1 > limit) parts.push(safe);
    else parts[parts.length - 1] = prev + '\n' + safe;
  }
  if (parts.length > 12) throw Error('Candidate exceeds the batch budget');
  return parts;
}
export function suiteAssignments(suites: ReadonlyMap<string, TestPlan>) {
  return [...suites].flatMap(([suite, plan]) =>
    Object.entries(plan.acceptanceCases).map(([id, title]) => ({
      id,
      suite,
      title,
      files: plan.files,
    })),
  );
}

export function referencedSuiteFile(
  issue: QualityFinding,
  suites: ReadonlyMap<string, TestPlan>,
) {
  if (issue.kind !== 'verification' || !issue.criterionId) return;
  const summary = issue.summary.replace(/^`/, '');
  return [...suites.values()]
    .flatMap(s => s.files)
    .find(
      file =>
        summary.startsWith(file) &&
        /^`?\s*[:：]/u.test(summary.slice(file.length)),
    );
}

// Supply only frozen, executable assertions from batches the browser reviewer cannot see.
export function nodeAssertionExcerpts(
  parts: readonly string[],
  index: number,
  suites: ReadonlyMap<string, TestPlan>,
) {
  if (!parts[index]) return;
  const blocks = parts.flatMap((part, i) =>
    part.split(/\n(?=diff --git )/).map(diff => ({i, diff})),
  );
  const excerpts: {
    suite: string;
    files: {file: string; lines: string[]; subjects?: string[]}[];
  }[] = [];
  let size = parts[index].length;
  for (const [suite, plan] of suites) {
    if (
      plan.framework !== 'node' ||
      plan.double ||
      !Object.keys(plan.acceptanceCases).length
    )
      continue;
    const files: {file: string; lines: string[]; subjects?: string[]}[] = [];
    for (const file of plan.files) {
      const matches = blocks.filter(b =>
        b.diff.startsWith('diff --git a/' + file + ' b/' + file + '\n'),
      );
      const match = matches[0];
      if (
        !match ||
        matches.length !== 1 ||
        !/^new file mode 100(?:644|755)$/m.test(match.diff)
      )
        return;
      if (match.i === index) continue;
      const lines = [
        ...new Set(
          match.diff
            .split(/\r?\n/)
            .map(l => l.trimEnd())
            .filter(l =>
              /^\+\s*(?:await\s+)?assert(?:\.\w+)?\s*\(.+\);?$/.test(l),
            ),
        ),
      ];
      const names = new Set(
        lines
          .map(l => /^\+\s*assert\.\w+\((\w+),/.exec(l)?.[1])
          .filter(Boolean),
      );
      const subjects = match.diff.split(/\r?\n/).filter(l => {
        const name = /^\+\s*const (\w+) = .+;$/.exec(l)?.[1];
        return name && names.has(name);
      });
      size += file.length + 2 + [...subjects, ...lines].join('\n').length;
      if (!lines.length || size > limit) return;
      files.push({file, lines, ...(subjects.length ? {subjects} : {})});
    }
    if (files.length) excerpts.push({suite, files});
  }
  return excerpts.length ? excerpts : undefined;
}

export interface BrowserRecheck {
  index: number;
  suite: string;
  file: string;
  cases: Record<string, {name: string; lines: string[]}>;
}

export function browserRecheck(
  parts: readonly string[],
  issues: readonly QualityFinding[],
  suites: ReadonlyMap<string, TestPlan>,
): BrowserRecheck | undefined {
  let target: BrowserRecheck | undefined;
  for (const issue of issues) {
    if (issue.kind !== 'verification') continue;
    const file = referencedSuiteFile(issue, suites);
    if (
      !file ||
      !issue.criterionId ||
      issue.verification ||
      !issue.openedRevision
    )
      return;
    const matches = suiteAssignments(suites).filter(
      a =>
        a.id === issue.criterionId &&
        a.files.length === 1 &&
        a.files[0] === file &&
        suites.get(a.suite)?.framework === 'playwright',
    );
    const assigned = matches[0];
    if (matches.length !== 1 || !assigned) return;
    const blocks = parts.flatMap((part, index) =>
      part
        .split(/\n(?=diff --git )/)
        .flatMap(diff =>
          diff.startsWith('diff --git a/' + file + ' b/' + file + '\n')
            ? [{index, diff}]
            : [],
        ),
    );
    const block = blocks[0];
    if (
      blocks.length !== 1 ||
      !block ||
      !/^new file mode 100(?:644|755)$/m.test(block.diff)
    )
      return;
    target ??= {index: block.index, suite: assigned.suite, file, cases: {}};
    if (target.file !== file || target.suite !== assigned.suite) return;
    const tests = block.diff
      .split(/\n(?=\+test\s*\()/)
      .filter(
        section =>
          /^\+test\s*\(\s*(['"])([^\r\n]+?)\1\s*,/.exec(section)?.[2] ===
          assigned.title,
      );
    if (tests.length !== 1) return;
    const lines = tests[0]!
      .split(/\r?\n/)
      .map(line => line.trimEnd())
      .filter(line => /^\+\s*(?:await\s+)?expect\s*\(/.test(line));
    if (!lines.length) return;
    target.cases[issue.id] = {name: assigned.title, lines};
  }
  return target;
}

export function disputedAssignment(
  report: QualityExecution,
  suites: ReadonlyMap<string, TestPlan>,
) {
  const issues = report.findings?.filter(f => f.openedBy === report.id);
  const issue = issues?.length === 1 ? issues[0] : undefined;
  if (
    !issue ||
    issue.kind !== 'verification' ||
    !issue.criterionId ||
    issue.openedRevision !== report.revision ||
    issue.verification
  )
    return;
  const assignments = suiteAssignments(suites);
  const named = issue.summary.replace(/^`/, '');
  const files = assignments
    .filter(
      a =>
        a.id === issue.criterionId && suites.get(a.suite)?.framework === 'node',
    )
    .flatMap(a => a.files)
    .filter(
      file =>
        named.startsWith(file) && /^[\s`:：]/u.test(named.slice(file.length)),
    );
  const browserFiles = new Set(
    assignments
      .filter(
        a =>
          suites.get(a.suite)?.framework === 'playwright' &&
          !suites.get(a.suite)?.double,
      )
      .flatMap(a => a.files),
  );
  if (files.length !== 1 || browserFiles.size !== 1) return;
  return {
    issueId: issue.id,
    criterionId: issue.criterionId,
    assigned: files[0]!,
    browser: [...browserFiles][0]!,
  };
}

// Supply adjacent browser actions and observable assertions without transferring the verdict.
export function assignmentSupplement(
  parts: readonly string[],
  dispute: NonNullable<ReturnType<typeof disputedAssignment>>,
  contract: string,
) {
  const locate = (file: string) =>
    parts.flatMap((part, index) =>
      part
        .split(/\n(?=diff --git )/)
        .flatMap(diff =>
          diff.startsWith('diff --git a/' + file + ' b/' + file + '\n') &&
          /^new file mode 100(?:644|755)$/m.test(diff)
            ? [{index, diff}]
            : [],
        ),
    );
  const assigned = locate(dispute.assigned),
    source = locate(dispute.browser);
  if (!contract.trim() || assigned.length !== 1 || source.length !== 1) return;
  const {index} = assigned[0]!,
    browser = source[0]!;
  if (index === 0 || browser.index <= index) return;
  const rows = browser.diff.split(/\r?\n/);
  const selected = new Set<number>();
  for (const [i, line] of rows.entries())
    if (/^\+.*\.press\s*\(/.test(line))
      for (
        let j = Math.max(0, i - 6);
        j <= Math.min(rows.length - 1, i + 7);
        j++
      )
        selected.add(j);
  const lines = [...selected].map(i => rows[i]!.trimEnd());
  const proof = lines.filter(l =>
    /^\+\s*await\s+expect\(.+\)\.(?:not\.)?to\w+\(/.test(l),
  );
  if (!proof.length || !lines.some(l => /\.click\(/.test(l))) return;
  const excerpts = {
    [dispute.browser]: [...selected]
      .map(i => (selected.has(i - 1) ? '' : '@@ excerpt @@\n') + rows[i])
      .join('\n'),
  };
  if (
    parts[index]!.length + JSON.stringify(excerpts).length + contract.length >
    limit
  )
    return;
  return {
    index,
    excerpts,
    evidence: {[dispute.issueId]: proof},
    contract,
    dispute,
  };
}

// A reviewer may see a different suite than the one carrying the frozen assertion.
// Provide the actual added lines to a fresh reviewer without inventing a repair diff.
export function coverageSupplement(
  parts: readonly string[],
  suites: ReadonlyMap<string, TestPlan>,
  previous: QualityExecution | undefined,
  revision: string,
  tree: string,
  environment: string,
) {
  if (
    parts.length < 2 ||
    previous?.decision !== 'REVIEW_REQUIRED' ||
    previous.charge !== 'formal' ||
    previous.revision !== revision ||
    previous.tree !== tree ||
    previous.environment !== environment ||
    !previous.findings?.length
  )
    return;
  const locations = new Map<string, {index: number; diff: string}>();
  parts.forEach((part, index) => {
    for (const diff of part.split(/\n(?=diff --git )/)) {
      const match = /^diff --git a\/([\w./-]+) b\/\1\r?\n/.exec(diff);
      if (match) locations.set(match[1]!, {index, diff});
    }
  });
  const assignments = suiteAssignments(suites);
  const excerpts: Record<string, string> = {};
  const evidence: Record<string, string[]> = {};
  let rejected: number | undefined;
  for (const issue of previous.findings) {
    if (
      issue.openedRevision !== revision ||
      issue.openedBy !== previous.id ||
      issue.verification ||
      issue.kind !== 'verification'
    )
      return;
    const named = referencedSuiteFile(issue, suites);
    const current = named && locations.get(named);
    const files = new Set(
      assignments.filter(a => a.id === issue.criterionId).flatMap(a => a.files),
    );
    if (
      !named ||
      !current ||
      files.has(named) ||
      !files.size ||
      (rejected !== undefined && current.index !== rejected)
    )
      return;
    rejected = current.index;
    const lines: string[] = [];
    for (const file of files) {
      const item = locations.get(file);
      if (
        !item ||
        item.index === rejected ||
        !/^new file mode 100(?:644|755)$/m.test(item.diff)
      )
        return;
      excerpts[file] = item.diff;
      lines.push(
        ...item.diff
          .split(/\r?\n/)
          .filter(line =>
            /^\+\s*(?:await\s+)?(?:assert\b|expect\s*\()/.test(line),
          )
          .map(line => line.trimEnd()),
      );
    }
    if (!lines.length) return;
    evidence[issue.id] = lines;
  }
  if (
    rejected === undefined ||
    parts[rejected]!.length +
      Object.values(excerpts).reduce((s, x) => s + x.length + 1, 0) >
      limit
  )
    return;
  return {
    index: rejected,
    excerpts,
    evidence,
    contract: undefined,
    dispute: undefined,
  };
}

// A prior recheck can supply counterevidence, never a signature for the current tree.
export function sourceDispute(
  parts: readonly string[],
  earlierParts: readonly string[],
  current: QualityExecution,
  earlier: QualityExecution,
): SourceDispute | undefined {
  const issue = current.findings?.[0];
  if (
    current.charge !== 'formal' ||
    current.decision !== 'REVIEW_REQUIRED' ||
    current.findings?.length !== 1 ||
    issue?.kind !== 'implementation' ||
    !issue.criterionId ||
    issue.verification ||
    issue.openedRevision !== current.revision ||
    issue.openedBy !== current.id ||
    earlier.taskId !== current.taskId ||
    earlier.decision !== 'PASS' ||
    earlier.charge !== 'recheck' ||
    earlier.environment !== current.environment ||
    earlier.specDigest !== current.specDigest ||
    earlier.revision === current.revision ||
    earlier.tree === current.tree
  )
    return;
  const named = (summary: string, file: string) =>
    summary.replace(/^`/, '').startsWith(file) &&
    /^[`\s,:，：]/.test(summary.replace(/^`/, '').slice(file.length));
  for (const [index, part] of parts.entries()) {
    if (part !== earlierParts[index]) continue;
    for (const block of part.split(/\n(?=diff --git )/)) {
      const file = /^diff --git a\/([\w./-]+) b\/\1\r?\n/.exec(block)?.[1];
      if (!file || !named(issue.summary, file)) continue;
      const lines = block.split(/\r?\n/).map(s => s.trimEnd());
      const verified = earlier.findings?.filter(
        f =>
          f.kind === 'implementation' &&
          f.criterionId === issue.criterionId &&
          f.verification?.evidenceId === earlier.id &&
          named(f.summary, file) &&
          /^\+(?!\+\+).*\p{L}/u.test(f.verification.note) &&
          lines.includes(f.verification.note),
      );
      if (verified?.length !== 1) return;
      const anchor = verified[0]!.verification!.note;
      const center = lines.indexOf(anchor);
      if (center !== lines.lastIndexOf(anchor)) return;
      const adjacent = lines
        .slice(Math.max(0, center - 6), center + 7)
        .filter(s => s !== anchor && /^\+(?!\+\+|\s*\/).*\p{L}/u.test(s));
      if (!adjacent.length) return;
      return {
        index,
        file,
        anchor,
        finding: issue.id,
        priorReview: earlier.id,
        priorRevision: earlier.revision,
        lines: adjacent,
      };
    }
  }
}

// Keep the complete inventory. A dispute needs the implementation and the assigned test in one session.
export function pairSourceWithChecks(
  parts: readonly string[],
  dispute: SourceDispute,
  suites: ReadonlyMap<string, TestPlan>,
  criterion: string,
) {
  const files = new Set(
    suiteAssignments(suites)
      .filter(a => a.id === criterion)
      .flatMap(a => a.files),
  );
  if (!files.size || files.has(dispute.file)) return;
  const groups = parts.map(part => part.split(/\n(?=diff --git )/));
  const name = (diff: string) =>
    /^diff --git a\/([\w./-]+) b\/\1\r?\n/.exec(diff)?.[1];
  const source = groups[dispute.index]?.filter(s => name(s) === dispute.file);
  if (source?.length !== 1) return;
  const targets = groups.flatMap((blocks, index) =>
    blocks.some(s => files.has(name(s) ?? '')) ? [index] : [],
  );
  if (targets.length !== 1 || targets[0] === dispute.index) return;
  const assigned = groups[targets[0]!]!;
  if (![...files].every(file => assigned.some(s => name(s) === file))) return;
  const joined = [source[0]!, ...assigned].join('\n');
  if (joined.length > limit) return;
  const remaining = groups.flatMap((blocks, i) => {
    if (i === targets[0]) return [];
    const rest =
      i === dispute.index ? blocks.filter(s => s !== source[0]) : blocks;
    return rest.length ? [rest.join('\n')] : [];
  });
  return {
    parts: [joined, ...remaining],
    dispute: {...dispute, index: 0, assignedTests: [...files]},
  };
}

export function returnedReviewBatches(
  parts: readonly string[],
  repairs: Readonly<Record<string, string>>,
  observations: readonly QualityFinding[],
) {
  if (!observations.length || parts.length === 1) return;
  const batches: Record<string, number> = {};
  for (const issue of observations) {
    const headers =
      issue.openedRevision &&
      repairs[issue.openedRevision]
        ?.split(/\r?\n/)
        .filter(l => l.startsWith('diff --git '));
    const index = headers
      ? parts.findIndex(part =>
          part.split(/\r?\n/).some(line => headers.includes(line)),
        )
      : -1;
    if (index < 0)
      throw Error('Missing returned task changes in the candidate review.');
    batches[issue.id] = index;
  }
  return batches;
}

export function batchInput(review: Review, index: number) {
  const input = {
    ...review,
    batchDiff: review.requireBatchBasis ? review.parts[index] : undefined,
  };
  if (input.returnBatches) {
    const openFindings = input.openFindings.filter(f =>
      input.supplement?.dispute?.issueId === f.id
        ? input.supplement.index === index
        : !Object.hasOwn(input.returnBatches!, f.id) ||
          input.returnBatches![f.id] === index,
    );
    const revisions = new Set(openFindings.map(f => f.openedRevision));
    return {
      ...input,
      coverageLines:
        input.supplement?.index === index
          ? input.supplement.evidence
          : undefined,
      openFindings,
      repairs: Object.fromEntries(
        Object.entries(input.repairs).filter(([from]) => revisions.has(from)),
      ),
    };
  }
  if (input.browserEvidence) {
    const browser = input.browserEvidence;
    const here = browser.target.index === index;
    const source = input.dispute?.index === index ? input.dispute : undefined;
    return {
      ...input,
      sourceEvidence: source,
      executedCases: here ? browser.target.cases : undefined,
      supportingAssertions: here
        ? browser.supporting?.flatMap(run =>
            run.files.flatMap(file => file.lines),
          )
        : undefined,
      openFindings: input.openFindings.filter(
        f =>
          f.id === source?.finding ||
          (here && Object.hasOwn(browser.target.cases, f.id)),
      ),
    };
  }
  if (input.dispute)
    return index === input.dispute.index
      ? {...input, sourceEvidence: input.dispute}
      : {...input, openFindings: []};
  if (!input.supplement) return input;
  if (index === input.supplement.index)
    return {...input, coverageLines: input.supplement.evidence};
  return {...input, openFindings: []};
}

export function checkBatchReview(
  id: string,
  input: Review,
  response: string | BatchReply[],
) {
  const invalid = () => reviewFindings(id, input, '');
  if (typeof response === 'string')
    return input.parts.length === 1
      ? reviewFindings(id, batchInput(input, 0), response)
      : invalid();
  const seen = new Set<string>();
  if (response.length > input.parts.length) return invalid();
  let result = invalid();
  const resolved = new Map(input.openFindings.map(f => [f.id, f]));
  const scoped =
    input.supplement ||
    input.dispute ||
    input.browserEvidence ||
    input.returnBatches;
  for (const [index, reply] of response.entries()) {
    if (
      !/^[a-f0-9]{64}$/.test(reply.sessionHash) ||
      seen.has(reply.sessionHash)
    )
      return invalid();
    seen.add(reply.sessionHash);
    result = reviewFindings(id, batchInput(input, index), reply.text);
    if (!scoped) {
      if (!result.approved) return result;
      continue;
    }
    if (!result.valid) return invalid();
    for (const item of result.findings) resolved.set(item.id, item);
    if (!result.approved) return {...result, findings: [...resolved.values()]};
  }
  if (response.length !== input.parts.length) return invalid();
  if (!scoped) return result;
  const findings = [...resolved.values()];
  return findings.every(f => f.verification)
    ? {...result, findings}
    : invalid();
}
export function evidenceCorrection(
  input: ReturnType<typeof batchInput>,
  text: string,
) {
  try {
    const value = JSON.parse(
      text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''),
    );
    if (
      value.revision !== input.revision ||
      !Array.isArray(value.findings) ||
      value.findings.length ||
      reviewFindings('format', input, text).valid
    )
      return;
    if (input.batchDiff && typeof value.approved === 'boolean')
      return value.approved ? 'approval' : 'rejection';
    const ids = new Set(input.openFindings.map(i => i.id));
    if (
      ids.size > 0 &&
      value.revision === input.revision &&
      value.approved === true &&
      Array.isArray(value.findings) &&
      !value.findings.length &&
      Array.isArray(value.rechecks) &&
      value.rechecks.length === ids.size &&
      value.rechecks.every((r: {id: string}) => ids.delete(r.id))
    )
      return 'approval';
  } catch {
    return;
  }
}
