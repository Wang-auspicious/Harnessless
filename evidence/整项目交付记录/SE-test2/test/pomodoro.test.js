const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { realpathSync } = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

function validateReading(reading, duration) {
  assert.ok(reading && Number.isInteger(reading.remaining));
  assert.ok(reading.remaining >= 0 && reading.remaining <= duration);
  if (reading.status === 'completed') assert.equal(reading.remaining, 0);
}

function interact(t, duration) {
  const child = spawn(process.execPath, [path.resolve('src/pomodoro.mjs'), '--duration-ms', String(duration)], { stdio: ['pipe', 'pipe', 'pipe'] });
  const readings = [];
  let buffer = '';
  let stderr = '';
  let closed = false;
  let spawnError;
  child.on('error', error => { spawnError = error; });
  child.on('close', () => { closed = true; });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      const match = /^remaining=(\d+)ms status=(\w+)(.*)$/.exec(line);
      if (match) readings.push({ remaining: Number(match[1]), status: match[2], message: match[3] });
    }
  });
  t.after(() => { child.kill(); });
  return {
    readings,
    send(command) { child.stdin.write(command + '\n'); },
    async waitFor(predicate, from = 0) {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (spawnError) throw spawnError;
        const reading = readings.slice(from).find(predicate);
        if (reading) {
          validateReading(reading, duration);
          return reading;
        }
        if (closed) throw new Error('Timer exited before expected output: ' + stderr);
        await delay(10);
      }
      assert.fail('Timed out waiting for timer output: ' + JSON.stringify(readings));
    }
  };
}

test('starts and decreases remaining time', async t => {
  const duration = 3000;
  const timer = interact(t, duration);
  const initial = await timer.waitFor(r => r.status === 'ready');
  assert.equal(initial.remaining, duration);
  timer.send('start');
  const decreased = await timer.waitFor(r => r.status === 'running' && r.remaining < initial.remaining);
  assert.ok(decreased.remaining < initial.remaining);
  // Verify the independent output validator rejects a corrupted reading.
  const corrupted = { ...decreased, remaining: duration + 1 };
  assert.throws(() => validateReading(corrupted, duration), { code: 'ERR_ASSERTION' });
});

test('pauses, holds remaining time, and resumes countdown', async t => {
  const duration = 5000;
  const timer = interact(t, duration);
  await timer.waitFor(r => r.status === 'ready');
  timer.send('start');
  await timer.waitFor(r => r.status === 'running' && r.remaining < duration - 100);
  let mark = timer.readings.length;
  timer.send('pause');
  const paused = await timer.waitFor(r => r.status === 'paused', mark);
  await delay(300);
  assert.equal(timer.readings.at(-1).remaining, paused.remaining);
  assert.equal(timer.readings.at(-1).status, 'paused');
  mark = timer.readings.length;
  timer.send('resume');
  const resumed = await timer.waitFor(r => r.status === 'running' && r.remaining < paused.remaining, mark);
  assert.ok(resumed.remaining < paused.remaining);
});

test('resets to the initial duration', async t => {
  const duration = 3000;
  const timer = interact(t, duration);
  const initial = await timer.waitFor(r => r.status === 'ready');
  timer.send('start');
  await timer.waitFor(r => r.status === 'running' && r.remaining < duration - 100);
  const mark = timer.readings.length;
  timer.send('reset');
  const reset = await timer.waitFor(r => r.status === 'ready', mark);
  assert.equal(reset.remaining, initial.remaining);
});

test('completes when the timer reaches zero', async t => {
  const timer = interact(t, 250);
  await timer.waitFor(r => r.status === 'ready');
  timer.send('start');
  const completed = await timer.waitFor(r => r.status === 'completed');
  assert.equal(completed.remaining, 0);
  assert.match(completed.message, /Pomodoro complete!/);
});

test('places the pomodoro Node test file in test/', () => {
  const relative = path.relative(realpathSync(process.cwd()), realpathSync(__filename));
  assert.equal(relative.split(path.sep).join('/'), 'test/pomodoro.test.js');
});


test('paused stdout stays fixed when sampled again', async t => {
  const duration = 4000;
  const timer = interact(t, duration);
  await timer.waitFor(r => r.status === 'ready');
  timer.send('start');
  await timer.waitFor(r => r.status === 'running' && r.remaining < duration - 100);
  let mark = timer.readings.length;
  timer.send('pause');
  const paused = await timer.waitFor(r => r.status === 'paused', mark);
  mark = timer.readings.length;
  await delay(400);
  const duringPause = timer.readings.slice(mark);
  assert.equal(timer.readings.at(-1).remaining, paused.remaining);
  assert.equal(timer.readings.at(-1).status, 'paused');
  assert.ok(duringPause.every(r => r.status === 'paused' && r.remaining === paused.remaining));
  assert.ok(!duringPause.some(r => r.remaining < paused.remaining || r.status === 'running' || r.status === 'completed'));
  // Request a fresh terminal reading rather than relying on the last cached reading.
  mark = timer.readings.length;
  timer.send('pause');
  const sampled = await timer.waitFor(r => r.status === 'paused', mark);
  assert.equal(sampled.remaining, paused.remaining);
  assert.notEqual(sampled, paused);
  assert.equal(sampled.status, 'paused');
  assert.ok(!(sampled.remaining < paused.remaining));
  mark = timer.readings.length;
  timer.send('resume');
  const resumed = await timer.waitFor(r => r.status === 'running' && r.remaining < sampled.remaining, mark);
  assert.ok(resumed.remaining < sampled.remaining);
});

