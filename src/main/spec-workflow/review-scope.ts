import type {
  RequirementSpecWorkflow,
  SpecCritiqueFinding,
  SpecReviewRound,
} from '../../shared/spec-workflow.ts';
import {basename} from 'node:path';
import {critiqueFields} from '../../shared/spec-workflow.ts';
import type {
  DocAnnotationVote,
  DocReviewAnnotation,
} from '../../shared/doc-review-annotations.ts';
import {sha256Text} from '../core/canonical-json.ts';
import {ForgeError} from '../../shared/errors.ts';
import {
  existingVerificationScripts,
  isSpecificationFile,
  reviewDocuments,
} from './change-package-documents.ts';
import {
  currentReviewVotes,
  extractLineRangeFromAnchor,
  reviewBotByRole,
} from './doc-review-annotations.ts';
import {mentionsFile} from './local-task-files.ts';
import {
  declaredScripts,
  formalBootstrap,
  plannedSources,
  scriptContract,
} from './initial-verification.ts';
import {
  parseTasksMarkdown,
  plannedTaskSteps,
  taskCardFile,
} from '../orchestration/spec-task-graph.ts';
import type {QualityExecution} from '../../shared/quality-acceptance.ts';
import {readAcceptancePlan} from '../verification/testing/acceptance-plan.ts';

export function findingFile(changeId: string, finding: SpecCritiqueFinding) {
  const target = (finding.targetDoc || 'prd.md')
    .trim()
    .split('#')[0]!
    .replaceAll('\\', '/');
  return target.startsWith('docs/')
    ? target
    : 'docs/changes/' + changeId + '/' + target;
}

export function taskFindingScope(
  wf: RequirementSpecWorkflow,
  finding: SpecCritiqueFinding,
): {file: string; requirement?: string; script?: string} {
  const file = findingFile(wf.changeId, finding);
  const contract = finding.contract;
  const scope = {file, requirement: contract?.requirement};
  if (
    file !== 'docs/changes/' + wf.changeId + '/test.md' ||
    contract?.category !== 'test' ||
    !contract.requirement ||
    !/#L[1-9]\d*(?:-L?[1-9]\d*)?$/i.test(finding.targetDoc) ||
    !/(?:^|[^\w-])--(?:out|site-out)\b|\.isolated[/\\]/i.test(contract.evidence)
  )
    return scope;

  const round = wf.reviewRounds.find(r => r.round === finding.round);
  if (
    round?.reviewStage !== 'tasks_and_test' ||
    !round.replies.some(
      reply => reply.botId === finding.authorBotId && reply.status !== 'failed',
    )
  )
    return scope;
  const lines = round.baseline
    ?.find(d => d.file === file)
    ?.content.split(/\r?\n/);
  const {lineStart, lineEnd} = extractLineRangeFromAnchor(finding.targetDoc);
  if (!lines || lineEnd > lines.length) return scope;
  const cited = lines.slice(lineStart - 1, lineEnd).join('\n');
  const scripts = existingVerificationScripts(wf.workspacePath, cited);
  if (scripts.length !== 1) return scope;
  const script = scripts[0]!;
  return mentionsFile(contract.evidence, script) ||
    mentionsFile(contract.evidence, basename(script))
    ? {...scope, script}
    : scope;
}

type Snapshot = NonNullable<SpecReviewRound['baseline']>;

function quotedEvidence(text: string) {
  return [...text.matchAll(/[“"`]([^”"`\r\n]{8,240})[”"`]/gu)].map(m => m[1]!);
}

