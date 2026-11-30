import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {test} from 'node:test';

test('消融报表演练保留九行未知指标，并拒绝覆盖冻结报告和复用旧回执', () => {
  const temp = mkdtempSync(join(tmpdir(), 'forge-ablation-'));
  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      [resolve('scripts/forgebench-runner.mjs'), ...args],
      {encoding: 'utf8', windowsHide: true},
    );
  try {
    const out = join(temp, 'dry');
    assert.equal(run('--dry-run', '--output', out).status, 0);
    const frozen = readFileSync(join(out, 'evidence-bundle.json'), 'utf8');
    const report = JSON.parse(frozen);
    assert.equal(report.结果.length, 9);
    for (const item of report.结果) {
      assert.equal(Object.keys(item.门禁).length, 10);
      assert.equal(Object.keys(item.遥测).length, 8);
      assert.ok(Object.values(item.门禁).every(g => g === null));
      assert.equal(item.ForgeBenchIndex, null);
    }
    assert.notEqual(run('--dry-run', '--output', out).status, 0);
    assert.equal(
      readFileSync(join(out, 'evidence-bundle.json'), 'utf8'),
      frozen,
    );
    writeFileSync(join(temp, 'stale.json'), '{}');
    writeFileSync(
      join(temp, 'campaign.json'),
      JSON.stringify({
        model: report.模型,
        jobs: [
          {
            target: 'vaultstream',
            arm: 'A1',
            receipt: 'stale.json',
            commands: [
              {
                argv: [
                  process.execPath,
                  '-e',
                  'throw new Error("旧证据不应启动生产者")',
                ],
              },
            ],
          },
        ],
      }),
    );
    const real = join(temp, 'real');
    assert.equal(
      run('--campaign', join(temp, 'campaign.json'), '--output', real).status,
      1,
    );
    const row = JSON.parse(
      readFileSync(join(real, 'evidence-bundle.json'), 'utf8'),
    ).结果.find(
      (r: {工程: string; 组别: string}) =>
        r.工程 === 'vaultstream' && r.组别 === 'A1',
    );
    assert.match(row.错误, /上次结果/);
    assert.deepEqual(row.运行, []);
  } finally {
    rmSync(temp, {recursive: true, force: true});
  }
});
