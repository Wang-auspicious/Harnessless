import {createHash} from 'node:crypto';
import type {
  ReturnRegression,
  ReportRevision,
} from '../../../shared/quality-acceptance.ts';
import {sha256Canonical, sha256Text} from '../../core/canonical-json.ts';

interface BrowserCheck {
  browser: string;
  channel: string;
  started: string;
  finished: string;
  logDigest: string;
  cases: {id: string; actual: string}[];
}

export interface ReportEvidence {
  binding: string;
  suite: string;
  runs: BrowserCheck[];
}

let supplemental: ReportEvidence | undefined;

export interface VisualComparison {
  binding: string;
  source: {
    revision: string;
    tree: string;
    browser: string;
    started: string;
    finished: string;
    archive: string;
    logDigest: string;
  };
  images: {
    name: string;
    sha256: string;
    width: number;
    height: number;
    base64: string;
  }[];
}

let comparison: VisualComparison | undefined;

// Only a trusted host can supply a separate capture set. It never replaces TestPilot files.
export function registerVisualComparison(
  target: ReportRevision,
  source: VisualComparison['source'],
  images: VisualComparison['images'],
) {
  if (
    comparison ||
    !target.citationReview ||
    target.citationReview.comparison ||
    target.browserCheck ||
    source.revision !== target.revision ||
    source.tree !== target.tree ||
    !/^[a-f0-9]{64}$/.test(source.archive) ||
    !/^[a-f0-9]{64}$/.test(source.logDigest) ||
    !/^[\w .-]{2,64}$/.test(source.browser) ||
    !(Date.parse(source.finished) > Date.parse(source.started)) ||
    !images.length ||
    images.length > 12 ||
    new Set(images.map(img => img.name)).size !== images.length ||
    new Set(images.map(img => img.sha256)).size !== images.length ||
    images.reduce((n, img) => n + img.base64.length, 0) > 8 * 1024 * 1024
  )
    throw Error('Missing or mismatched visual comparison source.');
  for (const img of images) {
    const data = Buffer.from(img.base64, 'base64');
    if (
      !/^[\w-]{1,96}\.png$/.test(img.name) ||
      data.length < 33 ||
      data.toString('base64') !== img.base64 ||
      data.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452' ||
      data.readUInt32BE(16) !== img.width ||
      data.readUInt32BE(20) !== img.height ||
      img.width < 1 ||
      img.height < 1 ||
      img.width * img.height > 16000000 ||
      createHash('sha256').update(data).digest('hex') !== img.sha256
    )
      throw Error('Invalid visual comparison image.');
  }
  comparison = structuredClone({
    binding: sha256Canonical(target),
    source,
    images,
  });
}

export function visualComparison(
  target: ReportRevision,
  saved?: VisualComparison,
) {
  if (!target.citationReview || target.browserCheck) return;
  const {comparison: pin, ...original} = target.citationReview;
  const data = saved ?? comparison;
  if (
    !data ||
    data.binding !== sha256Canonical({...target, citationReview: original})
  )
    return;
  const actual = {images: data.images.length, digest: sha256Canonical(data)};
  if (pin && (pin.images !== actual.images || pin.digest !== actual.digest))
    return;
  return {pin: actual, data: structuredClone(data)};
}

// Only the embedding main process supplies independently captured logs. No paths or commands cross IPC.
export function registerReportObservation(
  target: ReportRevision,
  suite: string,
  logs: readonly {digest: string; raw: string}[],
) {
  if (
    supplemental ||
    target.browserCheck ||
    !/^[a-f0-9]{64}$/.test(suite) ||
    !logs.length ||
    logs.length > 4
  )
    throw Error('Invalid or duplicate report observation.');
  const runs = logs.map(({digest, raw}): BrowserCheck => {
    if (Buffer.byteLength(raw) > 256000 || sha256Text(raw) !== digest)
      throw Error('Changed browser observation.');
    const {
      channel,
      browser,
      revision,
      tree,
      started,
      finished,
      errors,
      cases,
      closed,
      suite: script,
    } = JSON.parse(raw);
    if (
      script !== suite ||
      revision !== target.revision ||
      tree !== target.tree ||
      typeof channel !== 'string' ||
      !/^[a-z0-9_-]{1,30}$/i.test(channel) ||
      typeof browser !== 'string' ||
      !/^[0-9.]{3,32}$/.test(browser) ||
      !Array.isArray(errors) ||
      errors.length ||
      closed !== true ||
      !(Date.parse(finished) > Date.parse(started)) ||
      !Array.isArray(cases) ||
      !cases.length ||
      cases.length > 100 ||
      cases.some(
        c =>
          typeof c?.id !== 'string' ||
          !/^[a-zA-Z0-9_./-]{1,100}$/.test(c.id) ||
          c.passed !== true ||
          typeof c.actual !== 'string' ||
          !c.actual.trim() ||
          c.actual.length > 256,
      ) ||
      new Set(cases.map(c => c.id)).size !== cases.length
    )
      throw Error('Incomplete browser check or candidate mismatch.');
    return {
      channel,
      browser,
      started,
      finished,
      logDigest: digest,
      cases: cases.map(({id, actual}) => ({id, actual})),
    };
  });
  if (new Set(runs.map(r => r.logDigest)).size !== runs.length)
    throw Error('Duplicate browser observation.');
  const facts = {binding: sha256Canonical(target), suite, runs};
  if (Buffer.byteLength(JSON.stringify(facts)) > 16000)
    throw Error('Browser observation too large.');
  supplemental = facts;
}

