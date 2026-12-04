/**
 * YouTube 主世界脚本。
 *
 * 隔离世界读不到播放器的内部方法，也拿不到带 PoToken 的字幕响应，因此这里负责：
 * 1. 读取 `#movie_player.getOption('captions','tracklist')`（回退 ytInitialPlayerResponse）；
 * 2. 钩住 XHR / fetch，截获播放器自己发出的 `/api/timedtext` json3 响应；
 * 3. 通过 window.postMessage 与隔离世界通信（tb-content ↔ tb-page）；
 * 4. 保留广告事件上报（CustomEvent）。
 */
interface YtTrack {
  languageCode?: string;
  kind?: string;
  displayName?: string;
  languageName?: string;
  vssId?: string;
  baseUrl?: string;
}

interface YtPlayerElement extends HTMLElement {
  getOption?: (mod: string, opt: string) => unknown;
  setOption?: (mod: string, opt: string, value: unknown) => void;
  loadModule?: (name: string) => void;
  getPlayerResponse?: () => YtPlayerResponse | undefined;
  getVideoData?: () => { video_id?: string; title?: string; author?: string };
}

interface YtPlayerResponse {
  videoDetails?: { videoId?: string };
  captions?: {
    playerCaptionsTracklistRenderer?: { captionTracks?: YtTrack[] };
  };
}

let captionsModuleRequested = false;

