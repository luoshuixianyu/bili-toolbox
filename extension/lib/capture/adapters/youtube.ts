/**
 * YouTube 适配器：普通视频 + Shorts。
 *
 * 字幕获取策略（按调研，带兜底）：
 * 1. 页面内 `#movie_player.getOption('captions','tracklist')`（需 MAIN world）
 * 2. `/api/timedtext` 匿名请求；若被 PoToken 拦截，回退到
 * 3. `video.textTracks` DOM 轨道（读取浏览器已加载的 cue）
 *
 * 广告识别：`#movie_player.ad-showing` / `.ad-showing` 容器 class。
 */
import type { LyricDoc, LyricLine, TrackInfo } from '@@/lib/lyric/types';
import { createDoc } from '@@/lib/lyric/types';
import { parseJson3 } from '@@/lib/lyric/json3';
import type { SiteAdapter, AdapterContext, AdapterStatus } from '@@/lib/capture/site-adapter';

interface TrackListItem {
  languageCode?: string;
  languageName?: string;
  displayName?: string;
  kind?: string;
  vssId?: string;
  isTranslatable?: boolean;
  baseUrl?: string;
}

interface YtPlayer {
  getOption?: (mod: string, opt: string) => unknown;
  getVideoData?: () => { video_id?: string; title?: string; author?: string };
  addEventListener?: (ev: string, cb: (...args: unknown[]) => void) => void;
  setOption?: (mod: string, opt: string, v: unknown) => void;
}

const PLAYER_IDS = ['movie_player', 'ytd-player', 'shorts-player'];

function getPlayer(): YtPlayer | null {
  for (const id of PLAYER_IDS) {
    const el = document.getElementById(id) as (HTMLElement & YtPlayer) | null;
    if (el?.getOption) return el;
  }
  return null;
}

function findYtVideo(): HTMLMediaElement | null {
  return (
    document.querySelector<HTMLVideoElement>('video.html5-main-video') ??
    document.querySelector<HTMLVideoElement>('#movie_player video') ??
    document.querySelector<HTMLVideoElement>('video')
  );
}

function isAdShowing(): boolean {
  return Boolean(document.querySelector('#movie_player.ad-showing, .html5-video-player.ad-showing, ytd-player.ad-showing'));
}

function videoId(): string | null {
  const u = new URL(location.href);
  if (u.pathname.startsWith('/shorts/')) return u.pathname.split('/')[2] ?? null;
  return u.searchParams.get('v');
}

function cleanUrl(): string {
  const u = new URL(location.href);
  const vid = videoId();
  if (u.pathname.startsWith('/shorts/')) return `${u.origin}${u.pathname.split('?')[0]}`;
  return vid ? `${u.origin}/watch?v=${vid}` : u.href.split('?')[0] ?? u.href;
}

/** 隔离世界读不到页面播放器的 getVideoData，作者从频道名的 DOM 兜底 */
function channelNameFromDom(): string | undefined {
  const selectors = [
    'ytd-watch-metadata #owner ytd-channel-name a',
    '#owner ytd-channel-name a',
    'ytd-video-owner-renderer ytd-channel-name a',
    'span[itemprop="author"] link[itemprop="name"]',
  ];
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    const text = (el?.getAttribute('content') ?? el?.textContent ?? '').trim();
    if (text) return text;
  }
  return undefined;
}

/** 标题/时长/歌手：优先播放器数据，其次 meta / 文档标题 */
function docMeta(): { title: string; artist?: string; durationMs?: number } {
  const data = getPlayer()?.getVideoData?.() ?? {};
  const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute('content') ?? '';
  const title =
    data.title ??
    (ogTitle || document.title.replace(/^\(\d+\)\s*/, '').replace(/\s*-\s*YouTube$/, '').trim());
  const media = findYtVideo();
  return {
    title: title || 'YouTube',
    artist: data.author || channelNameFromDom(),
    durationMs: media && Number.isFinite(media.duration) ? Math.round(media.duration * 1000) : undefined,
  };
}