// Textual overlap guides the author only. It cannot close a finding or veto a vote.
export function retainedReviewClause(
  wf: RequirementSpecWorkflow,
  finding: SpecCritiqueFinding,
  alignment: string,
  documents: Snapshot,
) {
  const round = wf.reviewRounds.at(-1);
  const source = findingFile(wf.changeId, finding);
  const contract = finding.contract;
  const edit = round?.authorEdits?.[source];
  if (
    !contract?.requirement ||
    !round?.baseline ||
    !round.panelComplete ||
    finding.round !== round.round ||
    !edit ||
    (edit.requestedFindings?.length &&
      !edit.requestedFindings.includes(finding.id)) ||
    !/\/(?:spec|design)\.md$/.test(source) ||
    !/#L[1-9]\d*(?:-L?[1-9]\d*)?$/.test(finding.targetDoc)
  )
    return;
  const before = round.baseline.find(d => d.file === source);
  const after = documents.find(d => d.file === source);
  if (!before || !after || edit.digest !== sha256Text(after.content)) return;
  const {lineStart, lineEnd} = extractLineRangeFromAnchor(finding.targetDoc);
  const lines = before.content.split(/\r?\n/);
  if (lineEnd > lines.length) return;
  const cited = lines.slice(lineStart - 1, lineEnd).join('\n');
  const terms = (text: string, pattern: RegExp) =>
    [...new Set(Array.from(text.matchAll(pattern), m => m[1] ?? m[0]))].filter(
      term => cited.includes(term),
    );
  const normalize = (text: string) =>
    text
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s\p{P}]/gu, '');
  const normalized = normalize(after.content);
  const removed = terms(
    contract.evidence,
    /(?=(\p{Script=Han}{4}))|\b[a-z]{6,}\b/giu,
  ).filter(term => !normalized.includes(normalize(term)));
  if (!removed.length) return;
  const retained = terms(
    alignment,
    /(?=(\p{Script=Han}{2}))|\b[a-z]{4,}\b/giu,
  ).filter(
    term =>
      contract.evidence.includes(term) &&
      after.content.includes(term) &&
      !removed.some(old => old.includes(term)),
  );
  if (!retained.length) return;
  const counterpart = source.endsWith('/design.md') ? '/spec.md' : '/design.md';
  const matches = round.baseline.filter(
    d =>
      d.file.endsWith(counterpart) &&
      !round.authorEdits?.[d.file] &&
      d.content.match(/\bREQ-\d+\b/g)?.includes(contract.requirement) &&
      documents.some(
        current => current.file === d.file && current.content === d.content,
      ) &&
      d.content
        .split(/\r?\n/)
        .some(
          line =>
            !/旧版|示例|反例|弃用|已废弃|不得|禁止|\b(?:not|deprecated|example|legacy)\b/i.test(
              line,
            ) &&
            removed.some(term => line.includes(term)) &&
            retained.some(term => line.includes(term)),
        ),
  );
  if (matches.length === 1) return matches[0]!.file;
}

