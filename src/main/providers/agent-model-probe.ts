/**
 * Cached background CLI model capability probe & bounded failure output capture.
 */

import {spawnSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  resolveCodexMetadataPaths,
  resolveIsolatedCodexHome,
} from '../codex/codex-home-isolation.ts';
import {nodeExecutable} from '../verification/sandbox/node-host.ts';
import {
  getAgentModelProbeSpec,
  normalizeThinkingLevelForModel,
  parseCodexModels,
  type ProbedModelCapability,
} from '../../shared/agent-model-probe-spec.ts';

export interface ModelProbeResult {
  readonly cliId: string;
  readonly ok: boolean;
  readonly catalogOrigin: 'probe' | 'cache-file' | 'empty';
  readonly models: readonly ProbedModelCapability[];
  readonly probedAt: number;
  readonly error?: string;
}

export interface AgentFailureOutput {
  readonly label: string;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

const STREAM_HEAD_LIMIT = 16 * 1024;
const STREAM_TAIL_LIMIT = 48 * 1024;
const PROBE_TTL_MS = 5 * 60 * 1000;

const probeCache = new Map<string, ModelProbeResult>();

function stripAnsi(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '');
}

function boundStream(value: string): string {
  if (value.length <= STREAM_HEAD_LIMIT + STREAM_TAIL_LIMIT) return value;
  const omitted = value.length - STREAM_HEAD_LIMIT - STREAM_TAIL_LIMIT;
  return `${value.slice(0, STREAM_HEAD_LIMIT)}\n… (${omitted} characters omitted) …\n${value.slice(
    value.length - STREAM_TAIL_LIMIT,
  )}`;
}

export function captureAgentFailureOutput(
  label: string,
  exitCode: number | null,
  stdout: string,
  stderr: string,
): AgentFailureOutput | null {
  if (!/\S/.test(stdout) && !/\S/.test(stderr)) return null;
  return {
    label,
    exitCode,
    stdout: boundStream(stdout),
    stderr: boundStream(stderr),
  };
}

export function formatAgentFailureOutputForDisplay(
  output: AgentFailureOutput,
): string {
  const sections = [
    `${output.label} exited with code ${output.exitCode ?? 'unknown'}.`,
  ];
  const stderr = stripAnsi(output.stderr.replace(/\r\n?/g, '\n')).trim();
  if (stderr) sections.push(`[stderr]\n${stderr}`);
  const stdout = stripAnsi(output.stdout.replace(/\r\n?/g, '\n')).trim();
  if (stdout) sections.push(`[stdout]\n${stdout}`);
  return sections.join('\n\n');
}

function readCodexModelsCacheFile(): ProbedModelCapability[] {
  const cachePath = resolveCodexMetadataPaths().modelsCachePath;
  if (!cachePath || !existsSync(cachePath)) return [];
  try {
    return parseCodexModels(readFileSync(cachePath, 'utf8'));
  } catch {
    return [];
  }
}

export function rememberCodexCatalog(models: readonly ProbedModelCapability[]) {
  const metadata = new Map(readCodexModelsCacheFile().map(m => [m.id, m]));
  probeCache.set('codex', {
    cliId: 'codex',
    ok: true,
    catalogOrigin: 'probe',
    probedAt: Date.now(),
    models: models.map(m => ({...metadata.get(m.id), ...m})),
  });
}

function resolveDirectNodeCli(binary: string): string | null {
  if (binary !== 'pi') return null;
  const appData = process.env.APPDATA?.trim();
  if (!appData) return null;
  const cmdShim = join(appData, 'npm', 'pi.cmd');
  if (process.platform === 'win32' && existsSync(cmdShim)) {
    try {
      const shim = readFileSync(cmdShim, 'utf8');
      const m = /"%dp0%\\([^"]+\.(?:js|cjs|mjs))"/i.exec(shim);
      if (m?.[1]) {
        const target = join(appData, 'npm', ...m[1].split(/[\\/]+/));
        if (existsSync(target)) return target;
      }
    } catch {
      // Fall through to well-known package entrypoints.
    }
  }
  const candidates = [
    join(
      appData,
      'npm',
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      'dist',
      'bundle',
      'cli.js',
    ),
    join(
      appData,
      'npm',
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      'dist',
      'cli.js',
    ),
    join(
      appData,
      'npm',
      'node_modules',
      '@mariozechner',
      'pi-coding-agent',
      'dist',
      'cli.js',
    ),
  ];
  return candidates.find(p => existsSync(p)) ?? null;
}

