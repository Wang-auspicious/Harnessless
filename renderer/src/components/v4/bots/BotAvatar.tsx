import {useEffect, useMemo, useState, type CSSProperties} from 'react';
import './bot-avatar.css';
import {
  DEFAULT_BOT_AVATAR_COLOR,
  botInitial,
  isDarkBotAvatarColor,
  normalizeBotAvatarColor,
  normalizeBotAvatarOutfit,
  parseBotAvatar,
  type BotAvatarOutfit,
  type BotMascotId,
} from '../../../../../src/shared/bot-system.ts';
import type {BotManifest} from '../../../../../src/shared/bot-workspace.ts';
import {BOT_MASCOT_SVGS} from './assets/mascots.ts';
import {resolveOutfitPose} from './assets/outfits.ts';
import {botApi} from './botApi.ts';

const SVG_CACHE_LIMIT = 300;
const svgDataUriCache = new Map<string, string>();
const uploadCache = new Map<
  string,
  Promise<string | null> & {resolved?: string | null}
>();

function lruCacheGetOrBuild(key: string, build: () => string): string {
  const existing = svgDataUriCache.get(key);
  if (existing !== undefined) return existing;
  const val = build();
  svgDataUriCache.set(key, val);
  if (svgDataUriCache.size > SVG_CACHE_LIMIT) {
    const oldest = svgDataUriCache.keys().next();
    if (!oldest.done) svgDataUriCache.delete(oldest.value);
  }
  return val;
}

const DEFS_END = '</defs>';
const FACE_GROUP = '<g id="face">';
const SVG_TAIL = '</g></g></g></svg>';

function applyRedraw(
  svg: string,
  redraw?: ReadonlyArray<readonly [string, string]>,
): string {
  const defsIdx = svg.indexOf(DEFS_END);
  if (!redraw?.length || defsIdx === -1) return svg;
  let body = svg.slice(defsIdx);
  for (const [fromPath, toPath] of redraw) {
    body = body.replaceAll(`d="${fromPath}"`, `d="${toPath}"`);
  }
  return svg.slice(0, defsIdx) + body;
}

function applyFaceSwap(
  svg: string,
  faceMarkup?: string,
  redraw?: ReadonlyArray<readonly [string, string]>,
): string {
  const trimmed = svg.trimEnd();
  const faceIdx = trimmed.indexOf(FACE_GROUP);
  if (!faceMarkup || faceIdx === -1 || !trimmed.endsWith(SVG_TAIL)) {
    return applyRedraw(trimmed, redraw);
  }
  return `${applyRedraw(trimmed.slice(0, faceIdx), redraw)}${FACE_GROUP}${faceMarkup}${SVG_TAIL}`;
}

function applyBgAndRim(svg: string, bgHex: string): string {
  const colored = svg.replace(
    `var(--avatar-bg,${DEFAULT_BOT_AVATAR_COLOR})`,
    bgHex,
  );
  return isDarkBotAvatarColor(bgHex)
    ? colored.replace('var(--avatar-rim,0)', '1')
    : colored;
}