export function changedRepairTarget(
  wf: RequirementSpecWorkflow,
  item: DocReviewAnnotation,
  votes: readonly DocAnnotationVote[],
  baseline: Snapshot,
  findings: readonly SpecCritiqueFinding[],
) {
  const last = wf.reviewRounds.at(-1);
  const source = item.filePath;
  const before = last?.baseline?.find(d => d.file === source)?.content;
  const after = baseline.find(d => d.file === source)?.content;
  const [category, requirement] = critiqueFields(item.claim);
  const technical = ['technical', 'test', 'verification', 'boundary', 'risk'];
  if (
    !last?.panelComplete ||
    last.outcome !== 'changes_requested' ||
    last.diagnostics?.missing.length ||
    last.diagnostics?.invalid.length ||
    !before ||
    !after ||
    last.authorEdits?.[source]?.digest !== sha256Text(after) ||
    !category ||
    !technical.includes(category) ||
    !requirement ||
    !wf.requirements.some(r => r.reqId === requirement) ||
    item.severity !== 'blocking' ||
    item.requiredRoles.some(r => r === 'human' || r === 'chief') ||
    [...item.votes, ...votes].some(
      v => v.role === 'human' || v.stance === 'disagree',
    )
  )
    return;
  const previous = currentReviewVotes(wf, item).find(
    v => v.actorId === reviewBotByRole.critic && v.stance === 'revise',
  );
  const confirmation = votes.find(
    v => v.actorId === reviewBotByRole.critic && v.stance === 'agree',
  );
  if (!previous || !confirmation?.quote || !after.includes(confirmation.quote))
    return;
  // The rejected text itself must have disappeared, even when the vote cites a different clause.
  const normalized = (text: string) =>
    text
      .normalize('NFKC')
      .replace(/(?:CRIT-R\d+-\d+|ANN-[\da-f]+)|[\s\p{P}]/giu, '');
  const current = normalized(after);
  const removed = [previous.quote, ...quotedEvidence(previous.note)].some(
    q =>
      q &&
      q.length >= 8 &&
      before.includes(q) &&
      !current.includes(normalized(q)),
  );
  if (!removed) return;
  const blockers = findings.filter(f => f.severity === 'blocking');
  const cited = blockers.find(f => f.authorBotId === reviewBotByRole.critic);
  if (!cited?.contract || !/#L[1-9]\d*(?:-L?[1-9]\d*)?$/.test(cited.targetDoc))
    return;
  const file = findingFile(wf.changeId, cited);
  const prefix = 'docs/changes/' + wf.changeId + '/';
  const target = baseline.find(d => d.file === file)?.content;
  if (
    !target ||
    file === source ||
    !file.startsWith(prefix) ||
    isSpecificationFile(file, prefix) !== (last.reviewStage === 'spec') ||
    last.baseline?.find(d => d.file === file)?.content !== target ||
    blockers.some(
      f =>
        !f.contract ||
        !technical.includes(f.contract.category) ||
        f.contract.requirement !== requirement ||
        findingFile(wf.changeId, f) !== file ||
        /\bVETO\b/i.test(f.summary),
    ) ||
    !votes.some(
      v =>
        v.stance === 'revise' &&
        item.requiredRoles.includes(v.role) &&
        mentionsFile(v.note, basename(file)),
    ) ||
    wf.critiqueFindings.some(
      f =>
        f.severity === 'blocking' &&
        findingFile(wf.changeId, f) === file &&
        critiqueFields(f.summary)[1] === requirement,
    ) ||
    wf.reviewRounds.some(
      r => r.diagnostics?.repairTarget?.annotationId === item.id,
    )
  )
    return;
  const {lineStart, lineEnd} = extractLineRangeFromAnchor(cited.targetDoc);
  const line = target.split(/\r?\n/)[lineStart - 1];
  if (
    !line ||
    lineStart !== lineEnd ||
    ![cited.contract.evidence, ...quotedEvidence(cited.contract.evidence)].some(
      q =>
        q.length >= 8 &&
        line.includes(q) &&
        target.indexOf(q) === target.lastIndexOf(q),
    )
  )
    return;
  return {
    annotationId: item.id,
    requirement,
    source,
    file,
    line: lineStart,
    findingId: cited.id,
  };
}

// Only a unique inline declaration can prove that another copy is stale.
function declarations(text: string) {
  const result = new Map<string, string | null>();
  for (const m of text.matchAll(
    /`(([a-zA-Z_$][\w.$]{0,100})[ \t]*\((?![ \t]*[\d'"])[^()`\r\n]{0,200}\)(?:[ \t]*(?:->|=>|:)[ \t]*[^`\r\n]{1,160})?)`/g,
  )) {
    const prefix = text.slice(Math.max(0, m.index - 64), m.index);
    if (
      /(?:反例|旧(?:版|签名|接口|写法)|弃用|不得(?:调用|使用)?|\b(?:deprecated(?: example)?|legacy|counterexample|do not (?:call|use)))[:： \t]*$/i.test(
        prefix,
      )
    )
      continue;
    const name = m[2]!;
    const value = m[1]!
      .replace(/[ \t]*([(){},:=])[ \t]*/g, '$1')
      .replace(/[ \t]*->\s*/g, '->');
    if (result.has(name) && result.get(name) !== value) result.set(name, null);
    else result.set(name, value);
  }
  return result;
}

function publishedInterfaces(content: string) {
  const modules = new Map<string, string | null>();
  let column = -1;
  let fenced = false;
  for (const line of content.split(/\r?\n/)) {
    if (/^\s*(?:\x60{3}|~~~)/.test(line)) fenced = !fenced;
    if (fenced || !/^\s*\|/.test(line)) {
      column = -1;
      continue;
    }
    const cells = line.trim().split('|');
    if (
      /模块|文件|\b(?:module|file)\b/i.test(cells[1]!) &&
      !cells[1]!.includes('\x60')
    ) {
      column = cells.findIndex(
        cell =>
          /必须导出|对外(?:接口|连接点)|公共接口|\b(?:public api|exports)\b/i.test(
            cell,
          ) && !/示例|部分|可选|example|partial|optional/i.test(cell),
      );
      continue;
    }
    const path = /^\s*\x60([\w.-]+(?:\/[\w.-]+)*\.\w+)\x60\s*$/.exec(
      cells[1]!,
    )?.[1];
    const cell = cells[column];
    if (!path || !cell || /示例|例如|可选|example|optional/i.test(cell))
      continue;
    const names = [...declarations(cell)]
      .filter(([, value]) => value)
      .map(([name]) => name);
    if (names.length)
      modules.set(
        'exports:' + path,
        modules.has('exports:' + path)
          ? null
          : path + ' exports ' + names.sort().join(', '),
      );
  }
  return modules;
}

// A new isolation rule and a retained singleton assumption must refer to the same reviewed risk.
function rejectedSingleton(impact: string, previous: string, current: string) {
  const resource = /(?:单一|\bsingle\b)\s*([A-Z][A-Z0-9_]+ [a-z][\w-]*)\b/.exec(
    impact,
  )?.[1];
  if (!resource) return;
  const noun = resource.split(' ')[1]!;
  const isolation = current.split(/[。\n]/).find(line => {
    const [use, ban] = line.split(/不得|禁止|\bmust not\b/i);
    return (
      use &&
      ban &&
      /\bper-[a-z]+\b/i.test(use) &&
      /\bshared\b|共享/i.test(ban) &&
      [use, ban].every(part => part.match(/[\w-]+/g)?.includes(noun))
    );
  });
  if (!isolation || previous.includes(isolation)) return;
  return (content: string) =>
    content.split(/\r?\n/).findIndex(line =>
      line.split(/[。；;]/).some(clause => {
        const idx = clause.indexOf(resource);
        if (idx < 0 || !/\[assumption\]/i.test(clause)) return false;
        return (
          /(?:单一|\bsingle\b)[^，,。]{0,32}$/i.test(clause.slice(0, idx)) &&
          !/不|未|弃用|旧版|反例|每|各|\b(?:per|not|never|deprecated|legacy|each)\b/i.test(
            clause,
          )
        );
      }),
    );
}

function retiredDeclarations(
  rounds: RequirementSpecWorkflow['reviewRounds'],
  signatures: typeof declarations,
) {
  const approved = rounds.filter(r => r.reviewStage === 'spec').at(-1);
  if (approved?.outcome !== 'approved' || !approved.baseline) return [];
  const latest = new Map(
    approved.baseline.map(d => [d.file, signatures(d.content)]),
  );
  const retired = new Map<
    string,
    {
      before: Snapshot[number];
      evidence: Map<string, string>;
      replacement: string;
      findingId: undefined;
    }
  >();
  for (const r of rounds) {
    if (
      r.round >= approved.round ||
      r.reviewStage !== 'spec' ||
      r.requirementDigest !== approved.requirementDigest
    )
      continue;
    const pairs = new Map<string, string>();
    for (const before of r.baseline ?? []) {
      const current = latest.get(before.file);
      if (!current || !/(?:\/design|\/spec)\.md$/.test(before.file)) continue;
      for (const [name, old] of signatures(before.content)) {
        const replacement = current.get(name);
        if (!old || !replacement || replacement === old) continue;
        // The two upstream documents must agree both before and after approval.
        if (pairs.get(old) === replacement)
          retired.set(old, {
            before,
            evidence: new Map([[name, old]]),
            replacement,
            findingId: undefined,
          });
        pairs.set(old, replacement);
      }
    }
  }
  return [...retired.values()];
}

export function staleContracts(
  wf: RequirementSpecWorkflow,
  documents?: Snapshot,
  candidate?: Snapshot[number],
) {
  if (wf.freezeManifest) return [];
  const prefix = 'docs/changes/' + wf.changeId + '/';
  const cache = new Map<string, ReturnType<typeof declarations>>();
  const signatures = (content: string, file = '') => {
    const upstream = /\/(?:spec|design)\.md$/.test(file);
    const key = (upstream ? 'contract:' : 'inline:') + content;
    const known = cache.get(key);
    if (known) return known;
    const values = declarations(content);
    if (upstream) {
      for (const [key, value] of publishedInterfaces(content))
        values.set(key, value);
      const plan = plannedSources(content);
      if (plan) values.set('source-files', 'source files ' + plan.join(', '));
    }
    if (upstream && content.includes('test:')) {
      for (const [name, commands] of declaredScripts(file, content)) {
        if (
          commands.size !== 1 ||
          !['start', 'dev', 'build', 'test', 'test:unit', 'test:e2e'].includes(
            name,
          )
        )
          continue;
        const label = 'scripts.' + name;
        values.set('manifest:' + name, label + ' = ' + [...commands][0]);
      }
    }
    cache.set(key, values);
    return values;
  };
  const cited = wf.critiqueFindings.flatMap(f => {
    if (f.severity !== 'blocking' || !f.contract) return [];
    const source = findingFile(wf.changeId, f);
    const before = wf.reviewRounds
      .find(r => r.round === f.round)
      ?.baseline?.find(d => d.file === source);
    const evidence = signatures(f.contract.evidence);
    return before && evidence.size ? [{before, evidence, findingId: f.id}] : [];
  });
  const shared = wf.reviewRounds.at(-1)?.baseline ?? [];
  const declarationsBefore = [
    ...cited,
    ...(!candidate || !isSpecificationFile(candidate.file, prefix)
      ? retiredDeclarations(wf.reviewRounds, signatures)
      : []),
    ...shared.map(before => ({
      before,
      evidence: undefined,
      findingId: undefined,
    })),
  ];
  const eligible = (file: string) =>
    file.startsWith(prefix) &&
    /^(?:design|spec|specs\/[\w-]+\/spec|tasks|tasks\/[\w.-]+|test)\.md$/.test(
      file.slice(prefix.length),
    );
  const changed = (before: string, after: string) => {
    const parts = (s: string) =>
      s.replace(/\([a-zA-Z_$]\w*\)/, '(_)').split(/\)(?:->|=>|:)/);
    const [args, result] = parts(before);
    const [newArgs, newResult] = parts(after);
    return (
      args!.replace(/\)$/, '') !== newArgs!.replace(/\)$/, '') ||
      !!(result && newResult && result !== newResult)
    );
  };
  const stale = [];
  const seen = new Set<string>();
  const manifests = new Map<string, ReturnType<typeof declaredScripts>>();
  if (!candidate && formalBootstrap(wf)) {
    documents ??= reviewDocuments(wf);
    for (const {file, content} of documents) {
      if (!eligible(file) || !/\/(?:design|spec)\.md$/.test(file)) continue;
      const {commands, issue} = scriptContract(file, content);
      if (issue) stale.push({file, source: file, findingId: undefined, issue});
      else if (commands.has('test:unit') && commands.has('test:e2e'))
        manifests.set(file, commands);
    }
  }
  for (const f of wf.critiqueFindings) {
    if (f.severity !== 'blocking' || f.contract?.category !== 'risk') continue;
    const source = findingFile(wf.changeId, f);
    const baseline = wf.reviewRounds.find(r => r.round === f.round)?.baseline;
    const before = baseline?.find(d => d.file === source);
    if (!before || !eligible(source) || !isSpecificationFile(source, prefix))
      continue;
    documents ??= reviewDocuments(wf);
    const now =
      candidate?.file === source
        ? candidate
        : documents.find(d => d.file === source);
    if (!now || before.content === now.content) continue;
    const locate = rejectedSingleton(
      f.contract.impact,
      before.content,
      now.content,
    );
    if (!locate) continue;
    for (const target of candidate ? [candidate] : documents) {
      if (!eligible(target.file) || !isSpecificationFile(target.file, prefix))
        continue;
      const prior = baseline?.find(d => d.file === target.file);
      const line = locate(target.content);
      if (line < 0 || !prior || locate(prior.content) < 0) continue;
      const key = target.file + ':' + line;
      if (seen.has(key)) continue;
      seen.add(key);
      stale.push({
        file: target.file,
        source,
        findingId: f.id,
        issue:
          'STALE_CONTRACT ' +
          target.file +
          '#L' +
          (line + 1) +
          ' retains a single resource in [assumption] despite the isolation requirement in ' +
          source +
          '. Clarify its scope or reconcile it with the current contract. Reviewed impact: ' +
          f.contract.impact.slice(0, 240),
      });
    }
  }
  for (const item of declarationsBefore) {
    const {before, evidence, findingId} = item;
    const replacement = 'replacement' in item ? item.replacement : undefined;
    const source = before.file;
    if (
      candidate?.file === source ||
      !eligible(source) ||
      (!before.content.includes('`') && !/\/(?:spec|design)\.md$/.test(source))
    )
      continue;
    documents ??= reviewDocuments(wf);
    const current = documents.find(d => d.file === source);
    if (!current || before.content === current.content) continue;
    for (const [name, old] of signatures(before.content, source)) {
      if (!old || (evidence && evidence.get(name) !== old)) continue;
      const after = signatures(current.content, source).get(name);
      if (
        !after ||
        (replacement && replacement !== after) ||
        !changed(old, after)
      )
        continue;
      for (const d of candidate ? [candidate] : documents) {
        if (
          d.file === source ||
          !eligible(d.file) ||
          (name === 'source-files' &&
            source.endsWith('/design.md') === d.file.endsWith('/design.md')) ||
          (isSpecificationFile(d.file, prefix) &&
            (replacement || !isSpecificationFile(source, prefix))) ||
          signatures(d.content, d.file).get(name) !== old
        )
          continue;
        // Without a cited declaration the previous snapshot must prove both copies agreed.
        if (!evidence) {
          const partner = shared.find(p => p.file === d.file);
          if (!partner || signatures(partner.content, d.file).get(name) !== old)
            continue;
        }
        const key = d.file + ':' + old;
        if (seen.has(key)) continue;
        seen.add(key);
        stale.push({
          file: d.file,
          source,
          findingId,
          issue:
            `STALE_CONTRACT ${d.file} still declares ${old}. ${source} now declares ${after}. ` +
            (name.startsWith('manifest:') || name === 'source-files'
              ? 'Reconcile the scripts, delivered files and their test owners before review. Preserve the required assertions.'
              : 'Have the responsible author reconcile the declaration, callers, failure cases and tests before independent review.'),
        });
      }
    }
  }
  const design = prefix + 'design.md';
  const canonical = manifests.get(design);
  if (canonical && !stale.some(c => isSpecificationFile(c.file, prefix))) {
    for (const [file, commands] of manifests) {
      if (file === design) continue;
      for (const [name, values] of commands) {
        const other = canonical.get(name);
        if (
          values.size !== 1 ||
          other?.size !== 1 ||
          other.has([...values][0]!)
        )
          continue;
        stale.push({
          file,
          source: design,
          findingId: undefined,
          issue:
            'STALE_CONTRACT scripts.' +
            name +
            ' differs between ' +
            file +
            ' (' +
            [...values][0] +
            ') and ' +
            design +
            ' (' +
            [...other][0] +
            '). Reconcile both declarations against the original requirements and preserve every required check before review.',
        });
      }
    }
  }
  return stale;
}

