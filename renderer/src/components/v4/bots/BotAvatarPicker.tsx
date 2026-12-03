import {useRef, useState, type ClipboardEvent, type DragEvent} from 'react';
import {
  BOT_AVATAR_COLORS,
  BOT_OUTFIT_LABELS,
  DEFAULT_BOT_AVATAR_COLOR,
  PICKABLE_BOT_MASCOT_IDS,
  parseBotAvatar,
  randomMascotAvatar,
  type BotAvatarOutfit,
} from '../../../../../src/shared/bot-system.ts';
import {t, type StudioLang} from '../studioLocale.ts';
import {BotAvatar} from './BotAvatar.tsx';
import {processUploadedAvatarImage} from './botApi.ts';

export interface BotAvatarPickerValue {
  readonly avatar: string;
  readonly avatarColor: string;
  readonly avatarOutfit: BotAvatarOutfit | null;
  readonly pendingUploadPngBase64?: string | null;
  readonly pendingUploadDataUrl?: string | null;
}

export function BotAvatarPicker({
  language,
  value,
  botName,
  onChange,
}: {
  readonly language: StudioLang;
  readonly value: BotAvatarPickerValue;
  readonly botName: string;
  readonly onChange: (next: BotAvatarPickerValue) => void;
}) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const parsed = parseBotAvatar(value.avatar);
  const currentMascotIdx =
    parsed?.kind === 'mascot'
      ? Math.max(0, PICKABLE_BOT_MASCOT_IDS.indexOf(parsed.id))
      : -1;

  const isUploadActive = parsed?.kind === 'upload';
  const prevIdx =
    currentMascotIdx === -1
      ? PICKABLE_BOT_MASCOT_IDS.length - 1
      : (currentMascotIdx - 1 + PICKABLE_BOT_MASCOT_IDS.length) %
        PICKABLE_BOT_MASCOT_IDS.length;
  const nextIdx =
    currentMascotIdx === -1
      ? 0
      : (currentMascotIdx + 1) % PICKABLE_BOT_MASCOT_IDS.length;

  const stepMascot = (delta: number) => {
    const baseIdx = currentMascotIdx === -1 ? 0 : currentMascotIdx;
    const next =
      (baseIdx + delta + PICKABLE_BOT_MASCOT_IDS.length) %
      PICKABLE_BOT_MASCOT_IDS.length;
    const id = PICKABLE_BOT_MASCOT_IDS[next] ?? 'A1';
    onChange({
      ...value,
      avatar: `mascot:${id}`,
      pendingUploadPngBase64: null,
      pendingUploadDataUrl: null,
    });
    setUploadError(null);
  };

  const handleImageBlob = async (blob: Blob) => {
    setUploadError(null);
    try {
      const processed = await processUploadedAvatarImage(blob);
      onChange({
        ...value,
        avatar: 'upload:draft',
        avatarColor: processed.extractedColor ?? value.avatarColor,
        avatarOutfit: null,
        pendingUploadPngBase64: processed.pngBase64,
        pendingUploadDataUrl: processed.dataUrl,
      });
    } catch (err) {
      setUploadError(
        err instanceof Error
          ? err.message
          : t(language, '图片处理失败', 'Failed to process image'),
      );
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void handleImageBlob(file);
  };

  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const blob = item.getAsFile();
        if (blob) {
          e.preventDefault();
          void handleImageBlob(blob);
          return;
        }
      }
    }
  };

  const activeMascotForOutfitGrid =
    parsed?.kind === 'mascot' ? value.avatar : 'mascot:A1';

  return (
    <div
      className={`bot-avatar-picker ${dragging ? 'is-dragging' : ''}`}
      onDragOver={e => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
      onPaste={onPaste}
      tabIndex={0}
      onKeyDown={e => {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          stepMascot(-1);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          stepMascot(1);
        }
      }}
    >
      {/* Carousel */}
      <div className="bot-picker-section">
        <div className="bot-picker-head">
          <span>{t(language, '吉祥物与头像', 'Mascot & Picture')}</span>
          <div className="bot-picker-actions">
            <button
              type="button"
              className="bot-chip-btn"
              onClick={() =>
                onChange({
                  ...value,
                  avatar: randomMascotAvatar(
                    parsed?.kind === 'mascot' ? parsed.id : null,
                  ),
                  pendingUploadPngBase64: null,
                  pendingUploadDataUrl: null,
                })
              }
            >
              {t(language, '随机一个', 'Randomize')}
            </button>
            <button
              type="button"
              className="bot-chip-btn"
              onClick={() => fileRef.current?.click()}
            >
              {t(language, '上传图片…', 'Upload photo…')}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              style={{display: 'none'}}
              onChange={e => {
                const f = e.target.files?.[0];
                if (f) void handleImageBlob(f);
                e.target.value = '';
              }}
            />
          </div>
        </div>

        <div className="bot-avatar-carousel">
          <button
            type="button"
            className="bot-carousel-nav"
            aria-label={t(language, '上一个形象', 'Previous mascot')}
            onClick={() => stepMascot(-1)}
          >
            ‹
          </button>

          <button
            type="button"
            className="bot-carousel-peek"
            aria-label={PICKABLE_BOT_MASCOT_IDS[prevIdx]}
            onClick={() => stepMascot(-1)}
          >
            <BotAvatar
              avatar={`mascot:${PICKABLE_BOT_MASCOT_IDS[prevIdx]}`}
              avatarColor={value.avatarColor}
              avatarOutfit={value.avatarOutfit}
              name={botName}
              size={42}
            />
          </button>

          <div className="bot-carousel-main">
            <BotAvatar
              avatar={value.avatar}
              avatarColor={value.avatarColor}
              avatarOutfit={value.avatarOutfit}
              previewUploadUrl={value.pendingUploadDataUrl}
              name={botName}
              size={72}
            />
            <span className="bot-carousel-caption">
              {isUploadActive
                ? t(language, '自定义图片 (512×512)', 'Custom image (512×512)')
                : `${parsed?.kind === 'mascot' ? parsed.id : 'A1'} · ${
                    currentMascotIdx + 1
                  }/${PICKABLE_BOT_MASCOT_IDS.length}`}
            </span>
          </div>

          <button
            type="button"
            className="bot-carousel-peek"
            aria-label={PICKABLE_BOT_MASCOT_IDS[nextIdx]}
            onClick={() => stepMascot(1)}
          >
            <BotAvatar
              avatar={`mascot:${PICKABLE_BOT_MASCOT_IDS[nextIdx]}`}
              avatarColor={value.avatarColor}
              avatarOutfit={value.avatarOutfit}
              name={botName}
              size={42}
            />
          </button>

          <button
            type="button"
            className="bot-carousel-nav"
            aria-label={t(language, '下一个形象', 'Next mascot')}
            onClick={() => stepMascot(1)}
          >
            ›
          </button>
        </div>
        {uploadError && <p className="bot-inline-error">{uploadError}</p>}
      </div>

      {/* Colors */}
      <div className="bot-picker-section">
        <div className="bot-picker-head">
          <span>{t(language, '底色背景', 'Background color')}</span>
          <span className="bot-mono-tag">{value.avatarColor}</span>
        </div>
        <div className="bot-color-swatches">
          {BOT_AVATAR_COLORS.map(swatch => {
            const active =
              value.avatarColor.toLowerCase() === swatch.hex.toLowerCase();
            return (
              <button
                key={swatch.hex}
                type="button"
                className={`bot-color-swatch ${active ? 'is-selected' : ''}`}
                style={{backgroundColor: swatch.hex}}
                title={t(language, swatch.labelZh, swatch.labelEn)}
                aria-label={t(language, swatch.labelZh, swatch.labelEn)}
                onClick={() => onChange({...value, avatarColor: swatch.hex})}
              />
            );
          })}
          <label
            className="bot-color-custom"
            title={t(language, '自定义 HEX 颜色', 'Custom hex color')}
          >
            <input
              type="color"
              value={value.avatarColor || DEFAULT_BOT_AVATAR_COLOR}
              onChange={e => onChange({...value, avatarColor: e.target.value})}
            />
            <span>+</span>
          </label>
        </div>
      </div>

      {/* Outfits */}
      {!isUploadActive && (
        <div className="bot-picker-section">
          <div className="bot-picker-head">
            <span>{t(language, '职业配饰 / 装扮', 'Role Outfit')}</span>
          </div>
          <div className="bot-outfit-grid">
            <button
              type="button"
              className={`bot-outfit-slot ${value.avatarOutfit === null ? 'is-selected' : ''}`}
              onClick={() => onChange({...value, avatarOutfit: null})}
            >
              <BotAvatar
                avatar={activeMascotForOutfitGrid}
                avatarColor={value.avatarColor}
                avatarOutfit={null}
                name={botName}
                size={40}
              />
              <span>{t(language, '无配饰', 'Plain')}</span>
            </button>
            {BOT_OUTFIT_LABELS.map(item => {
              const active = value.avatarOutfit === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`bot-outfit-slot ${active ? 'is-selected' : ''}`}
                  onClick={() => onChange({...value, avatarOutfit: item.id})}
                >
                  <BotAvatar
                    avatar={activeMascotForOutfitGrid}
                    avatarColor={value.avatarColor}
                    avatarOutfit={item.id}
                    name={botName}
                    size={40}
                  />
                  <span>{t(language, item.labelZh, item.labelEn)}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
