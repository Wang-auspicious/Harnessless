const methods = {
  extraction:
    'Classify each source line before normalizing. A pure section label is context with a rationale. A heading containing a rule still needs a mapped assertion. Preserve exceptions and quantities. For delegated, reversible ambiguities document a defensible default, rationale and test. Do not override explicit instructions.',
  architecture:
    'Prefer the simplest design meeting the original constraints. Synchronize examples, callers, fallback behavior, tests and errors with changed public interfaces. Define shared exports, signatures, data shapes and errors at module boundaries. Assign connection points to explicit owners. Order consumers after producers. Match each command to its declared script and owned test files. Defer system checks to the integration owner.',
  acceptance:
    'Trace required source clauses to observable assertions. Match each suite file and exact test title to its task. Preserve valid mappings during repair. Report observed evidence separately from plans.',
  review:
    'Review only the requested scope against current evidence. Require a concrete failing input or source clause for added complexity. Separate blockers from advice and later verification. Reopen closed items only with changed evidence.',
  implementation:
    'Use supplied contracts and actual dependency APIs. Choose private algorithms and names independently. For a new owned API with no external constraints, define a minimal consistent export and exercise it in tests. Identify conflicting public contracts by path and owner.',
  repair:
    'Compare the saved candidate to the host failure. Preserve passing behavior and assertions. Fix the cause within scope. Identify out-of-scope dependencies and their owning task without editing them.',
  coordination:
    'Choose delegated reversible conventions, record reasons and test criteria in the spec. Ask only about genuine conflicts or new authority. Diagnose missing inputs before retrying. Route interface conflicts to architecture, evidence gaps to QA and implementation defects to their responsible task. Recheck affected dependents. Preserve authorization, limits and independent review.',
};

export function engineeringSkill(name: keyof typeof methods) {
  return '[skill ' + name + '@2] ' + methods[name];
}

export function suppliedEngineeringSkill(input: string) {
  const marker = /^\[skill ([a-z]+)@(\d+)\] /.exec(input);
  if (!marker || !Object.hasOwn(methods, marker[1]!)) return;
  const skill = engineeringSkill(marker[1] as keyof typeof methods);
  const text = input.slice(0, skill.length);
  if (!skill.startsWith(text)) return;
  return {
    name: marker[1] + '@' + marker[2],
    text,
    truncated: text.length < skill.length,
  };
}

export function assignmentSkill(
  path: string,
  planning: boolean,
  repairing: boolean,
) {
  if (planning) {
    if (path.endsWith('/proposal.md') || path.endsWith('/prd.md'))
      return engineeringSkill('extraction');
    if (path.endsWith('/test.md')) return engineeringSkill('acceptance');
    return engineeringSkill('architecture');
  }
  return engineeringSkill(repairing ? 'repair' : 'implementation');
}
