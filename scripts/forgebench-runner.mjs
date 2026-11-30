import {setTimeout, clearTimeout} from 'node:timers';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {access, mkdir, readFile, realpath, writeFile} from 'node:fs/promises';
import {dirname, isAbsolute, join, relative, resolve} from 'node:path';
import process from 'node:process';
import console from 'node:console';
import {parseArgs} from 'node:util';

const {values} = parseArgs({
  options: {
    'dry-run': {type: 'boolean'},
    campaign: {type: 'string'},
    output: {type: 'string'},
  },
});
const targets = ['vaultstream', 'shortmark', 'graphlens'];
const arms = ['A0', 'A1', 'A2'];
const model = 'opencode-go/deepseek-v4.1-flash';
const gates = Array.from({length: 10}, (_, i) => 'G' + (i + 1));
const telemetry = [
  'H_touch',
  'H_closure',
  'H_speedup',
  'H_conflict',
  'H_escape',
  'H_recovery',
  'H_sync',
  'H_cost',
];
const weights = {
  vaultstream: {M1: 0.4, M2: 0.2, M3: 0.15, M4: 0.1, M5: 0.15},
  web: {M1: 0.3, M_ui: 0.3, M2: 0.15, M3: 0.1, M4: 0.05, M5: 0.1},
};
const sha = content => createHash('sha256').update(content).digest('hex');
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const dry = values['dry-run'] === true;
const empty = keys => Object.fromEntries(keys.map(k => [k, null]));
const manifest = values.campaign ? await json(values.campaign) : null;
if (!dry && !manifest)
  throw Error('真实评测需要 --campaign 指定独立控制端配置。');
const root = dirname(resolve(values.campaign ?? '.'));
const stamp = new Date()
  .toISOString()
  .replaceAll(':', '-')
  .replaceAll('.', '-');
