import {isRetiredPiModel} from '../../../../shared/retired-cli-models.ts';
import type {
  DiscoveredLocalCli,
  LocalCliId,
} from '../../../../main/providers/local-cli-discovery.ts';
import type {
  AgentBindingKind,
  GatewaySnapshot,
  NativeKernelCard,
  KernelId,
} from '../../api/v4-types.ts';

function mapLocalCliToKernelId(cliId: LocalCliId): KernelId {
  if (cliId === 'claude') return 'claude-code';
  if (cliId === 'gemini') return 'gemini-cli';
  if (cliId === 'codex') return 'codex';
  if (cliId === 'pi') return 'pi';
  if (cliId === 'opencode') return 'opencode';
  return 'master';
}

export interface ModelCatalogEntry {
  readonly key: string;
  readonly id: string;
  readonly label: string;
  readonly provider: string;
  readonly bindingKind: AgentBindingKind;
  readonly providerId?: string;
  readonly modelId?: string;
  readonly harnessId?: KernelId;
  readonly cliId?: LocalCliId;
  readonly supportsEffort?: boolean;
  readonly contextWindow: number;
}

export function buildComposerModels(
  detectedClis: readonly DiscoveredLocalCli[] | undefined,
  gateway?: GatewaySnapshot | null,
  kernels: readonly NativeKernelCard[] = [],
): readonly ModelCatalogEntry[] {
  const list: ModelCatalogEntry[] = [];
  const seenKeys = new Set<string>();
  const cliOrder: readonly LocalCliId[] = [
    'pi',
    'codex',
    'agy',
    'claude',
    'opencode',
    'gemini',
  ];
  for (const cliId of cliOrder) {
    const cli = (detectedClis ?? []).find(
      c =>
        c.id === cliId && c.available && c.authReady && c.supportsHeadlessPrint,
    );
    if (!cli) continue;
    const harnessId = mapLocalCliToKernelId(cli.id);
    const liveModels = cli.models.filter(
      m => m.reachable !== false && m.authReady !== false,
    );
    for (const m of liveModels) {
      const key = `cli::${cli.id}::${m.id}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const rawLabel = m.label || m.id;
      const parenMatch = /^(.+?)\s*\(([^)]+)\)$/.exec(rawLabel);
      const shortLabel = parenMatch?.[1]?.trim() || rawLabel;
      const subProv = parenMatch?.[2]?.trim() || '';
      const cliShort =
        cli.id === 'pi'
          ? 'Pi'
          : cli.id === 'codex'
            ? 'Codex'
            : cli.id === 'claude'
              ? 'Claude'
              : cli.id === 'agy'
                ? 'Agy'
                : cli.id === 'opencode'
                  ? 'OpenCode'
                  : 'Gemini';
      const compactProvider = subProv ? `${cliShort} · ${subProv}` : cliShort;
      list.push({
        key,
        id: m.id,
        label: shortLabel,
        provider: compactProvider,
        bindingKind: 'cli_harness',
        harnessId,
        cliId: cli.id,
        modelId: m.id,
        contextWindow: m.contextK ? m.contextK * 1000 : 200_000,
      });
    }
  }
  for (const p of gateway?.providers ?? []) {
    const hasConfiguredKey =
      p.kind === 'ollama' || p.apiKeys.some(k => k.enabled);
    if (!hasConfiguredKey) continue;
    for (const m of p.models) {
      const key = `${p.id}::${m.id}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      list.push({
        key,
        id: m.id,
        label: m.label || m.id,
        provider: p.name,
        bindingKind: 'provider_model',
        providerId: p.id,
        supportsEffort:
          ['openai', 'openrouter', 'openai-compatible'].includes(p.kind) &&
          m.supportsReasoning === true,
        modelId: m.id,
        contextWindow: m.contextK ? m.contextK * 1000 : 200_000,
      });
    }
  }
  if (list.length === 0) {
    for (const k of kernels) {
      if (k.kernelId === 'master') continue;
      list.push({
        key: `cli::${k.kernelId}`,
        id: k.kernelId,
        label: k.displayName,
        provider: k.status === 'ready' ? 'CLI Ready' : 'CLI',
        bindingKind: 'cli_harness',
        cliId:
          k.kernelId === 'claude-code'
            ? 'claude'
            : k.kernelId === 'gemini-cli'
              ? 'gemini'
              : k.kernelId === 'native-api'
                ? undefined
                : k.kernelId,
        harnessId: k.kernelId,
        contextWindow: 200_000,
      });
    }
  }
  return list;
}

export function isUnavailableCliModel(
  clis: readonly DiscoveredLocalCli[] | undefined,
  cliId?: string,
  model?: string,
): boolean {
  return Boolean(
    model &&
    ((cliId === 'pi' && isRetiredPiModel(model)) ||
      clis
        ?.find(cli => cli.id === cliId)
        ?.models.some(
          entry =>
            entry.id === model &&
            (entry.reachable === false || entry.authReady === false),
        )),
  );
}
