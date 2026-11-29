import {useEffect, useRef, useState, type ReactElement} from 'react';
import {Terminal} from '@xterm/xterm';
import {FitAddon} from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type {PtyTerminalRecord} from '../../../../src/server/pty-hub.ts';
import {buildPtyWsUrl} from '../../api/v4-client.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface NativePtyTerminalViewProps {
  readonly terminal: PtyTerminalRecord;
  readonly language: StudioLang;
  readonly onCloseTerminal: (terminalId: string) => void;
  readonly onRestartTerminal?: (terminal: PtyTerminalRecord) => void;
}

/**
 * Genuine native interactive CLI terminal powered by `@xterm/xterm` +
 * `@xterm/addon-fit` connected via authenticated WebSocket to `@lydell/node-pty`
 * (Windows ConPTY / POSIX PTY). Renders the actual native CLI TUI (`agy`,
 * `codex`, `pi`, `claude`, `gemini`, or local shell) with zero fake chat rendering.
 */
export function NativePtyTerminalView({
  terminal,
  language,
  onCloseTerminal,
  onRestartTerminal,
}: NativePtyTerminalViewProps): ReactElement {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [connState, setConnState] = useState<'connecting' | 'live' | 'exited'>(
    terminal.status === 'exited' ? 'exited' : 'connecting',
  );
  const [exitCode, setExitCode] = useState<number | null>(terminal.exitCode);

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    setConnState(terminal.status === 'exited' ? 'exited' : 'connecting');
    setExitCode(terminal.exitCode);

    const xterm = new Terminal({
      cursorBlink: true,
      cursorStyle: 'block',
      fontSize: 13,
      lineHeight: 1.38,
      fontFamily:
        '"anthropic-mono", "Cascadia Mono", "Consolas", "SFMono-Regular", ui-monospace, monospace',
      scrollback: 5000,
      allowProposedApi: true,
      theme: {
        background: '#0a0a0c',
        foreground: '#e4e4e7',
        cursor: '#f4f4f5',
        cursorAccent: '#0a0a0c',
        selectionBackground: 'rgba(134, 172, 234, 0.28)',
        black: '#18181b',
        red: '#f87171',
        green: '#4ade80',
        yellow: '#fbbf24',
        blue: '#60a5fa',
        magenta: '#c084fc',
        cyan: '#22d3ee',
        white: '#e4e4e7',
        brightBlack: '#71717a',
        brightRed: '#fca5a5',
        brightGreen: '#86efac',
        brightYellow: '#fde047',
        brightBlue: '#93c5fd',
        brightMagenta: '#d8b4fe',
        brightCyan: '#67e8f9',
        brightWhite: '#ffffff',
      },
    });

    const fitAddon = new FitAddon();
    xterm.loadAddon(fitAddon);
    xterm.open(container);

    const fitSafe = (): {cols: number; rows: number} | null => {
      try {
        fitAddon.fit();
        return {cols: xterm.cols, rows: xterm.rows};
      } catch {
        return null;
      }
    };

    const wsUrl = buildPtyWsUrl(terminal.id);
    const ws = new WebSocket(wsUrl);

    const sendResize = (): void => {
      const dims = fitSafe();
      if (dims && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({type: 'resize', cols: dims.cols, rows: dims.rows}),
        );
      }
    };

    ws.addEventListener('open', () => {
      setConnState('live');
      sendResize();
      xterm.focus();
    });

    ws.addEventListener('message', ev => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          type?: string;
          data?: string;
          exitCode?: number;
        };
        if (msg.type === 'data' && typeof msg.data === 'string') {
          xterm.write(msg.data);
        } else if (msg.type === 'exit') {
          setConnState('exited');
          setExitCode(typeof msg.exitCode === 'number' ? msg.exitCode : 0);
          xterm.writeln(
            `\r\n\x1b[90m[process exited with code ${msg.exitCode ?? 0}]\x1b[0m`,
          );
        }
      } catch {
        // Ignore malformed frame.
      }
    });

    ws.addEventListener('close', () => {
      setConnState(prev => (prev === 'exited' ? 'exited' : 'exited'));
    });

    const dataDisp = xterm.onData(data => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({type: 'input', data}));
      }
    });

    const ro = new ResizeObserver(() => {
      sendResize();
    });
    ro.observe(container);

    const initFitTimer = window.setTimeout(sendResize, 60);

    return () => {
      window.clearTimeout(initFitTimer);
      ro.disconnect();
      dataDisp.dispose();
      try {
        ws.close();
      } catch {
        // Ignore.
      }
      xterm.dispose();
    };
  }, [terminal.id, terminal.status, terminal.exitCode]);

  const statusPillClass =
    connState === 'live'
      ? ''
      : connState === 'connecting'
        ? 'is-awaiting'
        : 'is-done';

  const statusText =
    connState === 'live'
      ? t(language, 'working', 'running')
      : connState === 'connecting'
        ? t(language, 'connecting', 'connecting')
        : exitCode !== null
          ? `exit ${exitCode}`
          : t(language, 'exited', 'exited');

  return (
    <section
      className="hrd-term-island"
      data-testid="hrd-native-pty-terminal"
      data-terminal-id={terminal.id}
      data-cli-id={terminal.cliId}
    >
      <header className="hrd-term-header">
        <div className="hrd-term-header-left">
          <span
            className={`hrd-tab-dot ${
              connState === 'live'
                ? 'is-running'
                : connState === 'connecting'
                  ? 'is-awaiting'
                  : 'is-done'
            }`}
            aria-hidden="true"
          />
          <strong className="hrd-term-title">{terminal.title}</strong>
          <span className="hrd-term-path" title={terminal.cwd}>
            {terminal.command}
          </span>
        </div>

        <div className="hrd-term-header-right">
          <span className={`hrd-term-status-pill ${statusPillClass}`}>
            <span>•</span>
            <span>{statusText}</span>
          </span>
          {connState === 'exited' && onRestartTerminal ? (
            <button
              type="button"
              className="hrd-term-back-btn"
              onClick={() => onRestartTerminal(terminal)}
            >
              <CdsIcon name="Refresh" size="xs" />
              <span>{t(language, '重启', 'Restart')}</span>
            </button>
          ) : null}
          <button
            type="button"
            className="hrd-term-back-btn"
            data-testid="hrd-pty-close-btn"
            title={t(language, '关闭终端进程', 'Close terminal')}
            onClick={() => onCloseTerminal(terminal.id)}
          >
            <CdsIcon name="X" size="xs" />
            <span>{t(language, '关闭', 'Close')}</span>
          </button>
        </div>
      </header>

      <div
        className="hrd-xterm-host"
        ref={hostRef}
        data-testid="hrd-xterm-canvas"
      />
    </section>
  );
}
