import {useMemo, type MouseEvent, type ReactElement} from 'react';
import {renderMarkdownToHtml} from '../../lib/mp-markdown/chatMarkdown.ts';

export interface MpMarkdownProps {
  readonly text: string;
  readonly className?: string;
  readonly onMentionClick?: (mention: string) => void;
  readonly onImageClick?: (src: string, alt: string) => void;
}

export function MpMarkdown({
  text,
  className,
  onMentionClick,
  onImageClick,
}: MpMarkdownProps): ReactElement {
  const html = useMemo(() => renderMarkdownToHtml(text), [text]);

  const handleClick = (e: MouseEvent<HTMLDivElement>): void => {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    const copyBtn = target.closest<HTMLButtonElement>(
      '[data-mp-chat-act="copy"]',
    );
    if (copyBtn) {
      const codeText = copyBtn.getAttribute('data-mp-chat-copy') ?? '';
      void navigator.clipboard?.writeText(codeText).catch(() => {});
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
    <div
      className={
        className ? `mp-chat-markdown ${className}` : 'mp-chat-markdown'
      }
      onClick={handleClick}
      dangerouslySetInnerHTML={{__html: html}}
    />
  );
}