export default defineUnlistedScript(() => {
  const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (w.__TB_YT_BRIDGE_V2__) return;
  w.__TB_YT_BRIDGE_V2__ = true;

  const log = (...args: unknown[]) => console.log('%c[字幕模块:page]', 'color:#fb7299', ...args);
  const captionCache = new Map<string, string>();
  const keyOf = (lang: string, kind: string) => lang + '|' + (kind || '');

  function rememberCaption(url: string, text: string): void {
    try {
      if (!text || text.length < 10) return;
      const u = new URL(url, location.href);
      if (!/\/api\/timedtext/.test(u.pathname)) return;
      if (!text.trimStart().startsWith('{')) return;
      const fmt = u.searchParams.get('fmt') || '';
      if (fmt && fmt !== 'json3') return;
      const lang = u.searchParams.get('lang') || u.searchParams.get('tlang') || '';
      if (!lang) return;
      const kind = u.searchParams.get('kind') || '';
      captionCache.set(keyOf(lang, kind), text);
      captionCache.set(keyOf(lang, ''), text);
      window.postMessage({ source: 'tb-page', type: 'yt-caption-cached', lang, kind, length: text.length }, '*');
      log('截获字幕', lang, kind || '-', text.length, '字符');
    } catch {
      /* ignore */
    }
  }

  // 钩住 XHR（YouTube 当前用 XHR 加载 timedtext）
  if (!w.__TB_YT_XHR_HOOKED__) {
    w.__TB_YT_XHR_HOOKED__ = true;
    const proto = XMLHttpRequest.prototype as unknown as {
      open: (method: string, url: string | URL, ...rest: unknown[]) => void;
      send: (...args: unknown[]) => void;
    };
    const origOpen = proto.open;
    const origSend = proto.send;
    proto.open = function (this: XMLHttpRequest & { __tbUrl?: string }, method: string, url: string | URL, ...rest: unknown[]) {
      try {
        this.__tbUrl = String(url);
      } catch {
        /* ignore */
      }
      return origOpen.call(this, method, url, ...rest);
    } as typeof proto.open;
    proto.send = function (this: XMLHttpRequest & { __tbUrl?: string }, ...args: unknown[]) {
      this.addEventListener('load', () => {
        try {
          rememberCaption(String(this.__tbUrl || ''), String(this.responseText || ''));
        } catch {
          /* ignore */
        }
      });
      return origSend.apply(this, args);
    } as typeof proto.send;
  }

  // 兼容 fetch 版本
  if (!w.__TB_YT_FETCH_HOOKED__ && typeof window.fetch === 'function') {
    w.__TB_YT_FETCH_HOOKED__ = true;
    const origFetch = window.fetch.bind(window);
    (window as unknown as { fetch: typeof window.fetch }).fetch = function (input: RequestInfo | URL, init?: RequestInit) {
      const p = origFetch(input, init);
      try {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url && url.includes('/api/timedtext')) {
          void p
            .then((r) => r.clone().text().then((t) => rememberCaption(url, t)).catch(() => undefined))
            .catch(() => undefined);
        }
      } catch {
        /* ignore */
      }
      return p;
    };
  }

  function playerEl(): YtPlayerElement | null {
    for (const id of ['movie_player', 'ytd-player', 'shorts-player']) {
      const el = document.getElementById(id) as YtPlayerElement | null;
      if (el && (typeof el.getOption === 'function' || typeof el.getPlayerResponse === 'function')) return el;
    }
    return null;
  }

  function currentVideoId(): string | null {
    try {
      const u = new URL(location.href);
      if (u.pathname.startsWith('/shorts/')) return u.pathname.split('/')[2] ?? null;
      return u.searchParams.get('v');
    } catch {
      return null;
    }
  }

  /** SPA 换视频后 playerResponse / ytInitialPlayerResponse 可能是上一视频的，先校验 */
  function sameVideo(response: YtPlayerResponse | undefined): boolean {
    const vid = response?.videoDetails?.videoId;
    const cur = currentVideoId();
    return !vid || !cur || vid === cur;
  }

  function optionTracks(): YtTrack[] {
    const p = playerEl();
    if (p?.getOption) {
      try {
        const list = p.getOption('captions', 'tracklist');
        if (Array.isArray(list)) return list as YtTrack[];
      } catch {
        /* ignore */
      }
    }
    return [];
  }

  function playerResponseTracks(): YtTrack[] {
    try {
      const response = playerEl()?.getPlayerResponse?.();
      if (!response || !sameVideo(response)) return [];
      const list = response.captions?.playerCaptionsTracklistRenderer?.captionTracks;
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  function initialTracks(): YtTrack[] {
    const response = w.ytInitialPlayerResponse as YtPlayerResponse | undefined;
    if (!response || !sameVideo(response)) return [];
    const list = response.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    return Array.isArray(list) ? list : [];
  }

  /** 自动字幕轨要等 captions 模块加载后才出现在 getOption，逐级兜底并轮询 */
  async function resolveTracklist(): Promise<{ tracks: YtTrack[]; source: string }> {
    const option = optionTracks();
    if (option.length) return { tracks: option, source: 'option' };

    const p = playerEl();
    if (p && !captionsModuleRequested) {
      captionsModuleRequested = true;
      try {
        p.loadModule?.('captions');
      } catch {
        /* 播放器版本可能不支持 */
      }
    }

    const fromResponse = playerResponseTracks();
    if (fromResponse.length) return { tracks: fromResponse, source: 'playerResponse' };

    const started = Date.now();
    while (Date.now() - started < 1200) {
      await new Promise((r) => setTimeout(r, 150));
      const late = optionTracks();
      if (late.length) return { tracks: late, source: 'option-after-load' };
      const response = playerResponseTracks();
      if (response.length) return { tracks: response, source: 'playerResponse' };
    }

    const initial = initialTracks();
    return { tracks: initial, source: initial.length ? 'initialResponse' : 'none' };
  }

  function serializeTracks(list: YtTrack[]): YtTrack[] {
    return list
      .filter((t) => Boolean(t.languageCode))
      .map((t) => ({
        languageCode: t.languageCode,
        kind: t.kind || '',
        displayName: t.displayName || '',
        languageName: t.languageName || '',
        vssId: t.vssId || '',
        baseUrl: t.baseUrl || '',
      }));
  }

  /** 触发播放器加载指定字幕轨，截获它带 PoToken 的 json3 响应后恢复原状态 */
  async function requestCaptions(lang: string, kind: string): Promise<string | null> {
    if (!lang) return null;
    const cached = captionCache.get(keyOf(lang, kind)) || captionCache.get(keyOf(lang, ''));
    if (cached) return cached;

    const p = playerEl();
    if (!p) return null;
    const { tracks: list, source } = await resolveTracklist();
    if (source !== 'option') log('轨道来源', source, list.length);
    const target =
      list.find((t) => t.languageCode === lang && (t.kind || '') === (kind || '')) ??
      list.find((t) => t.languageCode === lang);
    if (!target) return null;

    let previous: unknown = null;
    try {
      previous = p.getOption?.('captions', 'track') ?? null;
    } catch {
      /* ignore */
    }

    try {
      p.setOption?.('captions', 'track', target);
      p.setOption?.('captions', 'reload', true);
    } catch (e) {
      log('启用字幕失败', e);
    }

    const started = Date.now();
    let json: string | null = null;
    while (Date.now() - started < 7000) {
      await new Promise((r) => setTimeout(r, 200));
      json = captionCache.get(keyOf(lang, kind)) || captionCache.get(keyOf(lang, '')) || null;
      if (json) break;
    }

    try {
      if (previous && (previous as YtTrack).languageCode) p.setOption?.('captions', 'track', previous);
      else p.setOption?.('captions', 'track', {});
    } catch {
      /* ignore */
    }
    log('字幕请求', lang, kind || '-', json ? `成功 ${json.length} 字符` : '超时');
    return json;
  }

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source && event.source !== window) return;
    const data = event.data as { source?: string; type?: string; id?: string; lang?: string; kind?: string } | null;
    if (!data || data.source !== 'tb-content' || !data.id) return;

    if (data.type === 'yt-tracklist') {
      void resolveTracklist().then(({ tracks, source }) => {
        if (source !== 'option') log('轨道来源', source, tracks.length);
        window.postMessage(
          { source: 'tb-page', type: 'yt-tracklist-result', id: data.id, tracks: serializeTracks(tracks) },
          '*',
        );
      });
    } else if (data.type === 'yt-captions') {
      void requestCaptions(String(data.lang || ''), String(data.kind || '')).then((json) => {
        window.postMessage(
          { source: 'tb-page', type: 'yt-captions-result', id: data.id, ok: Boolean(json), json: json || '' },
          '*',
        );
      });
    }
  });

  // 广告事件：隔离世界通过 CustomEvent 感知
  function attachPlayer(): boolean {
    const player = document.getElementById('movie_player') as YtPlayerElement | null;
    if (!player || typeof player.getOption !== 'function') return false;
    if ((player as unknown as Record<string, unknown>)['__tb_attached']) return true;
    (player as unknown as Record<string, unknown>)['__tb_attached'] = true;
    player.addEventListener?.('onAdStart', () => window.dispatchEvent(new CustomEvent('tb-youtube-ad', { detail: 'start' })));
    player.addEventListener?.('onAdEnd', () => window.dispatchEvent(new CustomEvent('tb-youtube-ad', { detail: 'end' })));
    log('已挂载 YouTube 播放器');
    return true;
  }

  // 播放器在 SPA 导航后重建，持续重挂
  setInterval(() => attachPlayer(), 1500);
  attachPlayer();
});