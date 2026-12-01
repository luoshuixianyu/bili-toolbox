/**
 * 统一数据模型：LyricDoc。
 *
 * 歌曲歌词（LRC/QRC/YRC）与视频字幕（VTT/SRT/B 站 JSON）全部收敛成这一种结构，
 * 采集端、网关、悬浮窗、Folia 适配器只认它。
 * 纯数据 + 纯函数，不依赖 DOM / 网络，可单测。
 */

export type SourceKind = 'song' | 'video';

export type TrackKind = 'original' | 'translation' | 'romanization';

export type TextFormat =
  | 'vtt'
  | 'srt'
  | 'lrc'
  | 'bili-json'
  | 'qrc'
  | 'yrc'
  | 'ttml'
  | 'json3'
  | 'dom';

export interface LyricWord {
  text: string;
  /** 秒 */
  from: number;
  /** 秒 */
  to: number;
}

export interface LyricLine {
  /** 秒 */
  from: number;
  /** 秒 */
  to: number;
  text: string;
  /** 词级时间，可选。缺省时渲染端按字符长度线性合成 */
  words?: LyricWord[];
  /** 行内译文 */
  translation?: string;
  /** 罗马音 */
  romanization?: string;
}

export interface LyricMeta {
  title: string;
  artist?: string;
  album?: string;
  coverUrl?: string;
  durationMs?: number;
}

export interface LyricTrack {
  id: string;
  lang: string;
  label: string;
  kind: TrackKind;
  format: TextFormat;
  /** 是否为原生词级时间（true），还是由行时间合成（false / undefined） */
  wordByWord?: boolean;
}

export interface LyricSource {
  kind: SourceKind;
  /** 'bilibili' | 'youtube' | 'generic-track' | 'dom' | ... */
  site: string;
  url: string;
  mediaId: string;
  /** 同一媒体下的上下文标识（B 站为 cid，用于区分分 P）；无则为空 */
  contextId?: string;
}

export interface LyricDoc {
  schema: 1;
  /** site:mediaId:trackId */
  id: string;
  source: LyricSource;
  meta: LyricMeta;
  track: LyricTrack;
  lines: LyricLine[];
}

/** 轨道选项（侧栏 / 面板展示用） */
export interface TrackInfo {
  id: string;
  lang: string;
  label: string;
  ai?: boolean;
  kind: TrackKind;
  format: TextFormat;
  hasWords?: boolean;
  /** 该轨道只在 DOM 里被发现，接口未返回 */
  unavailable?: boolean;
  extra?: Record<string, unknown>;
}

export function buildDocId(site: string, mediaId: string, trackId: string): string {
  return `${site}:${mediaId}:${trackId}`;
}

/** 字幕来源与当前媒体是否一致：mediaId 必须相等；双方都有 contextId 时必须相等 */
export function sourceMatchesMedia(source: LyricSource, identity: { mediaId: string; contextId?: string } | null): boolean {
  if (!identity) return true;
  if (source.mediaId !== identity.mediaId) return false;
  return identity.contextId === undefined || source.contextId === identity.contextId;
}

/** 归一化与排序：去掉空行、按 from 升序、修正 to >= from */
export function sortAndCleanLines(lines: LyricLine[]): LyricLine[] {
  return lines
    .filter((l) => Number.isFinite(l.from) && Number.isFinite(l.to))
    .map((l) => {
      const from = Math.max(0, l.from);
      const to = Math.max(l.to, from);
      const clean: LyricLine = { from, to, text: l.text };
      if (l.words?.length) clean.words = l.words;
      if (l.translation) clean.translation = l.translation;
      if (l.romanization) clean.romanization = l.romanization;
      return clean;
    })
    .filter((l) => l.text.trim().length > 0)
    .sort((a, b) => a.from - b.from || a.to - b.to);
}

export function createDoc(params: {
  source: LyricSource;
  track: LyricTrack;
  meta: LyricMeta;
  lines: LyricLine[];
}): LyricDoc {
  return {
    schema: 1,
    id: buildDocId(params.source.site, params.source.mediaId, params.track.id),
    source: params.source,
    meta: params.meta,
    track: params.track,
    lines: sortAndCleanLines(params.lines),
  };
}