export function reviewScope(
  last: SpecReviewRound | undefined,
  stage: SpecReviewRound['reviewStage'],
  docs: Snapshot,
  request: string,
  acceptance?: string,
) {
  const before = last?.baseline ?? [];
  const references = new Map(docs.map(d => [d.file, declarations(d.content)]));
  const lines = (content: string | undefined) =>
    content
      ?.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, header =>
        header.replace(
          /^updated_at:[ \t]*\d{4}-\d{2}-\d{2}T[\d:.+-]+Z?[ \t]*\r?$/m,
          'updated_at:',
        ),
      )
      .split(/\r?\n/) ?? [];
  const changes = [];
  let size = 0,
    total = 0;
  for (const file of new Set([...before, ...docs].map(d => d.file))) {
    const old = lines(before.find(d => d.file === file)?.content);
    const next = lines(docs.find(d => d.file === file)?.content);
    total += Math.max(old.length, next.length);
    let i = 0,
      end = 0;
    while (i < old.length && old[i] === next[i]) i++;
    if (i === old.length && i === next.length) continue;
    while (
      end < Math.min(old.length, next.length) - i &&
      old[old.length - 1 - end] === next[next.length - 1 - end]
    )
      end++;
    const removed = old.slice(i, old.length - end),
      added = next.slice(i, next.length - end);
    size += Math.max(removed.length, added.length);
    const ids = [
      ...new Set(
        [...removed, ...added]
          .join(' ')
          .match(/\b(?:REQ-[\w.-]+|T\d[\w.-]*)/g) ?? [],
      ),
    ];
    const symbols = [...declarations([...removed, ...added].join('\n')).keys()];
    changes.push({
      file,
      line: i + 1,
      removed,
      added,
      ids,
      affected: docs
        .filter(
          d =>
            ids.some(id => d.content.includes(id)) ||
            symbols.some(symbol => references.get(d.file)?.has(symbol)),
        )
        .map(d => d.file),
    });
  }
  const focused =
    !!last &&
    !!before.length &&
    last.reviewStage === stage &&
    last.requirementDigest === request &&
    last.acceptanceDigest === acceptance &&
    last.outcome !== 'approved' &&
    size <= total / 2 &&
    !changes.some(c =>
      /\b(?:BREAKING CHANGE|incompatible migration)\b/i.test(c.added.join(' ')),
    );
  return {focused, changes};
}

