import {useEffect, useState, type ReactElement} from 'react';
import type {ShellToolTrace} from '../../../../shared/v4-types.ts';
import {
  ansiRuns,
  ansiStyle,
  cleanLabel,
  diffKind,
  diffRuns,
  hasAnsi,
  shippedShellLabel,
} from './assets/claude-shell-label.js';
import themes from './assets/claude-shell-themes.json';
import type {StudioLang} from './studioLocale.ts';
import {workspaceSyntax} from './workspace-syntax.ts';

const localized: Record<string, string> = {
  Ran: '执行了',
  Running: '正在执行',
  'Failed to run': '执行失败',
  'a command': '一条命令',
  'Failed to {action}': '执行失败：{action}',
  Pushed: '已推送',
  Pushing: '正在推送',
  Committed: '已提交',
  Committing: '正在提交',
  'No matches': '没有匹配项',
};
const ENCODED_PS_RE = /(?:^|\s)-(?:EncodedCommand|enc)\s+[A-Za-z0-9+/=]{24,}/i;

function unwrapShellCommandForDisplay(raw: string): string {
  let cmd = raw.trim();
  if (!cmd) return '';
  const psMatch =
    /^(?:"[^"]*?(?:powershell|pwsh)(?:\.exe)?"|(?:powershell|pwsh)(?:\.exe)?)\s+(?:(?:-\w+(?:\s+(?!-Command\b|-c\b)\S+)?\s+)*)?(?:-[Cc]ommand|-c)\s+([\s\S]+)$/i.exec(
      cmd,
    );
  if (psMatch?.[1]) {
    cmd = psMatch[1].trim();
  } else {
    const shMatch =
      /^(?:"[^"]*?(?:cmd\.exe|bash|zsh|sh)"|cmd(?:\.exe)?|\/(?:usr\/)?bin\/(?:bash|zsh|sh)|bash|zsh|sh)\s+(?:\/[cC]|-[a-zA-Z]*c)\s+([\s\S]+)$/.exec(
        cmd,
      );
    if (shMatch?.[1]) {
      cmd = shMatch[1].trim();
    }
  }
  if (
    (cmd.startsWith('"') && cmd.endsWith('"')) ||
    (cmd.startsWith("'") && cmd.endsWith("'"))
  ) {
    cmd = cmd.slice(1, -1).trim();
  }
  return cmd;
}

function sanitizeEncodedPowerShell(raw: string): string {
  if (!ENCODED_PS_RE.test(raw)) return raw;
  return 'PowerShell 环境初始化脚本（已自动折叠内部编码参数）';
}

