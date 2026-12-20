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
import {basename, join, resolve} from 'node:path';
import {test} from 'node:test';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';
import type {TestPlan} from '../../src/shared/testing-types.ts';
import {executeTestSuite} from '../../src/main/verification/testing/executor.ts';

const modules = process.env['TESTPILOT_VERIFY_NODE_MODULES'];
const trusted = process.env['HARNESSLESS_ALLOW_TRUSTED_TESTPILOT'] === '1';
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
  {skip: !trusted || !process.env['HARNESSLESS_TESTPILOT_PYTHON']},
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
    {
      skip:
        !trusted || !history || !process.env['HARNESSLESS_TESTPILOT_PYTHON'],
    },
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
          "test('rejects an empty registration',async({page},info)=>{",
          "  await page.goto('/');",
          "  await page.getByRole('button',{name:'Register'}).click();",
          "  await expect(page.getByRole('status')).toHaveText('Enter your name',{timeout:2000});",
          "  await page.getByLabel('Student').fill('Ada');",
          "  await page.getByRole('button',{name:'Register'}).click();",
          "  await expect(page.getByRole('status')).toHaveText('Registered');",
          '  for (const width of [390,768,1280]) {',
          '    await page.setViewportSize({width,height:600});',
          "    for (const value of ['Ada','Alan','Mary','Max']) {",
          "      await page.getByLabel('Student').fill(value);",
          "      const file=width+'-'+value+'.png';",
          '      if (width===768) await page.screenshot({path:info.outputPath(file)});',
          "      else await info.attach(file,{body:await page.screenshot(),contentType:'image/png'});",
          '    }',
          '  }',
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
      const captures = report.artifacts?.filter(
        item =>
          item.mediaType === 'image/png' &&
          /(?:390|768|1280)-(?:Ada|Alan|Mary|Max)\.png$/.test(item.name),
      );
      assert.equal(captures?.length, 12);
      assert.equal(new Set(captures.map(item => item.sha256)).size, 12);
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