export function reviewRoles(category: string | undefined) {
  switch (category) {
    case 'business':
      return ['pm', 'critic'] as const;
    case 'technical':
    case 'boundary':
      return ['critic'] as const;
    case 'verification':
    case 'test':
      return ['qa', 'critic'] as const;
    case 'risk':
      return ['pm', 'architect', 'qa', 'critic'] as const;
  }
}

export function requiredBindingRows(
  findings: readonly SpecCritiqueFinding[],
  docs: Snapshot,
) {
  const required = findings.filter(f => f.severity === 'required');
  if (!required.length) return [];
  const plan = docs.find(d => d.file.endsWith('/tasks.md'))?.content ?? '';
  const tasks = parseTasksMarkdown(plan).tasks;
  const steps = plan.split(/\r?\n/);
  const tokens = (line: string) =>
    line
      .replace(/[*\x60|，；：、。()（）]/g, ' ')
      .split(/\s+/)
      .map(v => v.replace(/^Task-(?=\d)/i, ''));
  let inPlan = false;
  const tests = (docs.find(d => d.file.endsWith('/test.md'))?.content ?? '')
    .split('\n')
    .map((text, i) => {
      if (text.trim() === '\x60\x60\x60acceptance-plan') inPlan = true;
      if (text.trim() === '\x60\x60\x60') inPlan = false;
      return {line: i + 1, text, fields: new Set(tokens(text)), inPlan};
    });
  return required.map(f => {
    const c = f.contract;
    const task = tasks.find(t =>
      docs.some(
        d =>
          d.file.endsWith('/' + taskCardFile(t.id, t.specFile)) &&
          tokens(d.content).includes(f.id),
      ),
    );
    const mentions = tests.filter(r => r.fields.has(f.id));
    const references = mentions
      .filter(
        ({fields}) =>
          fields.has(c?.requirement ?? '') && fields.has(task?.id ?? ''),
      )
      .map(({text, line, inPlan}) => ({
        line,
        acs: [...new Set(text.match(/\bAC-[\w.-]+/g) ?? [])],
        ...(inPlan ? {inPlan: true} : {}),
      }));
    // Preserve the original lookup for existing signed plans and receipts.
    const test = references[0]?.acs[0];
    const assigned =
      c &&
      task?.owner &&
      (task.owner === c.owner ||
        ['qa-visual-verifier', 'QA 验收 Bot'].includes(c.owner)) &&
      task.reqIds.includes(c.requirement);
    const planned =
      !task && c
        ? tasks.filter(
            t =>
              !t.checked &&
              t.reqIds.includes(c.requirement) &&
              plannedTaskSteps(steps, t).some(step =>
                tokens(step).includes(f.id),
              ),
          )
        : [];
    return {
      id: f.id,
      task: task?.id,
      repairFile:
        planned.length === 1
          ? taskCardFile(planned[0]!.id, planned[0]!.specFile)
          : 'tasks.md',
      requirement: c?.requirement,
      owner: c?.owner,
      assigned: !!assigned,
      references,
      misplaced: references.length ? [] : mentions.map(r => r.line),
      binding:
        assigned && test
          ? {
              id: f.id,
              task: task.id,
              implementer: task.owner,
              owner: c.owner,
              test,
            }
          : undefined,
    };
  });
}

