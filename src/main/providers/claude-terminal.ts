import {randomUUID} from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import {homedir, tmpdir} from 'node:os';
import {basename, join, relative, resolve, sep} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {spawn as spawnPty} from '@lydell/node-pty';
import headless from '@xterm/headless';
import {
  providerRecord,
  type NativeProviderPrompt,
  type NativeTerminalSnapshot,
} from '../../shared/native-provider-prompt.ts';
import {
  forgetNativeProviderPrompt,
  registerNativeProviderPrompt,
} from './native-provider-prompts.ts';
import type {
  LocalCliInvokeRequest,
  LocalCliInvokeResult,
} from './local-cli-discovery.ts';
import {
  claudeTerminalReceipt,
  type ClaudeTerminalDecision,
} from './claude-terminal-receipt.ts';

const HOLD_MS = 122_000;
const OUTPUT_LIMIT = 160_000;
const PERSON_ONLY_WARNING = /\bhooks\b[^.]*\bcannot (?:approve|grant)\b/i;
const HOOKS = [
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'PostToolUseFailure',
  'Stop',
] as const;

interface HeldApproval {
  prompt: NativeProviderPrompt;
  readonly response: ServerResponse;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly path: string;
  handoff: boolean;
  sawDialog: boolean;
  personOnly: boolean;
  offered?: ClaudeTerminalDecision;
}
interface ActiveApproval {
  readonly threadId: string;
  readonly dispatchId?: string;
  current: () => NativeProviderPrompt;
  answer: (
    decision: 'allow' | 'deny',
    by: 'person' | 'coordinator',
    reason: string,
  ) => void;
}
interface ActiveTerminal {
  close: () => void;
  closed: Promise<void>;
  snapshot: (offset: number) => NativeTerminalSnapshot;
  write: (text: string, fromKeyboard: boolean) => void;
  resize: (cols: number, rows: number) => void;
}
const approvals = new Map<string, ActiveApproval>();
const terminals = new Map<string, ActiveTerminal>();

export function terminalApprovalFor(threadId: string, id: string) {
  const entry = approvals.get(id);
  return entry?.threadId === threadId && entry.dispatchId
    ? {...entry, dispatchId: entry.dispatchId}
    : undefined;
}

export function terminalSnapshot(
  id: string,
  offset: number,
): NativeTerminalSnapshot {
  return (
    terminals.get(id)?.snapshot(offset) ?? {
      output: '',
      offset,
      reset: false,
      closed: true,
    }
  );
}

export function writeClaudeTerminal(
  id: string,
  text: string,
  fromKeyboard = true,
): void {
  if (text && text.length <= 16_384)
    terminals.get(id)?.write(text, fromKeyboard);
}

export function resizeClaudeTerminal(
  id: string,
  cols: number,
  rows: number,
): void {
  if (
    Number.isInteger(cols) &&
    Number.isInteger(rows) &&
    cols >= 20 &&
    cols <= 240 &&
    rows >= 8 &&
    rows <= 80
  )
    terminals.get(id)?.resize(cols, rows);
}

export async function closeClaudeTerminals(): Promise<void> {
  const active = [...terminals.values()];
  for (const terminal of active) terminal.close();
  await Promise.all(active.map(terminal => terminal.closed));
}

