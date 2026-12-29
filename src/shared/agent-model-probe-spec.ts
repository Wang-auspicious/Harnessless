/**
 * Automated CLI model capability probe specifications & parsers.
 * Architecture parity reference:
 * - Orca `src/shared/commit-message-agent-spec.ts` (lines 18-291, 374-512)
 * - Orca `src/shared/agent-model-probe-spec.ts` (lines 1-30)
 */

export interface ProbedThinkingLevel {
  readonly id: string;
  readonly label: string;
}

export interface ProbedModelCapability {
  readonly id: string;
  readonly label: string;
  readonly provider?: string;
  readonly description?: string;
  readonly contextWindowTokens?: number;
  readonly maxOutputTokens?: number;
  readonly thinkingLevels?: readonly ProbedThinkingLevel[];
  readonly defaultThinkingLevel?: string;
  readonly supportsImages?: boolean;
  readonly isDefault?: boolean;
}

export interface AgentModelProbeSpec {
  readonly id: 'pi' | 'codex' | 'claude' | 'opencode';
  readonly label: string;
  readonly binary: string;
  readonly modelSource: 'static' | 'dynamic';
  readonly modelDiscovery?: {
    readonly binary: string;
    readonly args: readonly string[];
    readonly stdinPayload?: string;
    readonly parse: (stdout: string) => ProbedModelCapability[];
  };
  readonly defaultModelId: string;
}

const PI_THINKING_LEVELS: readonly ProbedThinkingLevel[] = [
  {id: 'off', label: 'Off'},
  {id: 'low', label: 'Low'},
  {id: 'medium', label: 'Medium'},
  {id: 'high', label: 'High'},
  {id: 'xhigh', label: 'Extra High'},
];

const OPENAI_THINKING_LEVELS: readonly ProbedThinkingLevel[] = [
  {id: 'low', label: 'Low'},
  {id: 'medium', label: 'Medium'},
  {id: 'high', label: 'High'},
  {id: 'xhigh', label: 'Extra High'},
];

function labelFromModelId(id: string): string {
  return id
    .split(/[-_/]+/)
    .filter(Boolean)
    .map(part =>
      /^[a-z]/.test(part) ? part.charAt(0).toUpperCase() + part.slice(1) : part,
    )
    .join(' ');
}

function uniqueModels(
  models: readonly ProbedModelCapability[],
): ProbedModelCapability[] {
  const seen = new Set<string>();
  return models.filter(model => {
    if (!model.id || seen.has(model.id)) return false;
    seen.add(model.id);
    return true;
  });
}

function* iterateOutputLines(output: string): Generator<string> {
  let lineStart = 0;
  for (let i = 0; i < output.length; i++) {
    const code = output.charCodeAt(i);
    if (code !== 10 && code !== 13) continue;
    yield output.slice(lineStart, i);
    if (code === 13 && output.charCodeAt(i + 1) === 10) i++;
    lineStart = i + 1;
  }
  if (lineStart <= output.length) {
    yield output.slice(lineStart);
  }
}

export function parseContextTokenCount(
  raw: string | undefined,
): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().toUpperCase();
  const match = /^(\d+(?:\.\d+)?)([KM])?$/.exec(trimmed);
  if (!match) return undefined;
  const base = Number(match[1]);
  if (!Number.isFinite(base) || base <= 0) return undefined;
  const unit = match[2];
  if (unit === 'M') return Math.round(base * 1_000_000);
  if (unit === 'K') return Math.round(base * 1_000);
  return Math.round(base);
}

function isTableWhitespace(code: number): boolean {
  return (
    code === 32 ||
    (code >= 9 && code <= 13) ||
    code === 160 ||
    code === 5760 ||
    (code >= 8192 && code <= 8202) ||
    code === 8232 ||
    code === 8233 ||
    code === 8239 ||
    code === 8287 ||
    code === 12288 ||
    code === 65279
  );
}

/**
 * Exact 6-column table field splitter mirroring Orca `getPiModelTableFields`
 * (`orca/src/shared/commit-message-agent-spec.ts:253-275`).
 */