async function fetchTimedText(baseUrl: string, lang: string, fmt: 'json3' | 'vtt'): Promise<string | null> {
  const url = new URL(baseUrl, location.href);
  url.searchParams.set('fmt', fmt);
  for (const withLang of [true, false]) {
    const target = new URL(url.href);
    if (withLang) target.searchParams.set('lang', lang);
    try {
      const r = await fetch(target.href, { credentials: 'include' });
      if (!r.ok) continue;
      const text = await r.text();
      if (text && text.length > 10) return text;
    } catch {
      /* 尝试下一种 */
    }
  }
  return null;
}

interface BridgeReply {
  source?: string;
  type?: string;
  id?: string;
  tracks?: TrackListItem[];
  ok?: boolean;
  json?: string;
}

let bridgeSeq = 0;

/** 与 MAIN world 脚本通信（主世界负责读轨道、截获带 PoToken 的字幕响应） */
function bridgeRequest(payload: Record<string, unknown>, timeoutMs: number): Promise<BridgeReply | null> {
  return new Promise((resolve) => {
    const id = `tb-${Date.now()}-${++bridgeSeq}`;
    let done = false;
    const onMsg = (event: MessageEvent) => {
      const data = event.data as BridgeReply | null;
      if (!data || data.source !== 'tb-page' || data.id !== id) return;
      done = true;
      clearTimeout(timer);
      window.removeEventListener('message', onMsg);
      resolve(data);
    };
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      window.removeEventListener('message', onMsg);
      resolve(null);
    }, timeoutMs);
    window.addEventListener('message', onMsg);
    window.postMessage({ source: 'tb-content', id, ...payload }, '*');
  });
}

