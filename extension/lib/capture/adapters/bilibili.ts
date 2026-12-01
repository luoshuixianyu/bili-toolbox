/**
 * B 站适配器：视频 + 番剧。
 *
 * 复用原型验证过的结论：
 * - 字幕列表来自页面上下文的 `x/player/v2`（登录态才返回，匿名为空）
 * - 字幕文件在 `*.hdslb.com`，URL 带临时 auth_key，必须在页面内取完
 * - 播放器选择器按「容器优先」排序，避免选中推荐卡片里的预览视频
 * - 分 P / 视频切换轮换会话（由 SignalSampler 的身份变化触发）
 */
import type { LyricDoc, TrackInfo } from '@@/lib/lyric/types';
import { createDoc } from '@@/lib/lyric/types';
import { parseBiliJson } from '@@/lib/lyric/parsers';
import type { SiteAdapter, AdapterContext, AdapterStatus } from '@@/lib/capture/site-adapter';
import { parsePageNumber, pickCidFromView, type BiliViewData } from '@@/lib/capture/bilibili-page';

interface SubtitleItem {
  lan: string;
  lan_doc?: string;
  lan_doc_brief?: string;
  is_lock?: boolean;
  subtitle_url?: string;
  ai_status?: number;
  type?: number;
}

interface PageMeta {
  bvid: string | null;
  cid: string | null;
  title: string;
  artist: string;
}

const VIDEO_SELECTORS = [
  '#bilibili-player video',
  '.bpx-player-container video',
  '.bpx-player-video-wrap video',
  'video.bpx-player-video',
  'video',
];

function isAI(it: SubtitleItem): boolean {
  return /^ai-/i.test(it.lan || '') || Number(it.ai_status || 0) > 0;
}

/** 播放器信息接口：wbi/v2 对分 P 才会返回有效 subtitle_url；plain v2 保留作回退 */
export function playerInfoUrl(bvid: string | null, cid: string, variant: 'wbi' | 'plain'): string {
  const base = variant === 'wbi' ? 'https://api.bilibili.com/x/player/wbi/v2' : 'https://api.bilibili.com/x/player/v2';
  return `${base}?bvid=${encodeURIComponent(bvid ?? '')}&cid=${encodeURIComponent(cid)}`;
}

/** code 必须为 0；失败返回 null 以区分“请求失败”和“没有字幕” */
export function subtitlesFromPlayerInfo(json: unknown): SubtitleItem[] | null {
  const j = json as { code?: number; data?: { subtitle?: { subtitles?: SubtitleItem[] } } } | null;
  if (!j || Number(j.code) !== 0) return null;
  return j.data?.subtitle?.subtitles ?? [];
}

export function hasPlayableSubtitle(items: SubtitleItem[] | null): boolean {
  return Boolean(items?.some((it) => Boolean(it.subtitle_url)));
}

/**
 * 优先选可播放的 wbi 结果，其次 plain 回退；两者都不可播放时保留任一轨道列表，
 * 让侧栏提示“轨道存在但不可用”。
 */
export function choosePlayerSubtitles(
  wbiList: SubtitleItem[] | null,
  plainList: SubtitleItem[] | null,
): { items: SubtitleItem[]; source: 'wbi' | 'plain' | 'none' } {
  if (hasPlayableSubtitle(wbiList)) return { items: wbiList!, source: 'wbi' };
  if (hasPlayableSubtitle(plainList)) return { items: plainList!, source: 'plain' };
  if (wbiList) return { items: wbiList, source: 'wbi' };
  if (plainList) return { items: plainList, source: 'plain' };
  return { items: [], source: 'none' };
}

