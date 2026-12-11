import {
  useCallback,
  useEffect,
  useState,
  type ReactElement,
  type RefObject,
} from 'react';
import {createPortal} from 'react-dom';
import type {SessionTimelineBlock} from '../session/session-timeline-projection.ts';
import {BotAvatar} from './bots/BotAvatar.tsx';
import {resolveBotVisual} from './bots/resolveBotIdentity.ts';
import {t, type StudioLang} from './studioLocale.ts';
import './conversation-dot-minimap.css';

export interface DotMinimapAuthor {
  readonly name: string;
  readonly avatar?: string;
  readonly avatarColor?: string;
  readonly avatarOutfit?: string;
  readonly badge?: string;
}

export interface DotMinimapItem {
  readonly id: string;
  readonly anchorId: string;
  readonly title: string;
  readonly preview: string;
  readonly timestamp?: string;
  readonly author?: DotMinimapAuthor;
  readonly tone?: 'user' | 'assistant' | 'chief' | 'bot';
}

function cleanSnippet(raw: string, maxLen: number): string {
  const flat = raw
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/[#>*_`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat.length <= maxLen) return flat;
  return flat.slice(0, maxLen).trimEnd() + '…';
}

function formatMinimapDate(
  iso: string | undefined,
  language: StudioLang,
): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  if (language === 'en') {
    return d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const day = d.getDate();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}年${m}月${day}日 ${hh}:${mm}`;
}

export function normalizeChiefDisplayName(
  rawName: string | undefined,
  language: StudioLang,
): string {
  const trimmed = (rawName ?? '').trim();
  if (
    !trimmed ||
    /^(?:Harnessless Bot|chief-supervisor|master)$/i.test(trimmed)
  ) {
    return t(language, '管家', 'Chief');
  }
  return trimmed;
}

export function buildMinimapItemsFromTimeline(
  blocks: readonly SessionTimelineBlock[],
  options: {
    readonly mode: 'chat' | 'group';
    readonly language: StudioLang;
  },
): readonly DotMinimapItem[] {
  const {mode, language} = options;
  if (mode === 'group') {
    const out: DotMinimapItem[] = [];
    const chiefVis = resolveBotVisual('chief');
    for (const block of blocks) {
      if (block.kind === 'user_message') {
        const name = normalizeChiefDisplayName(block.senderName, language);
        const isChief =
          !block.senderName ||
          /^(?:Harnessless Bot|管家|Chief|chief-supervisor|master)$/i.test(
            block.senderName.trim(),
          );
        const vis = isChief ? chiefVis : resolveBotVisual(block.senderName);
        out.push({
          id: block.key,
          anchorId: block.key,
          title: cleanSnippet(block.content, 72) || name,
          preview: cleanSnippet(block.content, 160),
          timestamp: block.createdAt,
          tone: 'chief',
          author: {
            name,
            avatar: vis?.avatar ?? undefined,
            avatarColor: vis?.avatarColor ?? undefined,
            avatarOutfit: vis?.avatarOutfit ?? undefined,
            badge: t(language, '发起', 'Host'),
          },
        });
      } else if (block.kind === 'assistant_text' && !block.intermediate) {
        const vis = resolveBotVisual(block.botId || block.authorName);
        const name =
          block.authorName ||
          (vis ? (language === 'en' ? vis.nameEn : vis.nameZh) : 'Bot');
        out.push({
          id: block.key,
          anchorId: block.key,
          title: '',
          preview: cleanSnippet(block.text, 180),
          timestamp: block.createdAt,
          tone: 'bot',
          author: {
            name,
            avatar: vis?.avatar ?? undefined,
            avatarColor: vis?.avatarColor ?? undefined,
            avatarOutfit: vis?.avatarOutfit ?? undefined,
          },
        });
      }
    }
    return out;
  }

  // Main chat mode: pair each user message with its following final assistant text
  // (matching Fig 1: bold user prompt + 2-3 lines assistant reply preview + "N of M" + date).
  const out: DotMinimapItem[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]!;
    if (block.kind === 'user_message' && !block.mailReceipts?.length) {
      let replyPreview = '';
      for (let j = i + 1; j < blocks.length; j += 1) {
        const next = blocks[j]!;
        if (next.kind === 'user_message' && !next.mailReceipts?.length) break;
        if (
          next.kind === 'assistant_text' &&
          !next.intermediate &&
          next.text.trim()
        ) {
          replyPreview = cleanSnippet(next.text, 150);
        }
      }
      out.push({
        id: block.key,
        anchorId: block.key,
        title: cleanSnippet(block.content, 76),
        preview:
          replyPreview ||
          t(language, '等待或正在处理回复…', 'Processing reply…'),
        timestamp: block.createdAt,
        tone: 'user',
      });
    } else if (
      block.kind === 'assistant_text' &&
      !block.intermediate &&
      out.length === 0
    ) {
      out.push({
        id: block.key,
        anchorId: block.key,
        title: block.authorName || t(language, '助手回复', 'Assistant'),
        preview: cleanSnippet(block.text, 150),
        timestamp: block.createdAt,
        tone: 'assistant',
      });
    }
  }
  return out;
}

export interface ConversationDotMinimapProps {
  readonly items: readonly DotMinimapItem[];
  readonly viewportRef: RefObject<HTMLElement | null>;
  readonly language: StudioLang;
  readonly testId?: string;
}

export function ConversationDotMinimap({
  items,
  viewportRef,
  language,
  testId = 'conversation-dot-minimap',
}: ConversationDotMinimapProps): ReactElement | null {
  const [activeIndex, setActiveIndex] = useState(() =>
    Math.max(0, items.length - 1),
  );
  const [hovered, setHovered] = useState<{
    readonly index: number;
    readonly top: number;
    readonly left: number;
  } | null>(null);

  const syncActiveFromScroll = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp || items.length === 0) return;
    const vpRect = vp.getBoundingClientRect();
    const pivotY = vpRect.top + vpRect.height * 0.34;
    let bestIdx = 0;
    let bestDelta = Infinity;
    for (let i = 0; i < items.length; i += 1) {
      const anchor = vp.querySelector<HTMLElement>(
        `[data-minimap-anchor="${CSS.escape(items[i]!.anchorId)}"]`,
      );
      if (!anchor) continue;
      const r = anchor.getBoundingClientRect();
      if (r.top <= pivotY && r.bottom >= vpRect.top) {
        bestIdx = i;
        bestDelta = 0;
      } else {
        const delta = Math.abs(r.top - pivotY);
        if (delta < bestDelta) {
          bestDelta = delta;
          bestIdx = i;
        }
      }
    }
    setActiveIndex(bestIdx);
  }, [items, viewportRef]);

  useEffect(() => {
    setActiveIndex(prev => Math.min(prev, Math.max(0, items.length - 1)));
    const vp = viewportRef.current;
    if (!vp) return;
    let rafId = 0;
    const onScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        syncActiveFromScroll();
      });
    };
    syncActiveFromScroll();
    vp.addEventListener('scroll', onScroll, {passive: true});
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      vp.removeEventListener('scroll', onScroll);
    };
  }, [items, viewportRef, syncActiveFromScroll]);

  if (items.length < 2) return null;

  const handleJump = (item: DotMinimapItem, index: number) => {
    const vp = viewportRef.current;
    if (!vp) return;
    const target = vp.querySelector<HTMLElement>(
      `[data-minimap-anchor="${CSS.escape(item.anchorId)}"]`,
    );
    if (!target) return;
    setActiveIndex(index);
    target.scrollIntoView({behavior: 'smooth', block: 'start'});
    target.classList.remove('cdm-anchor-flash');
    void target.offsetWidth;
    target.classList.add('cdm-anchor-flash');
    window.setTimeout(() => target.classList.remove('cdm-anchor-flash'), 950);
  };

  const hoveredItem = hovered ? items[hovered.index] : null;

  return (
    <nav
      className="cdm-rail"
      data-testid={testId}
      aria-label={t(language, '消息定位点', 'Message quick jump')}
      onMouseLeave={() => setHovered(null)}
    >
      {items.map((item, idx) => (
        <button
          key={item.id}
          type="button"
          className={`cdm-dot-btn${idx === activeIndex ? ' is-active' : ''}`}
          data-tone={item.tone}
          data-testid="minimap-dot"
          aria-label={
            item.author?.name
              ? `${item.author.name}: ${item.title || item.preview}`
              : item.title || item.preview
          }
          onMouseEnter={e => {
            const rect = e.currentTarget.getBoundingClientRect();
            const cardHeight = 140;
            const clampedTop = Math.max(
              14,
              Math.min(
                window.innerHeight - cardHeight - 14,
                rect.top + rect.height / 2 - 44,
              ),
            );
            const left = Math.min(window.innerWidth - 300, rect.right + 10);
            setHovered({index: idx, top: clampedTop, left});
          }}
          onFocus={e => {
            const rect = e.currentTarget.getBoundingClientRect();
            setHovered({
              index: idx,
              top: Math.max(
                14,
                Math.min(window.innerHeight - 154, rect.top - 40),
              ),
              left: Math.min(window.innerWidth - 300, rect.right + 10),
            });
          }}
          onBlur={() => setHovered(null)}
          onClick={() => handleJump(item, idx)}
        >
          <span className="cdm-dot" aria-hidden="true" />
        </button>
      ))}

      {hovered && hoveredItem
        ? createPortal(
            <div
              className="cdm-popover"
              data-testid="minimap-preview-card"
              style={{top: hovered.top, left: hovered.left}}
              role="tooltip"
            >
              {hoveredItem.author ? (
                <div className="cdm-pop-author">
                  <BotAvatar
                    avatar={hoveredItem.author.avatar}
                    avatarColor={hoveredItem.author.avatarColor}
                    avatarOutfit={hoveredItem.author.avatarOutfit}
                    name={hoveredItem.author.name}
                    size={16}
                    rounded="circle"
                  />
                  <span>{hoveredItem.author.name}</span>
                  {hoveredItem.author.badge ? (
                    <span className="cdm-pop-author-role">
                      {hoveredItem.author.badge}
                    </span>
                  ) : null}
                </div>
              ) : null}
              {hoveredItem.title ? (
                <div className="cdm-pop-title">{hoveredItem.title}</div>
              ) : null}
              {hoveredItem.preview &&
              hoveredItem.preview !== hoveredItem.title ? (
                <div className="cdm-pop-preview">{hoveredItem.preview}</div>
              ) : null}
              <div className="cdm-pop-foot">
                <span>
                  {hovered.index + 1} of {items.length}
                </span>
                <span>
                  {formatMinimapDate(hoveredItem.timestamp, language)}
                </span>
              </div>
            </div>,
            document.body,
          )
        : null}
    </nav>
  );
}
