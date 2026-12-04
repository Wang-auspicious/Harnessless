import assert from 'node:assert/strict';
import process from 'node:process';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';

const {console, performance} = globalThis;
const runner = new SandboxProcessRunner();

for (const command of ['claude', 'codex', 'gemini']) {
  const started = performance.now();
  const resolved = runner.resolveExecutable(command);
  assert.ok(resolved, `${command} was not found on this host`);
  if (process.platform === 'win32') assert.doesNotMatch(resolved, /\.ps1$/i);
  const probe = await runner.run({
    executable: command,
    args: ['--version'],
    cwd: process.cwd(),
    timeoutMs: 30_000,
  });
  const output = (probe.stdout + probe.stderr).trim();
  console.log(
    JSON.stringify({
      command,
      elapsedMs: Math.round(performance.now() - started),
      timedOut: probe.timedOut,
      exitCode: probe.exitCode,
      version: output.split(/\r?\n/, 1)[0] ?? '',
    }),
  );
  assert.equal(probe.timedOut, false, `${command} --version timed out`);
  assert.equal(probe.exitCode, 0, output);
  assert.ok(output.length > 0, `${command} did not print a version`);
}
