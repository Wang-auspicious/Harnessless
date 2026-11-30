import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {parseArgs, promisify} from 'node:util';

const {values: v} = parseArgs({
  options: Object.fromEntries(
    ['repo', 'commit', 'gold', 'baseline', 'target', 'arm', 'output'].map(k => [
      k,
      {type: 'string'},
    ]),
  ),
});
assert.ok(v.repo && v.gold && v.output);
assert.ok(
  ['vaultstream', 'graphlens', 'shortmark'].includes(v.target) &&
    ['A0', 'A1', 'A2'].includes(v.arm),
);
for (const id of [v.commit, v.baseline]) assert.match(id, /^[0-9a-f]{40}$/);
const exec = promisify(execFile);
const git = (dir, args) =>
  exec('git', ['-C', resolve(dir), ...args], {
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
    encoding: 'utf8',
  });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const patterns = {
  '@ts-ignore': '@ts-ignore([^[:alnum:]_]|$)',
  'as any': '(^|[^[:alnum:]_])as[[:space:]]+any([^[:alnum:]_]|$)',
  'eslint-disable': 'eslint-disable',
  '//nolint': '//[[:space:]]*nolint([^[:alnum:]_]|$)',
};
const paths = [
  '*.go',
  '*.ts',
  '*.tsx',
  '*.js',
  '*.jsx',
  '*.mjs',
  '*.cjs',
  '*.mts',
  '*.cts',
];
async function count(dir, commit) {
  const tree = (
    await git(dir, ['rev-parse', commit + '^{tree}'])
  ).stdout.trim();
  const counts = {};
  for (const [key, pattern] of Object.entries(patterns)) {
    try {
      const {stdout} = await git(dir, [
        'grep',
        '-I',
        '--no-color',
        '--no-textconv',
        '-o',
        '-E',
        '-e',
        pattern,
        commit,
        '--',
        ...paths,
      ]);
      counts[key] = stdout.trimEnd().split('\n').length;
    } catch (error) {
      if (error.code !== 1) throw error;
      counts[key] = 0;
    }
  }
  return {commit, tree, counts};
}
const [candidate, reference] = await Promise.all([
  count(v.repo, v.commit),
  count(v.gold, v.baseline),
]);
const output = resolve(v.output);
await mkdir(output, {recursive: true});
const passed = Object.keys(patterns).every(
  key => candidate.counts[key] <= reference.counts[key],
);
const log =
  JSON.stringify(
    {
      口径: '逐项比较冻结 Git 树中的匹配次数。代码文件含测试，匹配也包括源码中的字面文本。',
      路径: paths,
      规则: patterns,
      候选: candidate,
      参照: reference,
    },
    null,
    2,
  ) + '\n';
await writeFile(join(output, 'G4.log'), log, {flag: 'wx'});
const receipt = {
  target: v.target,
  arm: v.arm,
  commit: v.commit,
  tree: candidate.tree,
  metric: 'G4',
  value: passed ? 1 : 0,
  exitCode: passed ? 0 : 1,
  command: ['node', 'scripts/forgebench-static.mjs', ...process.argv.slice(2)],
  log: 'G4.log',
  logSha256: sha(log),
};
await writeFile(
  join(output, 'G4.json'),
  JSON.stringify(receipt, null, 2) + '\n',
  {flag: 'wx'},
);
process.exitCode = receipt.exitCode;
