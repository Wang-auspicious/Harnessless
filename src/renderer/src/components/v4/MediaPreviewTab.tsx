import {useState, type ReactElement} from 'react';
import type {
  CollabPostRecord,
  PostAttachment,
  WorkspaceTabId,
} from '../../api/v4-types.ts';
import {RichMediaAttachment} from './RichMediaAttachment.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface MediaPreviewTabProps {
  readonly posts: readonly CollabPostRecord[];
  readonly busy: boolean;
  readonly language?: StudioLang;
  readonly onOpenTab: (
    tab: WorkspaceTabId,
    extra?: {readonly blockId?: string},
  ) => void;
  readonly onSaveMockupHtml: (
    postId: string,
    attachmentId: string,
    htmlContent: string,
  ) => Promise<void>;
  readonly onSelectPollOption: (
    postId: string,
    attachmentId: string,
    optionId: string,
  ) => Promise<void>;
}

export function MediaPreviewTab({
  posts,
  busy,
  language = 'zh-CN',
  onOpenTab,
  onSaveMockupHtml,
  onSelectPollOption,
}: MediaPreviewTabProps): ReactElement {
  const [lightbox, setLightbox] = useState<{
    readonly src: string;
    readonly alt: string;
  } | null>(null);

  const items: {readonly postId: string; readonly att: PostAttachment}[] = [];
  for (const post of posts) {
    for (const att of post.attachments) {
      if (
        att.kind === 'html_mockup' ||
        att.kind === 'image' ||
        att.kind === 'video' ||
        att.kind === 'markdown_doc' ||
        att.kind === 'file' ||
        att.kind === 'link_preview'
      ) {
        items.push({postId: post.id, att});
      }
    }
  }

  return (
    <div className="sd-pane" data-testid="v4-media-preview-tab">
      <div className="sd-pane-head">
        <div className="sd-pane-title-group">
          <h3>
            {t(language, '媒体、文件与原型预览', 'Media, Files & Mockups')}
          </h3>
          <p>
            {t(
              language,
              '集中查看并在线编辑频道中分享的图片、视频、链接、文件、HTML 原型与 Markdown 文档。',
              'Inspect and edit images, videos, links, files, live HTML mockups, and Markdown artifacts from this channel.',
            )}
          </p>
        </div>
      </div>

      {items.length === 0 ? (
        <p className="mp-inspector-empty">
          {t(
            language,
            '暂无媒体或原型附件。点击左下角 + 按钮或直接拖拽图片/视频/文件到输入框即可分享。',
            'No media or mockups yet. Drop files, paste screenshots, or use + in the composer.',
          )}
        </p>
      ) : (
        <div style={{display: 'flex', flexDirection: 'column', gap: 12}}>
          {items.map(item => (
            <RichMediaAttachment
              key={`${item.postId}-${item.att.id}`}
              postId={item.postId}
              attachment={item.att}
              busy={busy}
              language={language}
              onOpenTab={onOpenTab}
              onSaveMockupHtml={onSaveMockupHtml}
              onSelectPollOption={onSelectPollOption}
              onZoomImage={(src, alt) => setLightbox({src, alt})}
            />
          ))}
        </div>
      )}

      {lightbox ? (
        <div
          className="sd-lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => setLightbox(null)}
        >
          <img src={lightbox.src} alt={lightbox.alt} />
        </div>
      ) : null}
    </div>
  );
}
