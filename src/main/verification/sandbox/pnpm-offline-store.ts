import {realpathSync, statSync, lstatSync, readFileSync} from 'node:fs';
import {dirname, isAbsolute, relative, resolve, sep} from 'node:path';

type Probe = (
  args: readonly string[],
  cwd: string,
  extraEnv?: Readonly<Record<string, string>>,
) => Promise<string | undefined>;

function offlineInstallDirectory(
  executable: string,
  args: readonly string[],
): string | undefined {
  if (!/^pnpm(?:\.(?:exe|com|cmd|bat))?$/i.test(executable)) return;
  const separator = args.indexOf('--');
  const options = separator < 0 ? args : args.slice(0, separator);
  if (
    options.some(
      (arg, index) =>
        /^--(?:config[.-])?(?:store[-_]?dir|userconfig|globalconfig|workspace-dir|ignore-workspace|global)(?:=|$)/i.test(
          arg,
        ) ||
        arg === '-g' ||
        /^--(?:no-offline(?:=|$)|offline=(?!true$))/.test(arg) ||
        (arg === '--offline' && options[index + 1] === 'false'),
    ) ||
    !options.some(arg => arg === '--offline' || arg === '--offline=true')
  )
    return;
  let directory: string | undefined;
  let subcommand: string | undefined;
  for (let index = 0; index < options.length; index++) {
    const arg = options[index]!;
    if (arg === '-C' || arg === '--dir' || arg.startsWith('--dir=')) {
      if (directory !== undefined) return;
      directory = arg.startsWith('--dir=') ? arg.slice(6) : options[++index];
      if (!directory || isAbsolute(directory)) return;
    } else if (!arg.startsWith('-')) {
      subcommand ??= arg;
    }
  }
  if (subcommand === 'install' || subcommand === 'i') return directory ?? '.';
}

function isInside(root: string, target: string): boolean {
  const offset = relative(root, target);
  return (
    !isAbsolute(offset) && offset !== '..' && !offset.startsWith(`..${sep}`)
  );
}

function setting(value: string): string | undefined {
  return value && value !== 'undefined' && value !== 'null' ? value : undefined;
}

export async function pnpmOfflineStoreEnvironment(input: {
  readonly executable: string;
  readonly args: readonly string[];
  readonly repositoryRoot: string;
  readonly checkout: string;
  readonly resolveLauncher: () => string | null;
  readonly probe: (
    executable: string,
    ...request: Parameters<Probe>
  ) => ReturnType<Probe>;
}): Promise<Readonly<Record<string, string>> | undefined> {
  if (
    process.platform !== 'win32' ||
    Object.keys(process.env).some(key =>
      /^(?:npm_config_store_dir|pnpm_config_store_dir|pnpm_store_dir)$/i.test(
        key,
      ),
    )
  )
    return;
  const subdirectory = offlineInstallDirectory(input.executable, input.args);
  if (!subdirectory) return;
  try {
    const repository = realpathSync(input.repositoryRoot);
    const checkout = realpathSync(input.checkout);
    if (
      statSync(repository, {bigint: true}).dev ===
      statSync(checkout, {bigint: true}).dev
    )
      return;
    const originCwd = realpathSync(resolve(repository, subdirectory));
    const targetCwd = realpathSync(resolve(checkout, subdirectory));
    if (!isInside(repository, originCwd) || !isInside(checkout, targetCwd))
      return;
    const launcher = input.resolveLauncher();
    if (!launcher || !isAbsolute(launcher)) return;
    const actualLauncher = realpathSync(launcher);
    if (
      isInside(repository, actualLauncher) ||
      isInside(checkout, actualLauncher)
    )
      return;

    const probe: Probe = (args, cwd, extraEnv) =>
      input.probe(launcher, args, cwd, {
        npm_config_offline: 'true',
        npm_config_manage_package_manager_versions: 'false',
        COREPACK_ENABLE_NETWORK: '0',
        ...extraEnv,
      });
    const config = ['config', 'get', 'store-dir'];
    const [originConfig, targetConfig] = await Promise.all([
      probe(config, originCwd),
      probe(config, targetCwd),
    ]);
    if (
      originConfig === undefined ||
      targetConfig === undefined ||
      setting(targetConfig)
    )
      return;
    // pnpm 11 can ignore store-dir in .npmrc. Never override a local selection.
    const localStore = (cwd: string) => {
      const file = resolve(cwd, '.npmrc');
      const stat = lstatSync(file, {throwIfNoEntry: false});
      if (!stat) return undefined;
      if (!stat.isFile() || stat.size > 65536)
        throw Error('Untrusted pnpm configuration');
      const entries = [
        ...readFileSync(file, 'utf8').matchAll(
          /^\s*store[-_]?dir\s*=\s*([^\r\n]*)/gim,
        ),
      ];
      if (entries.length > 1) throw Error('Ambiguous store configuration');
      return entries[0]?.[1]?.trim();
    };
    if (localStore(targetCwd) !== undefined) return;
    const configured = setting(originConfig) ?? localStore(originCwd);
    if (configured && !isAbsolute(configured)) return;
    const store = await probe(['store', 'path'], originCwd);
    if (!store || !isAbsolute(store)) return;
    const effective = realpathSync(store);
    const storeParent = setting(originConfig) ?? dirname(store);
    if (
      isInside(repository, effective) ||
      isInside(repository, realpathSync(storeParent)) ||
      !statSync(effective).isDirectory()
    )
      return;

    const extraEnv = {
      npm_config_store_dir: storeParent,
      pnpm_config_store_dir: storeParent,
    };
    // Round-trip through the same pnpm launcher to validate its store layout and config precedence.
    const target = await probe(['store', 'path'], targetCwd, extraEnv);
    return target &&
      isAbsolute(target) &&
      relative(effective, realpathSync(target)) === ''
      ? extraEnv
      : undefined;
  } catch {
    // A missing cache or inconclusive probe leaves the registered command in charge of the result.
    return undefined;
  }
}
