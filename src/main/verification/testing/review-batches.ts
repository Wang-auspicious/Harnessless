import {reviewFindings, redactEvidence} from './quality-findings.ts';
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
export function checkBatchReview(
  id: string,
  input: Review,
  response: string | BatchReply[],
) {
  const invalid = () => reviewFindings(id, input, '');
  if (typeof response === 'string')
    return input.parts.length === 1
      ? reviewFindings(id, input, response)
      : invalid();
  const seen = new Set<string>();
  let result = invalid();
  for (const reply of response) {
    if (
      !/^[a-f0-9]{64}$/.test(reply.sessionHash) ||
      seen.has(reply.sessionHash)
    )
      return invalid();
    seen.add(reply.sessionHash);
    result = reviewFindings(id, input, reply.text);
    if (!result.approved) return result;
  }
  return response.length === input.parts.length ? result : invalid();
}
export function needsEvidenceCorrection(input: Review, text: string) {
  try {
    const value = JSON.parse(
      text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''),
    );
    const ids = new Set(input.openFindings.map(i => i.id));
    return (
      ids.size > 0 &&
      value.revision === input.revision &&
      value.approved === true &&
      Array.isArray(value.findings) &&
      !value.findings.length &&
      Array.isArray(value.rechecks) &&
      value.rechecks.length === ids.size &&
      value.rechecks.every((r: {id: string}) => ids.delete(r.id)) &&
      !reviewFindings('format', input, text).valid
    );
  } catch {
    return false;
  }
}
