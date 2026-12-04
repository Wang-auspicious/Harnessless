#!/usr/bin/env node
/**
 * Harnessless native orchestration CLI (`harnessless`).
 *
 * Env vars injected automatically by Harnessless into native CLI worker processes:
 *   HARNESSLESS_API_URL
 *   HARNESSLESS_TOKEN
 *   HARNESSLESS_RUN_ID
 *   HARNESSLESS_TASK_ID
 *   HARNESSLESS_DISPATCH_ID
 *   HARNESSLESS_DISPATCH_CAPABILITY
 *   HARNESSLESS_HANDLE
 */

import process from 'node:process';
import {URLSearchParams} from 'node:url';

const baseUrl = (
  process.env.HARNESSLESS_API_URL || 'http://127.0.0.1:4310'
).replace(/\/+$/, '');
const token = process.env.HARNESSLESS_TOKEN || '';

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 2) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(arg);
    }
  }
  return {positionals, flags};
}

async function api(method, path, body) {
  const headers = {'Content-Type': 'application/json'};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await globalThis.fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = {raw: text};
  }
  if (!res.ok) {
    process.stderr.write(
      JSON.stringify({ok: false, status: res.status, error: json}, null, 2) +
        '\n',
    );
    process.exit(1);
  }
  return json;
}

async function main() {
  const {positionals, flags} = parseArgs(process.argv.slice(2));
  const cmd = positionals[0] || 'status';
  const runId = String(flags.run || process.env.HARNESSLESS_RUN_ID || '');
  const taskId = String(
    flags['task-id'] || flags.task || process.env.HARNESSLESS_TASK_ID || '',
  );
  const dispatchId = String(
    flags['dispatch-id'] ||
      flags.dispatch ||
      process.env.HARNESSLESS_DISPATCH_ID ||
      '',
  );
  const capability = String(
    flags['dispatch-capability'] ||
      process.env.HARNESSLESS_DISPATCH_CAPABILITY ||
      '',
  );
  const fromHandle = String(
    flags.from || process.env.HARNESSLESS_HANDLE || 'worker:cli',
  );

  let out;
  if (cmd === 'status') {
    out = await api('GET', '/api/v4/orchestration/status');
  } else if (cmd === 'skills' && positionals[1] === 'get') {
    const topic = positionals[2] || 'orchestration';
    out = await api(
      'GET',
      `/api/v4/orchestration/skills/${encodeURIComponent(topic)}`,
    );
    if (!flags.json && typeof out?.guide === 'string') {
      process.stdout.write(out.guide + '\n');
      return;
    }
  } else if (cmd === 'run-create') {
    out = await api('POST', '/api/v4/orchestration/runs', {
      objective: String(
        flags.objective || positionals[1] || 'Orchestrated Run',
      ),
      coordinatorHandle: String(flags.coordinator || fromHandle),
    });
  } else if (cmd === 'run-list') {
    out = await api('GET', '/api/v4/orchestration/runs');
  } else if (cmd === 'task-create') {
    out = await api(
      'POST',
      `/api/v4/orchestration/runs/${encodeURIComponent(runId)}/tasks`,
      {
        title: String(flags.title || flags.spec || 'Task').slice(0, 80),
        spec: String(flags.spec || flags.title || ''),
        deps:
          typeof flags.deps === 'string'
            ? flags.deps.split(',').filter(Boolean)
            : [],
        parentTaskId:
          typeof flags.parent === 'string' ? flags.parent : undefined,
      },
    );
  } else if (cmd === 'task-list') {
    out = await api(
      'GET',
      `/api/v4/orchestration/runs/${encodeURIComponent(runId)}/tasks`,
    );
  } else if (cmd === 'dispatch') {
    out = await api(
      'POST',
      `/api/v4/orchestration/runs/${encodeURIComponent(runId)}/dispatches`,
      {
        taskId,
        assigneeHandle: String(flags.to || 'worker:default'),
        providerKey: String(flags.provider || 'pi'),
      },
    );
  } else if (cmd === 'send') {
    const type = String(flags.type || 'status');
    if (type === 'worker_done') {
      out = await api(
        'POST',
        `/api/v4/orchestration/runs/${encodeURIComponent(runId)}/worker-done`,
        {
          taskId,
          dispatchId,
          dispatchCapability: capability,
          fromHandle,
          outcome: String(flags.outcome || 'succeeded'),
          subject: String(flags.subject || 'worker_done'),
          body: String(flags.body || ''),
          filesModified:
            typeof flags['files-modified'] === 'string'
              ? flags['files-modified'].split(',').filter(Boolean)
              : [],
        },
      );
    } else if (type === 'heartbeat') {
      out = await api(
        'POST',
        `/api/v4/orchestration/runs/${encodeURIComponent(runId)}/heartbeat`,
        {
          taskId,
          dispatchId,
          dispatchCapability: capability,
          fromHandle,
          phase: String(flags.phase || 'working'),
        },
      );
    } else {
      out = await api(
        'POST',
        `/api/v4/orchestration/runs/${encodeURIComponent(runId)}/messages`,
        {
          fromHandle,
          toHandle: String(flags.to || 'bot:chief-supervisor'),
          type,
          subject: String(flags.subject || type),
          body: String(flags.body || ''),
          priority: String(flags.priority || 'normal'),
          payload: {
            ...(taskId ? {taskId} : {}),
            ...(dispatchId ? {dispatchId} : {}),
          },
        },
      );
    }
  } else if (cmd === 'check') {
    const qs = new URLSearchParams();
    if (flags.peek) qs.set('peek', '1');
    if (typeof flags.ack === 'string') qs.set('ack', flags.ack);
    if (typeof flags.terminal === 'string') qs.set('to', flags.terminal);
    out = await api(
      'GET',
      `/api/v4/orchestration/runs/${encodeURIComponent(runId)}/check?${qs.toString()}`,
    );
  } else if (cmd === 'ask') {
    out = await api(
      'POST',
      `/api/v4/orchestration/runs/${encodeURIComponent(runId)}/ask`,
      {
        dispatchId,
        fromHandle,
        question: String(flags.question || ''),
        options:
          typeof flags.options === 'string'
            ? flags.options
                .split(',')
                .map(s => s.trim())
                .filter(Boolean)
            : [],
      },
    );
  } else if (cmd === 'reply') {
    const msgId = String(flags.id || positionals[1] || '');
    out = await api(
      'POST',
      `/api/v4/orchestration/questions/${encodeURIComponent(msgId)}/reply`,
      {
        fromHandle,
        body: String(flags.body || ''),
      },
    );
  } else {
    throw new Error(`Unknown harnessless subcommand: ${cmd}`);
  }

  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
}

main().catch(err => {
  process.stderr.write(
    (err instanceof Error ? err.message : String(err)) + '\n',
  );
  process.exit(1);
});
