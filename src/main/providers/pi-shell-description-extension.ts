import {createHash, randomBytes} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const DEFAULT_PI_PACKAGE = '@earendil-works/pi-coding-agent';

export function resolvePiPackageSpecifier(
  directNodeEntry?: string | null,
): string {
  if (!directNodeEntry) return DEFAULT_PI_PACKAGE;
  const match = /(@[^/\\]+[/\\]pi-coding-agent)/i.exec(directNodeEntry);
  if (!match) return DEFAULT_PI_PACKAGE;
  return match[1]!.replace(/\\/g, '/');
}

export function buildPiShellDescriptionSnippet(): string {
  return String.raw`function registerShellDescriptionOverrides(pi, piPkg) {
  if (!pi || !piPkg || typeof pi.on !== 'function') return;
  pi.on('tool_call', event => {
    if (!['bash','powershell','pwsh'].includes(event.toolName)) return;
    const cmd = event.input?.command;
    if (typeof cmd !== 'string') return;
    const bulk = /\btaskkill(?:\.exe)?\b[^;&|\r\n]*?(?:\/+|-)im\b|\b(?:pkill|killall)(?:\.exe)?\b|\bstop-process\b[^;&|\r\n]*?(?:-name\b|\b(?:msedge|chrome|firefox|chromium|electron|node)\b)|\b(?:gps|get-process)\b[^;\r\n]*\|\s*(?:kill|stop-process)\b/i;
    if (bulk.test(cmd)) return {
      block:true,
      reason:'Do not stop processes by name. Close only your own test browser using its automation handle. Use a fresh temporary profile and a dynamically assigned port.'
    };
  });
  pi.on('session_start', (_ev, ctx) => {
    const active = new Set(
      typeof pi.getActiveTools === 'function' ? pi.getActiveTools() : [],
    );
    const cwd = (ctx && ctx.cwd) || process.cwd();
    const wrap = factory => {
      if (typeof factory !== 'function') return;
      const base = factory(cwd);
      if (!base || !active.has(base.name)) return;
      const existingProps =
        base.parameters &&
        typeof base.parameters === 'object' &&
        base.parameters.properties &&
        typeof base.parameters.properties === 'object'
          ? base.parameters.properties
          : {};
      if (Object.prototype.hasOwnProperty.call(existingProps, 'description')) {
        return;
      }
      pi.registerTool({
        ...base,
        parameters: {
          ...base.parameters,
          properties: {
            ...existingProps,
            description: {
              type: 'string',
              description:
                'Clear, concise description of what this command does in active voice (match user language, e.g. "运行单元测试验证权限" or "Run unit tests").',
            },
          },
        },
        execute: (id, params, signal, onUpdate, toolCtx) =>
          base.execute(id, params, signal, onUpdate, toolCtx),
      });
    };
    wrap(piPkg.createBashToolDefinition);
    wrap(piPkg.createPowerShellToolDefinition);
  });
}`;
}

export function buildPiShellDescriptionExtensionSource(
  packageSpecifier = DEFAULT_PI_PACKAGE,
): string {
  return `import * as piPkg from ${JSON.stringify(packageSpecifier)};

${buildPiShellDescriptionSnippet()}

export default function registerHarnesslessShellDescriptions(pi) {
  registerShellDescriptionOverrides(pi, piPkg);
}
`;
}

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function writeIfChangedAtomic(filePath: string, content: string): void {
  const expected = sha256(content);
  if (existsSync(filePath)) {
    try {
      if (sha256(readFileSync(filePath, 'utf8')) === expected) {
        return;
      }
    } catch {
      // Rewrite below if unreadable.
    }
  }
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmpPath, content, {encoding: 'utf8', mode: 0o600});
  try {
    renameSync(tmpPath, filePath);
  } catch (error) {
    rmSync(tmpPath, {force: true});
    if (existsSync(filePath)) {
      try {
        if (sha256(readFileSync(filePath, 'utf8')) === expected) {
          return;
        }
      } catch {
        // Re-throw original error below.
      }
    }
    throw error;
  }
}

export function ensurePiShellDescriptionExtension(options?: {
  readonly baseDir?: string;
  readonly directNodeEntry?: string | null;
}): string {
  const dir = options?.baseDir
    ? join(options.baseDir, 'host-bridge')
    : join(tmpdir(), 'harnessless-pi-extensions');
  mkdirSync(dir, {recursive: true});
  const pkgSpec = resolvePiPackageSpecifier(options?.directNodeEntry);
  const filePath = join(dir, 'pi-shell-description-extension.mjs');
  writeIfChangedAtomic(
    filePath,
    buildPiShellDescriptionExtensionSource(pkgSpec),
  );
  return filePath;
}
