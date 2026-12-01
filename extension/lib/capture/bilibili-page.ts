/**
 * B 站分 P 相关的纯函数：不依赖 DOM / location，便于单测。
 * 适配器在隔离世界中读不到页面全局变量，view 接口是唯一可靠的 cid 来源，
 * 多 P 视频必须按 ?p= 取 data.pages[p-1].cid，不能回退到 data.cid（那是 P1）。
 */

export interface BiliViewPage {
  cid?: number | string;
  page?: number;
  part?: string;
}

export interface BiliViewData {
  cid?: number | string;
  title?: string;
  owner?: { name?: string };
  pages?: BiliViewPage[];
}

/** 从 location.search 解析分 P 序号；缺省、非法或小于 1 时按 1 处理 */
export function parsePageNumber(search: string): number {
  const raw = new URLSearchParams(search).get('p');
  if (!raw || !/^\d+$/.test(raw)) return 1;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 ? n : 1;
}

/**
 * 从 x/web-interface/view 的 data 中取指定分 P 的 cid。
 * 只有 page === 1 时才回退 data.cid；P>1 缺 pages 时返回 null，
 * 宁可提示“未取到 cid”，也不能拿 P1 的 cid 串字幕。
 */
export function pickCidFromView(data: BiliViewData | null | undefined, page: number): string | null {
  const hit = data?.pages?.[page - 1]?.cid;
  if (hit !== undefined && hit !== null && String(hit) !== '') return String(hit);
  if (page === 1 && data?.cid !== undefined && data.cid !== null && String(data.cid) !== '') {
    return String(data.cid);
  }
  return null;
}