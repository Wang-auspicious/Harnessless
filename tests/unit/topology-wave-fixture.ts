import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';
import {TaskGitCandidate} from '../../src/main/git/task-git-candidate.ts';
import {
  sealWaveZero,
  contractStillFrozen,
  verifyIntegration,
} from '../../src/main/orchestration/execution-wave-contract.ts';
export async function compileWaveFixtures() {
  const runner = new SandboxProcessRunner();
  assert.ok(
    runner.resolveExecutable('go'),
    'Wave 0 compilation requires Go 1.20 or later on PATH (go version).',
  );
  const temp = mkdtempSync(join(tmpdir(), 'forge-wave0-'));
  const root = join(temp, 'repo');
  mkdirSync(root);
  const worktreesRoot = join(temp, 'worktrees');
  mkdirSync(worktreesRoot);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=Verifier',
        '-c',
        'user.email=test@localhost',
        ...args,
      ],
      {cwd, windowsHide: true, encoding: 'utf8'},
    ).trim();
  const write = (p: string, value: string) =>
    writeFileSync(join(root, p), value);
  const commit = (cwd: string, title: string) => {
    git(cwd, 'add', '.');
    git(cwd, 'commit', '-qm', title);
    return git(cwd, 'rev-parse', 'HEAD');
  };
  const w = {
    git: new TaskGitCandidate(runner),
    runner,
    worktree: root,
    worktreesRoot,
  };
  try {
    git(root, 'init', '-q', '-b', 'main');
    mkdirSync(join(root, 'contracts'));
    write('contracts/dto.ts', 'export interface DTO { id:number }\n');
    write(
      'app.ts',
      "import type{DTO} from './contracts/dto';export const body:DTO={id:'invalid'};\n",
    );
    write(
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          types: [],
        },
        include: ['**/*.ts'],
      }),
    );
    write('go.mod', 'module example.invalid/factory\n\ngo 1.20\n');
    write(
      'contracts/dto.go',
      'package contracts\ntype DTO struct { ID int };var Example = DTO{ID:"bad"}\n',
    );
    write(
      'package.json',
      JSON.stringify({scripts: {'test:contract': 'node contract.cjs'}}),
    );
    write(
      'contract.cjs',
      "const fs=require('node:fs');if(fs.existsSync('bad.flag'))process.exit(9);\n",
    );
    commit(root, 'invalid');
    const bad = await sealWaveZero(w, []);
    assert.equal(bad.passed, false);
    assert.equal(bad.compilers.length, 2);
    assert.ok(bad.compilers.every(c => c.exitCode !== 0));
    write(
      'app.ts',
      "import type{DTO} from './contracts/dto';export const body:DTO={id:7};\n",
    );
    write(
      'contracts/dto.go',
      'package contracts\ntype DTO struct { ID int };var Example = DTO{ID:7}\n',
    );
    const base = commit(root, 'valid');
    const seal = await sealWaveZero(w, []);
    assert.ok(seal.passed, JSON.stringify(seal));
    assert.ok(await contractStillFrozen(w, seal, base));
    const child = join(temp, 'child');
    git(root, 'worktree', 'add', '-q', '-b', 'feature/slice', child, base);
    writeFileSync(join(child, 'new.txt'), 'complete');
    const ok = commit(child, 'candidate');
    const sibling = join(temp, 'sibling');
    git(root, 'worktree', 'add', '-q', '-b', 'feature/other', sibling, base);
    writeFileSync(join(sibling, 'other.txt'), 'independent');
    const other = commit(sibling, 'disjoint module');
    const registered = () => git(root, 'worktree', 'list', '--porcelain');
    const beforeMerge = registered();
    const merged = await verifyIntegration(w, base, [ok, other], seal);
    assert.equal(merged.passed, true, JSON.stringify(merged));
    assert.equal(registered(), beforeMerge);
    assert.equal(git(root, 'rev-parse', 'HEAD'), base);
    writeFileSync(join(child, 'bad.flag'), 'break public contract');
    const broken = commit(child, 'public contract regression');
    const beforeRejection = registered();
    const rejected = await verifyIntegration(w, base, [ok, broken], seal);
    assert.equal(rejected.passed, false);
    assert.equal(rejected.contractTests[0]?.exitCode, 9);
    assert.equal(registered(), beforeRejection);
    write('contracts/dto.ts', 'export interface DTO { id:string }\n');
    const changed = commit(root, 'change contract');
    assert.equal(await contractStillFrozen(w, seal, changed), false);
    if (process.env.FORGE_TOPOLOGY_EVIDENCE_DIR) {
      writeFileSync(
        join(process.env.FORGE_TOPOLOGY_EVIDENCE_DIR, 'wave-receipts.json'),
        JSON.stringify(
          {
            bad,
            seal,
            disjointCandidates: [ok, other],
            merged,
            rejected,
            baseHead: base,
            changedContractHead: changed,
            staleSealRejected: !(await contractStillFrozen(w, seal, changed)),
          },
          null,
          2,
        ) + '\n',
      );
    }
  } finally {
    rmSync(temp, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 50,
    });
  }
}