export function requiredBindings(
  findings: readonly SpecCritiqueFinding[],
  docs: Snapshot,
) {
  return requiredBindingRows(findings, docs).map(
    ({id, owner, requirement, binding}) => {
      if (!binding)
        throw new ForgeError(
          'CONFLICT',
          id +
            ' requires implementation owner core-builder, responsible reviewer or builder ' +
            owner +
            ', linked task card and test.md row, e.g. AC-01 ' +
            id +
            ' ' +
            requirement +
            ' <task-id> <assertion>. Use a concrete AC identifier. Register it with revise(acceptancePlan) as required for this requirement and a real suite.',
          409,
        );
      return binding;
    },
  );
}

export function requiredAcceptance(w: RequirementSpecWorkflow, docs: Snapshot) {
  const bindings = requiredBindings(w.critiqueFindings, docs);
  if (!bindings.length) return bindings;
  if (!w.acceptancePlan)
    throw new ForgeError(
      'CONFLICT',
      'Use revise with acceptancePlan before Task + Test review. Map each linked AC to a required criterion for the same REQ-ID and exact suite acceptanceCases. UI requires Playwright. ' +
        JSON.stringify(bindings),
      409,
    );
  const plan = readAcceptancePlan(
    w.acceptancePlan,
    w.requirements.map(r => r.reqId),
  );
  for (const link of bindings) {
    const req = w.critiqueFindings.find(f => f.id === link.id)?.contract
      ?.requirement;
    if (
      !plan.criteria.some(
        c => c.required && c.id === link.test && c.requirementId === req,
      ) ||
      ![...plan.suites.values()].some(s =>
        Object.hasOwn(s.acceptanceCases, link.test),
      )
    )
      throw new ForgeError(
        'CONFLICT',
        link.id + ' needs required TestPilot criterion ' + link.test,
        409,
      );
  }
  return bindings;
}

