/**
 * Official Local CLI Auto-Discovery & Direct Native Invocation Engine.
 *
 * Strictly invokes user-installed official CLI binaries (`agy`, `codex`, `pi`,
 * `claude`, `gemini`, `cursor`, `opencode`, `kimi`, `hermes`) using each CLI's
 * own local login session. Zero reverse-proxying, zero OAuth token extraction.
 */

import {spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';

export type LocalCliId =
  | 'agy'
  | 'codex'
  | 'pi'
  | 'claude'
  | 'gemini'
  | 'cursor'
  | 'opencode'
  | 'kimi'
  | 'hermes';

export interface DiscoveredCliModel {
  readonly id: string;
  readonly label: string;
  readonly provider?: string;
}

export interface DiscoveredLocalCli {
  readonly id: LocalCliId;
  readonly label: string;
  readonly command: string;
  readonly available: boolean;
  readonly resolvedPath: string | null;
  readonly directNodeEntry: string | null;
  readonly version: string | null;
  readonly defaultModel: string;
  readonly fastModel: string;
  readonly models: readonly DiscoveredCliModel[];
  readonly supportsInteractivePty: boolean;
  readonly supportsHeadlessPrint: boolean;
  readonly authNote: string;
}

export interface LocalCliRegistrySnapshot {
  readonly scannedAt: string;
  readonly clis: readonly DiscoveredLocalCli[];
}

export interface LocalCliInvokeRequest {
  readonly cliId: LocalCliId;
  readonly model?: string;
  readonly systemPrompt?: string;
  readonly userPrompt: string;
  readonly cwd?: string;
  readonly timeoutMs?: number;
}

export interface LocalCliInvokeResult {
  readonly ok: boolean;
  readonly cliId: LocalCliId;
  readonly model: string;
  readonly text: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
}

export interface InteractivePtyCommandSpec {
  readonly file: string;
  readonly args: readonly string[];
  readonly displayCommand: string;
}

interface CliDefinition {
  readonly id: LocalCliId;
  readonly label: string;
  readonly command: string;
  readonly defaultModel: string;
  readonly fastModel: string;
  readonly supportsInteractivePty: boolean;
  readonly supportsHeadlessPrint: boolean;
  readonly authNote: string;
  readonly extraWindowsPaths: () => readonly string[];
  readonly npmEntryRelative?: readonly string[];
}

const CLI_DEFINITIONS: readonly CliDefinition[] = [
  {
    id: 'agy',
    label: 'Antigravity (agy)',
    command: 'agy',
    defaultModel: 'gemini-4-hydrogen-medium',
    fastModel: 'gemini-4-hydrogen-low',
    supportsInteractivePty: true,
    supportsHeadlessPrint: true,
    authNote: 'Uses native Antigravity CLI login (official binary, no proxy)',
    extraWindowsPaths: () => [
      join(process.env['LOCALAPPDATA'] ?? '', 'agy', 'bin', 'agy.exe'),
    ],
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    command: 'codex',
    defaultModel: 'gpt-5.6-terra',
    fastModel: 'gpt-5.6-terra',
    supportsInteractivePty: true,
    supportsHeadlessPrint: true,
    authNote: 'Uses official local Codex CLI login',
    extraWindowsPaths: () => [
      join(process.env['APPDATA'] ?? '', 'npm', 'codex.cmd'),
    ],
    npmEntryRelative: ['node_modules', '@openai', 'codex', 'bin', 'codex.js'],
  },
  {
    id: 'pi',
    label: 'Pi Coding Agent',
    command: 'pi',
    defaultModel: 'magpie/auto/deepseek-v4.1-flash',
    fastModel: 'magpie/auto/deepseek-v4.1-flash',
    supportsInteractivePty: true,
    supportsHeadlessPrint: true,
    authNote: 'Uses official local Pi CLI & configured provider',
    extraWindowsPaths: () => [
      join(process.env['APPDATA'] ?? '', 'npm', 'pi.cmd'),
    ],
    npmEntryRelative: [
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      'dist',
      'cli.js',
    ],
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    command: 'gemini',
    defaultModel: 'gemini-2.5-flash',
    fastModel: 'gemini-2.5-flash',
    supportsInteractivePty: true,
    supportsHeadlessPrint: true,
    authNote: 'Uses official local Gemini CLI login',
    extraWindowsPaths: () => [
      join(process.env['APPDATA'] ?? '', 'npm', 'gemini.cmd'),
    ],
    npmEntryRelative: [
      'node_modules',
      '@google',
      'gemini-cli',
      'dist',
      'index.js',
    ],
  },
  {
    id: 'claude',
    label: 'Claude Code',
    command: 'claude',
    defaultModel: 'claude-sonnet-4-5',
    fastModel: 'claude-haiku-4-5',
    supportsInteractivePty: true,
    supportsHeadlessPrint: true,
    authNote: 'Uses official local Claude Code CLI login',
    extraWindowsPaths: () => [
      join(process.env['APPDATA'] ?? '', 'npm', 'claude.cmd'),
    ],
    npmEntryRelative: [
      'node_modules',
      '@anthropic-ai',
      'claude-code',
      'cli.js',
    ],
  },
  {
    id: 'cursor',
    label: 'Cursor CLI',
    command: 'cursor',
    defaultModel: 'auto',
    fastModel: 'auto',
    supportsInteractivePty: false,
    supportsHeadlessPrint: false,
    authNote: 'Detected official local Cursor IDE CLI',
    extraWindowsPaths: () => [
      join(
        process.env['LOCALAPPDATA'] ?? '',
        'Programs',
        'cursor',
        'resources',
        'app',
        'bin',
        'cursor.cmd',
      ),
    ],
  },
  {
    id: 'opencode',
    label: 'OpenCode CLI',
    command: 'opencode',
    defaultModel: 'deepseek-chat',
    fastModel: 'deepseek-chat',
    supportsInteractivePty: true,
    supportsHeadlessPrint: true,
    authNote: 'Uses official local OpenCode CLI login',
    extraWindowsPaths: () => [
      join(process.env['APPDATA'] ?? '', 'npm', 'opencode.cmd'),
    ],
  },
  {
    id: 'kimi',
    label: 'Kimi CLI',
    command: 'kimi',
    defaultModel: 'kimi-k2',
    fastModel: 'kimi-k2',
    supportsInteractivePty: true,
    supportsHeadlessPrint: true,
    authNote: 'Uses official local Kimi CLI login',
    extraWindowsPaths: () => [],
  },
  {
    id: 'hermes',
    label: 'Hermes CLI',
    command: 'hermes',
    defaultModel: 'hermes-default',
    fastModel: 'hermes-default',
    supportsInteractivePty: true,
    supportsHeadlessPrint: true,
    authNote: 'Uses official local Hermes CLI login',
    extraWindowsPaths: () => [],
  },
];

function resolveOnPath(
  command: string,
  extraWindowsPaths: readonly string[],
): string | null {
  const isWin = process.platform === 'win32';
  const pathEnv = process.env['PATH'] ?? '';
  const exts = isWin ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of pathEnv.split(isWin ? ';' : ':')) {
    const cleanDir = dir.trim().replace(/^"|"$/g, '');
    if (!cleanDir) continue;
    for (const ext of exts) {
      const candidate = join(cleanDir, `${command}${ext}`);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  if (isWin) {
    for (const candidate of extraWindowsPaths) {
      if (candidate && existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

function resolveDirectNodeEntry(def: CliDefinition): string | null {
  if (!def.npmEntryRelative) return null;
  const npmRoot =
    process.platform === 'win32'
      ? join(process.env['APPDATA'] ?? '', 'npm')
      : '/usr/local/lib';
  const candidate = join(npmRoot, ...def.npmEntryRelative);
  return existsSync(candidate) ? candidate : null;
}

function discoverAgyModels(exePath: string): DiscoveredCliModel[] {
  try {
    const res = spawnSync(exePath, ['models'], {
      encoding: 'utf8',
      timeout: 12_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = `${res.stdout ?? ''}`;
    const models: DiscoveredCliModel[] = [];
    for (const rawLine of out.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('Fetching')) continue;
      const [id, label] = line.split(/\t+/);
      if (id && /^[a-z0-9][a-z0-9._-]+$/i.test(id.trim())) {
        models.push({
          id: id.trim(),
          label: (label ?? id).trim(),
          provider: 'antigravity',
        });
      }
    }
    return models;
  } catch {
    return [];
  }
}

function discoverCodexModels(): DiscoveredCliModel[] {
  const home = homedir();
  const out: DiscoveredCliModel[] = [];
  const seen = new Set<string>();
  const cachePath = join(home, '.codex', 'models_cache.json');
  if (existsSync(cachePath)) {
    try {
      const parsed = JSON.parse(readFileSync(cachePath, 'utf8')) as {
        models?: Array<{slug?: string; display_name?: string; id?: string}>;
      };
      const arr = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.models)
          ? parsed.models
          : [];
      for (const item of arr) {
        const id =
          typeof item === 'string' ? item : (item?.slug ?? item?.id ?? '');
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({
          id,
          label:
            typeof item === 'object' && item?.display_name
              ? item.display_name
              : id,
          provider: 'codex',
        });
      }
    } catch {
      // Ignore unreadable local cache.
    }
  }
  const configPath = join(home, '.codex', 'config.toml');
  if (existsSync(configPath)) {
    try {
      const toml = readFileSync(configPath, 'utf8');
      for (const m of toml.matchAll(/(?:review_)?model\s*=\s*"([^"]+)"/g)) {
        const id = m[1]?.trim();
        if (id && !seen.has(id)) {
          seen.add(id);
          out.unshift({id, label: id, provider: 'codex'});
        }
      }
    } catch {
      // Ignore unreadable config.
    }
  }
  return out;
}

function discoverPiModels(
  exePath: string,
  nodeEntry: string | null,
): DiscoveredCliModel[] {
  try {
    const res = nodeEntry
      ? spawnSync(
          process.execPath,
          [nodeEntry, '--no-extensions', '--list-models'],
          {
            encoding: 'utf8',
            timeout: 6_000,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        )
      : spawnSync(exePath, ['--no-extensions', '--list-models'], {
          encoding: 'utf8',
          timeout: 6_000,
          windowsHide: true,
          shell: process.platform === 'win32' && exePath.endsWith('.cmd'),
          stdio: ['ignore', 'pipe', 'pipe'],
        });
    const out = `${res.stdout ?? ''}`;
    const models: DiscoveredCliModel[] = [];
    for (const rawLine of out.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('provider')) continue;
      const cols = trimmed.split(/\s+/);
      if (cols.length >= 2) {
        const provider = cols[0]!;
        const model = cols[1]!;
        if (provider && model && !provider.startsWith('Warning')) {
          models.push({
            id: `${provider}/${model}`,
            label: `${model} (${provider})`,
            provider,
          });
        }
      }
    }
    return models.slice(0, 60);
  } catch {
    return [];
  }
}

function probeVersionFast(
  exePath: string,
  nodeEntry: string | null,
  cliId: LocalCliId,
): string | null {
  if (cliId === 'agy') {
    return 'official-cli';
  }
  try {
    const res = nodeEntry
      ? spawnSync(process.execPath, [nodeEntry, '--version'], {
          encoding: 'utf8',
          timeout: 3_000,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      : spawnSync(exePath, ['--version'], {
          encoding: 'utf8',
          timeout: 3_000,
          windowsHide: true,
          shell: process.platform === 'win32' && exePath.endsWith('.cmd'),
          stdio: ['ignore', 'pipe', 'pipe'],
        });
    const line = `${res.stdout ?? ''}\n${res.stderr ?? ''}`
      .split(/\r?\n/)
      .map(s => s.trim())
      .find(s => /\d+\.\d+/.test(s));
    return line ? line.slice(0, 64) : null;
  } catch {
    return null;
  }
}

let cachedSnapshot: LocalCliRegistrySnapshot | null = null;
let cachedAtMs = 0;
const CACHE_TTL_MS = 60_000;

export function discoverLocalClis(
  forceRefresh = false,
): LocalCliRegistrySnapshot {
  const now = Date.now();
  if (!forceRefresh && cachedSnapshot && now - cachedAtMs < CACHE_TTL_MS) {
    return cachedSnapshot;
  }

  const clis: DiscoveredLocalCli[] = CLI_DEFINITIONS.map(def => {
    const resolvedPath = resolveOnPath(def.command, def.extraWindowsPaths());
    const directNodeEntry = resolvedPath ? resolveDirectNodeEntry(def) : null;
    if (!resolvedPath) {
      return {
        id: def.id,
        label: def.label,
        command: def.command,
        available: false,
        resolvedPath: null,
        directNodeEntry: null,
        version: null,
        defaultModel: def.defaultModel,
        fastModel: def.fastModel,
        models: [{id: def.defaultModel, label: def.defaultModel}],
        supportsInteractivePty: def.supportsInteractivePty,
        supportsHeadlessPrint: def.supportsHeadlessPrint,
        authNote: def.authNote,
      };
    }

    let models: DiscoveredCliModel[] = [];
    const skipSlowSubprobes =
      process.env.FORGEOPS_OFFLINE_DETERMINISTIC === '1';
    if (def.id === 'agy' && !skipSlowSubprobes) {
      models = discoverAgyModels(resolvedPath);
    } else if (def.id === 'codex') {
      models = discoverCodexModels();
    } else if (def.id === 'pi' && !skipSlowSubprobes) {
      models = discoverPiModels(resolvedPath, directNodeEntry);
    }
    if (models.length === 0) {
      models = [{id: def.defaultModel, label: def.defaultModel}];
    }

    const version = probeVersionFast(resolvedPath, directNodeEntry, def.id);
    return {
      id: def.id,
      label: def.label,
      command: def.command,
      available: true,
      resolvedPath,
      directNodeEntry,
      version,
      defaultModel: def.defaultModel,
      fastModel: def.fastModel,
      models,
      supportsInteractivePty: def.supportsInteractivePty,
      supportsHeadlessPrint: def.supportsHeadlessPrint,
      authNote: def.authNote,
    };
  });

  cachedSnapshot = {
    scannedAt: new Date(now).toISOString(),
    clis,
  };
  cachedAtMs = now;
  return cachedSnapshot;
}

export function getDiscoveredCli(
  cliId: LocalCliId,
): DiscoveredLocalCli | undefined {
  return discoverLocalClis().clis.find(c => c.id === cliId);
}

/**
 * Builds the exact official command + arguments to launch an interactive CLI
 * inside a real ConPTY / PTY terminal tab.
 */
export function buildInteractivePtySpec(
  cliId: LocalCliId | 'shell',
  opts?: {readonly model?: string; readonly initialPrompt?: string},
): InteractivePtyCommandSpec {
  const isWin = process.platform === 'win32';
  if (cliId === 'shell') {
    const shell = isWin
      ? 'powershell.exe'
      : process.env['SHELL'] || '/bin/bash';
    return {
      file: shell,
      args: isWin ? ['-NoLogo'] : [],
      displayCommand: isWin ? 'powershell' : shell,
    };
  }

  const cli = getDiscoveredCli(cliId);
  const model =
    opts?.model?.trim() || cli?.fastModel || cli?.defaultModel || '';
  const prompt = opts?.initialPrompt?.trim() || '';

  if (cliId === 'agy') {
    const file = cli?.resolvedPath || 'agy';
    const args: string[] = [];
    if (model) args.push('--model', model);
    if (prompt) args.push('-i', prompt);
    return {
      file,
      args,
      displayCommand: `agy ${args.join(' ')}`.trim(),
    };
  }

  if (cliId === 'codex') {
    const useNode = Boolean(cli?.directNodeEntry);
    const file = useNode ? process.execPath : cli?.resolvedPath || 'codex';
    const args: string[] = useNode ? [cli!.directNodeEntry!] : [];
    if (model) args.push('-m', model);
    args.push('-c', 'model_reasoning_effort="low"');
    if (prompt) args.push(prompt);
    return {
      file,
      args,
      displayCommand: `codex ${model ? `-m ${model}` : ''}`.trim(),
    };
  }

  if (cliId === 'pi') {
    const useNode = Boolean(cli?.directNodeEntry);
    const file = useNode ? process.execPath : cli?.resolvedPath || 'pi';
    const args: string[] = useNode ? [cli!.directNodeEntry!] : [];
    args.push('--no-extensions');
    if (model) {
      const slashIdx = model.indexOf('/');
      if (slashIdx > 0 && !model.startsWith('auto/')) {
        const provider = model.slice(0, slashIdx);
        const modelPart = model.slice(slashIdx + 1);
        args.push('--provider', provider, '--model', modelPart);
      } else {
        args.push('--model', model);
      }
    }
    if (prompt) args.push(prompt);
    return {
      file,
      args,
      displayCommand: `pi ${model ? `--model ${model}` : ''}`.trim(),
    };
  }

  if (cliId === 'claude') {
    const useNode = Boolean(cli?.directNodeEntry);
    const file = useNode ? process.execPath : cli?.resolvedPath || 'claude';
    const args: string[] = useNode ? [cli!.directNodeEntry!] : [];
    if (model) args.push('--model', model);
    if (prompt) args.push(prompt);
    return {
      file,
      args,
      displayCommand: `claude ${model ? `--model ${model}` : ''}`.trim(),
    };
  }

  if (cliId === 'gemini') {
    const useNode = Boolean(cli?.directNodeEntry);
    const file = useNode ? process.execPath : cli?.resolvedPath || 'gemini';
    const args: string[] = useNode ? [cli!.directNodeEntry!] : [];
    if (model) args.push('--model', model);
    if (prompt) args.push('-i', prompt);
    return {
      file,
      args,
      displayCommand: `gemini ${model ? `--model ${model}` : ''}`.trim(),
    };
  }

  return {
    file: cli?.resolvedPath || cliId,
    args: prompt ? [prompt] : [],
    displayCommand: cliId,
  };
}

/**
 * Executes a single non-interactive turn through the user's installed official CLI
 * (zero reverse proxy, zero token harvesting).
 */
export async function invokeLocalCli(
  req: LocalCliInvokeRequest,
): Promise<LocalCliInvokeResult> {
  const t0 = Date.now();
  const cli = getDiscoveredCli(req.cliId);
  const model = req.model?.trim() || cli?.fastModel || cli?.defaultModel || '';
  if (!cli || !cli.available || !cli.resolvedPath) {
    return {
      ok: false,
      cliId: req.cliId,
      model,
      text: '',
      stderr: `Local CLI "${req.cliId}" not found on PATH`,
      durationMs: Date.now() - t0,
      exitCode: null,
      timedOut: false,
    };
  }

  const combinedPrompt = req.systemPrompt?.trim()
    ? `${req.systemPrompt.trim()}\n\n${req.userPrompt.trim()}`
    : req.userPrompt.trim();
  const timeoutMs = req.timeoutMs ?? 60_000;
  const cwd = req.cwd || process.cwd();

  let exe = cli.directNodeEntry ? process.execPath : cli.resolvedPath;
  let args: string[] = [];
  let stdinText: string | null = null;
  let tempDir: string | null = null;
  let outputFile: string | null = null;

  if (req.cliId === 'agy') {
    exe = cli.resolvedPath;
    args = [
      '--model',
      model || 'gemini-4-hydrogen-low',
      '--disable-slash-commands',
      '--output-format',
      'text',
      '-p',
      combinedPrompt,
    ];
  } else if (req.cliId === 'codex') {
    tempDir = mkdtempSync(join(tmpdir(), 'forge-codex-'));
    outputFile = join(tempDir, 'last-msg.txt');
    args = cli.directNodeEntry ? [cli.directNodeEntry] : [];
    args.push(
      'exec',
      '-m',
      model || 'gpt-5.6-terra',
      '-c',
      'model_reasoning_effort="low"',
      '-c',
      'notify=[]',
      '--ephemeral',
      '--skip-git-repo-check',
      '--color',
      'never',
      '-o',
      outputFile,
      '-',
    );
    stdinText = combinedPrompt;
  } else if (req.cliId === 'pi') {
    args = cli.directNodeEntry ? [cli.directNodeEntry] : [];
    args.push(
      '-p',
      '--no-session',
      '--no-tools',
      '--no-extensions',
      '--thinking',
      'off',
    );
    if (model) {
      const slashIdx = model.indexOf('/');
      if (slashIdx > 0 && !model.startsWith('auto/')) {
        args.push(
          '--provider',
          model.slice(0, slashIdx),
          '--model',
          model.slice(slashIdx + 1),
        );
      } else {
        args.push('--model', model);
      }
    }
    args.push(combinedPrompt);
  } else if (req.cliId === 'gemini') {
    args = cli.directNodeEntry ? [cli.directNodeEntry] : [];
    if (model) args.push('--model', model);
    args.push('-p', combinedPrompt);
  } else if (req.cliId === 'claude') {
    args = cli.directNodeEntry ? [cli.directNodeEntry] : [];
    if (model) args.push('--model', model);
    args.push('-p', combinedPrompt);
  } else {
    args = [combinedPrompt];
  }

  return await new Promise<LocalCliInvokeResult>(resolvePromise => {
    const child = spawn(exe, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell:
        !cli.directNodeEntry &&
        process.platform === 'win32' &&
        (exe.endsWith('.cmd') || exe.endsWith('.bat')),
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const finish = (code: number | null, timedOut: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (codexPoll) clearInterval(codexPoll);

      let finalText = stdout.trim();
      if (outputFile && existsSync(outputFile)) {
        try {
          const fromFile = readFileSync(outputFile, 'utf8').trim();
          if (fromFile) finalText = fromFile;
        } catch {
          // Ignore file read errors.
        }
      }
      if (tempDir) {
        try {
          rmSync(tempDir, {recursive: true, force: true});
        } catch {
          // Ignore cleanup errors.
        }
      }

      resolvePromise({
        ok:
          Boolean(finalText) && (!timedOut || Boolean(outputFile && finalText)),
        cliId: req.cliId,
        model,
        text: finalText,
        stderr: stderr.trim(),
        durationMs: Date.now() - t0,
        exitCode: code,
        timedOut,
      });
    };

    // Codex CLI may keep a background hook process alive after writing `-o outputFile`.
    // As soon as `outputFile` is non-empty and stable for 400ms, collect it and terminate cleanly.
    let lastFileLen = 0;
    const codexPoll = outputFile
      ? setInterval(() => {
          if (!outputFile || !existsSync(outputFile)) return;
          try {
            const content = readFileSync(outputFile, 'utf8').trim();
            if (content.length > 0 && content.length === lastFileLen) {
              try {
                child.kill('SIGTERM');
              } catch {
                // Ignore.
              }
              finish(0, false);
            }
            lastFileLen = content.length;
          } catch {
            // Ignore.
          }
        }, 400)
      : null;

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore.
      }
      finish(null, true);
    }, timeoutMs);

    child.stdout.on('data', chunk => {
      stdout += String(chunk);
    });
    child.stderr.on('data', chunk => {
      stderr += String(chunk);
    });
    child.on('error', err => {
      stderr += `\n${err.message}`;
      finish(null, false);
    });
    child.on('close', code => {
      finish(code, false);
    });

    if (stdinText !== null) {
      child.stdin.write(stdinText);
    }
    child.stdin.end();
  });
}
