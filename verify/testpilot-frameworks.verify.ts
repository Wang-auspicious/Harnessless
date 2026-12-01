import assert from 'node:assert/strict';
import {
  mkdirSync,
  copyFileSync,
  readdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {test} from 'node:test';
import {SandboxProcessRunner} from '../src/sandbox/process-runner.ts';
import type {TestPlan} from '../src/shared/testing-types.ts';
import {executeTestSuite} from '../src/testing/executor.ts';

const modules = process.env['TESTPILOT_VERIFY_NODE_MODULES'];
const trusted = process.env['FORGEOPS_ALLOW_TRUSTED_TESTPILOT'] === '1';
const history = process.env['TESTPILOT_VERIFY_HISTORY_ROOT'];

async function execute(
  cwd: string,
  plan: Partial<TestPlan> & Pick<TestPlan, 'framework' | 'files'>,
) {
  return executeTestSuite({
    cwd,
    runner: new SandboxProcessRunner(),
    blockedCommandPatterns: [],
    plan: {
      level: 'unit',
      timeoutMs: 30_000,
      afterCoding: true,
      acceptanceCases: {},
      ...plan,
    },
  });
}

function makeProject() {
  const root = mkdtempSync(join(tmpdir(), 'testpilot-framework-'));
  mkdirSync(join(root, 'tests'));
  return root;
}

function linkModules(root: string) {
  symlinkSync(
    resolve(modules!),
    join(root, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
}

test(
  'pytest executes a real test and reports line and branch coverage',
  {skip: !trusted || !process.env['FORGEOPS_TESTPILOT_PYTHON']},
  async () => {
    const root = makeProject();
    try {
      writeFileSync(
        join(root, 'activity.py'),
        'def valid(n):\n    if n > 0:\n        return True\n    return False\n',
      );
      writeFileSync(
        join(root, 'tests/test_activity.py'),
        'from activity import valid\n\ndef test_valid():\n    assert valid(1)\n    assert not valid(0)\n',
      );
      const report = await execute(root, {
        framework: 'pytest',
        files: ['tests/test_activity.py'],
        minLineCoverage: 50,
        minBranchCoverage: 50,
        acceptanceCases: {'AC-PY': 'tests/test_activity.py::test_valid'},
      });
      assert.equal(report.passed, true, JSON.stringify(report));
      assert.equal(report.acceptance['AC-PY'], 'passed');
      assert.equal(report.coverage.branches, 100);
    } finally {
      rmSync(root, {recursive: true, force: true});
    }
  },
);

for (const framework of ['vitest', 'jest'] as const) {
  test(
    `${framework} runs real assertions, regression and coverage`,
    {skip: !trusted || !modules},
    async () => {
      const root = makeProject();
      try {
        linkModules(root);
        writeFileSync(
          join(root, 'package.json'),
          '{"name":"testpilot-framework-fixture","private":true}',
        );
        const source = join(root, 'activity.cjs');
        writeFileSync(source, 'exports.valid = n => n >= 0;\n');
        const file = `tests/activity.test.${framework === 'vitest' ? 'mjs' : 'js'}`;
        writeFileSync(
          join(root, file),
          framework === 'vitest'
            ? "import {expect,test} from 'vitest'; import {valid} from '../activity.mjs'; test('rejects zero',()=>expect(valid(0)).toBe(false));"
            : "const {valid}=require('../activity.cjs'); test('rejects zero',()=>expect(valid(0)).toBe(false));",
        );
        const active =
          framework === 'vitest' ? join(root, 'activity.mjs') : source;
        if (framework === 'vitest')
          writeFileSync(active, 'export const valid = n => n >= 0;\n');
        const run = () =>
          execute(root, {
            framework,
            files: [file],
            minLineCoverage: 1,
            acceptanceCases: {'AC-ZERO': 'rejects zero'},
          });
        const failed = await run();
        assert.equal(failed.passed, false);
        assert.equal(
          failed.acceptance['AC-ZERO'],
          'failed',
          JSON.stringify(failed),
        );
        writeFileSync(
          active,
          framework === 'vitest'
            ? 'export const valid = n => n > 0;\n'
            : 'exports.valid = n => n > 0;\n',
        );
        const report = await run();
        assert.equal(report.passed, true, JSON.stringify(report));
        assert.ok((report.coverage.lines ?? 0) > 0);
      } finally {
        rmSync(root, {recursive: true, force: true});
      }
    },
  );
}

for (const [reference, sample] of [
  ['hw2', 'basic'],
  ['hw2', 'advanced_project'],
  ['hw1', 'edge_cases'],
  ['hw1', 'multi_module'],
] as const) {
  test(
    `Historical ${reference}/${sample} tests execute on an isolated copy`,
    {skip: !trusted || !history || !process.env['FORGEOPS_TESTPILOT_PYTHON']},
    async () => {
      const root = makeProject();
      try {
        const archived = join(history!, reference, 'runs');
        const run = readdirSync(archived, {withFileTypes: true}).find(
          entry => entry.isDirectory() && entry.name.startsWith(`${sample}-`),
        );
        assert.ok(run, `Missing archived tests for ${sample}`);
        const source = join(history!, reference, 'examples', sample);
        for (const entry of readdirSync(source, {withFileTypes: true})) {
          if (entry.isFile() && entry.name.endsWith('.py'))
            copyFileSync(join(source, entry.name), join(root, entry.name));
        }
        const testDir = join(archived, run.name, 'generated_tests');
        const files = readdirSync(testDir, {withFileTypes: true}).filter(
          entry => entry.isFile() && /^test_\w+\.py$/.test(entry.name),
        );
        for (const file of files)
          copyFileSync(
            join(testDir, file.name),
            join(root, 'tests', file.name),
          );
        const report = await execute(root, {
          framework: 'pytest',
          files: files.map(file => `tests/${file.name}`),
          minLineCoverage: 1,
        });
        assert.equal(report.passed, true, JSON.stringify(report));
      } finally {
        rmSync(root, {recursive: true, force: true});
      }
    },
  );
}

async function availablePort(): Promise<number> {
  const server = createServer();
  return new Promise((accept, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(error =>
        error
          ? reject(error)
          : typeof address === 'object' && address
            ? accept(address.port)
            : reject(new Error('No loopback port')),
      );
    });
  });
}

test(
  'Playwright catches and then verifies a repaired web form and saves screenshot and Trace',
  {
    skip:
      !trusted || !modules || !process.env['TESTPILOT_VERIFY_BROWSER_CHANNEL'],
    timeout: 75_000,
  },
  async () => {
    const root = makeProject();
    try {
      linkModules(root);
      const port = await availablePort();
      const channel = process.env['TESTPILOT_VERIFY_BROWSER_CHANNEL'];
      writeFileSync(
        join(root, 'playwright.config.cjs'),
        `module.exports = ${JSON.stringify({testDir: 'tests', use: {baseURL: `http://127.0.0.1:${port}`, channel, screenshot: 'on'}, webServer: {command: 'node server.cjs', url: `http://127.0.0.1:${port}`, reuseExistingServer: false, timeout: 10_000}})};`,
      );
      writeFileSync(
        join(root, 'server.cjs'),
        `const {createServer}=require('node:http'); const {readFileSync}=require('node:fs'); createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end(readFileSync('page.html'));}).listen(${port},'127.0.0.1');`,
      );
      const page = join(root, 'page.html');
      const render = (allowEmpty: boolean) =>
        `<form><label>Student<input name="student"></label><button>Register</button></form><div role="status"></div><script>document.querySelector('form').onsubmit=e=>{e.preventDefault(); const student=new FormData(e.target).get('student');document.querySelector('[role=status]').textContent=student||${allowEmpty}?'Registered':'Enter your name';};</script>`;
      writeFileSync(page, render(true));
      writeFileSync(
        join(root, 'tests/registration.spec.cjs'),
        [
          "const {expect,test}=require('@playwright/test');",
          "test('rejects an empty registration',async({page})=>{",
          "  await page.goto('/');",
          "  await page.getByRole('button',{name:'Register'}).click();",
          "  await expect(page.getByRole('status')).toHaveText('Enter your name',{timeout:2000});",
          "  await page.getByLabel('Student').fill('Ada');",
          "  await page.getByRole('button',{name:'Register'}).click();",
          "  await expect(page.getByRole('status')).toHaveText('Registered');",
          '});',
        ].join('\n'),
      );
      const run = () =>
        execute(root, {
          framework: 'playwright',
          level: 'system',
          files: ['tests/registration.spec.cjs'],
        });
      const failed = await run();
      assert.equal(failed.passed, false);
      assert.equal(
        failed.cases[0]?.status,
        'failed',
        JSON.stringify({...failed, artifacts: undefined}),
      );
      writeFileSync(page, render(false));
      const report = await run();
      assert.equal(
        report.passed,
        true,
        JSON.stringify({...report, artifacts: undefined}),
      );
      assert.ok(report.artifacts?.some(item => item.mediaType === 'image/png'));
      assert.ok(
        report.artifacts?.some(item => item.mediaType === 'application/zip'),
      );
      await assert.rejects(
        fetch(`http://127.0.0.1:${port}`, {signal: AbortSignal.timeout(2_000)}),
      );
    } finally {
      rmSync(root, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      });
    }
  },
);
