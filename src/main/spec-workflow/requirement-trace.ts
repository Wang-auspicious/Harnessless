import type {RequirementSpecWorkflow as Workflow} from '../../shared/spec-workflow.ts';
import type {QualityExecution} from '../../shared/quality-acceptance.ts';
import {ForgeError} from '../../shared/errors.ts';
import {sha256Canonical} from '../core/canonical-json.ts';
import {parseTasksMarkdown} from '../orchestration/spec-task-graph.ts';
import {readAcceptancePlan} from '../verification/testing/acceptance-plan.ts';
import {sourceLines, inputPolicy} from './user-input.ts';

type Result = Pick<QualityExecution, 'id' | 'revision' | 'tree' | 'reports'> &
  Partial<Pick<QualityExecution, 'decision'>>;
type Document = {file: string; content: string};
type Line = ReturnType<typeof sourceLines>[number];
const block =
  /^[ \t]*`{3}source-map[ \t]*\r?\n([\s\S]*?)^[ \t]*`{3}[ \t]*\r?$/gm;
const requirement = /\bREQ-[\w-]+\b/g;
const decisions =
  /撤销|取消|不再|移除|删除|不需要|排除|改[成为]|更改|改成|(?:明确|批准|同意).{0,16}(?:范围|取舍|不做|暂缓|豁免)|\b(?:replace|withdraw|remove|exclude|instead|no longer|waive|change|drop)\b/i;
export const extractionInstructions = [
  'Link each registered requirement to a real source clause. Preserve suggestions as may or should, even when the heading uses context. Keep literal project paths intact, including digits in filenames. Source and requirement IDs do not count as numbers in the statement.',
  'PM: In prd.md include exactly one fenced source-map block. Use every nonblank source line ID given in Business request. One row per independently verifiable obligation, repeat the line ID for independent subconditions. Split a list of invalid inputs or prohibited outcomes into individually testable rows under the same REQ-ID. Shared constraints can have multiple rows, one per applicable REQ-ID. A prohibition gets a separate prohibit row. Write in the user language except literal schema fields and identifiers. Keep the same row order on revision.',
  'Inside the source-map fence every active row has four space-separated fields, e.g. S1.3 REQ-01 must normalized obligation (replace with the real line and registered ID, even for engineering constraints). Use must, prohibit, should or may. An optional type suffix still needs a separate statement, e.g. S1.3 REQ-01 must:interaction show feedback. Keep numeric limits, sets, units, defaults, polarity, ordering and flexible qualifications intact. Do not reproduce private user text.',
  'Skip blank lines entirely. Never give them context rows or shift later IDs to fill gaps. For a nonblank heading use Sx.y context rationale with its actual ID. For a superseded or excluded clause only use S1.5 replaced S2.1 rationale OR S1.5 excluded S2.1 rationale (requires an explicit later user decision). Mark unresolved contradictions with S1.6 conflict question. All active registered IDs also appear in the PRD narrative. This block is an index, not a separate task list.',
].join(' ');
export const sourceTestInstructions =
  'Use only the listed taskIds verbatim, including their stage number. Never infer sequential taskIds. For every required automated criterion map the ID to an exact executable test title in acceptanceCases in a suite named Module/Name. Use automated tests for verification. Do not require interaction logs or screenshots. Include sourceIds on EACH criterion in the acceptance-plan block, e.g. "sourceIds":["S1.3","S1.4"]. Use only the PM source-map lines belonging to the same registered REQ-ID. Cover every mandatory and prohibited clause with a concrete required executable assertion. A line ID means all its obligations for that requirement. Use individual U1.3.1 atom IDs instead for subsets. Group compatible checks only when every subcondition has a specific action and an observable result. Map user-facing sequences and failure paths to a check at the actual interaction boundary. A state transition tested in isolation does not prove the interface reaches that state correctly. Do not invent cases or one task per source. Preserve explicit exceptions and existing required checks.';
export const sourceSpecInstructions =
  'Link each active REQ-ID to the corresponding normative clauses of a modular spec. Use exact limits, sets, defaults and exceptions from the source-map. Keep task grouping separate from the number of clauses.';
