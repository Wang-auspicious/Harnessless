import { createInterface } from 'node:readline';
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_DURATION_MS = 25 * 60 * 1000;

export class Pomodoro {
  constructor(duration = DEFAULT_DURATION_MS) {
    if (!Number.isSafeInteger(duration) || duration <= 0) {
      throw new RangeError('Duration must be a positive integer in milliseconds');
    }
    this.duration = duration;
    this.reset();
  }

  update() {
    if (this.status === 'running') {
      this.remaining = Math.max(0, this.deadline - performance.now());
      if (this.remaining === 0) this.status = 'completed';
    }
    return { remaining: Math.ceil(this.remaining), status: this.status };
  }

  start() {
    if (this.status === 'running') return;
    if (this.status === 'completed') this.reset();
    this.deadline = performance.now() + this.remaining;
    this.status = 'running';
  }

  pause() {
    this.update();
    if (this.status === 'running') this.status = 'paused';
  }

  resume() {
    if (this.status === 'paused') this.start();
  }

  reset() {
    this.remaining = this.duration;
    this.status = 'ready';
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--duration-ms')) {
    throw new Error('Usage: node src/pomodoro.mjs [--duration-ms N]');
  }
  const timer = new Pomodoro(args.length ? Number(args[1]) : DEFAULT_DURATION_MS);
  const input = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  let interval;
  const display = () => {
    const { remaining, status } = timer.update();
    process.stdout.write(`remaining=${remaining}ms status=${status}${status === 'completed' ? ' Pomodoro complete!' : ''}\n`);
    if (status === 'completed') clearInterval(interval);
  };
  const schedule = () => {
    clearInterval(interval);
    interval = setInterval(display, 100);
  };
  process.stdout.write(`Pomodoro: start, pause, resume, reset, quit (default ${DEFAULT_DURATION_MS}ms)\n`);
  display();
  input.on('line', line => {
    switch (line.trim().toLowerCase()) {
      case 'start': timer.start(); schedule(); break;
      case 'pause': timer.pause(); break;
      case 'resume':
        timer.resume();
        if (timer.status === 'running') schedule();
        break;
      case 'reset': timer.reset(); clearInterval(interval); break;
      case 'quit': input.close(); return;
      default: process.stdout.write('Unknown command\n'); return;
    }
    display();
  });
  input.on('close', () => clearInterval(interval));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main();
}