export function buildMascotDataUri(
  mascotId: BotMascotId,
  bgColor: string,
  outfitSpec?: {
    readonly face?: string;
    readonly redraw?: ReadonlyArray<readonly [string, string]>;
  } | null,
  outfitKey = '',
): string {
  const rawSvg = BOT_MASCOT_SVGS[mascotId];
  if (!rawSvg) return '';
  const cacheKey = `${mascotId}|${bgColor}|${outfitKey}|${outfitSpec?.face ? 'f' : ''}`;
  return lruCacheGetOrBuild(cacheKey, () => {
    let svg = applyBgAndRim(rawSvg, bgColor);
    if (outfitSpec?.face || outfitSpec?.redraw) {
      svg = applyFaceSwap(svg, outfitSpec.face, outfitSpec.redraw);
    }
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}

function loadUploadedAvatar(
  botId: string,
  version: string,
): Promise<string | null> {
  const key = `${botId}|${version}`;
  const cached = uploadCache.get(key);
  if (cached) return cached;
  const req = botApi
    .getAvatar(botId)
    .then(res => {
      req.resolved = res.dataUrl ?? null;
      return req.resolved;
    })
    .catch(() => {
      uploadCache.delete(key);
      return null;
    }) as Promise<string | null> & {resolved?: string | null};
  uploadCache.set(key, req);
  return req;
}

export function invalidateUploadedAvatarCache(botId: string): void {
  for (const key of uploadCache.keys()) {
    if (key.startsWith(`${botId}|`)) {
      uploadCache.delete(key);
    }
  }
}

export interface BotAvatarProps {
  readonly bot?: Partial<BotManifest> & {
    readonly id?: string;
    readonly name?: string;
  };
  readonly avatar?: string | null;
  readonly avatarColor?: string | null;
  readonly avatarOutfit?: BotAvatarOutfit | string | null;
  readonly name?: string;
  readonly previewUploadUrl?: string | null;
  readonly size?: number;
  readonly statusDot?: 'working' | 'waiting' | 'idle' | 'paused' | null;
  readonly generating?: boolean;
  readonly rounded?: 'square' | 'circle';
  readonly className?: string;
  readonly style?: CSSProperties;
}

export function BotAvatar({
  bot,
  avatar,
  avatarColor,
  avatarOutfit,
  name,
  previewUploadUrl,
  size = 36,
  statusDot = null,
  generating = false,
  rounded = 'square',
  className = '',
  style,
}: BotAvatarProps) {
  const effectiveAvatar = avatar !== undefined ? avatar : bot?.avatar;
  const effectiveColor =
    normalizeBotAvatarColor(
      avatarColor !== undefined ? avatarColor : bot?.avatarColor,
    ) ?? DEFAULT_BOT_AVATAR_COLOR;
  const effectiveOutfit = normalizeBotAvatarOutfit(
    avatarOutfit !== undefined ? avatarOutfit : bot?.avatarOutfit,
  );
  const displayName = name ?? bot?.name ?? 'Bot';
  const parsed = useMemo(
    () => parseBotAvatar(effectiveAvatar),
    [effectiveAvatar],
  );
  const botId = bot?.id ?? '';

  const [fetchedUploadUrl, setFetchedUploadUrl] = useState<string | null>(null);

  useEffect(() => {
    if (previewUploadUrl) return;
    if (parsed?.kind !== 'upload' || !botId) {
      setFetchedUploadUrl(null);
      return;
    }
    let alive = true;
    const key = `${botId}|${parsed.version}`;
    const existing = uploadCache.get(key);
    if (existing?.resolved !== undefined) {
      setFetchedUploadUrl(existing.resolved);
      return;
    }
    void loadUploadedAvatar(botId, parsed.version).then(url => {
      if (alive) setFetchedUploadUrl(url);
    });
    return () => {
      alive = false;
    };
  }, [botId, parsed, previewUploadUrl]);

  const variantSize: 'small' | 'large' = size >= 56 ? 'large' : 'small';

  const {src, artUrl, artAt, faceArtUrl} = useMemo(() => {
    if (parsed?.kind === 'mascot') {
      const {
        spec,
        artUrl: outfitArt,
        faceArtUrl: outfitFaceArt,
      } = resolveOutfitPose(effectiveOutfit, parsed.id, variantSize);
      return {
        src: buildMascotDataUri(
          parsed.id,
          effectiveColor,
          spec,
          effectiveOutfit ?? '',
        ),
        artUrl: outfitArt,
        artAt: spec?.at ?? null,
        faceArtUrl: outfitFaceArt,
      };
    }
    if (parsed?.kind === 'upload') {
      return {
        src: previewUploadUrl ?? fetchedUploadUrl,
        artUrl: null,
        artAt: null,
        faceArtUrl: null,
      };
    }
    return {src: null, artUrl: null, artAt: null, faceArtUrl: null};
  }, [
    parsed,
    effectiveOutfit,
    effectiveColor,
    variantSize,
    previewUploadUrl,
    fetchedUploadUrl,
  ]);

  const fallbackText =
    parsed?.kind === 'emoji' ? parsed.emoji : botInitial(displayName);
  const radius =
    rounded === 'circle'
      ? '999px'
      : size <= 24
        ? '6px'
        : size <= 40
          ? '9px'
          : '14px';

  const pct = (coord: number) => `${(coord / 128) * 100}%`;

  return (
    <span
      className={`bot-avatar-tile ${className}`.trim()}
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        backgroundColor: effectiveColor,
        ...style,
      }}
      aria-label={displayName}
    >
      {src ? (
        <img
          className="bot-avatar-base-img"
          src={src}
          alt={displayName}
          draggable={false}
          decoding="async"
        />
      ) : (
        <span
          className="bot-avatar-fallback"
          style={{fontSize: Math.max(11, Math.round(size * 0.44))}}
        >
          {fallbackText}
        </span>
      )}
      {faceArtUrl && (
        <img
          className="bot-avatar-overlay-img"
          src={faceArtUrl}
          alt=""
          draggable={false}
          decoding="async"
          style={{inset: 0, width: '100%', height: '100%'}}
        />
      )}
      {artUrl && artAt && (
        <img
          className="bot-avatar-overlay-img"
          src={artUrl}
          alt=""
          draggable={false}
          decoding="async"
          style={{
            left: pct(artAt[0]),
            top: pct(artAt[1]),
            width: pct(artAt[2]),
            height: pct(artAt[3]),
          }}
        />
      )}
      {generating && <span className="bot-avatar-generating" />}
      {statusDot && (
        <span className={`bot-avatar-status-dot is-${statusDot}`} />
      )}
    </span>
  );
}
