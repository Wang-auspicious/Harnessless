import {ForgeError} from '../../shared/errors.ts';
import {isRetiredPiModel} from '../../shared/retired-cli-models.ts';
import {
  discoverLocalClis,
  type DiscoveredLocalCli,
  type LocalCliId,
} from './local-cli-discovery.ts';

export interface ResolvedThreadRuntime {
  readonly cliId: LocalCliId;
  readonly model?: string;
  readonly modelLabel: string;
}

const KNOWN_CLI_IDS = new Set<string>([
  'pi',
  'codex',
  'claude',
  'gemini',
  'opencode',
  'agy',
  'cursor',
  'kimi',
  'hermes',
]);

function normalizeToken(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function normalizeCliId(raw?: string | null): LocalCliId | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === 'claude-code') return 'claude';
  if (lower === 'gemini-cli') return 'gemini';
  if (KNOWN_CLI_IDS.has(lower)) return lower as LocalCliId;
  return undefined;
}

export function parseThreadModelLabel(
  modelLabel?: string | null,
): {readonly cliId?: LocalCliId; readonly model?: string} | null {
  if (!modelLabel || !modelLabel.trim()) return null;
  const trimmed = modelLabel.trim();
  const sepMatch = /^([a-z0-9_-]+)\s*[·:]\s*(.+)$/i.exec(trimmed);
  if (sepMatch) {
    const cliId = normalizeCliId(sepMatch[1]);
    const model = sepMatch[2]?.trim();
    if (cliId) {
      return {
        cliId,
        ...(model && model !== 'CLI default' ? {model} : {}),
      };
    }
  }
  const bareCli = normalizeCliId(trimmed);
  if (bareCli) return {cliId: bareCli};
  return null;
}

function scoreModelMatch(
  queryRaw: string,
  cli: DiscoveredLocalCli,
  modelId: string,
  label: string,
): number {
  const qLower = queryRaw.trim().toLowerCase();
  const idLower = modelId.toLowerCase();
  const labelLower = label.toLowerCase();
  if (!qLower) return 0;

  let base = 0;
  if (idLower === qLower) {
    base = 1000;
  } else if (idLower.endsWith('/' + qLower)) {
    base = 920;
  } else {
    const qNorm = normalizeToken(qLower);
    const idNorm = normalizeToken(idLower);
    const tailNorm = normalizeToken(idLower.split('/').at(-1) ?? idLower);
    const labelNorm = normalizeToken(labelLower);

    if (!qNorm) return 0;
    if (tailNorm === qNorm || idNorm === qNorm) {
      base = 880;
    } else if (tailNorm.includes(qNorm) || idNorm.includes(qNorm)) {
      base = 760;
    } else if (labelNorm.includes(qNorm)) {
      base = 700;
    } else {
      // Handle compact shorthand like "hy4free" -> ["hy4", "free"] or "6.2sol" -> ["6", "2", "sol"]
      const parts = qLower
        .replace(/([a-z])([0-9])/g, '$1 $2')
        .replace(/([0-9])([a-z])/g, '$1 $2')
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
      if (
        parts.length >= 2 &&
        parts.every(p => idNorm.includes(p) || labelNorm.includes(p))
      ) {
        base = 640;
      }
    }
  }
  if (base === 0) return 0;

  // Prefer reliable local routes over unreachable proxies or rate-limited opencode-go defaults.
  let bonus = 0;
  if (cli.id === 'pi' && idLower.startsWith('magpie/workbuddy/')) bonus += 25;
  else if (cli.id === 'pi' && idLower.startsWith('magpie/codex/')) bonus += 22;
  else if (cli.id === 'pi' && idLower.startsWith('magpie/opencode-zen-free/'))
    bonus += 20;
  else if (cli.id === 'codex') bonus += 18;
  else if (cli.id === 'claude') bonus += 16;
  else if (cli.id === 'pi' && idLower.startsWith('magpie/')) bonus += 14;
  else if (idLower.startsWith('cliproxy/')) bonus -= 40;
  else if (idLower.startsWith('opencode-go/')) bonus -= 20;

  // Prefer shorter/cleaner tail matches when scores tie (e.g. hy4flash vs hy4flash-free).
  const lengthPenalty = Math.min(
    30,
    Math.abs(idLower.length - qLower.length) / 3,
  );
  return base + bonus - lengthPenalty;
}

/** Pi requires an explicit `provider/id` selector. */
function isPiModelOptionId(value: string): boolean {
  const slash = value.indexOf('/');
  return slash > 0 && slash < value.length - 1;
}

function isModelCandidateSelectable(
  model: DiscoveredLocalCli['models'][number],
): boolean {
  return (
    !isRetiredPiModel(model.id) &&
    model.authReady !== false &&
    !model.id.startsWith('cliproxy/')
  );
}

function findBestMatchInClis(
  requestedModel: string,
  candidateClis: readonly DiscoveredLocalCli[],
): {cliId: LocalCliId; model: string; score: number} | null {
  let best: {cliId: LocalCliId; model: string; score: number} | null = null;
  for (const cli of candidateClis) {
    const cliId = normalizeCliId(cli.id);
    if (!cliId) continue;
    for (const m of cli.models ?? []) {
      if (!isModelCandidateSelectable(m)) continue;
      const base = scoreModelMatch(requestedModel, cli, m.id, m.label || m.id);
      if (base <= 0) continue;
      const s = base + (m.reachable !== false ? 200 : 0);
      if (!best || s > best.score) {
        best = {cliId, model: m.id, score: s};
      }
    }
    if (cli.defaultModel && !isRetiredPiModel(cli.defaultModel)) {
      const s = scoreModelMatch(
        requestedModel,
        cli,
        cli.defaultModel,
        cli.defaultModel,
      );
      if (s > 0 && (!best || s > best.score)) {
        best = {cliId, model: cli.defaultModel, score: s};
      }
    }
  }
  return best;
}

