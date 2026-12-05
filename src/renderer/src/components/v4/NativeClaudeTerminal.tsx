import {useEffect, useRef} from 'react';
import {Terminal} from '@xterm/xterm';
import {FitAddon} from '@xterm/addon-fit';
import type {StudioLang} from './studioLocale.ts';
import {t} from './studioLocale.ts';
import '@xterm/xterm/css/xterm.css';
import './approval/native-claude-terminal.css';

export function NativeClaudeTerminal({
  terminalId,
  language,
}: {
  terminalId: string;
  language: StudioLang;
}) {
  const surface = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const read = window.harnessless?.readClaudeTerminal;
    const write = window.harnessless?.writeClaudeTerminal;
    const resize = window.harnessless?.resizeClaudeTerminal;
    if (!surface.current || !read || !write) return;
    const terminal = new Terminal({
      cols: 100,
      rows: 30,
      scrollback: 300,
      convertEol: false,
      fontFamily: 'Cascadia Mono, Consolas, monospace',
    });
    const host = surface.current;
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host);
    const size = terminal.onResize(({cols, rows}) => {
      void resize?.(terminalId, cols, rows).catch(() => undefined);
    });
    const observer = new ResizeObserver(() => {
      if (host.clientWidth > 0 && host.clientHeight > 0) fit.fit();
    });
    observer.observe(host);
    let keyboard = false;
    let keyboardTimer: ReturnType<typeof setTimeout> | undefined;
    const markKeyboard = () => {
      keyboard = true;
      clearTimeout(keyboardTimer);
      keyboardTimer = setTimeout(() => {
        keyboard = false;
      }, 2000);
    };
    host.addEventListener('keydown', markKeyboard, true);
    host.addEventListener('paste', markKeyboard, true);
    host.addEventListener('input', markKeyboard, true);
    const input = terminal.onData(text => {
      void write(terminalId, text, keyboard).catch(() => undefined);
    });
    let offset = 0;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function pull() {
      try {
        const next = await read!(terminalId, offset);
        if (stopped) return;
        if (next.reset) terminal.reset();
        if (next.output) terminal.write(next.output);
        offset = next.offset;
        if (!next.closed) timer = setTimeout(() => void pull(), 150);
      } catch {
        if (!stopped) timer = setTimeout(() => void pull(), 750);
      }
    }
    void pull();
    return () => {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(keyboardTimer);
      host.removeEventListener('keydown', markKeyboard, true);
      host.removeEventListener('paste', markKeyboard, true);
      host.removeEventListener('input', markKeyboard, true);
      input.dispose();
      observer.disconnect();
      size.dispose();
      terminal.dispose();
    };
  }, [terminalId]);

  return (
    <section
      className="native-claude-terminal"
      data-native-terminal-id={terminalId}
      aria-label={t(language, 'Claude 原生终端', 'Claude terminal')}
    >
      <div className="native-claude-terminal-viewport" ref={surface} />
    </section>
  );
}
