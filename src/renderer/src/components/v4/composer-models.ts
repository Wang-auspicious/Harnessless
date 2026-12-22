import {isRetiredPiModel} from '../../../../shared/retired-cli-models.ts';
import type {
  DiscoveredLocalCli,
  LocalCliId,
} from '../../../../main/providers/local-cli-discovery.ts';
import type {
  AgentBindingKind,
  ChatReasoningEffort,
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
  readonly supportedEfforts?: readonly ChatReasoningEffort[];
  readonly defaultEffort?: ChatReasoningEffort;
  readonly source?: 'magpie' | 'cli' | 'manual';
  readonly contextWindow: number;
}

function cliSupportedEfforts(
  cliId: LocalCliId,
  modelId: string,
  gatewayProviders?: GatewaySnapshot['providers'],
): readonly ChatReasoningEffort[] {
  const bare = modelId.includes('/') ? modelId.split('/').at(-1)! : modelId;
  for (const prov of gatewayProviders ?? []) {
    for (const m of prov.models) {
      const mBare = m.id.includes('/') ? m.id.split('/').at(-1)! : m.id;
      if (
        (m.id === modelId || mBare === bare) &&
        Array.isArray(m.supportedEfforts) &&
        m.supportedEfforts.length > 0
      ) {
        return m.supportedEfforts;
      }
    }
  }
  if (cliId === 'codex') return ['low', 'medium', 'high', 'xhigh'];
  if (cliId === 'pi') return ['low', 'medium', 'high'];
  if (cliId === 'claude' || cliId === 'agy')
    return ['low', 'medium', 'high', 'max'];
  return [];
}

export function buildComposerModels(
  detectedClis: readonly DiscoveredLocalCli[] | undefined,
  gateway?: GatewaySnapshot | null,
  kernels: readonly NativeKernelCard[] = [],
): readonly ModelCatalogEntry[] {
  const list: ModelCatalogEntry[] = [];
  const seenKeys = new Set<string>();

  for (const p of gateway?.providers ?? []) {
    const hasConfiguredKey =
      p.kind === 'ollama' || p.apiKeys.some(k => k.enabled);
    if (!hasConfiguredKey) continue;
    for (const m of p.models) {
      const key = `${p.id}::${m.id}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const supportedEfforts: readonly ChatReasoningEffort[] = Array.isArray(
        m.supportedEfforts,
      )
        ? m.supportedEfforts
        : m.supportsReasoning === true
          ? ['low', 'medium', 'high']
          : [];
      const isMagpieOrOpenAiCompat =
        m.source === 'magpie' ||
        p.id.startsWith('magpie-') ||
        ['openai', 'openrouter', 'openai-compatible', 'anthropic'].includes(
          p.kind,
        );
      list.push({
        key,
        id: m.id,
        label: m.label || m.id,
        provider: p.name,
        bindingKind: 'provider_model',
        providerId: p.id,
        supportsEffort: isMagpieOrOpenAiCompat && supportedEfforts.length > 0,
        supportedEfforts: isMagpieOrOpenAiCompat ? supportedEfforts : [],
        defaultEffort:
          m.defaultEffort ??
          (supportedEfforts.includes('high') ? 'high' : supportedEfforts[0]),
        source:
          m.source === 'magpie' || p.id.startsWith('magpie-')
            ? 'magpie'
            : 'manual',
        modelId: m.id,
        contextWindow: m.contextK ? m.contextK * 1000 : 200_000,
      });
    }
  }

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
      const supportedEfforts =
        m.efforts?.filter((e): e is ChatReasoningEffort =>
          ['low', 'medium', 'high', 'xhigh', 'max'].includes(e),
        ) ?? cliSupportedEfforts(cli.id, m.id, gateway?.providers);
      list.push({
        key,
        id: m.id,
        label: shortLabel,
        provider: compactProvider,
        bindingKind: 'cli_harness',
        harnessId,
        cliId: cli.id,
        modelId: m.id,
        supportsEffort: supportedEfforts.length > 0,
        supportedEfforts,
        defaultEffort:
          supportedEfforts.find(e => e === m.defaultEffort) ??
          (supportedEfforts.includes('high') ? 'high' : supportedEfforts[0]),
        source: 'cli',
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
  if (!model || /^default$/i.test(model)) return false;
  if (cliId === 'pi' && isRetiredPiModel(model)) return true;
  const cli = clis?.find(c => c.id === cliId);
  const entry = cli?.models.find(m => m.id === model);
  return entry
    ? entry.reachable === false || entry.authReady === false
    : cli?.nativeCatalog === true;
}