const output = resolve(
  values.output ??
    join('evidence', 'forgebench-v2.1', (dry ? '演练-' : '实测-') + stamp),
);
await mkdir(dirname(output), {recursive: true});
await mkdir(output, {recursive: false});
// Each configured static argument array belongs to the evaluator. Candidate output is data only.
async function run(command, directory, name) {
  assert.ok(
    command &&
      Array.isArray(command.argv) &&
      command.argv.length &&
      command.argv.every(s => typeof s === 'string'),
  );
  const start = Date.now(),
    logPath = join(directory, name + '.log');
  const {open} = await import('node:fs/promises');
  const log = await open(logPath, 'wx');
  let timeout = false;
  let status;
  try {
    const cwd = await realpath(resolve(root, command.cwd ?? '.'));
    const max = command.timeoutSeconds ?? 7200;
    assert.ok(Number.isSafeInteger(max) && max > 0 && max <= 14400);
    status = await new Promise((done, reject) => {
      const child = spawn(command.argv[0], command.argv.slice(1), {
        cwd,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', log.fd, log.fd],
      });
      const timer = setTimeout(() => {
        timeout = true;
        child.kill();
      }, max * 1000);
      child.once('error', e => {
        clearTimeout(timer);
        reject(e);
      });
      child.once('close', code => {
        clearTimeout(timer);
        done(code);
      });
    });
  } finally {
    await log.close();
  }
  return {
    命令: command.argv,
    退出码: status,
    超时: timeout,
    秒: (Date.now() - start) / 1000,
    日志: name + '.log',
    日志SHA256: sha(await readFile(logPath)),
  };
}
async function verifiedFile(base, path, expected) {
  if (
    typeof path !== 'string' ||
    isAbsolute(path) ||
    !/^([a-f0-9]{64})$/.test(expected)
  )
    throw Error('证据文件或摘要无效');
  const file = await realpath(resolve(base, path));
  const local = relative(await realpath(base), file);
  if (!local || local.startsWith('..') || isAbsolute(local))
    throw Error('证据文件超出评价侧目录');
  const bytes = await readFile(file);
  assert.equal(sha(bytes), expected, '证据摘要与原始文件不一致');
  return bytes;
}
async function normalized(job, row) {
  const receipt = await realpath(resolve(root, job.receipt));
  const bytes = await readFile(receipt),
    r = JSON.parse(bytes);
  assert.equal(r.target, row.工程);
  assert.equal(r.arm, row.组别);
  assert.equal(r.model, model);
  assert.match(r.commit, /^[0-9a-f]{40}$/);
  assert.match(r.tree, /^[0-9a-f]{40}$/);
  row.候选 = r.commit;
  row.源树 = r.tree;
  row.回执SHA256 = sha(bytes);
  const records = [{base: dirname(receipt), record: r}];
  for (const path of job.extraReceipts ?? []) {
    const filename = await realpath(resolve(root, path));
    const data = await readFile(filename);
    const extra = JSON.parse(data);
    for (const k of ['target', 'arm', 'model', 'commit', 'tree'])
      assert.equal(extra[k], r[k], '复验记录不属于这一份候选');
    records.push({base: dirname(filename), record: extra});
    row.独立复验摘要.push(sha(data));
  }
  for (const {base, record} of records) {
    for (const [file, sum] of Object.entries(record.sources ?? {}))
      await verifiedFile(base, file, sum);
    if (record.observed)
      row.运行观测 = JSON.parse(
        await verifiedFile(base, record.observed.file, record.observed.sha256),
      );
    for (const key of [...gates, ...Object.keys(row.质量分量), ...telemetry]) {
      const metric = record.metrics?.[key];
      if (!metric) continue;
      const checked = JSON.parse(
        await verifiedFile(base, metric.file, metric.sha256),
      );
      assert.equal(checked.commit, r.commit);
      assert.equal(checked.tree, r.tree);
      assert.equal(checked.target, r.target);
      assert.equal(checked.arm, r.arm);
      assert.equal(checked.metric, key);
      if (gates.includes(key)) {
        if (row.工程 === 'vaultstream' && gates.indexOf(key) >= 6) continue;
        assert.ok([0, 1].includes(checked.value));
        assert.ok(
          Number.isInteger(checked.exitCode) &&
            Array.isArray(checked.command) &&
            checked.command.length,
        );
        await verifiedFile(base, checked.log, checked.logSha256);
        assert.equal(checked.value, checked.exitCode === 0 ? 1 : 0);
        if (row.门禁[key] !== null)
          assert.equal(
            row.门禁[key],
            checked.value,
            '独立复验与既有门禁结果不一致',
          );
        row.门禁[key] = checked.value;
      } else if (Object.hasOwn(row.质量分量, key)) {
        assert.ok(
          Number.isFinite(checked.value) &&
            checked.value >= 0 &&
            checked.value <= 1,
        );
        row.质量分量[key] = checked.value;
      } else {
        assert.ok(
          (Number.isFinite(checked.value) && checked.value >= 0) ||
            (checked.value &&
              typeof checked.value === 'object' &&
              !Array.isArray(checked.value) &&
              Object.values(checked.value).length &&
              Object.values(checked.value).every(
                v => Number.isFinite(v) && v >= 0,
              )),
        );
        row.遥测[key] = checked.value;
      }
      row.凭证[key] = metric.sha256;
    }
  }
  const applicable = gates
    .slice(0, row.工程 === 'vaultstream' ? 6 : 10)
    .map(k => row.门禁[k]);
  row.结论 = applicable.includes(0)
    ? '硬门禁失败'
    : applicable.includes(null)
      ? '证据未齐'
      : '硬门禁通过';
  const w = weights[row.工程] ?? weights.web;
  if (Object.keys(w).every(k => row.质量分量[k] !== null))
    row.ForgeBenchIndex =
      100 * Object.entries(w).reduce((v, [k, n]) => v + n * row.质量分量[k], 0);
}
const jobs = manifest?.jobs ?? [];
if (manifest) {
  assert.equal(manifest.model, model);
  assert.ok(Array.isArray(jobs));
  const keys = jobs.map(j => j.target + '/' + j.arm);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(
    jobs.every(
      j =>
        targets.includes(j.target) &&
        arms.includes(j.arm) &&
        typeof j.receipt === 'string',
    ),
  );
}
const rows = [];
for (const target of targets)
  for (const arm of arms) {
    const row = {
      工程: target,
      组别: arm,
      模型: model,
      候选: null,
      源树: null,
      门禁: empty(gates),
      质量分量: empty(Object.keys(weights[target] ?? weights.web)),
      ForgeBenchIndex: null,
      遥测: empty(telemetry),
      凭证: {},
      回执SHA256: null,
      独立复验摘要: [],
      运行: [],
      运行观测: null,
      结论: dry ? '仅演练' : '缺少实测',
      错误: null,
    };
    rows.push(row);
    if (dry) continue;
    const job = jobs.find(j => j.target === target && j.arm === arm);
    if (!job) continue;
    try {
      const directory = join(output, target + '-' + arm);
      await mkdir(directory);
      if (job.commands?.length) {
        const exists = await access(resolve(root, job.receipt)).then(
          () => true,
          e => {
            if (e.code === 'ENOENT') return false;
            throw e;
          },
        );
        assert.ok(!exists, '启动生产者前的回执路径必须为空，防止误读上次结果');
      }
      for (const [i, command] of (job.commands ?? []).entries()) {
        const result = await run(command, directory, '步骤-' + (i + 1));
        row.运行.push(result);
        if (result.退出码 !== 0 || result.超时)
          throw Error('评价步骤失败，原始退出码与日志已保留');
      }
      await normalized(job, row);
    } catch (error) {
      row.错误 = String(error.message ?? error);
      row.结论 = '实测未完成';
    }
  }
