import {useConversationFiles} from './ConversationFileReceipts.tsx';
import {claudeFileIconHtml} from './ClaudeFileIcon.tsx';
import {artifactUrl} from '../../../../shared/conversation-files.ts';
import type {ConversationFileTarget} from '../../../../shared/conversation-files.ts';
import {
  useEffect,
  useRef,
  useMemo,
  type MouseEvent,
  type ReactElement,
} from 'react';
import './assets/claude-answer-prose.css';
import {renderMarkdownToHtml} from '../../lib/mp-markdown/chatMarkdown.ts';

export interface MpMarkdownProps {
  readonly text: string;
  readonly sourceLocations?: boolean;
  readonly className?: string;
  readonly onMentionClick?: (mention: string) => void;
  readonly onImageClick?: (src: string, alt: string) => void;
  readonly onFileClick?: (filePath: string) => void;
}

export function MpMarkdown({
  text,
  sourceLocations = false,
  className,
  onMentionClick,
  onImageClick,
  onFileClick,
}: MpMarkdownProps): ReactElement {
  const files = useConversationFiles();
  const host = useRef<HTMLDivElement>(null);
  const targets = useRef<Record<string, ConversationFileTarget | null>>({});
  const html = useMemo(
    () => renderMarkdownToHtml(text, sourceLocations),
    [text, sourceLocations],
  );

  useEffect(() => {
    let stale = false;
    const root = host.current;
    if (!root) return;
    const links = [
      ...root.querySelectorAll<HTMLElement>('[data-mp-file-ref]'),
    ].filter(el => !el.parentElement?.closest('[data-mp-file-ref]'));
    targets.current = {};
    const refs = [
      ...new Set(links.map(link => link.dataset.mpFileRef!).filter(Boolean)),
    ];
    const enable = (entry: HTMLElement, good: boolean, kind: string) => {
      entry.classList.toggle(kind, good);
      if (good) {
        entry.setAttribute('role', 'link');
        entry.tabIndex = 0;
      } else {
        entry.removeAttribute('role');
        entry.removeAttribute('tabindex');
      }
    };
    if (onFileClick) {
      for (const el of links) {
        enable(el, true, 'conversation-file-link');
      }
    } else if (files && refs.length) {
      void files
        .resolve(refs)
        .then(found => {
          if (stale) return;
          targets.current = found;
          for (const el of links) {
            const raw = el.dataset.mpFileRef!;
            const target = found[raw];
            el.querySelector(':scope > [data-inline-file-icon]')?.remove();
            enable(el, Boolean(target), 'conversation-file-link');
            if (target) {
              const suffix = target.line
                ? ':' +
                  target.line +
                  (target.endLine && target.endLine !== target.line
                    ? '-' + target.endLine
                    : '')
                : '';
              el.title = target.path + suffix;
              if (el.dataset.autoFileLabel)
                el.textContent = target.path.split('/').pop() + suffix;
              const icon = document.createElement('span');
              icon.dataset.inlineFileIcon = '';
              icon.setAttribute('aria-hidden', 'true');
              icon.innerHTML = claudeFileIconHtml(target.path, 12);
              el.prepend(icon);
            } else {
              el.removeAttribute('title');
              if (el.dataset.autoFileLabel) el.textContent = raw;
            }
          }
        })
        .catch(() => {});
    }
    for (const anchor of root.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      const page = artifactUrl(anchor.href);
      if (page && files?.receipts.get(page.id)?.kind === 'published')
        anchor.dataset.artifactId = page.id;
      else delete anchor.dataset.artifactId;
      anchor.classList.toggle('conversation-artifact-link', Boolean(page));
    }
    for (const el of root.querySelectorAll<HTMLElement>('[data-artifact-id]')) {
      const receipt = files?.receipts.get(el.dataset.artifactId ?? '');
      enable(el, receipt?.kind === 'published', 'conversation-artifact-link');
      if (el instanceof HTMLButtonElement) {
        el.classList.toggle(
          'conversation-file-link',
          Boolean(receipt && receipt.kind !== 'published'),
        );
        el.disabled = !receipt;
      }
    }
    return () => {
      stale = true;
    };
  }, [html, files?.resolve, files?.receipts, onFileClick]);
  const handleClick = async (e: MouseEvent<HTMLDivElement>): Promise<void> => {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    const fileRef =
      target.closest<HTMLElement>('[data-mp-file-ref][role="link"]') ??
      target.closest<HTMLElement>('[data-mp-file-ref]');
    if (fileRef) {
      const path = fileRef.getAttribute('data-mp-file-ref');
      if (path && files && targets.current[path]) {
        e.preventDefault();
        files.openFile(targets.current[path]!);
        return;
      }
      if (path && onFileClick) {
        e.preventDefault();
        onFileClick(path);
        return;
      }
    }

    const artifactId =
      target.closest<HTMLElement>('[data-artifact-id]')?.dataset.artifactId;
    const receipt = artifactId ? files?.receipts.get(artifactId) : null;
    if (receipt) {
      e.preventDefault();
      files?.openReceipt(receipt);
      return;
    }
    const copyBtn = target.closest<HTMLButtonElement>(
      '[data-mp-chat-act="copy"]',
    );
    if (copyBtn) {
      const codeText = copyBtn.getAttribute('data-mp-chat-copy') ?? '';
      if (copyBtn.disabled || copyBtn.classList.contains('is-copied')) {
        return;
      }
      copyBtn.disabled = true;
      const header = copyBtn.parentElement;
      header?.querySelector('[data-copy-error]')?.remove();
      try {
        await navigator.clipboard.writeText(codeText);
      } catch {
        const error = document.createElement('span');
        error.dataset.copyError = '';
        error.setAttribute('role', 'alert');
        error.textContent =
          files?.language === 'en' ||
          document.documentElement.lang.startsWith('en')
            ? 'Copy failed. Try again.'
            : '复制失败，请重试。';
        header?.insertBefore(error, copyBtn);
        return;
      } finally {
        copyBtn.disabled = false;
      }
      const icon = copyBtn.querySelector<HTMLElement>('.cds-icon');
      copyBtn.classList.add('is-copied');
      if (icon) {
        icon.setAttribute('data-glyph', '\uE03B');
      }
      window.setTimeout(() => {
        copyBtn.classList.remove('is-copied');
        if (icon) {
          icon.setAttribute('data-glyph', '\uE056');
        }
      }, 1500);
      return;
    }

    const mentionEl = target.closest<HTMLElement>('[data-mention]');
    if (mentionEl && onMentionClick) {
      const handle = mentionEl.getAttribute('data-mention');
      if (handle) {
        onMentionClick(handle);
        return;
      }
    }

    const imgEl = target.closest<HTMLImageElement>('img.mp-chat-image');
    if (imgEl && onImageClick) {
      const src = imgEl.getAttribute('src');
      if (src) {
        onImageClick(src, imgEl.getAttribute('alt') ?? '');
      }
    }
  };

  return (
    <>
      <div
        className={
          className ? `mp-chat-markdown ${className}` : 'mp-chat-markdown'
        }
        ref={host}
        onKeyDown={e => {
          const link = e.target as HTMLElement;
          if (
            (e.key === 'Enter' || e.key === ' ') &&
            link.matches('[data-mp-file-ref][role=link]')
          ) {
            e.preventDefault();
            link.click();
          }
        }}
        onClick={handleClick}
        dangerouslySetInnerHTML={{__html: html}}
      />
    </>
  );
}