export function createYouTubeAdapter(): SiteAdapter {
  let ctx: AdapterContext | null = null;
  let tracklist: TrackListItem[] = [];
  let activeTrackId: string | null = null;
  let notice: string | undefined;
  let watch: ReturnType<typeof setInterval> | null = null;
  let lastVid: string | null = videoId();
  let lastAd = false;
  let videoEl: HTMLMediaElement | null = null;

  function readTracklist(): TrackListItem[] {
    const player = getPlayer();
    if (!player?.getOption) return [];
    try {
      const list = player.getOption('captions', 'tracklist');
      return Array.isArray(list) ? (list as TrackListItem[]) : [];
    } catch {
      return [];
    }
  }

  /** 轨道读取：隔离世界直调播放器通常无效，优先走 MAIN world 桥接 */
  async function loadTracklist(): Promise<TrackListItem[]> {
    const direct = readTracklist();
    if (direct.length) {
      notice = undefined;
      return direct;
    }
    notice = '正在读取 YouTube 字幕轨道…';
    const ask = async (): Promise<TrackListItem[]> => {
      const reply = await bridgeRequest({ type: 'yt-tracklist' }, 2500);
      return Array.isArray(reply?.tracks) ? reply!.tracks! : [];
    };
    let bridged = await ask();
    if (!bridged.length) {
      // captions 模块/播放器响应可能晚一点就绪
      await new Promise((r) => setTimeout(r, 800));
      bridged = await ask();
    }
    if (bridged.length) {
      ctx?.log('[youtube] 轨道来源=bridge', bridged.length);
      notice = undefined;
    } else {
      notice = '未发现字幕轨道（视频可能未提供，或需要登录）';
    }
    return bridged;
  }

  async function domTracks(): Promise<TrackInfo[]> {
    const v = findYtVideo();
    if (!v) return [];
    return Array.from(v.textTracks)
      .filter((t) => t.kind === 'subtitles' || t.kind === 'captions')
      .map((t, i) => ({
        id: `dom:${t.language || 'und'}:${i}`,
        lang: t.language || 'und',
        label: t.label || t.language || `字幕 ${i + 1}`,
        kind: 'original' as const,
        format: 'vtt' as const,
        hasWords: false,
      }));
  }

  async function domDoc(trackIndex: number): Promise<LyricDoc> {
    const v = findYtVideo();
    const tracks = v ? Array.from(v.textTracks).filter((t) => t.kind === 'subtitles' || t.kind === 'captions') : [];
    const t = tracks[trackIndex];
    if (!t) throw new Error('DOM 字幕轨道不存在');
    if (!t.cues) {
      t.mode = 'hidden';
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => resolve(), 6000);
        const check = () => {
          if (t.cues && t.cues.length) {
            clearTimeout(timer);
            t.removeEventListener('cuechange', check);
            resolve();
          }
        };
        t.addEventListener('cuechange', check);
      });
    }
    const cues = t.cues ? Array.from(t.cues) : [];
    const lines = cues
      .map((c) => ({ from: c.startTime, to: c.endTime, text: ((c as VTTCue).text ?? '').replace(/<[^>]*>/g, '').replace(/\s*\n\s*/g, ' ').trim() }))
      .filter((l) => l.text);
    if (!lines.length) throw new Error('无法读取 YouTube 字幕（站点可能要求登录或 PoToken 校验）');
    if (lines.length < 5) {
      ctx?.log('[youtube] DOM 轨道只有少量 cue，可能在随播放滚动加载，标题/时长取自页面');
    }
    return createDoc({
      source: { kind: 'video', site: 'youtube', url: cleanUrl(), mediaId: videoId() ?? 'unknown' },
      track: { id: `dom-${trackIndex}`, lang: t.language || 'und', label: t.label || t.language || '字幕', kind: 'original', format: 'vtt' },
      meta: docMeta(),
      lines,
    });
  }

  const adapter: SiteAdapter = {
    id: 'youtube',
    label: 'YouTube',
    matches(url) {
      return /(^|\.)youtube\.com$/.test(url.hostname) || /(^|\.)youtu\.be$/.test(url.hostname);
    },
    attach(c) {
      ctx = c;
      // 主世界脚本通过 CustomEvent 上报广告（隔离世界拿不到播放器内部事件）
      const onYtAd = (e: Event) => c.onPageEvent({ kind: (e as CustomEvent<string>).detail === 'start' ? 'ad-start' : 'ad-end' });
      window.addEventListener('tb-youtube-ad', onYtAd);

      let refreshing = false;
      const refresh = () => {
        if (refreshing) return;
        refreshing = true;
        const vidAtStart = videoId();
        void loadTracklist()
          .then((list) => {
            if (videoId() === vidAtStart && list.length) {
              tracklist = list;
              notice = undefined;
              c.onPageEvent({ kind: 'identity' });
            }
          })
          .catch(() => undefined)
          .then(() => {
            refreshing = false;
          });
      };

      const initial = readTracklist();
      if (initial.length) tracklist = initial;
      else refresh();

      watch = setInterval(() => {
        const vid = videoId();
        if (vid !== lastVid) {
          lastVid = vid;
          tracklist = [];
          activeTrackId = null;
          c.onPageEvent({ kind: 'identity' });
          refresh();
        } else if (!tracklist.length) {
          refresh();
        }
        const ad = isAdShowing();
        if (ad !== lastAd) {
          lastAd = ad;
          c.onPageEvent({ kind: ad ? 'ad-start' : 'ad-end' });
        }
        const v = findYtVideo();
        if (v !== videoEl) {
          videoEl = v;
          c.onPageEvent({ kind: 'source-lost' });
        }
      }, 500);
      return () => {
        if (watch) clearInterval(watch);
        window.removeEventListener('tb-youtube-ad', onYtAd);
        ctx = null;
      };
    },
    getMedia: findYtVideo,
    getIdentity() {
      const vid = videoId();
      return vid ? { mediaId: vid } : null;
    },
    getSourceInstanceId: () => findYtVideo()?.currentSrc || videoId() || 'none',
    async listTracks() {
      tracklist = await loadTracklist();
      const tracks: TrackInfo[] = [];
      for (const t of tracklist) {
        if (!t.languageCode || t.kind === 'forced') continue;
        const asr = t.kind === 'asr' || /^a\./i.test(t.vssId || '');
        tracks.push({
          id: asr ? `yt:${t.languageCode}:asr` : `yt:${t.languageCode}`,
          lang: t.languageCode,
          label: t.displayName || t.languageName || t.languageCode,
          ai: asr,
          kind: 'original',
          format: 'json3',
          hasWords: true,
          extra: { baseUrl: t.baseUrl },
        });
      }
      if (!tracks.length) {
        notice = 'YouTube 未暴露字幕轨道（可能视频无字幕、未登录或桥接未加载），已尝试 DOM 轨道';
        for (const d of await domTracks()) tracks.push(d);
      } else {
        notice = undefined;
      }
      return tracks;
    },
    async loadDoc(trackId) {
      // 列表可能来自上一个视频：这里重新读取轨道，确保与当前视频一致
      const vidAtStart = videoId();
      tracklist = await loadTracklist();
      if (trackId.startsWith('dom:')) {
        const idx = Number(trackId.split(':').pop());
        const doc = await domDoc(idx);
        activeTrackId = trackId;
        return doc;
      }

      const matched = /^yt:([^:]+)(?::(asr))?$/.exec(trackId);
      const lang = matched?.[1] ?? trackId.replace(/^yt:/, '');
      const wantKind = matched?.[2] ? 'asr' : '';
      const item =
        tracklist.find((t) => t.languageCode === lang && (t.kind || '') === wantKind) ??
        tracklist.find((t) => t.languageCode === lang);

      let lines: LyricLine[] | null = null;
      let format: 'vtt' | 'json3' = 'json3';
      let source = '';

      // 主世界桥接：让播放器自己加载目标字幕轨，截获它带 PoToken 的 json3 响应
      const bridged = await bridgeRequest({ type: 'yt-captions', lang, kind: item?.kind || wantKind }, 11000);
      if (bridged?.ok && bridged.json) {
        try {
          const parsed = parseJson3(JSON.parse(bridged.json));
          if (parsed.length) {
            lines = parsed;
            source = 'bridge';
          }
        } catch (e) {
          ctx?.log('[youtube] 桥接字幕解析失败', e);
        }
      }

      if (!lines && item?.baseUrl) {
        const json = await fetchTimedText(item.baseUrl, lang, 'json3');
        if (json) {
          try {
            const parsed = parseJson3(JSON.parse(json));
            if (parsed.length) {
              lines = parsed;
              source = 'timedtext';
            }
          } catch {
            /* 继续尝试 VTT */
          }
        } else {
          const vtt = await fetchTimedText(item.baseUrl, lang, 'vtt');
          if (vtt) {
            const { parseVtt } = await import('@@/lib/lyric/parsers');
            lines = parseVtt(vtt);
            format = 'vtt';
            source = 'timedtext-vtt';
          }
        }
      }

      if (!lines || !lines.length) {
        const dom = await domTracks();
        if (dom.length) return domDoc(Number(dom[0]!.id.split(':').pop()));
        throw new Error('YouTube 字幕获取失败（桥接超时，且没有可读的 DOM 轨道）');
      }
      if (videoId() !== vidAtStart) throw new Error('视频在字幕加载期间已切换，请稍候重试');
      ctx?.log('[youtube] 字幕来源', source || 'unknown', lines.length, '行');
      activeTrackId = trackId;
      return createDoc({
        source: { kind: 'video', site: 'youtube', url: cleanUrl(), mediaId: videoId() ?? 'unknown' },
        track: {
          id: lang,
          lang,
          label: item?.displayName || item?.languageName || lang,
          kind: 'original',
          format,
          wordByWord: format === 'json3',
        },
        meta: docMeta(),
        lines,
      });
    },
    async getMeta() {
      const m = docMeta();
      return { title: m.title, artist: m.artist };
    },
    getStatus(): AdapterStatus {
      return {
        site: 'youtube',
        mediaFound: Boolean(findYtVideo()),
        identityLabel: videoId() ? `video ${videoId()}` : '未识别视频',
        tracks: tracklist
          .filter((t) => Boolean(t.languageCode) && t.kind !== 'forced')
          .map((t) => {
            const asr = t.kind === 'asr' || /^a\./i.test(t.vssId || '');
            return {
              id: asr ? `yt:${t.languageCode}:asr` : `yt:${t.languageCode}`,
              lang: t.languageCode ?? '',
              label: t.displayName || t.languageName || t.languageCode || '',
              ai: asr,
              kind: 'original' as const,
              format: 'json3' as const,
            };
          }),
        activeTrackId,
        notice,
      };
    },
  };
  return adapter;
}