export function authorInstructions(path: string) {
  if (path.endsWith('/prd.md')) return extractionInstructions;
  if (path.endsWith('/test.md')) return sourceTestInstructions;
  if (path.endsWith('/spec.md')) return sourceSpecInstructions;
  return '';
}
type Issue = {code: string; source: string; detail: string; target: string};
type Atom = {
  id: string;
  source: string;
  start: number;
  end: number;
  requirement: string;
  type: string;
  modality: string;
  statement: string;
  constraints: string[];
};
const numeric = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/^\s*(?:[-*]|\d+[.、)](?=\s|[^\d]))\s*/, '')
    .match(/\d+(?:\.\d+)?\s*%?/g)
    ?.map(x => x.trim().replace(/\s+/g, '')) ?? [];
const prohibition =
  /禁止|不得|不允许|严禁|\b(?:must not|shall not|do not|never|forbid(?:den|s)?|prohibit(?:ed|s)?)\b/i;
function expandLinks(row: string) {
  const matched =
    /^(S\d+\.\d+)\s+(REQ-[\w-]+(?:\s*[,，]\s*REQ-[\w-]+)+)\s+(.+)$/u.exec(
      row.trim(),
    );
  if (!matched) return [row];
  return matched[2]!
    .split(/\s*[,，]\s*/u)
    .map(id => [matched[1], id, matched[3]].join(' '));
}
const mapOpening = /^[ \t]*`{3}source-map[ \t]*\r?$/gm;
const textOpening = /^([ \t]*`{3})text(?=[ \t]*\r?$)/m;
const emptyType =
  /^([ \t]*S\d+\.\d+[ \t]+REQ-[\w-]+[ \t]+(?:must|prohibit|should|may)):(?=[ \t]+\S)/gm;