export function shellTitle(
  item: Partial<ShellToolTrace> & {name: string; state: string},
  language: StudioLang,
) {
  const effectiveCommand = item.command
    ? unwrapShellCommandForDisplay(item.command) || item.command
    : item.command;
  if (effectiveCommand && ENCODED_PS_RE.test(effectiveCommand)) {
    const pending = item.state === 'busy' || item.state === 'pending';
    return {
      verb: pending
        ? language === 'en'
          ? 'Preparing'
          : '正在初始化'
        : language === 'en'
          ? 'Prepared'
          : '已初始化',
      summary: language === 'en' ? 'workspace environment' : '工作区环境',
    };
  }
  const shell = item.name.toLowerCase().includes('powershell')
    ? 'PowerShell'
    : 'Bash';
  if (
    !item.description?.trim() &&
    !item.runInBackground &&
    !item.toolUseResult?.gitOperation
  ) {
    const command = effectiveCommand?.trim() ?? '';
    const test = /^pnpm\s+--filter\s+([@\w./-]+)\s+exec\s+vitest\s+run$/.exec(
      command,
    );
    const script = /^npm\s+run\s+([\w:.-]+)$/.exec(command);
    const subject = test
      ? language === 'en'
        ? 'Vitest tests for ' + test[1]
        : test[1] + ' 的 Vitest 测试'
      : script
        ? language === 'en'
          ? 'the npm ' + script[1] + ' script'
          : 'npm 的 ' + script[1] + ' 脚本'
        : undefined;
    if (subject) {
      const pending = item.state === 'busy' || item.state === 'pending';
      const verb =
        language === 'en'
          ? pending
            ? 'Running'
            : item.state === 'failed'
              ? 'Failed to run'
              : 'Ran'
          : pending
            ? '正在运行'
            : item.state === 'failed'
              ? '未能运行'
              : '运行了';
      if (pending || item.state === 'done' || item.state === 'failed')
        return {verb, summary: subject};
    }
    if (command) {
      const firstLine =
        command
          .split(/\r?\n/)
          .find(l => l.trim())
          ?.trim() ?? '';
      const pending = item.state === 'busy' || item.state === 'pending';
      const verb =
        language === 'en'
          ? pending
            ? 'Running'
            : item.state === 'failed'
              ? 'Failed to run'
              : 'Ran'
          : pending
            ? '正在执行'
            : item.state === 'failed'
              ? '执行失败'
              : '执行了';
      if (/\bpython3?\b/i.test(command) && command.includes('\n')) {
        return {
          verb,
          summary: language === 'en' ? 'Python script' : 'Python 脚本',
        };
      }
      if (/^Get-Content\b/i.test(firstLine)) {
        const m = /-(?:LiteralPath|Path)\s+['"]?([^'"\s;]+)/i.exec(firstLine);
        if (m?.[1]) {
          const leaf = m[1].replaceAll('\\', '/').split('/').at(-1) || m[1];
          return {
            verb:
              language === 'en'
                ? pending
                  ? 'Reading'
                  : item.state === 'failed'
                    ? 'Failed to read'
                    : 'Read'
                : pending
                  ? '正在读取'
                  : item.state === 'failed'
                    ? '读取失败'
                    : '读取了',
            summary: leaf,
          };
        }
      }
      if (/^Get-Command\b/i.test(firstLine)) {
        return {
          verb:
            language === 'en'
              ? pending
                ? 'Checking'
                : 'Checked'
              : pending
                ? '正在检查'
                : '检查了',
          summary: language === 'en' ? 'available commands' : '本机命令环境',
        };
      }
    }
  }
  const model = shippedShellLabel(
    {
      formatMessage(message, values = {}) {
        if (values.program)
          return language === 'en'
            ? `${values.article} “${values.program}” command`
            : `一条“${values.program}”命令`;
        const pattern =
          language === 'en'
            ? message.defaultMessage
            : (localized[message.defaultMessage] ?? message.defaultMessage);
        return pattern.replace(
          /\{(\w+)\}/g,
          (match, key) => values[key] ?? match,
        );
      },
    },
    {
      name: shell,
      input: {
        command: effectiveCommand,
        description: item.description,
        run_in_background: item.runInBackground,
      },
      toolUseResult: item.toolUseResult,
      output: item.output,
      status: item.state === 'busy' ? 'running' : 'completed',
      isError: item.state === 'failed',
    },
  );
  const busy = item.state === 'busy' || item.state === 'pending';
  const direct = busy
    ? model.runningLabel
    : item.state === 'failed'
      ? model.failedLabel
      : item.state === 'stopped' ||
          item.state === 'blocked' ||
          model.doneLabelNeedsBackgroundConfirmation
        ? model.neutralLabel
        : model.doneLabel;
  return direct
    ? {verb: cleanLabel(direct), summary: ''}
    : {
        verb: cleanLabel(
          busy
            ? model.runningVerb
            : item.state === 'failed'
              ? (model.failedVerb ?? model.verb)
              : model.verb,
        ),
        summary: model.meta ? cleanLabel(model.meta) : '',
      };
}

type Token = {content: string; color?: string; fontStyle?: number};
let worker: Worker | undefined;
let sequence = 0;
const pending = new Map<number, (lines: Token[][]) => void>();
const registeredWorkspaceLanguages = new Set<string>();

function syntaxWorker() {
  if (worker) return worker;
  worker = new Worker(
    new URL('./assets/claude-highlight.worker.js', import.meta.url),
    {type: 'module'},
  );
  worker.onmessage = ({data}) => {
    const resolve = pending.get(data.id);
    if (!resolve) return;
    pending.delete(data.id);
    resolve(data.tokens ?? []);
  };
  worker.onerror = () => {
    for (const resolve of pending.values()) resolve([]);
    pending.clear();
    registeredWorkspaceLanguages.clear();
    worker?.terminate();
    worker = undefined;
  };
  return worker;
}

export async function highlightWorkspaceSource(
  text: string,
  path: string,
  dark: boolean,
): Promise<Token[][]> {
  const syntax = await workspaceSyntax(path, document.baseURI);
  if (!syntax) return [];
  return new Promise(resolve => {
    const id = ++sequence;
    const theme = themes[dark ? 1 : 0]!;
    const engine = syntaxWorker();
    const registration = registeredWorkspaceLanguages.has(syntax.lang)
      ? undefined
      : syntax.registration;
    pending.set(id, lines => {
      if (registration && lines.length)
        registeredWorkspaceLanguages.add(syntax.lang);
      resolve(lines);
    });
    engine.postMessage({
      id,
      text,
      lang: syntax.lang,
      theme: theme.name,
      themeRegistration: theme,
      langRegistration: registration,
    });
  });
}

export function useClaudeSyntax(command: string, lang: string) {
  const [display, setDisplay] = useState<{command: string; lines: Token[][]}>();
  useEffect(() => {
    if (!command || lang === 'text') return;
    let cancelled = false;
    let request = 0;
    const highlight = async () => {
      pending.delete(request);
      const id = ++sequence;
      request = id;
      const theme =
        themes[document.documentElement.dataset.theme === 'dark' ? 1 : 0]!;
      const grammar =
        lang === 'powershell'
          ? (await import('./assets/claude-powershell-grammar.js')).default
          : undefined;
      if (cancelled || request !== id) return;
      const engine = syntaxWorker();
      pending.set(id, lines => setDisplay({command, lines}));
      engine.postMessage({
        id,
        text: command,
        lang,
        theme: theme.name,
        themeRegistration: theme,
        langRegistration: grammar,
      });
    };
    void highlight();
    const observer = new MutationObserver(() => {
      void highlight();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => {
      cancelled = true;
      pending.delete(request);
      observer.disconnect();
    };
  }, [command, lang]);
  return display?.command === command ? display.lines : undefined;
}

export function ClaudeTokenLine({
  tokens,
  text,
  emphasis,
}: {
  tokens?: Token[];
  text: string;
  emphasis?: [number, number];
}) {
  let offset = 0;
  return (
    <>
      {(tokens?.length ? tokens : [{content: text}]).map((token, index) => {
        const flags = Math.max(0, token.fontStyle ?? 0);
        const start = offset;
        offset += token.content.length;
        const left = emphasis ? Math.max(start, emphasis[0]) - start : 0;
        const right = emphasis ? Math.min(offset, emphasis[1]) - start : 0;
        const chars = token.content;
        return (
          <span
            key={index}
            style={{
              color: token.color,
              fontStyle: flags & 1 ? 'italic' : undefined,
              fontWeight: flags & 2 ? 'bold' : undefined,
              textDecoration: flags & 4 ? 'underline' : undefined,
            }}
          >
            {right > left ? (
              <>
                {chars.slice(0, left)}
                <mark>{chars.slice(left, right)}</mark>
                {chars.slice(right)}
              </>
            ) : (
              chars
            )}
          </span>
        );
      })}
    </>
  );
}

export function ClaudeShellCommand({
  command,
  powershell,
}: {
  command: string;
  powershell: boolean;
}): ReactElement {
  const displayCommand = sanitizeEncodedPowerShell(command);
  const lines = useClaudeSyntax(
    displayCommand,
    powershell ? 'powershell' : 'bash',
  );
  return (
    <div dir="ltr" className="claude-shell-command">
      <span className="claude-shell-prompt" aria-hidden="true">
        {powershell ? '>' : '$'}
        {'\u00a0'}
      </span>
      <pre
        data-clamp={
          displayCommand.length > 300 || displayCommand.split('\n').length > 10
            ? 'true'
            : undefined
        }
      >
        {lines?.length
          ? lines.map((line, index) => (
              <span key={index}>
                {index > 0 ? '\n' : ''}
                <ClaudeTokenLine tokens={line} text="" />
              </span>
            ))
          : displayCommand}
      </pre>
    </div>
  );
}

export function ClaudeShellOutput({
  text,
  command,
  failed,
}: {
  text: string;
  command: string;
  failed: boolean;
}): ReactElement {
  const runs = hasAnsi(text)
    ? ansiRuns(text).map(run => ({
        text: run.text,
        style: ansiStyle(run.style, undefined, run.text),
      }))
    : failed
      ? null
      : diffRuns(text, diffKind(command));
  return (
    <div
      dir="ltr"
      className="claude-shell-output"
      role="group"
      aria-label="Tool output"
      tabIndex={0}
      data-error={failed || undefined}
    >
      {runs
        ? runs.map((run, i) => (
            <span key={i} style={run.style}>
              {run.text}
            </span>
          ))
        : text}
    </div>
  );
}