function readTranscriptTail(path: string): Record<string, unknown>[] {
  let fd: number | undefined;
  try {
    if (!statSync(path).isFile()) return [];
    fd = openSync(
      path,
      constants.O_RDONLY |
        (process.platform === 'win32' ? 0 : constants.O_NONBLOCK),
    );
    const stat = fstatSync(fd);
    if (!stat.isFile()) return [];
    const start = Math.max(0, stat.size - 512 * 1024);
    const data = Buffer.alloc(stat.size - start);
    readSync(fd, data, 0, data.length, start);
    return data
      .toString('utf8')
      .split('\n')
      .flatMap(line => {
        try {
          return [providerRecord(JSON.parse(line))];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function transcriptPath(
  value: unknown,
  session: string,
  env: NodeJS.ProcessEnv,
): string | undefined {
  if (typeof value !== 'string' || basename(value) !== session + '.jsonl')
    return;
  const root = join(
    env['CLAUDE_CONFIG_DIR'] || join(homedir(), '.claude'),
    'projects',
  );
  const candidate = resolve(value);
  const local = relative(resolve(root), candidate);
  if (
    !local ||
    local.startsWith('..' + sep) ||
    local === '..' ||
    resolve(root, local) !== candidate
  )
    return;
  return candidate;
}

function toolResult(path: string, useId: string) {
  for (const entry of readTranscriptTail(path).reverse()) {
    const content = providerRecord(entry.message).content;
    if (!Array.isArray(content)) continue;
    for (const raw of content) {
      const part = providerRecord(raw);
      if (part.type !== 'tool_result' || part.tool_use_id !== useId) continue;
      const text =
        typeof part.content === 'string'
          ? part.content
          : Array.isArray(part.content)
            ? part.content.map(item => providerRecord(item).text ?? '').join('')
            : '';
      return {error: part.is_error === true, text};
    }
  }
}

function reply(
  res: ServerResponse,
  decision?: {behavior: 'allow' | 'deny'; message?: string},
): void {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(200, {'content-type': 'application/json'});
  res.end(
    decision
      ? JSON.stringify({
          hookSpecificOutput: {hookEventName: 'PermissionRequest', decision},
        })
      : '{}',
  );
}

async function hookBody(
  request: IncomingMessage,
): Promise<Record<string, unknown>> {
  let body = '';
  for await (const chunk of request) {
    body += String(chunk);
    if (body.length > 128_000) return {};
  }
  return providerRecord(JSON.parse(body));
}

export async function runClaudeTerminal(
  launch: {file: string; args: readonly string[]},
  req: LocalCliInvokeRequest,
  model: string,
  env: NodeJS.ProcessEnv,
): Promise<LocalCliInvokeResult> {
  const binding = req.claudeTerminal;
  if (!binding || !req.onNativePrompt)
    throw new Error('Claude terminal must belong to a work thread.');
  const cwd = req.cwd || process.cwd();
  const temporary = mkdtempSync(join(tmpdir(), 'harnessless-claude-terminal-'));
  const lifecycle = randomUUID();
  const sessionId = randomUUID();
  const secret = randomUUID();
  const launchAt = Date.now();
  let finishClosing!: () => void;
  const done = new Promise<void>(resolveClose => {
    finishClosing = resolveClose;
  });
  const hooks = new Map<string, {tool: string; input: unknown}>();
  const screen = new headless.Terminal({
    cols: 100,
    rows: 30,
    allowProposedApi: true,
  });
  let hold: HeldApproval | undefined;
  let output = '';
  let base = 0;
  let nativeTranscript: string | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  let queuedWrites = 0;
  const lines = () => {
    const buffer = screen.buffer.active;
    return Array.from(
      {length: screen.rows},
      (_, row) =>
        buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? '',
    )
      .filter(line => line.trim())
      .slice(-14);
  };
  const showsDialog = () => {
    const rows = lines();
    return rows.some(
      (line, i) =>
        /Enter to select|Esc to cancel|Do you want to proceed\?/.test(line) ||
        (/^\s*❯ \d+\. /.test(line) &&
          /^\s+\d+\. /.test(rows[i + 1] ?? rows[i - 1] ?? '')),
    );
  };
  const update = (record: HeldApproval, next: NativeProviderPrompt) => {
    record.prompt = next;
    req.onNativePrompt?.(next);
  };
  const detach = (record: HeldApproval) => {
    clearTimeout(record.timer);
    approvals.delete(record.prompt.id);
    forgetNativeProviderPrompt(record.prompt.id);
  };
  const finishApproval = (
    record: HeldApproval,
    result?: ReturnType<typeof toolResult>,
    ended = false,
  ) => {
    if (hold !== record) return;
    if (!result && !ended) return;
    detach(record);
    reply(record.response);
    hold = undefined;
    update(record, {
      ...record.prompt,
      decision: undefined,
      answeredBy: undefined,
      ...claudeTerminalReceipt(result, record.offered),
    });
  };
  const handoff = (record: HeldApproval) => {
    if (hold !== record || record.handoff || record.offered) return;
    record.handoff = true;
    detach(record);
    reply(record.response);
    update(record, {...record.prompt, status: 'terminal-only'});
  };
  const answer = (
    record: HeldApproval,
    decision: 'allow' | 'deny',
    by: 'person' | 'coordinator',
    reason: string,
  ) => {
    if (
      record !== hold ||
      record.handoff ||
      record.offered ||
      closed ||
      record.response.destroyed
    ) {
      throw new Error('Claude is no longer waiting for this permission.');
    }
    if (queuedWrites > 0)
      throw new Error('Claude is updating the terminal. Try again.');
    if (record.personOnly && decision === 'allow')
      throw new Error(
        'Claude only allows a person at the terminal to approve.',
      );
    if (record.sawDialog && !showsDialog()) {
      handoff(record);
      throw new Error('Claude has already closed this dialog.');
    }
    if (
      record.prompt.expiresAt &&
      Date.parse(record.prompt.expiresAt) <= Date.now()
    ) {
      handoff(record);
      throw new Error('The deadline shown by Claude has passed.');
    }
    const message = reason.trim() || 'User denied this action.';
    record.offered = {decision, by, reason: message};
    detach(record);
    reply(
      record.response,
      decision === 'allow' ? {behavior: 'allow'} : {behavior: 'deny', message},
    );
    update(record, {
      ...record.prompt,
      status: 'answered',
      decision,
      answeredBy: by,
    });
    setTimeout(() => {
      if (closed || hold !== record || !record.offered) return;
      if (showsDialog() || queuedWrites > 0)
        update(record, {
          ...record.prompt,
          status: 'terminal-only',
          decision: undefined,
          answeredBy: undefined,
        });
    }, 1500);
  };
  const offer = (record: HeldApproval, expiresAt: string | undefined) => {
    record.sawDialog = true;
    record.personOnly ||= lines().some(line => PERSON_ONLY_WARNING.test(line));
    const prompt = {
      ...record.prompt,
      expiresAt,
      personOnly: record.personOnly,
    };
    approvals.set(prompt.id, {
      threadId: binding.threadId,
      dispatchId: binding.workerDispatchId,
      current: () => record.prompt,
      answer: (decision, by, reason) => answer(record, decision, by, reason),
    });
    registerNativeProviderPrompt(prompt.id, decision => {
      if (decision.action === 'answer' || decision.action === 'cancel')
        throw new Error('Claude is waiting for a permission decision.');
      answer(record, decision.action, 'person', '');
    });
    update(record, prompt);
  };
  const observe = (
    event: Record<string, unknown>,
    response: ServerResponse,
  ) => {
    if (closed || event.session_id !== sessionId) return reply(response);
    nativeTranscript =
      transcriptPath(event.transcript_path, sessionId, env) ?? nativeTranscript;
    const tool = typeof event.tool_name === 'string' ? event.tool_name : '';
    const id = typeof event.tool_use_id === 'string' ? event.tool_use_id : '';
    if (event.hook_event_name === 'PreToolUse' && tool && id) {
      if (hooks.size >= 64) hooks.delete(hooks.keys().next().value ?? '');
      hooks.set(id, {tool, input: event.tool_input});
    }
    if (
      event.hook_event_name === 'PostToolUse' ||
      event.hook_event_name === 'PostToolUseFailure'
    ) {
      hooks.delete(id);
      if (hold?.prompt.toolUseId === id)
        finishApproval(
          hold,
          toolResult(hold.path, id) ?? {error: false, text: ''},
        );
    }
    if (event.hook_event_name === 'Stop' && hold) {
      finishApproval(hold, toolResult(hold.path, hold.prompt.toolUseId!), true);
      hooks.clear();
    }
    if (
      event.hook_event_name !== 'PermissionRequest' ||
      !nativeTranscript ||
      !tool ||
      event.agent_id
    )
      return reply(response);
    const match = [...hooks].filter(
      ([, entry]) =>
        entry.tool === tool && isDeepStrictEqual(entry.input, event.tool_input),
    );
    if (match.length !== 1) return reply(response);
    if (hold) {
      handoff(hold);
      return reply(response);
    }
    const useId = match[0]![0];
    hooks.delete(useId);
    const input = providerRecord(event.tool_input);
    const detail =
      typeof input.command === 'string'
        ? input.command
        : typeof input.file_path === 'string'
          ? input.file_path
          : undefined;
    const prompt: NativeProviderPrompt = {
      id: randomUUID(),
      provider: 'claude',
      source: 'terminal',
      sessionId,
      toolUseId: useId,
      toolName: tool,
      title: typeof input.description === 'string' ? input.description : tool,
      detail,
      status: 'pending',
      questions: [],
    };
    const record: HeldApproval = {
      prompt,
      response,
      path: nativeTranscript,
      handoff: false,
      sawDialog: false,
      personOnly: false,
      timer: setTimeout(() => handoff(record), HOLD_MS),
    };
    hold = record;
    response.once('close', () => {
      if (!response.writableFinished) handoff(record);
    });
  };
  const server = createServer((request, response) => {
    if (
      request.method !== 'POST' ||
      request.url !== '/' ||
      request.headers['x-harnessless-hook'] !== secret
    ) {
      response.writeHead(404).end();
      return;
    }
    void hookBody(request)
      .then(event => observe(event, response))
      .catch(() => reply(response));
  });
  try {
    await new Promise<void>((accept, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', accept);
    });
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Claude permission bridge could not bind a port.');
    const settings = join(temporary, 'hooks.json');
    writeFileSync(
      settings,
      JSON.stringify({
        hooks: Object.fromEntries(
          HOOKS.map(event => [
            event,
            [
              {
                hooks: [
                  {
                    type: 'http',
                    url: 'http://127.0.0.1:' + address.port + '/',
                    timeout: 130,
                    headers: {'X-Harnessless-Hook': secret},
                  },
                ],
              },
            ],
          ]),
        ),
      }),
      {mode: 0o600},
    );
    if (req.signal?.aborted) throw req.signal.reason;
    const args = [
      ...launch.args,
      '--session-id',
      sessionId,
      '--settings',
      settings,
    ];
    if (req.systemPrompt) args.push('--append-system-prompt', req.systemPrompt);
    args.push('--', req.userPrompt);
    const child = spawnPty(launch.file, args, {
      cwd,
      env,
      cols: 100,
      rows: 30,
      name: 'xterm-256color',
    });
    child.onData(text => {
      queuedWrites += 1;
      screen.write(text, () => {
        queuedWrites -= 1;
      });
      output += text;
      const extra = Math.max(0, output.length - OUTPUT_LIMIT);
      base += extra;
      output = output.slice(extra);
    });
    const stop = () => {
      if (!closed) child.kill();
    };
    terminals.set(lifecycle, {
      close: stop,
      closed: done,
      snapshot: offset => ({
        output: output.slice(Math.max(0, offset - base)),
        offset: base + output.length,
        reset: offset < base,
        closed,
      }),
      write: (text, fromKeyboard) => {
        if (fromKeyboard && hold && !hold.offered && !hold.handoff) {
          const dialogWasVisible = queuedWrites === 0 && showsDialog();
          handoff(hold);
          if (!dialogWasVisible) return;
        }
        child.write(text);
      },
      resize: (cols, rows) => {
        if (screen.cols !== cols || screen.rows !== rows) {
          screen.resize(cols, rows);
          child.resize(cols, rows);
        }
      },
    });
    const abort = () => stop();
    req.signal?.addEventListener('abort', abort, {once: true});
    const exit = new Promise<number | undefined>(done =>
      child.onExit(event => done(event.exitCode)),
    );
    req.onNativeTerminal?.(lifecycle);
    poll = setInterval(() => {
      const record = hold;
      if (!record) return;
      const result = toolResult(record.path, record.prompt.toolUseId!);
      if (result) return finishApproval(record, result);
      if (record.offered || record.handoff || queuedWrites > 0) return;
      if (!showsDialog()) {
        if (record.sawDialog) handoff(record);
        return;
      }
      if (
        !record.personOnly &&
        lines().some(line => PERSON_ONLY_WARNING.test(line))
      ) {
        record.personOnly = true;
        update(record, {...record.prompt, personOnly: true});
      }
      if (record.prompt.expiresAt) return;
      const warning = lines()
        .map(line =>
          /automatically block this request in (\d+):(\d{2})/.exec(line),
        )
        .find(Boolean);
      const expiresAt = warning
        ? new Date(
            Date.now() + (Number(warning[1]) * 60 + Number(warning[2])) * 1000,
          ).toISOString()
        : undefined;
      if (!record.sawDialog) offer(record, expiresAt);
      else if (expiresAt) update(record, {...record.prompt, expiresAt});
    }, 500);
    const code = await exit;
    req.signal?.removeEventListener('abort', abort);
    const text = nativeTranscript
      ? (readTranscriptTail(nativeTranscript)
          .flatMap(entry => {
            if (entry.type !== 'assistant') return [];
            const content = providerRecord(entry.message).content;
            return Array.isArray(content)
              ? content.flatMap(raw => {
                  const part = providerRecord(raw);
                  return part.type === 'text' && typeof part.text === 'string'
                    ? [part.text]
                    : [];
                })
              : [];
          })
          .at(-1) ?? '')
      : '';
    return {
      ok: code === 0,
      ...(code === 0 ? {terminalExit: true as const} : {}),
      cliId: 'claude',
      model,
      text,
      stderr: code === 0 ? '' : 'Claude terminal closed.',
      durationMs: Date.now() - launchAt,
      exitCode: code ?? null,
      timedOut: false,
      providerSessionId: sessionId,
      transcriptPath: nativeTranscript,
    };
  } finally {
    closed = true;
    clearInterval(poll);
    if (hold)
      finishApproval(hold, toolResult(hold.path, hold.prompt.toolUseId!), true);
    terminals.delete(lifecycle);
    screen.dispose();
    server.close();
    server.closeAllConnections();
    try {
      rmSync(temporary, {recursive: true, force: true});
    } finally {
      finishClosing();
    }
  }
}