export function resolveFlexibleCliModel(input: {
  readonly cliId?: string | null;
  readonly model?: string | null;
  readonly fallbackCliId?: LocalCliId;
  readonly fallbackModel?: string;
}): ResolvedThreadRuntime {
  const clis = discoverLocalClis().clis.filter(c => c.available);
  let requestedCli = normalizeCliId(input.cliId);
  let requestedModel = input.model?.trim() || undefined;

  // Allow combined notation like "pi · magpie/codex/gpt-6.2-sol" or "codex:gpt-6.2-astra"
  if (requestedModel && !requestedCli) {
    const parsed = parseThreadModelLabel(requestedModel);
    if (parsed?.cliId && parsed.model) {
      requestedCli = parsed.cliId;
      requestedModel = parsed.model;
    }
  }

  if (requestedModel) {
    // Search requested CLI first; if no match exists there (e.g. model only lives on pi/magpie),
    // automatically cross-search all available local CLIs instead of launching a broken CLI call.
    const primaryCandidates = requestedCli
      ? clis.filter(c => c.id === requestedCli)
      : clis;
    const best =
      findBestMatchInClis(requestedModel, primaryCandidates) ??
      (requestedCli ? findBestMatchInClis(requestedModel, clis) : null);
    if (best) {
      return {
        cliId: best.cliId,
        model: best.model,
        modelLabel: `${best.cliId} · ${best.model}`,
      };
    }

    const effectiveCli = requestedCli ?? input.fallbackCliId ?? 'pi';
    // Reject bare shorthands or retired models before spawning a CLI subprocess.
    const looksLikeExplicitModelId =
      !isRetiredPiModel(requestedModel) &&
      (effectiveCli === 'pi'
        ? isPiModelOptionId(requestedModel)
        : /^(?:gpt-|o[134]-|claude-|gemini-|deepseek-)/i.test(requestedModel));
    if (!looksLikeExplicitModelId) {
      const sample = clis
        .flatMap(c =>
          (c.models ?? [])
            .filter(m => !m.id.startsWith('cliproxy/'))
            .slice(0, 6)
            .map(m => `${c.id} · ${m.id}`),
        )
        .slice(0, 8);
      throw new ForgeError(
        'VALIDATION_ERROR',
        `找不到匹配 "${requestedModel}" 的可用本机模型。请从 availableCliModels 中选择精确模型 ID（如 ${sample.join(', ') || 'pi · magpie/workbuddy/hy4flash'}）。`,
        400,
      );
    }
    return {
      cliId: effectiveCli,
      model: requestedModel,
      modelLabel: `${effectiveCli} · ${requestedModel}`,
    };
  }

  if (requestedCli) {
    const matchedCli = clis.find(c => c.id === requestedCli);
    const defaultModel =
      matchedCli?.id === input.fallbackCliId
        ? input.fallbackModel || matchedCli?.defaultModel || undefined
        : matchedCli?.defaultModel || undefined;
    return {
      cliId: requestedCli,
      ...(defaultModel ? {model: defaultModel} : {}),
      modelLabel: defaultModel
        ? `${requestedCli} · ${defaultModel}`
        : requestedCli,
    };
  }

  const fbCli = input.fallbackCliId ?? 'pi';
  const fbModel = input.fallbackModel?.trim() || undefined;
  return {
    cliId: fbCli,
    ...(fbModel ? {model: fbModel} : {}),
    modelLabel: fbModel ? `${fbCli} · ${fbModel}` : fbCli,
  };
}

function modelDisplayPriority(cliId: string, modelId: string): number {
  const lower = modelId.toLowerCase();
  if (cliId === 'pi' && lower.startsWith('magpie/workbuddy/')) return 0;
  if (cliId === 'pi' && lower.startsWith('magpie/codex/')) return 1;
  if (cliId === 'pi' && lower.startsWith('magpie/opencode-zen-free/')) return 2;
  if (cliId === 'pi' && lower.startsWith('magpie/')) return 3;
  if (cliId === 'codex') return 1;
  if (cliId === 'claude') return 2;
  if (lower.startsWith('opencode-go/')) return 8;
  if (lower.startsWith('cliproxy/')) return 9;
  return 5;
}

export function summarizeAvailableCliModels(): readonly {
  readonly cliId: string;
  readonly defaultModel?: string;
  readonly models: readonly string[];
}[] {
  const clis = discoverLocalClis().clis.filter(c => c.available);
  return clis
    .filter(
      c =>
        c.id === 'pi' ||
        c.id === 'codex' ||
        c.id === 'claude' ||
        c.id === 'gemini',
    )
    .map(cli => {
      const models = (cli.models ?? [])
        .filter(isModelCandidateSelectable)
        .slice()
        .sort(
          (a, b) =>
            (a.reachable !== false ? 0 : 1) - (b.reachable !== false ? 0 : 1) ||
            modelDisplayPriority(cli.id, a.id) -
              modelDisplayPriority(cli.id, b.id) ||
            a.id.localeCompare(b.id),
        )
        .map(m => m.id)
        .slice(0, 32);
      return {
        cliId: cli.id,
        ...(cli.defaultModel ? {defaultModel: cli.defaultModel} : {}),
        models,
      };
    });
}