export function reportEvidence(
  request: ReportRevision,
  reviewedAt: string | undefined,
  saved?: ReportEvidence,
) {
  const evidence = saved ?? supplemental;
  const {browserCheck, ...target} = request;
  if (
    !evidence ||
    evidence.binding !== sha256Canonical(target) ||
    (reviewedAt !== undefined &&
      !evidence.runs.every(r => Date.parse(r.started) > Date.parse(reviewedAt)))
  )
    return;
  const pin = {
    suite: evidence.suite,
    digest: sha256Canonical(evidence),
    total: evidence.runs.reduce((n, r) => n + r.cases.length, 0),
  };
  if (browserCheck && sha256Canonical(pin) !== sha256Canonical(browserCheck))
    return;
  return {pin, evidence: structuredClone(evidence)};
}

export interface ObservationProof {
  readonly revision: string;
  readonly tree: string;
  readonly suite: string;
  readonly casesDigest: string;
  readonly passed: number;
  readonly failedCases: readonly string[];
  readonly logDigest: string;
  readonly durationMs: number;
}

type ObservationRunner = (
  checkout: string,
  revision: string,
  tree: string,
) => Promise<{
  suite: string;
  revision: string;
  tree: string;
  cases: readonly {id: string; passed: boolean}[];
  logDigest: string;
}>;

let observer: {key: string; run: ObservationRunner} | undefined;

// The embedding main process can add a read-only check. No command or executable crosses IPC.
export function registerReturnObservation(
  request: ReturnRegression,
  run: ObservationRunner,
) {
  const check = request.comparison;
  if (
    observer ||
    !check ||
    request.retryOf ||
    !/^[a-f0-9]{64}$/.test(check.suite) ||
    !Number.isSafeInteger(check.total) ||
    check.total < 1 ||
    check.total > 200 ||
    typeof run !== 'function'
  )
    throw Error('Invalid or duplicate return observer');
  observer = {key: sha256Canonical(request), run};
}

export function canObserve(request: ReturnRegression) {
  return !!observer && observer.key === sha256Canonical(request);
}

export function matchesObservation(
  request: ReturnRegression,
  proof: ObservationProof | undefined,
  tree: string,
  baseline?: ObservationProof,
) {
  const check = request.comparison;
  return (
    !!check &&
    !!proof &&
    proof.suite === check.suite &&
    proof.tree === tree &&
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(proof.revision) &&
    /^[a-f0-9]{64}$/.test(proof.logDigest) &&
    /^[a-f0-9]{64}$/.test(proof.casesDigest) &&
    Number.isSafeInteger(proof.passed) &&
    proof.passed >= 0 &&
    Array.isArray(proof.failedCases) &&
    proof.passed + proof.failedCases.length === check.total &&
    (baseline
      ? proof.passed === check.total &&
        baseline.casesDigest === proof.casesDigest &&
        proof.logDigest !== baseline.logDigest &&
        proof.revision !== request.revision &&
        tree !== request.tree
      : proof.failedCases.length > 0 &&
        proof.revision === request.revision &&
        proof.tree === request.tree)
  );
}

export async function observeReturn(
  request: ReturnRegression,
  checkout: string,
  revision: string,
  tree: string,
): Promise<ObservationProof> {
  if (!observer || !canObserve(request))
    throw Error('缺少授权范围对应的独立对照环境。');
  const start = Date.now();
  const result = await observer.run(checkout, revision, tree);
  const cases = result.cases;
  if (
    result.tree !== tree ||
    result.revision !== revision ||
    result.suite !== request.comparison?.suite ||
    !/^[a-f0-9]{64}$/.test(result.logDigest) ||
    !Array.isArray(cases) ||
    cases.length !== request.comparison.total ||
    cases.some(
      c =>
        typeof c?.id !== 'string' ||
        !/^[A-Za-z0-9_./-]{1,128}$/.test(c.id) ||
        typeof c.passed !== 'boolean',
    ) ||
    new Set(cases.map(c => c.id)).size !== cases.length
  )
    throw Error('独立对照缺少完整可核实的用例或候选绑定。');
  const failedCases = cases.filter(c => !c.passed).map(c => c.id);
  return {
    revision,
    tree,
    suite: result.suite,
    casesDigest: sha256Canonical(cases.map(c => c.id).sort()),
    passed: cases.length - failedCases.length,
    failedCases,
    durationMs: Date.now() - start,
    logDigest: result.logDigest,
  };
}