export function getPiModelTableFields(
  line: string,
  maxFields: number,
): string[] {
  const fields: string[] = [];
  let tokenStart = -1;
  for (let i = 0; i <= line.length; i += 1) {
    const isEnd = i === line.length;
    if (!isEnd && !isTableWhitespace(line.charCodeAt(i))) {
      if (tokenStart === -1) tokenStart = i;
      continue;
    }
    if (tokenStart !== -1) {
      fields.push(line.slice(tokenStart, i));
      tokenStart = -1;
      if (fields.length >= maxFields) break;
    }
  }
  return fields;
}

/**
 * Parses `pi --list-models` tabular output:
 * `provider  model  context  max-out  thinking  images`
 * Mirrors Orca `parsePiModels` (`orca/src/shared/commit-message-agent-spec.ts:222-250`)
 * extended to retain contextWindowTokens, maxOutputTokens, and supportsImages.
 */
export function* piModelRows(stdout: string) {
  for (const rawLine of iterateOutputLines(stdout)) {
    // Pi exits successfully with login instructions when the catalog is empty.
    const parts = getPiModelTableFields(rawLine, 7);
    if (parts.length !== 6) continue;
    const [provider = '', model = '', contextRaw, maxOutRaw, thinking, images] =
      parts;
    const contextWindowTokens = parseContextTokenCount(contextRaw);
    const maxOutputTokens = parseContextTokenCount(maxOutRaw);
    if (
      !contextWindowTokens ||
      !maxOutputTokens ||
      (thinking !== 'yes' && thinking !== 'no') ||
      (images !== 'yes' && images !== 'no')
    )
      continue;
    yield {
      provider,
      model,
      contextWindowTokens,
      maxOutputTokens,
      reasoning: thinking === 'yes',
      images: images === 'yes',
    };
  }
}

export function parsePiModels(stdout: string): ProbedModelCapability[] {
  const models: ProbedModelCapability[] = [];
  for (const {
    provider,
    model,
    contextWindowTokens,
    maxOutputTokens,
    reasoning,
    images,
  } of piModelRows(stdout)) {
    models.push({
      id: `${provider}/${model}`,
      provider,
      label: `${labelFromModelId(provider)} ${labelFromModelId(model)}`,
      contextWindowTokens,
      maxOutputTokens,
      ...(reasoning
        ? {
            thinkingLevels: PI_THINKING_LEVELS,
            defaultThinkingLevel: 'low',
          }
        : {}),
      supportsImages: images,
    });
  }
  return uniqueModels(models);
}

/**
 * Parses `codex debug models` or `~/.codex/models_cache.json`.
 * Mirrors Orca `parseCodexModels` (`orca/src/shared/commit-message-agent-spec.ts:170-204`).
 */
export function parseCodexModelList(
  rows: readonly unknown[],
): ProbedModelCapability[] {
  const models: ProbedModelCapability[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const m = row as Record<string, unknown>;
    const id =
      typeof m.model === 'string'
        ? m.model.trim()
        : typeof m.id === 'string'
          ? m.id.trim()
          : '';
    if (!id || m.hidden === true || id === 'codex-auto-review') continue;
    const levels = Array.isArray(m.supportedReasoningEfforts)
      ? [
          ...new Set(
            m.supportedReasoningEfforts.flatMap(e =>
              typeof e?.reasoningEffort === 'string' && e.reasoningEffort
                ? [String(e.reasoningEffort)]
                : [],
            ),
          ),
        ]
      : undefined;
    models.push({
      id,
      provider: 'codex',
      label:
        typeof m.displayName === 'string' && m.displayName.trim()
          ? m.displayName.trim()
          : id,
      isDefault: m.isDefault === true,
      ...(Array.isArray(m.inputModalities)
        ? {supportsImages: m.inputModalities.includes('image')}
        : {}),
      ...(levels
        ? {
            thinkingLevels: levels.map(id => ({
              id,
              label: id === 'xhigh' ? 'Extra High' : labelFromModelId(id),
            })),
            defaultThinkingLevel:
              typeof m.defaultReasoningEffort === 'string' &&
              levels.includes(m.defaultReasoningEffort)
                ? m.defaultReasoningEffort
                : levels[0],
          }
        : {}),
    });
  }
  return uniqueModels(models);
}