export function verifyObligations(
  w: RequirementSpecWorkflow,
  docs: Snapshot,
  evidence: QualityExecution,
) {
  const bindings = requiredAcceptance(w, docs);
  if (!bindings.length) return w;
  if (
    !w.freezeManifest ||
    !w.integrity?.ok ||
    evidence.decision !== 'PASS' ||
    !evidence.revision ||
    !evidence.tree ||
    !(Date.parse(evidence.startedAt) >= Date.parse(w.freezeManifest.frozenAt))
  )
    throw new ForgeError(
      'CONFLICT',
      'REQUIRED needs passing current candidate evidence',
      409,
    );
  const critiqueFindings = w.critiqueFindings.map(f => {
    const link = bindings.find(b => b.id === f.id);
    if (!link) return f;
    const reports = evidence.reports.filter(r =>
      Object.hasOwn(r.report.acceptance, link.test),
    );
    if (
      !reports.length ||
      reports.some(
        ({report, testDigest}) =>
          !testDigest ||
          !report.passed ||
          report.exitCode !== 0 ||
          report.timedOut ||
          report.acceptance[link.test] !== 'passed',
      )
    )
      throw new ForgeError(
        'CONFLICT',
        'Missing regression receipt ' + link.test,
        409,
      );
    return {
      ...f,
      status: 'resolved' as const,
      delivery: {
        ...link,
        commit: evidence.revision,
        job: evidence.id,
        ranAt: evidence.finishedAt,
      },
      resolution:
        'TestPilot ' + evidence.id + ' ' + link.test + ' ' + evidence.tree,
    };
  });
  return {...w, critiqueFindings};
}
