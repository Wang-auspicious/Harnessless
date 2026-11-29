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

const RESIZE_DEBOUNCE_MS = 50;

/**
 * Orca-style edge-to-edge native interactive CLI terminal (`@xterm/xterm` +
 * `@xterm/addon-fit`) streamed over authenticated WebSocket from ConPTY / PTY.
 *
 * Design invariants (matching Orca TerminalPaneSurface):
 * - Zero redundant inner title/status header strip: full native canvas fill.
 * - Effect keyed strictly on `terminal.id` so status ticks never tear down xterm.
 * - RequestAnimationFrame output coalescing for tear-free 60fps TUI redraws.
 * - Debounced ResizeObserver fit so Claude Code / Pi / Codex TUIs stay aligned.
 */
export function NativePtyTerminalView({
  terminal,
  language,
  onCloseTerminal,
  onRestartTerminal,
}: NativePtyTerminalViewProps): ReactElement {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const initialStatusRef = useRef(terminal.status);
  const initialExitCodeRef = useRef(terminal.exitCode);
  const [connState, setConnState] = useState<'connecting' | 'live' | 'exited'>(
    terminal.status === 'exited' ? 'exited' : 'connecting',
  );
  const [exitCode, setExitCode] = useState<number | null>(terminal.exitCode);

  initialStatusRef.current = terminal.status;
  initialExitCodeRef.current = terminal.exitCode;

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    setConnState(
      initialStatusRef.current === 'exited' ? 'exited' : 'connecting',
    );
    setExitCode(initialExitCodeRef.current);

    const xterm = new Terminal({
      cursorBlink: true,
      cursorStyle: 'block',
      fontSize: 13,
      lineHeight: 1.24,
      letterSpacing: 0,
      fontFamily:
        '"Cascadia Mono", "JetBrains Mono", "Consolas", "SFMono-Regular", ui-monospace, monospace',
      scrollback: 10_000,
      smoothScrollDuration: 0,
      allowProposedApi: true,
      theme: {
        background: '#0f1012',
        foreground: '#e5e7eb',
        cursor: '#f3f4f6',
        cursorAccent: '#0f1012',
        selectionBackground: 'rgba(99, 102, 241, 0.30)',
        black: '#18181b',
        red: '#f87171',
        green: '#4ade80',
        yellow: '#fbbf24',
        blue: '#60a5fa',
        magenta: '#c084fc',
        cyan: '#22d3ee',
        white: '#e5e7eb',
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

    let lastCols = 0;
    let lastRows = 0;
    let resizeTimer: number | null = null;
    let pendingWrite = '';
    let writeRafId: number | null = null;
    let disposed = false;

    const flushWrites = (): void => {
      writeRafId = null;
      if (disposed || !pendingWrite) return;
      const chunk = pendingWrite;
      pendingWrite = '';
      xterm.write(chunk);
    };

    const queueWrite = (chunk: string): void => {
      pendingWrite += chunk;
      if (writeRafId === null) {
        writeRafId = window.requestAnimationFrame(flushWrites);
      }
    };

    const wsUrl = buildPtyWsUrl(terminal.id);
    const ws = new WebSocket(wsUrl);

    const fitAndNotify = (force = false): void => {
      if (disposed) return;
      try {
        if (container.clientWidth < 32 || container.clientHeight < 32) {
          return;
        }
        fitAddon.fit();
        const {cols, rows} = xterm;
        if (
          ws.readyState === WebSocket.OPEN &&
          (force || cols !== lastCols || rows !== lastRows)
        ) {
          lastCols = cols;
          lastRows = rows;
          ws.send(JSON.stringify({type: 'resize', cols, rows}));
        }
      } catch {
        // Ignore transient layout measurements while hidden.
      }
    };

    const scheduleResize = (): void => {
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
      }
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        fitAndNotify(false);
      }, RESIZE_DEBOUNCE_MS);
    };

    ws.addEventListener('open', () => {
      if (disposed) return;
      setConnState('live');
      fitAndNotify(true);
      xterm.focus();
    });

    ws.addEventListener('message', ev => {
      if (disposed) return;
      try {
        const msg = JSON.parse(String(ev.data)) as {
          type?: string;
          data?: string;
          exitCode?: number;
        };
        if (msg.type === 'data' && typeof msg.data === 'string') {
          queueWrite(msg.data);
        } else if (msg.type === 'exit') {
          if (writeRafId !== null) {
            window.cancelAnimationFrame(writeRafId);
            flushWrites();
          }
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
      if (disposed) return;
      setConnState('exited');
    });

    const dataDisp = xterm.onData(data => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({type: 'input', data}));
      }
    });

    const ro = new ResizeObserver(() => {
      scheduleResize();
    });
    ro.observe(container);

    const initFitRaf = window.requestAnimationFrame(() => {
      fitAndNotify(true);
    });

    return () => {
      disposed = true;
      window.cancelAnimationFrame(initFitRaf);
      if (writeRafId !== null) {
        window.cancelAnimationFrame(writeRafId);
      }
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
      }
      ro.disconnect();
      dataDisp.dispose();
      try {
        ws.close();
      } catch {
        // Ignore.
      }
      xterm.dispose();
    };
  }, [terminal.id]);

  return (
    <section
      className="hrd-term-island"
      data-testid="hrd-native-pty-terminal"
      data-terminal-id={terminal.id}
      data-cli-id={terminal.cliId}
      onMouseDown={() => {
        const textarea = hostRef.current?.querySelector('textarea');
        if (textarea instanceof HTMLTextAreaElement) {
          textarea.focus();
        }
      }}
    >
      <div
        className="hrd-xterm-host"
        ref={hostRef}
        data-testid="hrd-xterm-canvas"
      />

      {connState === 'exited' ? (
        <div className="hrd-term-exit-bar" data-testid="hrd-pty-exit-bar">
          <span className="hrd-term-exit-label">
            {exitCode !== null
              ? t(language, `进程已退出 (${exitCode})`, `Exited (${exitCode})`)
              : t(language, '进程已退出', 'Process exited')}
          </span>
          {onRestartTerminal ? (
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
            title={t(language, '关闭终端标签', 'Close terminal tab')}
            onClick={() => onCloseTerminal(terminal.id)}
          >
            <CdsIcon name="X" size="xs" />
            <span>{t(language, '关闭', 'Close')}</span>
          </button>
        </div>
      ) : null}
    </section>
  );
}