export function probeAgentModelsSync(
  cliId: string,
  options?: {readonly forceRefresh?: boolean; readonly timeoutMs?: number},
): ModelProbeResult {
  const now = Date.now();
  const cached = probeCache.get(cliId);
  if (
    !options?.forceRefresh &&
    cached &&
    now - cached.probedAt < PROBE_TTL_MS
  ) {
    return cached;
  }

  const spec = getAgentModelProbeSpec(cliId);
  if (!spec?.modelDiscovery) {
    return {
      cliId,
      ok: false,
      catalogOrigin: 'empty',
      models: [],
      probedAt: now,
      error: `CLI "${cliId}" has no dynamic model probe spec.`,
    };
  }

  // Fast path for Codex: local models_cache.json is kept current by Codex CLI.
  if (cliId === 'codex') {
    const fileModels = readCodexModelsCacheFile();
    if (fileModels.length > 0) {
      const result: ModelProbeResult = {
        cliId,
        ok: true,
        catalogOrigin: 'cache-file',
        models: fileModels,
        probedAt: now,
      };
      probeCache.set(cliId, result);
      return result;
    }
  }

  const directNode = resolveDirectNodeCli(spec.modelDiscovery.binary);
  const execBin = directNode ? nodeExecutable() : spec.modelDiscovery.binary;
  const execArgs = directNode
    ? [directNode, ...spec.modelDiscovery.args]
    : [...spec.modelDiscovery.args];

  const execRes = spawnSync(execBin, execArgs, {
    encoding: 'utf8',
    timeout: options?.timeoutMs ?? 20_000,
    windowsHide: true,
    shell: !directNode && process.platform === 'win32',
    ...(cliId === 'codex'
      ? {env: {...process.env, CODEX_HOME: resolveIsolatedCodexHome()}}
      : {}),
  });

  const stdout = typeof execRes.stdout === 'string' ? execRes.stdout : '';
  const stderr = typeof execRes.stderr === 'string' ? execRes.stderr : '';
  const code = execRes.status;

  if (code !== 0) {
    const captured = captureAgentFailureOutput(
      spec.label,
      code,
      stdout,
      stderr,
    );
    const result: ModelProbeResult = {
      cliId,
      ok: false,
      catalogOrigin: 'empty',
      models: [],
      probedAt: now,
      error: captured
        ? formatAgentFailureOutputForDisplay(captured)
        : execRes.error?.message ||
          `${spec.label} probe exited with code ${code}`,
    };
    probeCache.set(cliId, result);
    return result;
  }

  // Pi writes `--list-models` to stdout or stderr depending on TTY/platform; parse both.
  let models = spec.modelDiscovery.parse(stdout);
  if (models.length === 0 && stderr.trim()) {
    models = spec.modelDiscovery.parse(stderr);
  }

  const result: ModelProbeResult = {
    cliId,
    ok: models.length > 0,
    catalogOrigin: models.length > 0 ? 'probe' : 'empty',
    models,
    probedAt: now,
    ...(models.length === 0
      ? {error: `${spec.label} returned no available models.`}
      : {}),
  };
  probeCache.set(cliId, result);
  return result;
}

export interface NormalizedModelLaunch {
  readonly cliId: string;
  readonly model: string | undefined;
  readonly thinkingLevel: string | undefined;
  readonly contextWindowTokens?: number;
  readonly maxOutputTokens?: number;
  readonly capability?: ProbedModelCapability;
}

/**
 * Resolves normalized thinking level + context limits for a CLI launch
 * from live probed capabilities, never passing unsupported effort levels.
 */
export function resolveNormalizedModelLaunch(
  cliId: string,
  modelId: string | undefined,
  requestedThinking: string | undefined,
): NormalizedModelLaunch {
  const spec = getAgentModelProbeSpec(cliId);
  if (!spec) {
    return {cliId, model: modelId, thinkingLevel: requestedThinking};
  }
  const probe = probeAgentModelsSync(cliId);
  const matched = modelId
    ? probe.models.find(m => m.id === modelId || m.id.endsWith(`/${modelId}`))
    : undefined;
  const thinkingLevel = normalizeThinkingLevelForModel(
    matched,
    requestedThinking,
  );
  return {
    cliId,
    model: modelId,
    thinkingLevel,
    contextWindowTokens: matched?.contextWindowTokens,
    maxOutputTokens: matched?.maxOutputTokens,
    capability: matched,
  };
}

export function clearModelProbeCache(): void {
  probeCache.clear();
}