const comparable = (r, s) =>
  r?.遥测.H_cost?.wallSeconds > 0 &&
  s?.遥测.H_cost?.wallSeconds > 0 &&
  r.结论 === '硬门禁通过' &&
  s.结论 === '硬门禁通过';
for (const target of targets) {
  const serial = rows.find(r => r.工程 === target && r.组别 === 'A1'),
    full = rows.find(r => r.工程 === target && r.组别 === 'A2');
  if (comparable(serial, full))
    full.遥测.H_speedup =
      serial.遥测.H_cost.wallSeconds / full.遥测.H_cost.wallSeconds;
}
const bundle = {
  版本: 'ForgeBench v2.1',
  模式: dry ? '演练' : '真实',
  模型: model,
  生成于: new Date().toISOString(),
  说明: 'null 表示未测。系统 CLI 仅适用 G1 至 G6。',
  结果: rows,
};
const contents = JSON.stringify(bundle, null, 2) + '\n';
const table = [
  '# 三仓消融对照',
  '',
  bundle.说明,
  '',
  '| 工程 | 组别 | 实际令牌 | 用时（秒） | 冻结文件数 | 执行状态 |',
  '|---|---|---:|---:|---:|---|',
  ...rows.map(
    r =>
      '| ' +
      [
        r.工程,
        r.组别,
        r.运行观测?.报告令牌 ?? '未测',
        r.运行观测?.总秒数 ?? '未测',
        r.运行观测?.文件数 ?? '未测',
        r.运行观测?.状态 ?? r.结论,
      ].join(' | ') +
      ' |',
  ),
  '',
  '| 工程 | 组别 | 结论 | ' + gates.join(' | ') + ' | ForgeBenchIndex |',
  '|' +
    Array(gates.length + 4)
      .fill('---')
      .join('|') +
    '|',
  ...rows.map(
    r =>
      '| ' +
      [
        r.工程,
        r.组别,
        r.结论,
        ...gates.map((k, i) =>
          r.工程 === 'vaultstream' && i >= 6 ? '不适用' : (r.门禁[k] ?? '未测'),
        ),
        r.ForgeBenchIndex?.toFixed(2) ?? '未测',
      ].join(' | ') +
      ' |',
  ),
  '',
  '| 工程 | 组别 | ' + telemetry.join(' | ') + ' |',
  '|' +
    Array(telemetry.length + 2)
      .fill('---')
      .join('|') +
    '|',
  ...rows.map(
    r =>
      '| ' +
      [
        r.工程,
        r.组别,
        ...telemetry.map(k =>
          r.遥测[k] === null ? '未测' : JSON.stringify(r.遥测[k]),
        ),
      ].join(' | ') +
      ' |',
  ),
  '',
  '证据包 SHA-256 为 `' + sha(contents) + '`。',
  '',
];
await writeFile(join(output, 'evidence-bundle.json'), contents, {flag: 'wx'});
await writeFile(join(output, 'ablation-bundle.json'), contents, {flag: 'wx'});
await writeFile(join(output, 'ablation-report.md'), table.join('\n'), {
  flag: 'wx',
});
console.log(
  JSON.stringify({
    目录: output,
    组数: rows.length,
    模式: bundle.模式,
    证据摘要: sha(contents),
  }),
);
if (
  !dry &&
  rows.some(r => r.结论 !== '硬门禁通过' || r.ForgeBenchIndex === null)
)
  process.exitCode = 1;