test('interactive CLI executes controls through completion and quits cleanly', async t => {
  const duration = 1200;
  const child = spawn(process.execPath, [path.resolve('src/pomodoro.mjs'), '--duration-ms', String(duration)], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  let closed = false;
  let spawnError;
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.on('error', error => { spawnError = error; });
  const exit = new Promise(resolve => child.on('close', (code, signal) => {
    closed = true;
    resolve({ code, signal });
  }));
  t.after(async () => {
    if (!closed) {
      child.stdin.destroy();
      child.kill();
    }
    await exit;
  });
  async function expectOutput(pattern, from = 0) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      const match = pattern.exec(stdout.slice(from));
      if (match) return match;
      if (closed) break;
      await delay(10);
    }
    assert.fail('Missing CLI output: ' + pattern + '\n' + stdout + '\n' + stderr);
  }
  function send(command) {
    const mark = stdout.length;
    child.stdin.write(command + '\n');
    return mark;
  }
  await expectOutput(/remaining=1200ms status=ready\n/);
  let mark = send('invalid-command');
  await expectOutput(/Unknown command\n/, mark);
  await delay(150);
  assert.ok(!stdout.slice(mark).includes('status=running'));
  assert.ok(!stdout.slice(mark).includes('Pomodoro complete!'));
  mark = send('start');
  const running = await expectOutput(/remaining=(\d+)ms status=running\n/, mark);
  assert.ok(Number(running[1]) > 0 && Number(running[1]) <= duration);
  const runningMark = stdout.length;
  const later = await expectOutput(/remaining=(\d+)ms status=running\n/, runningMark);
  assert.ok(Number(later[1]) < Number(running[1]));
  mark = send('pause');
  const paused = await expectOutput(/remaining=(\d+)ms status=paused\n/, mark);
  await delay(250);
  assert.ok(!stdout.slice(mark).includes('status=running'));
  assert.ok(!stdout.slice(mark).includes('status=completed'));
  mark = send('pause');
  const sampled = await expectOutput(/remaining=(\d+)ms status=paused\n/, mark);
  assert.equal(sampled[1], paused[1]);
  mark = send('resume');
  const resumed = await expectOutput(/remaining=(\d+)ms status=running\n/, mark);
  assert.ok(Number(resumed[1]) <= Number(paused[1]));
  const resumedMark = stdout.length;
  const resumedLater = await expectOutput(/remaining=(\d+)ms status=running\n/, resumedMark);
  assert.ok(Number(resumedLater[1]) < Number(paused[1]));
  mark = send('reset');
  await expectOutput(/remaining=1200ms status=ready\n/, mark);
  assert.ok(!stdout.slice(mark).includes('status=completed'));
  mark = send('start');
  await expectOutput(/remaining=0ms status=completed Pomodoro complete!\n/, mark);
  assert.ok(!stdout.slice(mark).includes('Unknown command'));
  send('quit');
  child.stdin.end();
  const result = await Promise.race([exit, delay(5000, null, { ref: false })]);
  assert.ok(result, 'CLI did not exit after quit');
  assert.equal(result.code, 0);
  assert.equal(result.signal, null);
  assert.equal(stderr, '');
});


test('pause emits fresh periodic readings without another command', async t => {
  const duration = 5000;
  const timer = interact(t, duration);
  await timer.waitFor(r => r.status === 'ready');
  timer.send('start');
  await timer.waitFor(r => r.status === 'running' && r.remaining < duration - 100);
  const pauseMark = timer.readings.length;
  timer.send('pause');
  const paused = await timer.waitFor(r => r.status === 'paused', pauseMark);
  const sampleMark = timer.readings.length;
  await timer.waitFor(r => r.status === 'paused', sampleMark);
  await delay(250);
  const samples = timer.readings.slice(sampleMark);
  assert.ok(samples.length >= 2, 'Expected fresh periodic paused output');
  assert.ok(samples.every(r => r.status === 'paused' && r.remaining === paused.remaining));
  assert.ok(!samples.some(r => r.status !== 'paused' || r.remaining !== paused.remaining));
  const resumeMark = timer.readings.length;
  timer.send('resume');
  const resumed = await timer.waitFor(r => r.status === 'running' && r.remaining < paused.remaining, resumeMark);
  assert.ok(resumed.remaining < paused.remaining);
  const laterMark = timer.readings.length;
  const later = await timer.waitFor(r => r.status === 'running' && r.remaining < resumed.remaining, laterMark);
  assert.ok(later.remaining < resumed.remaining);
  assert.notEqual(later.status, 'paused');
});
