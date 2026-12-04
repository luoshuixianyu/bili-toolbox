/**
 * B 站合集（ugc_season）纯函数：不依赖 DOM / chrome，便于单测。
 * 合集列表来自 x/web-interface/view 的 data.ugc_season.sections[].episodes[]，
 * API 顺序即页面列表顺序（已核对为旧 → 新），本模块只读不改。
 */

export type PlayMode = 'forward' | 'reverse';

export interface CollectionEpisode {
  bvid: string;
  title: string;
  /** 发布时间（Unix 秒）；缺失时为 0 */
  pubdate: number;
  /** 多 P 视频的 P 序号；合集条目通常为 1 */
  page: number;
}

export interface CollectionList {
  id: number;
  title: string;
  episodes: CollectionEpisode[];
}

interface RawEpisode {
  bvid?: string;
  title?: string;
  pubdate?: number;
  arc?: { pubdate?: number };
  page?: { page?: number };
}

interface RawSeason {
  id?: number;
  title?: string;
  sections?: Array<{ episodes?: RawEpisode[] }>;
}

interface RawView {
  ugc_season?: RawSeason;
}

/** 从 view 接口的 data 中拍平合集；不含合集时返回 null */
export function parseCollection(data: RawView | null | undefined): CollectionList | null {
  const season = data?.ugc_season;
  if (!season || !Array.isArray(season.sections)) return null;
  const episodes: CollectionEpisode[] = [];
  for (const section of season.sections) {
    for (const e of section.episodes ?? []) {
      if (!e?.bvid) continue;
      episodes.push({
        bvid: e.bvid,
        title: typeof e.title === 'string' ? e.title : '',
        pubdate: Number(e.arc?.pubdate ?? e.pubdate) || 0,
        page: Math.max(1, Number(e.page?.page) || 1),
      });
    }
  }
  if (!episodes.length) return null;
  return {
    id: Number(season.id) || 0,
    title: typeof season.title === 'string' ? season.title : '',
    episodes,
  };
}

export function findEpisodeIndex(episodes: CollectionEpisode[], bvid: string | null): number {
  if (!bvid) return -1;
  return episodes.findIndex((e) => e.bvid === bvid);
}

/**
 * 计算下一条：forward 向下（更新），reverse 向上（更旧）。
 * 越界返回 -1，由调用方决定停止。
 */
export function resolveNextIndex(index: number, total: number, mode: PlayMode): number {
  if (index < 0 || index >= total) return -1;
  const next = mode === 'reverse' ? index - 1 : index + 1;
  return next >= 0 && next < total ? next : -1;
}

export function episodeUrl(episode: Pick<CollectionEpisode, 'bvid' | 'page'>): string {
  const base = `https://www.bilibili.com/video/${episode.bvid}/`;
  return episode.page > 1 ? `${base}?p=${episode.page}` : base;
}

/** 从 `/video/BV…` 路径取 bvid；其他页面返回 null */
export function parseBvid(pathname: string): string | null {
  return pathname.match(/\/video\/(BV[0-9A-Za-z]+)/)?.[1] ?? null;
}