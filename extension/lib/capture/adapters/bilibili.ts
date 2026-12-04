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
import { parsePageNumber, pickViewMeta, subtitleFitsDuration, type BiliViewData, type BiliViewMeta } from '@@/lib/capture/bilibili-page';

interface SubtitleItem {
  lan: string;
  lan_doc?: string;
  lan_doc_brief?: string;
  is_lock?: boolean;
  subtitle_url?: string;
  ai_status?: number;
  type?: number;
  /** 播放器没有列出、或没有可下载地址的轨道 */
  unavailable?: boolean;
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

/** 标题/作者/当前 P cid 以 view 接口为准；按 bvid + p 缓存，避免换集时反复请求 1MB 响应 */
const viewMetaCache = new Map<string, BiliViewMeta>();
const VIEW_META_CACHE_LIMIT = 8;

function cacheViewMeta(key: string, meta: BiliViewMeta): void {
  if (viewMetaCache.size >= VIEW_META_CACHE_LIMIT) {
    const first = viewMetaCache.keys().next().value;
    if (first !== undefined) viewMetaCache.delete(first);
  }
  viewMetaCache.set(key, meta);
}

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
  /** items 属于哪一页（key/bvid/cid），防止换集竞态把旧列表配到新视频 */
  let itemsFor: { key: string; bvid: string | null; cid: string | null } | null = null;
  let lastTracksSig = '';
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
      itemsFor = null;
      cid = null;
      activeTrackId = null;
      notice = undefined;
    }
    const meta = readPageMeta();
    const page = parsePageNumber(location.search);
    let viewMeta: BiliViewMeta | null = null;
    if (meta.bvid) {
      const cacheKey = `${meta.bvid}:p=${page}`;
      viewMeta = viewMetaCache.get(cacheKey) ?? null;
      if (!viewMeta) {
        const r = await bizFetch(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(meta.bvid)}`);
        const data = (r.json as { code?: number; data?: BiliViewData } | null)?.data;
        if (r.ok && data) {
          const picked = pickViewMeta(data, page);
          if (picked.cid || picked.title) {
            viewMeta = picked;
            cacheViewMeta(cacheKey, picked);
          }
        }
      }
    }
    bvid = meta.bvid;
    cid = viewMeta?.cid ?? meta.cid;
    title = viewMeta?.title || meta.title;
    artist = viewMeta?.artist || meta.artist;
    if (!cid) {
      items = [];
      itemsFor = null;
      notice = `未取到 cid（P${page} 可能不存在、未登录或页面未加载完）`;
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
    // 播放器语言菜单是“B 站实际展示”的权威列表；菜单已渲染时，接口里多出来的
    // 轨道（未审核/隐藏的用户上传）标记为不可用，避免自动选中广告轨。
    const domLans = new Set(
      Array.from(document.querySelectorAll<HTMLElement>('.bpx-player-ctrl-subtitle-language-item[data-lan]'))
        .map((el) => el.dataset.lan || '')
        .filter(Boolean),
    );
    const visibleInPlayer = (lan: string): boolean => {
      if (!domLans.size) return true;
      const base = lan.replace(/^ai-/, '');
      return domLans.has(lan) || domLans.has(`ai-${lan}`) || domLans.has(base) || domLans.has(`ai-${base}`);
    };
    if (pageKey() !== key) {
      ctx?.log('[bilibili] 页面已切换，丢弃本次扫描结果', key);
      return;
    }
    items = chosen.items.map((it) => ({ ...it, unavailable: it.unavailable || !visibleInPlayer(it.lan) }));
    itemsFor = { key, bvid, cid };
    notice = items.length ? undefined : '未发现文本字幕（AI 字幕需要登录；硬字幕/直播不提供）';
    scanKey = key;
    const tracksSig = items.map((i) => `${i.lan}:${i.unavailable ? 1 : 0}`).join('|');
    if (tracksSig !== lastTracksSig) {
      lastTracksSig = tracksSig;
      // 新页面没有可用字幕时，主动让引擎清空旧字幕，而不是等到刷新
      if (!items.some((i) => !i.unavailable && i.subtitle_url)) ctx?.onPageEvent({ kind: 'tracks-changed' });
    }
    ctx?.log(
      `[bilibili] 扫描 cid=${cid} bvid=${bvid} key=${key} endpoint=${chosen.source} wbi=${wbi.status} plain=${plainStatus} tracks=${items
        .map((i) => `${i.lan}${i.unavailable ? '!' : ''}@${safeUrlLabel(i.subtitle_url || '')}`)
        .join(' | ')} dom=${domLans.size ? [...domLans].join(',') : '-'} details=${items
        .map((i) => `${i.lan}(type=${i.type ?? '-'},ai=${i.ai_status ?? '-'},lock=${i.is_lock ?? '-'})`)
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
    const key = pageKey();
    if (key !== scanKey || !itemsFor || itemsFor.key !== key || (!items.length && !notice)) await scan();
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
      if (!itemsFor || itemsFor.key !== pageKey()) throw new Error('字幕列表与当前视频不一致，请重试');
      const tracks: TrackInfo[] = items.map((it) => ({
        id: it.lan,
        lang: it.lan,
        label: it.lan_doc || it.lan_doc_brief || it.lan,
        ai: isAI(it),
        kind: 'original',
        format: 'bili-json',
        unavailable: Boolean(it.unavailable || !it.subtitle_url),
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
      if (!itemsFor || itemsFor.key !== pageKey() || itemsFor.bvid !== bvid || itemsFor.cid !== cid) {
        await scan();
      }
      if (!itemsFor || itemsFor.key !== pageKey() || itemsFor.bvid !== bvid || itemsFor.cid !== cid) {
        throw new Error('字幕列表与当前视频不一致，请重试');
      }
      const keyAtLoad = pageKey();
      const cidAtLoad = cid;
      const bvidAtLoad = bvid;
      const titleAtLoad = title;
      const artistAtLoad = artist;
      const it = items.find((x) => x.lan === trackId);
      if (!it) throw new Error(`未找到字幕轨道 ${trackId}，请重新扫描`);
      if (it.unavailable) throw new Error('该字幕轨道未在 B 站播放器中列出（可能是未审核或隐藏的上传字幕）');
      if (!it.subtitle_url) throw new Error('该字幕轨道未提供下载地址（可能受登录或权限限制）');
      ctx?.log(`[bilibili] 加载字幕 track=${trackId} cid=${cidAtLoad} url=${safeUrlLabel(it.subtitle_url)}`);
      const r = await cdnFetch(fullUrl(it.subtitle_url));
      if (!r.ok) throw new Error(`字幕文件加载失败：HTTP ${r.status}（auth_key 可能已过期，请刷新页面后重试）`);
      const lines = parseBiliJson(r.json);
      if (!lines.length) throw new Error('字幕文件为空');
      if (pageKey() !== keyAtLoad) {
        throw new Error('页面已切换，字幕已失效，请重试');
      }
      const media = findBiliVideo();
      const duration = media && Number.isFinite(media.duration) ? media.duration : 0;
      const lastTo = lines[lines.length - 1]?.to ?? 0;
      if (!subtitleFitsDuration(lastTo, duration)) {
        throw new Error(`字幕时长与当前视频不匹配（字幕 ${Math.round(lastTo)}s / 视频 ${Math.round(duration)}s），已忽略，可能是其他视频的字幕`);
      }
      ctx?.log(`[bilibili] 解析完成 ${lines.length} 行`);
      activeTrackId = trackId;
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
          durationMs: media && Number.isFinite(media.duration) ? Math.round(media.duration * 1000) : undefined,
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
