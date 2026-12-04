interface Transition {
  to: number;
  match: string;
}
interface State {
  epsilon: number[];
  edges: Transition[];
}
const any = '@any',
  nonSlash = '@segment';
function globStates(raw: string): State[] {
  let pattern = raw;
  if (pattern.endsWith('/')) pattern += '**';
  const states: State[] = [{epsilon: [], edges: []}];
  const add = () => states.push({epsilon: [], edges: []}) - 1;
  let at = 0;
  for (let i = 0; i < pattern.length; i++) {
    const state = states[at]!;
    if (pattern.startsWith('**/', i)) {
      const loop = add(),
        next = add();
      state.epsilon.push(next, loop);
      states[loop]!.edges.push({match: any, to: loop}, {match: '/', to: next});
      at = next;
      i += 2;
    } else if (pattern[i] === '*') {
      const deep = pattern[i + 1] === '*';
      if (deep) i++;
      const next = add();
      state.epsilon.push(next);
      state.edges.push({match: deep ? any : nonSlash, to: at});
      at = next;
    } else {
      const next = add();
      state.edges.push({
        match: pattern[i] === '?' ? nonSlash : pattern[i]!,
        to: next,
      });
      at = next;
    }
  }
  return states;
}
function compatible(a: string, b: string) {
  return (
    a === b ||
    a === any ||
    b === any ||
    (a === nonSlash && b !== '/') ||
    (b === nonSlash && a !== '/')
  );
}
/** Determine whether the two glob automata accept a common path. */
export function globIntersection(a: string, b: string): boolean {
  const left = globStates(a),
    right = globStates(b),
    width = right.length;
  const pending = [0],
    seen = new Set<number>();
  for (let n = 0; n < pending.length; n++) {
    const code = pending[n]!;
    if (seen.has(code)) continue;
    seen.add(code);
    const x = Math.floor(code / width),
      y = code % width;
    if (x === left.length - 1 && y === right.length - 1) return true;
    const l = left[x]!,
      r = right[y]!;
    for (const next of l.epsilon) pending.push(next * width + y);
    for (const next of r.epsilon) pending.push(x * width + next);
    for (const le of l.edges)
      for (const re of r.edges) {
        if (compatible(le.match, re.match)) pending.push(le.to * width + re.to);
      }
  }
  return false;
}