function draftIndexSyntax(prd: string) {
  if (!prd.match(mapOpening) && textOpening.test(prd)) {
    // A text example next to another fence is not an unambiguous index.
    if ((prd.match(/^[ \t]*(?:`{3}|~{3})/gm)?.length ?? 0) !== 2) return prd;
    prd = prd.replace(textOpening, '$1source-map');
  }
  return prd.replace(block, whole => whole.replace(emptyType, '$1'));
}

function groupSourceIssues(issues: readonly Issue[]) {
  const output: Issue[] = [];
  const groups = new Map<string, Issue>();
  for (const issue of issues) {
    if (issue.target !== 'prd.md' || !/^S\d+\.\d+$/.test(issue.source)) {
      output.push(issue);
      continue;
    }
    const key = issue.code + '\n' + issue.detail;
    const group = groups.get(key);
    if (group) group.source += ', ' + issue.source;
    else {
      const first = {...issue};
      groups.set(key, first);
      output.push(first);
    }
  }
  return output;
}

export function draftSourceIssues(issues: readonly Issue[]) {
  return groupSourceIssues(issues)
    .slice(0, 12)
    .map(i => [i.code, i.source, i.detail]);
}

export function sourceMapRepair(w: Workflow, prd: string) {
  const probe = draftIndexSyntax(prd);
  const {lines, issues} = extractAtoms(w, probe);
  return {
    instruction:
      'Repair only the rejected draft. Open exactly one ```source-map fence, never ```text. Write Sx.y REQ-ID must statement without a dangling colon. Use Sx.y context reason for pure headings. Match every obligation to the text at its original source ID. Do not shift IDs after blanks or headings. Keep optional clauses separate. Recheck the narrative against the registered IDs.',
    sourceIds: lines.map(l => l.id),
    requirements: w.requirements.map(r => r.reqId),
    needsDecision: issues.some(i => i.code === 'SOURCE_CONFLICT'),
    afterSyntaxFix: probe !== prd ? draftSourceIssues(issues) : undefined,
  };
}

export function normalizeSourceLabels(w: Workflow, prd: string) {
  const rows = sourceLines(w).filter(l => l.text.trim());
  const lines = new Map(rows.map(l => [l.id, l.text.trim()]));
  const headings = new Set(
    rows
      .filter((line, i) => {
        const next = rows[i + 1];
        return (
          next &&
          version(next) === version(line) &&
          /^[一二三四五六七八九十百]+[、.]\s*[\p{Script=Han}、]{2,20}$/u.test(
            line.text.trim(),
          ) &&
          !/清空|删除|移除|取消|关闭|强制|须|不准|不应|不支持|仅限|不再/.test(
            line.text,
          ) &&
          /^1[.、)]\s*\S/u.test(next.text.trim())
        );
      })
      .map(l => l.id),
  );
  const registered = new Set(w.requirements.map(r => r.reqId));
  const labeled = prd.replace(block, (whole, body: string) =>
    whole.replace(body, () =>
      body.replace(
        /^([ \t]*)(S\d+\.\d+)[ \t]+(REQ-[\w-]+)[ \t]+context[ \t]+(?=\S)/gm,
        (row, indent, id, req) => {
          const text = lines.get(id) ?? '';
          if (
            !registered.has(req) ||
            (!headings.has(id) &&
              !/^(?:#{1,6}\s+.{1,48}|.{1,12}[:：])$/u.test(text)) ||
            /\d|[。；！!?]|必须|不得|禁止|不允许|至少|最多|默认|无需|需要|支持|可以|应当|允许|不能|不可|\b(?:must|shall|required|default|never|should|can)\b/i.test(
              text,
            )
          )
            return row;
          return indent + id + ' context ';
        },
      ),
    ),
  );
  const fixed = draftIndexSyntax(labeled);
  return fixed !== labeled && !extractAtoms(w, fixed).issues.length
    ? fixed
    : labeled;
}

export function extractAtoms(w: Workflow, prd: string) {
  const lines = sourceLines(w).filter(l => l.text.trim());
  const byId = new Map(lines.map(l => [l.id, l]));
  const registered = new Set(w.requirements.map(r => r.reqId));
  const issues: Issue[] = [];
  const issue = (code: string, source: string, detail: string) =>
    issues.push({code, source, detail, target: 'prd.md'});
  const matches = Array.from(prd.matchAll(block));
  const atoms: Atom[] = [];
  const dispositions: {
    source: string;
    status: string;
    note: string;
    decision?: string;
  }[] = [];
  const counted = new Set<string>();
  const nonactive = new Set<string>();
  const seen = new Set<string>();
  const ordinals = new Map<string, number>();
  if (matches.length !== 1 || prd.match(mapOpening)?.length !== 1) {
    issue(
      'SOURCE_MAP',
      'prd.md',
      'Expected exactly one source-map block. Found ' +
        matches.length +
        ' complete blocks. ' +
        (textOpening.test(prd) && !matches.length
          ? 'The text fence is not a source-map. '
          : '') +
        'Use exactly ```source-map on its own line and close with ```. Use Sx.y REQ-ID must statement, without a trailing colon. Keep the original nonblank line IDs including headings as context. Do not renumber.',
    );
    return {
      atoms,
      issues,
      dispositions,
      lines,
      counted,
      missing: lines.map(l => l.id),
      prd: prd.replace(block, ''),
    };
  }
  for (const raw of (matches[0]?.[1] ?? '')
    .split(/\r?\n/)
    .flatMap(expandLinks)) {
    if (!raw.trim()) continue;
    const [id = '', kind = '', ...tail] = raw.trim().split(/\s+/);
    const line = byId.get(id);
    if (!line || !tail.length) {
      issue(
        'SOURCE_REF',
        id.slice(0, 50),
        'Unknown or blank source line, or missing statement. Omit blank lines entirely and retain the original nonblank IDs.',
      );
      continue;
    }
    const key = [id, kind, ...tail].join(' ');
    if (seen.has(key) || nonactive.has(id)) {
      issue('DUPLICATE_SOURCE', id, 'Duplicate or inconsistent disposition.');
      continue;
    }
    seen.add(key);
    if (kind === 'conflict') {
      issue(
        'SOURCE_CONFLICT',
        id,
        'Resolve this user conflict before approval.',
      );
      continue;
    }
    if (kind === 'context') {
      if (
        counted.has(id) ||
        /(?:必须|禁止|不得|不允许|无需|至少|最多|默认|\d\s*%|\b(?:must|shall|required|default)\b)/i.test(
          line.text,
        )
      ) {
        issue(
          'SOURCE_CONTEXT',
          id,
          'An explicit constraint cannot be discarded as context.',
        );
        continue;
      }
      dispositions.push({source: id, status: kind, note: tail.join(' ')});
      nonactive.add(id);
    } else if (kind === 'excluded' || kind === 'replaced') {
      const decision = byId.get(tail[0]!);
      if (
        !decision ||
        version(decision) <= version(line) ||
        !decisions.test(decision.text) ||
        tail.length < 2
      ) {
        issue(
          'UNAPPROVED_EXCEPTION',
          id,
          'Cite an explicit later user change and specify the affected clause.',
        );
        continue;
      }
      dispositions.push({
        source: id,
        status: kind,
        note: tail.slice(1).join(' '),
        decision: decision.id,
      });
    } else {
      const [word, type] = tail[0]!.split(':');
      const mode = word?.toLowerCase().replace(/^shall$/, 'must');
      if (
        !registered.has(kind) ||
        !mode ||
        !['must', 'prohibit', 'should', 'may'].includes(mode) ||
        tail.length < 2 ||
        tail[0]!.split(':').length > 2 ||
        (type !== undefined && !/^[\p{L}-]{1,32}$/u.test(type))
      ) {
        issue(
          'ATOM_SCHEMA',
          id,
          mode === 'context'
            ? 'Use Sx.y context reason without a REQ-ID only for pure context. Keep actual obligations as active rows. Never add a context row beside an active obligation for the same source.'
            : 'Use Sx.y <registered REQ-ID> must|prohibit|should|may <statement>. Separate the statement with a space, never a colon. A typed modality such as must:interaction also needs a separate statement. IDs: ' +
                [...registered].join(', '),
        );
        continue;
      }
      const i = (ordinals.get(id) ?? 0) + 1;
      ordinals.set(id, i);
      const statement = tail.slice(1).join(' ');
      if (
        atoms.some(
          a =>
            a.source === id &&
            a.requirement === kind &&
            a.statement === statement,
        )
      ) {
        issue(
          'DUPLICATE_SOURCE',
          id,
          'Repeat a source ID for different subconditions or REQ-IDs only. This same statement already exists for ' +
            kind +
            '.',
        );
        continue;
      }
      atoms.push({
        id: 'U' + id.slice(1) + '.' + i,
        source: id,
        start: line.start,
        end: line.end,
        requirement: kind,
        type: type ?? (mode === 'prohibit' ? 'constraint' : 'behavior'),
        modality: mode,
        statement,
        constraints: numeric(statement),
      });
    }
    counted.add(id);
  }
  const missing = lines.filter(l => !counted.has(l.id)).map(l => l.id);
  const unexplained = missing.filter(id => !issues.some(i => i.source === id));
  if (unexplained.length)
    issue('SOURCE_OMISSION', unexplained[0]!, unexplained.join(', '));
  if (!atoms.length && !issues.length)
    issue('EMPTY_EXTRACTION', 'prd.md', 'No active obligations.');
  if (w.userInput && !issues.length) {
    const linked = new Set(atoms.map(a => a.requirement));
    for (const reqId of registered)
      if (!linked.has(reqId))
        issue(
          'MISSING_SOURCE_LINK',
          reqId,
          'No source row for this registered requirement. Link the actual source clause, preserving its modality. Keep suggestions as may or should. A heading alone cannot support an acceptance criterion. Report a conflict if there is no valid source.',
        );
  }
  for (const line of lines) {
    const rows = atoms.filter(a => a.source === line.id);
    if (
      !rows.length ||
      dispositions.some(d => d.source === line.id && d.decision)
    )
      continue;
    if (
      /必须|应当|务必|禁止|不得|不允许|不能|\b(?:must|shall|mandatory|required)\b/i.test(
        line.text,
      ) &&
      rows.every(a => ['may', 'should'].includes(a.modality))
    )
      issue(
        'WEAKENED_MODALITY',
        line.id,
        'A mandatory clause cannot be only advisory.',
      );
    if (
      prohibition.test(line.text) &&
      !rows.some(
        a => a.modality === 'prohibit' || prohibition.test(a.statement),
      )
    )
      issue(
        'LOST_PROHIBITION',
        line.id,
        'Use a separate row: ' +
          line.id +
          ' <registered REQ-ID> prohibit <forbidden action and condition>.',
      );
    const absent = numeric(line.text).filter(
      n => !rows.some(a => a.constraints.includes(n)),
    );
    if (absent.length) {
      const inFilename = [
        ...line.text.matchAll(/`([^`\r\n]+\.[a-z][a-z\d]{0,11})`/gi),
      ].some(([literal]) => numeric(literal).some(n => absent.includes(n)));
      issue(
        'SOURCE_NUMBER',
        line.id,
        'Preserve original numbers: ' +
          absent.join(', ') +
          (inFilename
            ? '. Restore the exact project filename including its path and digits in the statement for this source line. Keep source IDs unchanged. Do not invent a count.'
            : ''),
      );
    }
  }
  return {
    atoms,
    issues,
    dispositions,
    lines,
    counted,
    missing,
    prd: prd.replace(block, ''),
  };
}
function version(line: Line) {
  return Number(line.id.slice(1).split('.')[0]);
}
function ratio<T>(rows: readonly T[], predicate: (row: T) => boolean) {
  const total = rows.length;
  const covered = rows.filter(predicate).length;
  return {covered, total, fraction: total ? covered / total : null};
}
function contains(text: string, id: string) {
  return (text.match(requirement) ?? ([] as string[])).includes(id);
}
type Stage = 'spec' | 'tasks_and_test';
export function workerObligations(
  w: Workflow,
  prd: string,
  reqs: readonly string[],
) {
  if (!w.userInput) return;
  const extracted = extractAtoms(w, prd);
  if (
    extracted.issues.length ||
    w.freezeManifest?.effectiveDigest !== effectiveDigest(w, extracted)
  )
    throw new ForgeError(
      'CONFLICT',
      'Invalid frozen source index. Verify the approved version.',
      409,
    );
  return {
    narrative: extracted.prd,
    dispositions: extracted.dispositions,
    policy: inputPolicy,
    digest: w.userInput.digest,
    obligations: extracted.atoms.filter(a => reqs.includes(a.requirement)),
  };
}
function effectiveDigest(
  w: Workflow,
  {atoms, dispositions}: ReturnType<typeof extractAtoms>,
) {
  return sha256Canonical({source: w.userInput?.digest, atoms, dispositions});
}
export function traceInputs(
  w: Workflow,
  docs: readonly Document[],
  stage: Stage,
  run?: Result,
) {
  const get = (name: string) =>
    docs.find(d => d.file === 'docs/changes/' + w.changeId + '/' + name)
      ?.content ?? '';
  const extracted = extractAtoms(w, get('prd.md'));
  const {issues, atoms, dispositions, prd, lines, counted} = extracted;
  // A malformed subcondition can shift the U identifiers on its own source line.
  const invalidRows = new Set(
    issues.filter(i => i.code === 'ATOM_SCHEMA').map(i => i.source),
  );
  const specs = docs.filter(
    d =>
      d.file.startsWith('docs/changes/' + w.changeId + '/') &&
      d.file.endsWith('/spec.md'),
  );
  const ids = w.requirements.map(r => r.reqId);
  const issue = (
    code: string,
    source: string,
    target: string,
    detail: string,
  ) => issues.push({code, source, target, detail});
  if (new Set(ids).size !== ids.length)
    issue(
      'DUPLICATE_REQUIREMENT',
      'registry',
      'prd.md',
      'Duplicate registered requirement',
    );
  const requirements = ids.map(id => {
    const links = specs.filter(d => contains(d.content, id)).map(d => d.file);
    if (!contains(prd, id))
      issue(
        'MISSING_PRD',
        id,
        'prd.md',
        'Missing narrative requirement outside source-map.',
      );
    if (!links.length)
      issue(
        'MISSING_SPEC',
        id,
        'spec.md',
        'Missing modular specification reference.',
      );
    return {
      id,
      prd: contains(prd, id),
      specs: links,
      design: contains(get('design.md'), id),
    };
  });
  const tasks =
    stage === 'spec'
      ? []
      : parseTasksMarkdown(get('tasks.md'), w.changeId).tasks.filter(t =>
          docs.some(d =>
            d.file.endsWith(
              '/' +
                (t.specFile ||
                  'tasks/' +
                    (/^T/i.test(t.id) ? t.id : 'Task-' + t.id) +
                    '.md'),
            ),
          ),
        );
  let plan: ReturnType<typeof readAcceptancePlan> | undefined;
  if (stage === 'tasks_and_test') {
    if (!w.acceptancePlan)
      issue(
        'MISSING_TEST_PLAN',
        'test.md',
        'test.md',
        'Register the QA-authored acceptance-plan.',
      );
    else
      try {
        plan = readAcceptancePlan(w.acceptancePlan, ids);
      } catch (e) {
        issue('INVALID_TEST_PLAN', 'test.md', 'test.md', String(e));
      }
  }
  const criteria = issues.some(i => i.code === 'SOURCE_MAP')
    ? []
    : (plan?.criteria ?? []);
  const suites = [...(plan?.suites ?? [])];
  for (const c of criteria) {
    const refs = c.sourceIds ?? [];
    if (
      !refs.length ||
      new Set(refs).size !== refs.length ||
      refs.some(
        ref =>
          !invalidRows.has(ref.replace(/^U(\d+\.\d+)\.\d+$/, 'S$1')) &&
          !atoms.some(
            a =>
              a.requirement === c.requirementId &&
              (a.id === ref || a.source === ref),
          ),
      )
    )
      issue(
        'INVALID_SOURCE_LINK',
        c.id,
        'test.md',
        'Use sourceIds for the same registered requirement: ' + c.requirementId,
      );
  }
  const rows = atoms.map(a => {
    const req = requirements.find(r => r.id === a.requirement)!;
    const assigned = tasks.filter(t => t.reqIds.includes(req.id));
    const stable = !invalidRows.has(a.source);
    const checks = criteria.filter(
      c =>
        stable &&
        c.requirementId === req.id &&
        c.required &&
        assigned.some(t => t.id === c.taskId) &&
        c.sourceIds?.some(id => id === a.source || id === a.id),
    );
    const required = ['must', 'prohibit'].includes(a.modality);
    const cases = checks.flatMap(c =>
      suites.flatMap(([key, s]) =>
        Object.hasOwn(s.acceptanceCases, c.id)
          ? [
              {
                key,
                id: c.id,
                task: c.taskId,
                test: s.acceptanceCases[c.id],
                framework: s.framework,
                level: s.level,
                files: s.files,
              },
            ]
          : [],
      ),
    );
    if (required && stage !== 'spec') {
      if (!assigned.length)
        issue(
          'NO_TASK',
          a.id,
          'tasks.md',
          'Bind ' + req.id + ' to a task and its task card.',
        );
      if (stable && !cases.length)
        issue(
          'NO_ASSERTION',
          a.id,
          'test.md',
          'Missing required executable assertion for ' +
            a.source +
            ' ' +
            req.id,
        );
    }
    const outcomes = cases.map(
      c =>
        run?.reports.find(
          r =>
            r.key === c.key &&
            r.testDigest &&
            Object.hasOwn(r.report.acceptance, c.id),
        )?.report,
    );
    const tested =
      !!cases.length &&
      outcomes.every(
        (r, i) =>
          r && ['passed', 'failed'].includes(r.acceptance[cases[i]!.id]!),
      );
    const passed =
      tested &&
      outcomes.every(
        (r, i) =>
          r?.passed === true &&
          !r.timedOut &&
          r.exitCode === 0 &&
          r.acceptance[cases[i]!.id] === 'passed',
      );
    return {
      ...a,
      required,
      prd: req.prd,
      specs: req.specs,
      design: req.design,
      tasks: assigned.map(t => t.id),
      files: [...new Set(assigned.flatMap(t => t.scope ?? []))],
      criteria: checks.map(c => c.id),
      cases,
      tested,
      passed,
      evidence: tested ? run?.id : undefined,
      revision: tested ? run?.revision : undefined,
    };
  });
  const mandatory = rows.filter(r => r.required);
  const coverage = {
    input: ratio(lines, l => counted.has(l.id)),
    requirement: ratio(rows, r => r.prd),
    specification: ratio(requirements, r => r.specs.length > 0),
    tasks: ratio(
      requirements,
      r => r.specs.length > 0 && tasks.some(t => t.reqIds.includes(r.id)),
    ),
    criteria: ratio(mandatory, r => r.criteria.length > 0),
    planned: ratio(mandatory, r => r.cases.length > 0),
    verified: ratio(mandatory, r => r.passed),
  };
  const digest = effectiveDigest(w, extracted);
  return {rows, coverage, dispositions, issues, digest};
}
export function requireTrace(
  w: Workflow,
  docs: readonly Document[],
  stage: Stage,
  run?: Result,
) {
  if (!w.userInput) return;
  const trace = traceInputs(w, docs, stage, run);
  if (w.freezeManifest && w.freezeManifest.effectiveDigest !== trace.digest)
    trace.issues.push({
      code: 'STALE_SOURCE',
      source: 'source-map',
      target: 'prd.md',
      detail: 'Approved obligations changed.',
    });
  if (
    run &&
    (!w.freezeManifest ||
      (run.decision !== undefined && run.decision !== 'PASS') ||
      !run.revision ||
      !run.tree ||
      trace.rows.some(r => r.required && !r.passed))
  )
    trace.issues.push({
      code: 'UNVERIFIED',
      source: 'candidate',
      target: 'test.md',
      detail: 'Missing current execution evidence.',
    });
  if (trace.issues.length) {
    const diagnostic = {
      errorCode: 'REQUIREMENT_TRACE',
      issues: groupSourceIssues(trace.issues).slice(0, 15),
      count: trace.issues.length,
      recoverable: true,
      suggestedRepair:
        'Repair only affected clauses and their references. Preserve earlier valid user decisions.',
    };
    throw new ForgeError(
      'CONFLICT',
      JSON.stringify(diagnostic),
      409,
      diagnostic,
    );
  }
  return trace;
}
export function traceTable(w: Workflow, trace: ReturnType<typeof traceInputs>) {
  return [
    '## Requirement traceability',
    'Source SHA-256 ' + w.userInput!.digest,
    'Effective obligations SHA-256 ' + trace.digest,
    'Coverage counts structural links. Passing tests and independent acceptance require separate current receipts.',
    ...(trace.rows.find(r => r.revision)
      ? ['Candidate ' + trace.rows.find(r => r.revision)?.revision]
      : []),
    '| Atom | Source | Mode | Requirement | Spec | Tasks | Files in scope | Checks | Evidence |',
    '|---|---|---|---|---|---|---|---|---|',
    ...trace.rows.map(r =>
      [
        '',
        r.id,
        r.source,
        r.modality,
        r.requirement,
        r.specs.join(', '),
        r.tasks.join(', '),
        r.files.map(f => f.replaceAll('|', '%7C')).join(', '),
        r.criteria.join(', '),
        r.evidence ? (r.passed ? 'PASS ' : 'FAIL ') + r.evidence : 'unverified',
        '',
      ].join(' | '),
    ),
    ...trace.dispositions.map(
      d =>
        '- ' +
        d.source +
        ' ' +
        d.status +
        (d.decision ? ' by ' + d.decision : ''),
    ),
    ...Object.entries(trace.coverage).map(
      ([name, v]) => '- ' + name + ' ' + v.covered + '/' + v.total,
    ),
  ].join('\n');
}