export function parseCodexModels(stdout: string): ProbedModelCapability[] {
  try {
    const parsed = JSON.parse(stdout) as {
      models?: Array<{
        slug?: string;
        visibility?: string;
        display_name?: string;
        context_window?: number;
        max_output_tokens?: number;
        supported_reasoning_levels?: Array<{effort?: string}>;
        default_reasoning_level?: string;
      }>;
    };
    return uniqueModels(
      (parsed.models ?? [])
        .filter(
          model =>
            Boolean(model.slug) &&
            (!model.visibility || model.visibility === 'list'),
        )
        .map(model => {
          const efforts = (model.supported_reasoning_levels ?? [])
            .map(l => l.effort)
            .filter((e): e is string => Boolean(e))
            .map(effort => ({
              id: effort,
              label:
                effort === 'xhigh' ? 'Extra High' : labelFromModelId(effort),
            }));
          return {
            id: model.slug!,
            provider: 'codex',
            label: model.display_name || labelFromModelId(model.slug!),
            ...(typeof model.context_window === 'number' &&
            model.context_window > 0
              ? {contextWindowTokens: model.context_window}
              : {}),
            ...(typeof model.max_output_tokens === 'number' &&
            model.max_output_tokens > 0
              ? {maxOutputTokens: model.max_output_tokens}
              : {}),
            ...(efforts.length > 0
              ? {
                  thinkingLevels: efforts,
                  defaultThinkingLevel: model.default_reasoning_level ?? 'low',
                }
              : {
                  thinkingLevels: OPENAI_THINKING_LEVELS,
                  defaultThinkingLevel: 'low',
                }),
          };
        }),
    );
  } catch {
    return [];
  }
}

export function parseOpenCodeModels(stdout: string): ProbedModelCapability[] {
  const models: ProbedModelCapability[] = [];
  for (const rawLine of iterateOutputLines(stdout)) {
    const id = rawLine.trim();
    if (!id || id.includes(' ')) continue;
    models.push({
      id,
      provider: id.includes('/') ? id.split('/')[0] : 'opencode',
      label: labelFromModelId(id),
    });
  }
  return uniqueModels(models);
}

/**
 * Normalizes a requested thinking/effort level against the probed model capability.
 * Never returns a level unsupported by the target model.
 */
export function normalizeThinkingLevelForModel(
  model: ProbedModelCapability | undefined,
  requested: string | undefined,
): string | undefined {
  if (!requested) return model?.defaultThinkingLevel;
  const mapped =
    requested === 'max' && !model?.thinkingLevels?.some(l => l.id === 'max')
      ? 'xhigh'
      : requested;
  if (!model) return mapped;
  if (!model.thinkingLevels || model.thinkingLevels.length === 0) {
    return undefined;
  }
  const exact = model.thinkingLevels.find(l => l.id === mapped);
  if (exact) return exact.id;
  if (mapped === 'off' && model.thinkingLevels.some(l => l.id === 'minimal')) {
    return 'minimal';
  }
  return model.defaultThinkingLevel ?? model.thinkingLevels[0]?.id;
}

export const AGENT_MODEL_PROBE_SPECS: Record<
  'pi' | 'codex' | 'opencode',
  AgentModelProbeSpec
> = {
  pi: {
    id: 'pi',
    label: 'Pi',
    binary: 'pi',
    modelSource: 'dynamic',
    modelDiscovery: {
      binary: 'pi',
      args: ['--no-extensions', '--list-models'],
      parse: parsePiModels,
    },
    defaultModelId: 'opencode-go/deepseek-v4.1-flash',
  },
  codex: {
    id: 'codex',
    label: 'Codex',
    binary: 'codex',
    modelSource: 'dynamic',
    modelDiscovery: {
      binary: 'codex',
      args: ['debug', 'models'],
      parse: parseCodexModels,
    },
    defaultModelId: 'gpt-6-luna',
  },
  opencode: {
    id: 'opencode',
    label: 'OpenCode',
    binary: 'opencode',
    modelSource: 'dynamic',
    modelDiscovery: {
      binary: 'opencode',
      args: ['models'],
      parse: parseOpenCodeModels,
    },
    defaultModelId: 'opencode-go/deepseek-v4.1-flash',
  },
};

export function getAgentModelProbeSpec(
  cliId: string,
): AgentModelProbeSpec | undefined {
  if (cliId === 'pi' || cliId === 'codex' || cliId === 'opencode') {
    return AGENT_MODEL_PROBE_SPECS[cliId];
  }
  return undefined;
}
