import {parseCommandChain} from '../verification/sandbox/command-chain.ts';
import {
  eligibleData,
  permittedBuildPath,
  permittedSource,
} from './local-task-files.ts';

interface CheckSpec {
  readonly paths: readonly string[];
  readonly inputs: readonly string[];
  readonly verify: string;
  readonly build?: {
    readonly command: string;
    readonly outputs?: readonly string[];
    readonly siteInput?: {command: string; digest: string};
  };
  readonly supportingFiles?: Readonly<Record<string, string>>;
}

function reportPath(task: CheckSpec, args: readonly string[]) {
  if (!args.length) return;
  const [flag, file] = args;
  const sources = [
    ...task.paths,
    ...task.inputs,
    ...Object.keys(task.supportingFiles ?? {}),
  ];
  if (
    args.length !== 2 ||
    flag !== '--out' ||
    !file ||
    !/^[\p{L}\p{N}._/-]+\.json$/iu.test(file) ||
    file.startsWith('-') ||
    !permittedBuildPath(file.replace(/^\.isolated\//, '')) ||
    sources.some(path => path.toLowerCase() === file.toLowerCase())
  )
    throw Error('Expected a separate relative JSON report for this check.');
  return file;
}

export function localCheckCommands(task: CheckSpec, command: string) {
  const steps = parseCommandChain(command);
  const chain = steps.length === 2;
  const privateBuild = task.build?.outputs?.length === 0;
  const publishes = !!task.build && !privateBuild;
  const replay = task.build?.siteInput;
  if (
    command !== task.verify.trim() ||
    (steps.length !== 1 && !chain) ||
    (publishes && !chain) ||
    (privateBuild && chain !== !!replay) ||
    (replay &&
      (!privateBuild ||
        !/^[a-f0-9]{64}$/.test(replay.digest) ||
        !command.startsWith(replay.command + ' && '))) ||
    (task.build && task.build.command !== command)
  )
    throw Error('Expected the exact task check command: ' + task.verify);
  return steps.map(({executable, args}, index) => {
    const first = chain && index === 0;
    const preflight =
      first && !task.build && executable === 'node' && args[0] === '--check';
    const flag = preflight
      ? '--check'
      : executable === 'node'
        ? '--test'
        : '-B';
    const flags = args[0] === flag ? [flag] : [];
    const script = args[flags.length]?.replace(/^\.\//, '');
    const options = args.slice(flags.length + 1);
    const upstream = first && !!replay;
    const writable = preflight || (task.build && first);
    const scoped =
      !!script &&
      (upstream
        ? Object.hasOwn(task.supportingFiles ?? {}, script)
        : task.paths.includes(script) ||
          (!writable && task.inputs.includes(script)));
    if (
      !script ||
      ((first || publishes) && !upstream && (options.length || !scoped)) ||
      (privateBuild && (!replay || first) && options[0] !== '--site-out') ||
      (replay &&
        !first &&
        (!task.paths.includes(script) || options[0] !== '--out')) ||
      !(
        (executable === 'node' && /\.(?:[cm]?js|ts)$/i.test(script)) ||
        (/^python3?$/.test(executable) && /\.py$/i.test(script))
      )
    )
      throw Error('Expected a direct scoped check command: ' + task.verify);
    if (!permittedSource(script))
      throw Error('Not a permitted check source: ' + script);
    const site = options[0] === '--site-out' ? options[1] : undefined;
    if (
      options[0] === '--site-out' &&
      ((chain && !upstream) ||
        !scoped ||
        options.length !== 2 ||
        !site ||
        !/^\.isolated\/[\p{L}\p{N}_./-]+$/u.test(site) ||
        !permittedBuildPath(site.slice('.isolated/'.length)))
    ) {
      throw Error('Expected a scoped build with a private site directory.');
    }
    const targetCheck =
      options.length === 3 &&
      /^--[a-z][a-z-]*$/.test(options[0]!) &&
      /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,79}$/u.test(options[1]!) &&
      /^--[a-z]+-check$/.test(options[2]!);
    let offset = site ? 2 : targetCheck ? 3 : 0;
    if (options[0] === '--record') {
      const file = options[1];
      if (
        !file ||
        !eligibleData(file) ||
        !file.endsWith('.json') ||
        !task.inputs.includes(file)
      ) {
        throw Error(
          'A registered read-only JSON input is required before checking this task: ' +
            (file ?? '--record'),
        );
      }
      offset = 2;
    }
    if (
      !targetCheck &&
      /^(?:--check|--(?:[a-z]+-)?self-test)$/.test(options[offset] ?? '')
    )
      ++offset;
    const report = reportPath(task, options.slice(offset));
    return {
      executable,
      script,
      site,
      report,
      args: [...flags, './' + script, ...options],
    };
  });
}
