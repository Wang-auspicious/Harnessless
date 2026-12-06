import {existsSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import type {
  ChatReasoningEffort,
  ProviderModelEntry,
  RoutingTarget,
} from '../../shared/v4-types.ts';

export interface MagpieRawModel {
  readonly id?: unknown;
  readonly display_name?: unknown;
  readonly magpie_label?: unknown;
  readonly owned_by?: unknown;
  readonly context_window?: unknown;
  readonly context_length?: unknown;
  readonly reasoning?: unknown;
  readonly reasoning_levels?: unknown;
  readonly tool_call?: unknown;
  readonly supported_parameters?: unknown;
}

export interface MagpieDiscoveredProvider {
  readonly id: string;
  readonly ownerKey: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly priority: number;
  readonly apiKey: string;
  readonly models: readonly ProviderModelEntry[];
}

export interface MagpieDiscoveredRoutingGroup {
  readonly id: string;
  readonly routeModelId: string;
  readonly name: string;
  readonly strategy: 'order';
  readonly targets: readonly RoutingTarget[];
}

export interface MagpieGatewayDiscovery {
  readonly gatewayUrl: string | null;
  readonly reachable: boolean;
  readonly authToken: string;
  readonly providers: readonly MagpieDiscoveredProvider[];
  readonly routingGroups: readonly MagpieDiscoveredRoutingGroup[];
  readonly modelCount: number;
}

const VALID_EFFORTS = new Set<ChatReasoningEffort>([
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

const PROVIDER_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  workbuddy: 'WorkBuddy',
  'opencode-go': 'OpenCode Go',
  'opencode-zen-free': 'OpenCode Zen Free',
  'qoder-cn': 'Qoder CN',
  'trae-cn': 'Trae CN',
  zcode: 'ZCode',
  codex: 'Codex',
  grok: 'Grok',
  claude: 'Claude',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  routing: 'Magpie Smart Routing',
};

const PROVIDER_PRIORITY_ORDER: readonly string[] = [
  'workbuddy',
  'opencode-go',
  'codex',
  'qoder-cn',
  'trae-cn',
  'opencode-zen-free',
  'zcode',
  'grok',
];

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!existsSync(filePath)) return null;
    const raw = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function normalizeSupportedEfforts(
  rawLevels: unknown,
  reasoningSupported?: boolean,
): readonly ChatReasoningEffort[] {
  if (Array.isArray(rawLevels)) {
    const filtered: ChatReasoningEffort[] = [];
    for (const entry of rawLevels) {
      if (typeof entry !== 'string') continue;
      const lower = entry.trim().toLowerCase();
      if (VALID_EFFORTS.has(lower as ChatReasoningEffort)) {
        const level = lower as ChatReasoningEffort;
        if (!filtered.includes(level)) filtered.push(level);
      }
    }
    return filtered;
  }
  return reasoningSupported === true ? ['low', 'medium', 'high'] : [];
}

function resolveDefaultEffort(
  efforts: readonly ChatReasoningEffort[],
): ChatReasoningEffort | undefined {
  if (efforts.length === 0) return undefined;
  if (efforts.includes('high')) return 'high';
  if (efforts.includes('medium')) return 'medium';
  return efforts[0];
}

function cleanModelLabel(
  raw: MagpieRawModel,
  modelId: string,
  ownerName: string,
): string {
  const fromMagpie =
    typeof raw.magpie_label === 'string' ? raw.magpie_label.trim() : '';
  if (fromMagpie) {
    const parts = fromMagpie.split('·').map(p => p.trim());
    if (parts.length >= 2 && parts[0]) {
      return parts[0];
    }
    return fromMagpie;
  }
  if (typeof raw.display_name === 'string' && raw.display_name.trim()) {
    return raw.display_name.trim();
  }
  const slashIdx = modelId.indexOf('/');
  const bare = slashIdx >= 0 ? modelId.slice(slashIdx + 1) : modelId;
  return bare || ownerName;
}

export function sanitizeSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function readMagpieGatewayAddr(configDir?: string): string | null {
  const dir = configDir ?? join(homedir(), '.config', 'magpie');
  const gw = readJsonSafe<{addr?: unknown}>(join(dir, 'gateway.json'));
  const addr = typeof gw?.addr === 'string' ? gw.addr.trim() : '';
  if (addr) {
    return addr.startsWith('http://') || addr.startsWith('https://')
      ? addr.replace(/\/+$/, '')
      : `http://${addr.replace(/\/+$/, '')}`;
  }
  return null;
}

export function readMagpieUserSelectedModels(
  configDir?: string,
): Map<string, Set<string>> {
  const dir = configDir ?? join(homedir(), '.config', 'magpie');
  const raw = readJsonSafe<{
    providers?: readonly {
      id?: unknown;
      models?: unknown;
    }[];
  }>(join(dir, 'providers.json'));
  const map = new Map<string, Set<string>>();
  for (const item of raw?.providers ?? []) {
    if (typeof item?.id !== 'string' || !Array.isArray(item.models)) continue;
    const ids = new Set<string>();
    for (const m of item.models) {
      if (typeof m === 'string' && m.trim()) {
        ids.add(m.trim());
      }
    }
    if (ids.size > 0) {
      map.set(item.id.trim().toLowerCase(), ids);
    }
  }
  return map;
}

export function readMagpieCachedModels(
  cacheDir?: string,
): readonly MagpieRawModel[] {
  const dir = cacheDir ?? join(homedir(), '.cache', 'magpie');
  const raw = readJsonSafe<{data?: unknown} | readonly MagpieRawModel[]>(
    join(dir, 'models.json'),
  );
  if (Array.isArray(raw)) return raw;
  if (
    raw &&
    typeof raw === 'object' &&
    'data' in raw &&
    Array.isArray(raw.data)
  ) {
    return raw.data as readonly MagpieRawModel[];
  }
  return [];
}

export async function fetchMagpieLiveModels(
  gatewayUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<readonly MagpieRawModel[] | null> {
  try {
    const res = await fetchImpl(`${gatewayUrl}/v1/models`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {data?: unknown};
    return Array.isArray(body?.data)
      ? (body.data as readonly MagpieRawModel[])
      : null;
  } catch {
    return null;
  }
}

export function buildMagpieDiscoveryFromModels(input: {
  readonly gatewayUrl: string;
  readonly reachable: boolean;
  readonly authToken?: string;
  readonly rawModels: readonly MagpieRawModel[];
  readonly selectedByProvider?: ReadonlyMap<string, ReadonlySet<string>>;
}): MagpieGatewayDiscovery {
  const baseUrl = `${input.gatewayUrl.replace(/\/+$/, '')}/v1`;
  const authToken = input.authToken?.trim() || 'magpie';
  const buckets = new Map<string, ProviderModelEntry[]>();
  const autoRoutes: Array<{
    readonly raw: MagpieRawModel;
    readonly modelId: string;
    readonly familySlug: string;
    readonly ownerKey: string;
  }> = [];

  for (const raw of input.rawModels) {
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!id) continue;
    const slashIdx = id.indexOf('/');
    const prefix = slashIdx > 0 ? id.slice(0, slashIdx).toLowerCase() : '';
    const bareId = slashIdx > 0 ? id.slice(slashIdx + 1) : id;
    const ownerRaw =
      typeof raw.owned_by === 'string' && raw.owned_by.trim()
        ? raw.owned_by.trim().toLowerCase()
        : prefix || 'routing';

    const isAutoRoute = prefix === 'auto';
    const providerKey = isAutoRoute ? 'routing' : prefix || ownerRaw;

    // Respect user-selected `models` list in providers.json when configured.
    if (!isAutoRoute && input.selectedByProvider?.has(providerKey)) {
      const allowed = input.selectedByProvider.get(providerKey)!;
      if (!allowed.has(bareId) && !allowed.has(id)) continue;
    }

    const contextTokens =
      typeof raw.context_window === 'number' && raw.context_window > 0
        ? raw.context_window
        : typeof raw.context_length === 'number' && raw.context_length > 0
          ? raw.context_length
          : 200_000;
    const supportedParams = Array.isArray(raw.supported_parameters)
      ? raw.supported_parameters
      : [];
    const supportsTools =
      typeof raw.tool_call === 'boolean'
        ? raw.tool_call
        : supportedParams.includes('tools');
    const supportedEfforts = normalizeSupportedEfforts(
      raw.reasoning_levels,
      raw.reasoning === true || supportedParams.includes('reasoning'),
    );
    const supportsReasoning =
      supportedEfforts.length > 0 || raw.reasoning === true;
    const ownerLabel =
      PROVIDER_DISPLAY_NAMES[providerKey] ?? providerKey.toUpperCase();
    const label = cleanModelLabel(raw, id, ownerLabel);

    const modelEntry: ProviderModelEntry = {
      id,
      label,
      contextK: Math.max(1, Math.round(contextTokens / 1000)),
      supportsTools,
      supportsReasoning,
      supportedEfforts,
      defaultEffort: resolveDefaultEffort(supportedEfforts),
      source: 'magpie',
    };

    const existingList = buckets.get(providerKey) ?? [];
    if (!existingList.some(item => item.id === modelEntry.id)) {
      existingList.push(modelEntry);
      buckets.set(providerKey, existingList);
    }

    if (isAutoRoute) {
      autoRoutes.push({
        raw,
        modelId: id,
        familySlug: sanitizeSlug(bareId),
        ownerKey: ownerRaw,
      });
    }
  }

  const providers: MagpieDiscoveredProvider[] = [];
  for (const [ownerKey, models] of buckets.entries()) {
    if (models.length === 0) continue;
    const orderIdx = PROVIDER_PRIORITY_ORDER.indexOf(ownerKey);
    const priority =
      ownerKey === 'routing' ? 8 : orderIdx >= 0 ? 12 + orderIdx : 35;
    providers.push({
      id: `magpie-${sanitizeSlug(ownerKey)}`,
      ownerKey,
      name:
        ownerKey === 'routing'
          ? 'Magpie Auto Routing'
          : (PROVIDER_DISPLAY_NAMES[ownerKey] ?? ownerKey),
      baseUrl,
      priority,
      apiKey: authToken,
      models,
    });
  }

  const routingGroups: MagpieDiscoveredRoutingGroup[] = autoRoutes.map(
    route => {
      const matchingTargets: RoutingTarget[] = [];
      for (const prov of providers) {
        if (prov.ownerKey === 'routing') continue;
        for (const m of prov.models) {
          const bare = m.id.includes('/')
            ? m.id.split('/').slice(1).join('/')
            : m.id;
          if (sanitizeSlug(bare) === route.familySlug) {
            matchingTargets.push({
              id: `tgt-${sanitizeSlug(prov.id)}-${sanitizeSlug(bare)}`,
              providerId: prov.id,
              modelId: m.id,
              maxContextK: m.contextK,
            });
          }
        }
      }
      if (matchingTargets.length === 0) {
        matchingTargets.push({
          id: `tgt-routing-${route.familySlug}`,
          providerId: 'magpie-routing',
          modelId: route.modelId,
          maxContextK: 1000,
        });
      }
      return {
        id: `grp-magpie-${route.familySlug}`,
        routeModelId: route.modelId,
        name: `Auto · ${cleanModelLabel(route.raw, route.modelId, 'Magpie Auto Routing')}`,
        strategy: 'order',
        targets: matchingTargets,
      };
    },
  );

  const modelCount = providers.reduce((acc, p) => acc + p.models.length, 0);
  return {
    gatewayUrl: input.gatewayUrl,
    reachable: input.reachable,
    authToken,
    providers,
    routingGroups,
    modelCount,
  };
}

export function discoverLocalMagpieSync(
  options: {
    readonly configDir?: string;
    readonly cacheDir?: string;
  } = {},
): MagpieGatewayDiscovery {
  const gatewayUrl = readMagpieGatewayAddr(options.configDir);
  if (!gatewayUrl) {
    return {
      gatewayUrl: null,
      reachable: false,
      authToken: 'magpie',
      providers: [],
      routingGroups: [],
      modelCount: 0,
    };
  }
  const selectedByProvider = readMagpieUserSelectedModels(options.configDir);
  const rawModels = readMagpieCachedModels(options.cacheDir);
  return buildMagpieDiscoveryFromModels({
    gatewayUrl,
    reachable: false,
    rawModels,
    selectedByProvider,
  });
}

export async function discoverLocalMagpieAsync(
  options: {
    readonly configDir?: string;
    readonly cacheDir?: string;
    readonly fetchImpl?: typeof fetch;
  } = {},
): Promise<MagpieGatewayDiscovery> {
  const gatewayUrl =
    readMagpieGatewayAddr(options.configDir) ?? 'http://127.0.0.1:3425';
  const live = await fetchMagpieLiveModels(gatewayUrl, options.fetchImpl);
  const hasConfigFile = existsSync(
    join(
      options.configDir ?? join(homedir(), '.config', 'magpie'),
      'gateway.json',
    ),
  );
  if (!live && !hasConfigFile) {
    return {
      gatewayUrl: null,
      reachable: false,
      authToken: 'magpie',
      providers: [],
      routingGroups: [],
      modelCount: 0,
    };
  }
  const selectedByProvider = readMagpieUserSelectedModels(options.configDir);
  const rawModels = live ?? readMagpieCachedModels(options.cacheDir);
  return buildMagpieDiscoveryFromModels({
    gatewayUrl,
    reachable: Boolean(live),
    rawModels,
    selectedByProvider,
  });
}