function fullUrl(u: string): string {
  if (/^\/\//.test(u)) return `https:${u}`;
  if (/^https?:/i.test(u)) return u;
  return `https://${u}`;
}

/** 日志用：去掉临时鉴权 query，只保留 host + path */
function safeUrlLabel(u: string): string {
  try {
    const x = new URL(fullUrl(u));
    return x.host + x.pathname;
  } catch {
    return String(u).split('?')[0] ?? '';
  }
}

function findBiliVideo(): HTMLMediaElement | null {
  for (const sel of VIDEO_SELECTORS) {
    const v = document.querySelector<HTMLVideoElement>(sel);
    if (v && v.isConnected) return v;
  }
  return null;
}

async function bizFetch(url: string): Promise<{ ok: boolean; status: number; json: unknown; text: string }> {
  try {
    const res = await fetch(url, { credentials: 'include', headers: { Accept: 'application/json' } });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* 非 JSON */
    }
    return { ok: res.ok, status: res.status, json, text };
  } catch (e) {
    return { ok: false, status: 0, json: null, text: String(e) };
  }
}

/** CDN 字幕：先匿名（多数情况），失败再带凭据 */
async function cdnFetch(url: string): Promise<{ ok: boolean; status: number; json: unknown; text: string }> {
  for (const credentials of ['omit', 'include'] as const) {
    const r = await bizFetchWith(url, credentials);
    if (r.ok) return r;
    if (r.status !== 0) return r;
  }
  return bizFetchWith(url, 'omit');
}

async function bizFetchWith(
  url: string,
  credentials: RequestCredentials,
): Promise<{ ok: boolean; status: number; json: unknown; text: string }> {
  try {
    const res = await fetch(url, { credentials, headers: { Accept: 'application/json' } });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* 非 JSON */
    }
    return { ok: res.ok, status: res.status, json, text };
  } catch (e) {
    return { ok: false, status: 0, json: null, text: String(e) };
  }
}

