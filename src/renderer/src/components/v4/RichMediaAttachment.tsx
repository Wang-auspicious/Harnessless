import {useState, type ReactElement} from 'react';
import type {PostAttachment, WorkspaceTabId} from '../../api/v4-types.ts';
import {resolveApiMediaUrl} from '../../api/v4-client.ts';
import {CdsIcon, FileTypeIcon} from './CdsIcon.tsx';
import {MpMarkdown} from './MpMarkdown.tsx';
import {formatBytes, t, type StudioLang} from './studioLocale.ts';

export interface RichMediaAttachmentProps {
  readonly postId: string;
  readonly attachment: PostAttachment;
  readonly busy: boolean;
  readonly language?: StudioLang;
  readonly onOpenTab: (
    tab: WorkspaceTabId,
    extra?: {readonly blockId?: string},
  ) => void;
  readonly onSelectPollOption?: (
    postId: string,
    attachmentId: string,
    optionId: string,
  ) => Promise<void>;
  readonly onSaveMockupHtml?: (
    postId: string,
    attachmentId: string,
    htmlContent: string,
  ) => Promise<void>;
  readonly onZoomImage?: (src: string, alt: string) => void;
}

export function RichMediaAttachment({
  postId,
  attachment,
  busy,
  language = 'zh-CN',
  onOpenTab,
  onSelectPollOption,
  onSaveMockupHtml,
  onZoomImage,
}: RichMediaAttachmentProps): ReactElement {
  const [editingHtml, setEditingHtml] = useState(false);
  const [draftHtml, setDraftHtml] = useState(attachment.htmlContent ?? '');
  const [previewWidth, setPreviewWidth] = useState<'360px' | '540px' | '100%'>(
    '100%',
  );
  const [fileExpanded, setFileExpanded] = useState(false);

  if (
    attachment.kind === 'quick_chat_source' &&
    attachment.url?.startsWith('#')
  ) {
    return (
      <a className="cds-btn is-sm" href={attachment.url}>
        {attachment.title}
      </a>
    );
  }

  // 1. Slack Canvas / Design Doc / Spec / Whiteboard compact card (Image 1 parity)
  if (
    attachment.kind === 'prd_card' ||
    attachment.kind === 'spec_card' ||
    attachment.kind === 'whiteboard_card'
  ) {
    const targetTab: WorkspaceTabId =
      attachment.kind === 'whiteboard_card' ? 'board' : 'doc';
    const iconName =
      attachment.kind === 'whiteboard_card'
        ? 'Palette'
        : attachment.kind === 'spec_card'
          ? 'CodeBlock'
          : 'BookText';
    const iconBoxClass =
      attachment.kind === 'whiteboard_card'
        ? 'sd-canvas-icon-box is-board'
        : attachment.kind === 'spec_card'
          ? 'sd-canvas-icon-box is-spec'
          : 'sd-canvas-icon-box';
    const fallbackSub =
      attachment.kind === 'whiteboard_card'
        ? t(language, '架构白板 · Canvas', 'Canvas')
        : attachment.kind === 'spec_card'
          ? t(language, 'Spec 规格文档', 'Spec')
          : t(language, '协作文档 · Canvas', 'Canvas');

    return (
      <button
        type="button"
        className="sd-canvas-pill"
        data-testid="sd-canvas-card"
        onClick={() => onOpenTab(targetTab, {blockId: attachment.blockId})}
      >
        <span className={iconBoxClass}>
          <CdsIcon name={iconName} size="small" />
        </span>
        <span className="sd-canvas-copy">
          <strong>{attachment.title}</strong>
          <small>{attachment.subtitle || fallbackSub}</small>
        </span>
      </button>
    );
  }

  // 2. X / Slack Unfurled Web Link Card
  if (attachment.kind === 'link_preview' && attachment.url) {
    let host = attachment.domain ?? '';
    if (!host) {
      try {
        host = new URL(attachment.url).hostname.replace(/^www\./i, '');
      } catch {
        host = attachment.url;
      }
    }
    return (
      <a
        className="sd-link-unfurl"
        href={attachment.url}
        target="_blank"
        rel="noopener noreferrer"
      >
        <span className="sd-link-domain">
          <CdsIcon name="Globe" size="xs" />
          <span>{host}</span>
        </span>
        <span className="sd-link-title">{attachment.title || host}</span>
        {attachment.subtitle ? (
          <span className="sd-link-desc">{attachment.subtitle}</span>
        ) : null}
        {attachment.previewImageUrl ? (
          <img
            src={attachment.previewImageUrl}
            alt={attachment.title}
            style={{
              marginTop: 6,
              maxHeight: 160,
              borderRadius: 6,
              objectFit: 'cover',
              border: '1px solid var(--mp-rule)',
            }}
          />
        ) : null}
      </a>
    );
  }

  // 3. File Attachment Pill (using MP file-type-icons.json)
  if (attachment.kind === 'workspace_comment') {
    return (
      <details className="workspace-comment-reference in-transcript">
        <summary title={attachment.fileName}>
          {attachment.title} · {attachment.subtitle}
        </summary>
        {attachment.workspaceQuote ? (
          <blockquote>{attachment.workspaceQuote}</blockquote>
        ) : null}
        <p>{attachment.markdownContent}</p>
      </details>
    );
  }

  if (attachment.kind === 'file') {
    const fileLabel = attachment.fileName || attachment.title;
    const sizeLabel = attachment.fileSizeBytes
      ? formatBytes(attachment.fileSizeBytes)
      : attachment.subtitle || attachment.mimeType || 'File';
    return (
      <div style={{display: 'flex', flexDirection: 'column', gap: 6}}>
        <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
          <button
            type="button"
            className="sd-file-pill"
            onClick={() => {
              if (attachment.markdownContent) {
                setFileExpanded(prev => !prev);
              } else {
                onOpenTab('preview');
              }
            }}
          >
            <FileTypeIcon filename={fileLabel} size={22} />
            <span className="sd-canvas-copy">
              <strong>{fileLabel}</strong>
              <small>{sizeLabel}</small>
            </span>
            {attachment.url ? (
              <a
                href={attachment.url}
                download={fileLabel}
                onClick={e => e.stopPropagation()}
                className="sd-btn"
                style={{height: 22, padding: '0 7px', fontSize: 11}}
                title={t(language, '下载文件', 'Download file')}
              >
                <CdsIcon name="Download" size="xs" />
              </a>
            ) : null}
          </button>
        </div>
        {fileExpanded && attachment.markdownContent ? (
          <div className="sd-att-card">
            <div className="sd-att-body">
              <pre
                style={{
                  margin: 0,
                  fontSize: 12,
                  lineHeight: '18px',
                  whiteSpace: 'pre-wrap',
                  fontFamily: 'var(--mp-font-mono)',
                  maxHeight: 220,
                  overflow: 'auto',
                }}
              >
                {attachment.markdownContent}
              </pre>
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  // 4. Interactive HTML Mockup
  if (attachment.kind === 'html_mockup' && attachment.htmlContent) {
    return (
      <div className="sd-att-card">
        <div className="sd-att-head">
          <div className="sd-toolbar-row">
            <CdsIcon name="Globe" size="small" />
            <strong>{attachment.title}</strong>
            {attachment.subtitle ? (
              <span className="sd-pill">{attachment.subtitle}</span>
            ) : null}
          </div>
          <div className="sd-toolbar-row">
            <div className="sd-subtabs">
              {(['360px', '540px', '100%'] as const).map(w => (
                <button
                  key={w}
                  type="button"
                  className={previewWidth === w ? 'is-on' : ''}
                  onClick={() => setPreviewWidth(w)}
                >
                  {w === '100%' ? t(language, '全宽', 'Full') : w}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="sd-btn"
              onClick={() => {
                setDraftHtml(attachment.htmlContent ?? '');
                setEditingHtml(prev => !prev);
              }}
            >
              {editingHtml
                ? t(language, '收起源码', 'Hide HTML')
                : t(language, '编辑 HTML', 'Edit HTML')}
            </button>
            <button
              type="button"
              className="sd-btn"
              onClick={() => onOpenTab('preview')}
            >
              {t(language, '预览面板', 'Open Preview')}
            </button>
          </div>
        </div>

        <div className="sd-att-body">
          <div
            style={{
              width: previewWidth,
              maxWidth: '100%',
              margin: '0 auto',
              transition: 'width 150ms ease',
            }}
          >
            <iframe
              className="sd-mockup-frame"
              sandbox="allow-scripts"
              title={attachment.title}
              srcDoc={editingHtml ? draftHtml : attachment.htmlContent}
            />
          </div>

          {editingHtml ? (
            <div
              style={{
                marginTop: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <textarea
                className="sd-doc-editor"
                value={draftHtml}
                onChange={e => setDraftHtml(e.target.value)}
                spellCheck={false}
              />
              <div
                className="sd-toolbar-row"
                style={{justifyContent: 'flex-end'}}
              >
                <button
                  type="button"
                  className="sd-btn is-primary"
                  disabled={busy || !onSaveMockupHtml}
                  onClick={() => {
                    if (!onSaveMockupHtml) return;
                    void onSaveMockupHtml(
                      postId,
                      attachment.id,
                      draftHtml,
                    ).then(() => setEditingHtml(false));
                  }}
                >
                  {t(language, '保存原型修订', 'Save mockup')}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  // 5. Image Media (Clean rounded tile; clicking opens carousel lightbox)
  if (attachment.kind === 'image' && attachment.url) {
    const label = attachment.fileName || attachment.title || 'image.png';
    const resolvedUrl = resolveApiMediaUrl(attachment.url) ?? attachment.url;
    return (
      <button
        type="button"
        className="cds-image-tile"
        data-testid="chat-image-tile"
        aria-label={label}
        onClick={() => onZoomImage?.(resolvedUrl, label)}
      >
        <img src={resolvedUrl} alt={label} loading="lazy" />
      </button>
    );
  }

  // 6. Native Video Player
  if (attachment.kind === 'video' && attachment.url) {
    return (
      <figure
        className="sd-media-frame"
        style={{margin: 0, width: 'min(520px, 100%)'}}
      >
        <video
          src={attachment.url}
          controls
          playsInline
          preload="metadata"
          style={{
            width: '100%',
            maxHeight: 300,
            display: 'block',
            background: '#0b0b0a',
          }}
        />
        <figcaption className="sd-media-caption">
          <span style={{display: 'inline-flex', alignItems: 'center', gap: 6}}>
            <CdsIcon name="Play" size="xs" />
            <span>{attachment.title}</span>
          </span>
          {attachment.durationLabel ? (
            <span className="sd-pill">{attachment.durationLabel}</span>
          ) : null}
        </figcaption>
      </figure>
    );
  }

  // 7. Monochrome Decision Poll
  if (attachment.kind === 'decision_poll' && attachment.pollOptions) {
    const totalVotes = attachment.pollOptions.reduce(
      (sum, o) => sum + o.votes,
      0,
    );
    return (
      <div className="sd-att-card">
        <div className="sd-att-head">
          <strong>{attachment.title}</strong>
          {attachment.subtitle ? (
            <span style={{fontSize: 11.5, color: 'var(--mp-text-muted)'}}>
              {attachment.subtitle}
            </span>
          ) : null}
        </div>
        <div
          className="sd-att-body"
          style={{display: 'flex', flexDirection: 'column', gap: 6}}
        >
          {attachment.pollOptions.map(opt => {
            const chosen = attachment.selectedPollOptionId === opt.id;
            const pct =
              totalVotes > 0 ? Math.round((opt.votes / totalVotes) * 100) : 0;
            return (
              <button
                key={opt.id}
                type="button"
                className={`sd-poll-opt ${chosen ? 'is-chosen' : ''}`}
                disabled={busy}
                style={{
                  position: 'relative',
                  overflow: 'hidden',
                }}
                onClick={() =>
                  void onSelectPollOption?.(postId, attachment.id, opt.id)
                }
              >
                <span
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    inset: '0 auto 0 0',
                    width: `${pct}%`,
                    background:
                      'color-mix(in srgb, var(--mp-text) 6%, transparent)',
                    pointerEvents: 'none',
                  }}
                />
                <div style={{position: 'relative', zIndex: 1}}>
                  <strong style={{fontSize: 12.5, display: 'block'}}>
                    {chosen ? '✓ ' : ''}
                    {opt.label}
                  </strong>
                  <span style={{fontSize: 11.5, color: 'var(--mp-text-muted)'}}>
                    {opt.description}
                  </span>
                </div>
                <span
                  className="sd-pill"
                  style={{position: 'relative', zIndex: 1}}
                >
                  {opt.votes} ({pct}%)
                </span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  // 8. Markdown Document Attachment (rendered via MP Markdown engine)
  return (
    <div className="sd-att-card">
      <div className="sd-att-head">
        <div className="sd-toolbar-row">
          <CdsIcon name="BookText" size="small" />
          <strong>{attachment.title}</strong>
        </div>
        <button
          type="button"
          className="sd-btn"
          onClick={() => onOpenTab('preview')}
        >
          {t(language, '在预览面板打开', 'Open in Preview')}
        </button>
      </div>
      {attachment.markdownContent ? (
        <div className="sd-att-body" style={{maxHeight: 240, overflow: 'auto'}}>
          <MpMarkdown text={attachment.markdownContent} />
        </div>
      ) : null}
    </div>
  );
}