test(
  'Playwright joins real frontend and backend services, detects a contract regression and records artifacts',
  {
    skip:
      !trusted || !modules || !process.env['TESTPILOT_VERIFY_BROWSER_CHANNEL'],
    timeout: 90_000,
  },
  async t => {
    const root = makeProject();
    try {
      linkModules(root);
      const frontendPort = await availablePort();
      let backendPort = await availablePort();
      if (backendPort === frontendPort) backendPort = await availablePort();
      const baseUrl = `http://127.0.0.1:${frontendPort}`;
      const backendUrl = `http://127.0.0.1:${backendPort}`;
      const fixtureRevision = 'registration-v1-real-http';
      const configuration = {
        testDir: 'tests',
        use: {
          channel: process.env['TESTPILOT_VERIFY_BROWSER_CHANNEL'],
          screenshot: 'on',
        },
        webServer: [
          {
            command: 'node frontend.cjs',
            url: baseUrl,
            reuseExistingServer: false,
          },
          {
            command: 'node backend.cjs',
            url: backendUrl,
            reuseExistingServer: false,
          },
        ],
      };
      writeFileSync(
        join(root, 'playwright.config.cjs'),
        `const config = ${JSON.stringify(configuration)}; config.use.baseURL = process.env.HARNESSLESS_TEST_BASE_URL; module.exports = config;`,
      );
      const html = `<form><label>Name<input name="student"></label><button>Register</button></form><div role="status"></div><script>
      document.querySelector('form').onsubmit = async event => {
        event.preventDefault();
        const student = new FormData(event.target).get('student');
        const response = await fetch(${JSON.stringify(`${backendUrl}/register?student=`)} + encodeURIComponent(student));
        const result = await response.json();
        if (typeof result.message !== 'string') console.error('Registration API response is missing message');
        document.querySelector('[role=status]').textContent = result.message || 'Invalid response';
      };
    </script>`;
      writeFileSync(
        join(root, 'frontend.cjs'),
        `const {createServer} = require('node:http'); createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(${JSON.stringify(html)}); }).listen(${frontendPort}, '127.0.0.1');`,
      );
      const backend = (
        field: string,
      ) => `const {createServer} = require('node:http'); createServer((req, res) => {
      const student = new URL(req.url, '${backendUrl}').searchParams.get('student');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({${field}: student ? 'Registered ' + student : 'Name required', revision: '${fixtureRevision}'}));
    }).listen(${backendPort}, '127.0.0.1');`;
      const server = join(root, 'backend.cjs');
      writeFileSync(server, backend('description'));
      writeFileSync(
        join(root, 'tests/real-registration.spec.cjs'),
        `const {expect, test} = require('@playwright/test');
      test('verifies registration through the real API', async ({page}, info) => {
        const consoleErrors = [], networkErrors = [];
        page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
        page.on('pageerror', err => consoleErrors.push(err.message));
        page.on('requestfailed', request => networkErrors.push(request.failure().errorText));
        try {
          await page.goto('/');
          const observe = () => page.waitForResponse(response => response.url().startsWith('${backendUrl}/register'));
          const invalid = observe();
          await page.getByRole('button', {name: 'Register'}).click();
          const firstResponse = await invalid;
          expect((await firstResponse.json()).revision).toBe(process.env.HARNESSLESS_EXPECTED_REVISION);
          await expect(page.getByRole('status')).toHaveText('Name required', {timeout: 2000});
          await page.getByLabel('Name').fill('Ada');
          const valid = observe();
          await page.getByRole('button', {name: 'Register'}).click();
          expect((await (await valid).json()).message).toBe('Registered Ada');
          await expect(page.getByRole('status')).toHaveText('Registered Ada');
          expect(networkErrors).toEqual([]);
        } finally {
          await info.attach('harnessless-browser-diagnostics', {body: JSON.stringify({consoleErrors, networkErrors}), contentType: 'application/json'});
        }
      });`,
      );
      const run = () =>
        executeTestSuite({
          cwd: root,
          runner: new SandboxProcessRunner(),
          blockedCommandPatterns: [],
          target: {
            id: 'local-staging-fixture',
            baseUrl,
            revision: fixtureRevision,
          },
          plan: {
            framework: 'playwright',
            level: 'system',
            files: ['tests/real-registration.spec.cjs'],
            timeoutMs: 40_000,
            afterCoding: true,
            acceptanceCases: {},
          },
        });
      const failed = await run();
      assert.equal(
        failed.cases[0]?.status,
        'failed',
        JSON.stringify({...failed, artifacts: undefined}),
      );
      assert.deepEqual(failed.browserDiagnostics?.consoleErrors, [
        'Registration API response is missing message',
      ]);
      writeFileSync(server, backend('message'));
      const passed = await run();
      assert.equal(
        passed.passed,
        true,
        JSON.stringify({...passed, artifacts: undefined}),
      );
      assert.equal(passed.target?.revision, fixtureRevision);
      assert.deepEqual(passed.browserDiagnostics, {
        consoleErrors: [],
        networkErrors: [],
      });
      assert.ok(passed.artifacts?.some(item => item.mediaType === 'image/png'));
      assert.ok(
        passed.artifacts?.some(item => item.mediaType === 'application/zip'),
      );
      const destination = process.env['TESTPILOT_INTEGRATION_EVIDENCE_DIR'];
      if (destination) {
        mkdirSync(destination, {recursive: true});
        const output = mkdtempSync(
          join(resolve(destination), 'real-registration-'),
        );
        for (const [label, report] of [
          ['failed', failed],
          ['passed', passed],
        ] as const) {
          const artifacts = report.artifacts?.map(
            ({base64, ...metadata}, index) => {
              const filename = `${label}-${index}-${basename(metadata.name)}`;
              writeFileSync(
                join(output, filename),
                Buffer.from(base64, 'base64'),
              );
              return {...metadata, filename};
            },
          );
          writeFileSync(
            join(output, `${label}.json`),
            JSON.stringify({...report, artifacts}, null, 2),
          );
        }
        t.diagnostic(`Playwright evidence saved in ${output}`);
      }
      for (const url of [baseUrl, backendUrl])
        await assert.rejects(fetch(url, {signal: AbortSignal.timeout(2_000)}));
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