export function createBilibiliAdapter(): SiteAdapter {
  let ctx: AdapterContext | null = null;
  let items: SubtitleItem[] = [];
  let cid: string | null = null;
  let bvid: string | null = null;
  let title = '';
  let artist = '';
  let notice: string | undefined;
  let activeTrackId: string | null = null;
  let lastHref = location.href;
  let scanKey = '';
  let scanPromise: Promise<void> | null = null;
  let watch: ReturnType<typeof setInterval> | null = null;

  /** 当前页面的扫描键：换视频/换 P 时必须重新扫描，避免沿用上一页的字幕 */
  function pageKey(): string {
    const bv = location.pathname.match(/BV[0-9A-Za-z]+/)?.[0] ?? '';
    return `${location.pathname}|${bv}|p=${parsePageNumber(location.search)}`;
  }

  function readPageMeta(): PageMeta {
    const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    let cidVal: string | null = null;
    let bvidVal: string | null = location.pathname.match(/BV[0-9A-Za-z]+/)?.[0] ?? null;
    let titleVal = '';
    let artistVal = '哔哩哔哩';
    try {
      const st = w.__INITIAL_STATE__ || {};
      const ep = st.epInfo || {};
      const vd = st.videoData || {};
      cidVal = vd.cid || ep.cid || null;
      bvidVal = bvidVal || vd.bvid || ep.bvid || null;
      titleVal = vd.title || ep.long_title || ep.title || st.mediaInfo?.title || '';
      if (vd.owner?.name) artistVal = vd.owner.name;
    } catch {
      /* sandbox 隔离 */
    }
    if (!cidVal && w.__playinfo__?.data?.cid) cidVal = String(w.__playinfo__.data.cid);
    if (!titleVal) titleVal = document.title.replace(/_[^_]*哔哩哔哩.*$/i, '');
    return { bvid: bvidVal, cid: cidVal ? String(cidVal) : null, title: titleVal, artist: artistVal };
  }

  async function doScan(): Promise<void> {
    const key = pageKey();
    if (key !== scanKey) {
      // 页面已切到另一个视频：先丢弃上一页的状态，绝不沿用旧字幕
      items = [];
      cid = null;
      activeTrackId = null;
      notice = undefined;
    }
    const meta = readPageMeta();
    bvid = meta.bvid;
    cid = meta.cid;
    title = meta.title;
    artist = meta.artist;
    if (!cid && bvid) {
      const p = parsePageNumber(location.search);
      const r = await bizFetch(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`);
      const data = (r.json as { code?: number; data?: BiliViewData } | null)?.data;
      const cidFromView = pickCidFromView(data, p);
      if (cidFromView) {
        cid = cidFromView;
        title = title || data?.title || '';
        artist = data?.owner?.name || artist;
      }
    }
    if (!cid) {
      items = [];
      notice = `未取到 cid（P${parsePageNumber(location.search)} 可能不存在、未登录或页面未加载完）`;
      return;
    }
    const wbi = await bizFetch(playerInfoUrl(bvid, cid, 'wbi'));
    const wbiList = subtitlesFromPlayerInfo(wbi.json);
    let plainList: SubtitleItem[] | null = null;
    let plainStatus = 0;
    if (!hasPlayableSubtitle(wbiList)) {
      const plain = await bizFetch(playerInfoUrl(bvid, cid, 'plain'));
      plainStatus = plain.status;
      plainList = subtitlesFromPlayerInfo(plain.json);
    }
    const chosen = choosePlayerSubtitles(wbiList, plainList);
    items = chosen.items;
    notice = items.length ? undefined : '未发现文本字幕（AI 字幕需要登录；硬字幕/直播不提供）';
    scanKey = key;
    ctx?.log(
      `[bilibili] 扫描 cid=${cid} bvid=${bvid} key=${key} endpoint=${chosen.source} wbi=${wbi.status} plain=${plainStatus} tracks=${items
        .map((i) => `${i.lan}@${safeUrlLabel(i.subtitle_url || '')}`)
        .join(' | ')}`,
    );
  }

  function scan(): Promise<void> {
    if (scanPromise) return scanPromise;
    scanPromise = doScan().finally(() => {
      scanPromise = null;
    });
    return scanPromise;
  }

  /** 扫描结果必须对应当前页面；页面键变化时强制重扫 */
  async function ensureFreshScan(): Promise<void> {
    if (pageKey() !== scanKey || (!items.length && !notice)) await scan();
  }

  function videoLabel(): string {
    const v = findBiliVideo() as HTMLVideoElement | null;
    return v ? `cid ${cid ?? '?'} · ${v.videoWidth}×${v.videoHeight}` : `cid ${cid ?? '?'}`;
  }

  const adapter: SiteAdapter = {
    id: 'bilibili',
    label: '哔哩哔哩',
    matches(url) {
      return /(^|\.)bilibili\.com$/.test(url.hostname) && /^\/(video|bangumi|list\/watchlater)\//.test(url.pathname);
    },
    attach(c) {
      ctx = c;
      void scan();
      // 分 P / 换视频 / SPA 导航：1 秒一次对比，兜底检测
      let mediaSeen = Boolean(findBiliVideo());
      watch = setInterval(() => {
        if (location.href !== lastHref) {
          lastHref = location.href;
          void scan();
          c.onPageEvent({ kind: 'identity' });
        }
        const hasMedia = Boolean(findBiliVideo());
        if (hasMedia && !mediaSeen) {
          mediaSeen = true;
          void scan();
          c.onPageEvent({ kind: 'identity' });
        } else if (!hasMedia) {
          mediaSeen = false;
        }
        const meta = readPageMeta();
        if (meta.cid && meta.cid !== cid) {
          cid = meta.cid;
          void scan();
          c.onPageEvent({ kind: 'identity' });
        }
      }, 1000);
      const onMeta = () => void scan();
      const videos = Array.from(document.querySelectorAll<HTMLMediaElement>('video'));
      for (const v of videos) v.addEventListener('loadedmetadata', onMeta);
      return () => {
        if (watch) clearInterval(watch);
        for (const v of videos) v.removeEventListener('loadedmetadata', onMeta);
        ctx = null;
      };
    },
    getMedia: findBiliVideo,
    getIdentity() {
      if (!bvid) return null;
      return { mediaId: bvid, contextId: cid ?? undefined };
    },
    getSourceInstanceId: () => {
      const v = findBiliVideo();
      return v?.currentSrc || `${bvid}:${cid}`;
    },
    async listTracks(): Promise<TrackInfo[]> {
      await ensureFreshScan();
      const tracks: TrackInfo[] = items.map((it) => ({
        id: it.lan,
        lang: it.lan,
        label: it.lan_doc || it.lan_doc_brief || it.lan,
        ai: isAI(it),
        kind: 'original',
        format: 'bili-json',
        unavailable: !it.subtitle_url,
      }));
      // DOM 交叉验证：面板里有、接口没给的语言，标记为仅发现
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('.bpx-player-ctrl-subtitle-language-item[data-lan]'))) {
        const lan = el.dataset.lan ?? '';
        if (lan && !tracks.some((t) => t.lang === lan)) {
          tracks.push({ id: lan, lang: lan, label: (el.innerText || lan).trim(), ai: /^ai-/i.test(lan), kind: 'original', format: 'bili-json', unavailable: true });
        }
      }
      return tracks;
    },
    async loadDoc(trackId: string): Promise<LyricDoc> {
      await ensureFreshScan();
      const keyAtLoad = pageKey();
      const cidAtLoad = cid;
      const bvidAtLoad = bvid;
      const titleAtLoad = title;
      const artistAtLoad = artist;
      const it = items.find((x) => x.lan === trackId);
      if (!it) throw new Error(`未找到字幕轨道 ${trackId}，请重新扫描`);
      if (!it.subtitle_url) throw new Error('该字幕轨道未提供下载地址（可能受登录或权限限制）');
      ctx?.log(`[bilibili] 加载字幕 track=${trackId} cid=${cidAtLoad} url=${safeUrlLabel(it.subtitle_url)}`);
      const r = await cdnFetch(fullUrl(it.subtitle_url));
      if (!r.ok) throw new Error(`字幕文件加载失败：HTTP ${r.status}（auth_key 可能已过期，请刷新页面后重试）`);
      const lines = parseBiliJson(r.json);
      if (!lines.length) throw new Error('字幕文件为空');
      if (pageKey() !== keyAtLoad) {
        throw new Error('页面已切换，字幕已失效，请重试');
      }
      ctx?.log(`[bilibili] 解析完成 ${lines.length} 行`);
      activeTrackId = trackId;
      const v = findBiliVideo();
      return createDoc({
        source: {
          kind: 'video',
          site: 'bilibili',
          url: location.href.split('?')[0] ?? location.href,
          mediaId: bvidAtLoad ?? cidAtLoad ?? 'unknown',
          contextId: cidAtLoad ?? undefined,
        },
        track: {
          id: it.lan,
          lang: it.lan,
          label: it.lan_doc || it.lan,
          kind: 'original',
          format: 'bili-json',
          wordByWord: false,
        },
        meta: {
          title: titleAtLoad || `BV ${bvidAtLoad ?? ''}`,
          artist: artistAtLoad || '哔哩哔哩',
          durationMs: v && Number.isFinite(v.duration) ? Math.round(v.duration * 1000) : undefined,
        },
        lines,
      });
    },
    async getMeta() {
      return { title: title || document.title, artist };
    },
    getStatus(): AdapterStatus {
      return {
        site: 'bilibili',
        mediaFound: Boolean(findBiliVideo()),
        identityLabel: videoLabel(),
        tracks: items.map((it) => ({
          id: it.lan,
          lang: it.lan,
          label: it.lan_doc || it.lan,
          ai: isAI(it),
          kind: 'original',
          format: 'bili-json',
          unavailable: !it.subtitle_url,
        })),
        activeTrackId,
        notice,
      };
    },
  };
  return adapter;
}
