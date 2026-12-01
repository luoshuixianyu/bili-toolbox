/**
 * 通用适配器：任意 HTML5 视频/音频的 <track> 字幕（第 1 层）。
 * 不依赖站点专用逻辑，是覆盖「普通带字幕视频」与本地文件的关键。
 */
import type { LyricDoc, TrackInfo } from '@@/lib/lyric/types';
import { createDoc } from '@@/lib/lyric/types';
import { parseText } from '@@/lib/lyric/parsers';
import type { SiteAdapter, AdapterContext, AdapterStatus } from '@@/lib/capture/site-adapter';

interface TrackState {
  track: TextTrack;
  info: TrackInfo;
  cues: { from: number; to: number; text: string }[];
  loadPromise: Promise<void> | null;
}

function mediaLabel(media: HTMLMediaElement | null): string {
  if (!media) return '未找到媒体';
  const src = media.currentSrc || media.src || '';
  if (!src) return `<${media.tagName.toLowerCase()}>`;
  try {
    return decodeURIComponent(new URL(src, location.href).pathname.split('/').pop() || src);
  } catch {
    return src.slice(0, 80);
  }
}

function pickVideo(): HTMLMediaElement | null {
  const vids = Array.from(document.querySelectorAll<HTMLMediaElement>('video, audio')).filter(
    (m) => m.isConnected && !m.hidden,
  );
  if (!vids.length) return null;
  // 可见且面积最大的优先
  return vids.sort((a, b) => {
    const area = (el: HTMLMediaElement) => {
      const r = el.getBoundingClientRect();
      return (r.width * r.height) * (el.hidden ? 0 : 1);
    };
    return area(b) - area(a);
  })[0] ?? null;
}

function textOfCue(cue: VTTCue | TextTrackCue): string {
  const c = cue as VTTCue;
  const text = typeof c.text === 'string' ? c.text : '';
  return text.replace(/<[^>]*>/g, '').replace(/\s*\n\s*/g, ' / ').trim();
}

function waitCues(track: TextTrack, timeoutMs = 8000): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      track.removeEventListener('cuechange', onCue);
      clearInterval(poll);
      clearTimeout(timer);
      resolve(ok);
    };
    const onCue = () => {
      if (track.cues && track.cues.length > 0) finish(true);
    };
    const poll = setInterval(() => onCue(), 200);
    const timer = setTimeout(() => finish(Boolean(track.cues && track.cues.length > 0)), timeoutMs);
    track.addEventListener('cuechange', onCue);
  });
}

export function createGenericTrackAdapter(): SiteAdapter {
  let ctx: AdapterContext | null = null;
  let media: HTMLMediaElement | null = null;
  let lastSrcKey = '';
  const trackStates = new Map<string, TrackState>();
  let activeTrackId: string | null = null;
  let notice: string | undefined;
  let observer: MutationObserver | null = null;
  let poll: ReturnType<typeof setInterval> | null = null;

  function isSiteSpecific(): boolean {
    return /(^|\.)bilibili\.com$|(^|\.)youtube\.com$|(^|\.)youtu\.be$|(^|\.)music\.163\.com$|(^|\.)y\.qq\.com$/.test(
      location.hostname,
    );
  }

  function refreshMedia(): void {
    const found = pickVideo();
    if (found === media) return;
    media = found;
    trackStates.clear();
    activeTrackId = null;
    if (media) {
      // 隐藏渲染：读 cues 但不覆盖站点自己的字幕显示
      for (const t of Array.from(media.textTracks)) {
        if (t.kind === 'subtitles' || t.kind === 'captions' || t.kind === 'metadata') {
          if (t.mode === 'disabled' && t.cues === null) t.mode = 'hidden';
        }
      }
      ctx?.onPageEvent({ kind: 'sample' });
    }
  }

  function collectTracks(): TrackState[] {
    if (!media) return [];
    const out: TrackState[] = [];
    const list = Array.from(media.textTracks);
    list.forEach((t, i) => {
      if (!(t.kind === 'subtitles' || t.kind === 'captions')) return;
      const key = `${t.language || 'und'}:${t.label || 'track'}:${i}`;
      const hasCues = Boolean(t.cues && t.cues.length);
      const info: TrackInfo = {
        id: key,
        lang: t.language || 'und',
        label: t.label || t.language || `字幕 ${i + 1}`,
        kind: 'original',
        format: 'vtt',
        unavailable: t.cues === null && t.mode === 'disabled',
        extra: { kind: t.kind },
      };
      if (hasCues) info.hasWords = cuesHaveWords(t);
      const existing = trackStates.get(key);
      if (existing && existing.track === t) {
        existing.info = info;
        out.push(existing);
      } else {
        out.push({ track: t, info, cues: hasCues ? readCues(t) : [], loadPromise: null });
      }
    });
    for (const s of out) trackStates.set(s.info.id, s);
    return out;
  }

  function cuesHaveWords(track: TextTrack): boolean {
    if (!track.cues) return false;
    for (const cue of Array.from(track.cues)) {
      if (/<\d{1,2}:\d{2}:\d{2}[.,]\d{3}>/.test((cue as VTTCue).text)) return true;
    }
    return false;
  }

  function readCues(track: TextTrack): { from: number; to: number; text: string }[] {
    const cues = track.cues ? Array.from(track.cues) : [];
    return cues
      .map((c) => ({ from: c.startTime, to: c.endTime, text: textOfCue(c) }))
      .filter((c) => c.text.length > 0);
  }

  async function ensureCues(state: TrackState): Promise<void> {
    if (state.cues.length) return;
    if (!state.loadPromise) {
      state.loadPromise = (async () => {
        const prevMode = state.track.mode;
        state.track.mode = 'hidden';
        await waitCues(state.track);
        state.cues = readCues(state.track);
        // 如果原本就是 showing/disabled，保持原样以免影响站点渲染；hidden 的保留以便持续读取
        if (prevMode !== 'hidden' && prevMode !== 'disabled') state.track.mode = prevMode;
      })();
    }
    await state.loadPromise;
  }

  return {
    id: 'generic-track',
    label: '通用视频字幕',
    matches(url) {
      return /^https?:$/.test(url.protocol) && !isSiteSpecific();
    },
    attach(c) {
      ctx = c;
      refreshMedia();
      lastSrcKey = media?.currentSrc ?? '';
      // 媒体元素/字幕轨道是动态生成的，低频轮询 + 视频 mutation
      poll = setInterval(() => {
        refreshMedia();
        const key = media?.currentSrc ?? '';
        if (key !== lastSrcKey) {
          lastSrcKey = key;
          trackStates.clear();
          activeTrackId = null;
          c.onPageEvent({ kind: 'source-lost' });
        }
      }, 1000);
      observer = new MutationObserver(() => refreshMedia());
      observer.observe(document.documentElement, { childList: true, subtree: true });
      return () => {
        if (poll) clearInterval(poll);
        observer?.disconnect();
        ctx = null;
      };
    },
    getMedia: () => media,
    getIdentity() {
      const src = media?.currentSrc || media?.src || location.href;
      return { mediaId: src };
    },
    getSourceInstanceId: () => media?.currentSrc || media?.src || 'none',
    async listTracks() {
      refreshMedia();
      // 字幕轨道挂在具体媒体实例上：媒体换源后必须重新枚举
      lastSrcKey = media?.currentSrc ?? '';
      const states = collectTracks();
      notice = states.length ? undefined : '当前页面没有可用的文本字幕轨道（可能是硬字幕、直播或未加载字幕）';
      return states.map((s) => s.info);
    },
    async loadDoc(trackId: string) {
      const srcAtStart = media?.currentSrc ?? '';
      refreshMedia();
      collectTracks();
      const state = trackStates.get(trackId);
      if (!state) throw new Error('字幕轨道不存在，请刷新');
      await ensureCues(state);
      if ((media?.currentSrc ?? '') !== srcAtStart) throw new Error('媒体在字幕加载期间已切换，请稍候重试');
      const lines = state.cues.map((c) => ({ from: c.from, to: c.to, text: c.text }));
      const track = { ...state.info };
      activeTrackId = trackId;
      const doc = createDoc({
        source: { kind: 'video', site: 'generic-track', url: location.href, mediaId: this.getIdentity()?.mediaId ?? location.href },
        track: { id: track.id, lang: track.lang, label: track.label, kind: 'original', format: 'vtt', wordByWord: false },
        meta: {
          title: media?.title || document.title.replace(/^\((?:已暂停|播放中|正在播放)\s*[-—]\s*/, '').replace(/\s*[-—]\s*[^-—]*$/, ''),
          durationMs: media && Number.isFinite(media.duration) ? Math.round(media.duration * 1000) : undefined,
        },
        lines,
      });
      if (!doc.lines.length) throw new Error('字幕轨道为空');
      return doc;
    },
    async getMeta() {
      const raw = media?.title || document.title;
      const title = raw.replace(/^\((?:已暂停|播放中|正在播放)\s*[-—]\s*/, '').replace(/^.*?\s*[-—]\s*/, '');
      return {
        title: title || raw,
        durationMs: media && Number.isFinite(media.duration) ? Math.round(media.duration * 1000) : undefined,
      };
    },
    getStatus(): AdapterStatus {
      return {
        site: 'generic-track',
        mediaFound: Boolean(media),
        identityLabel: mediaLabel(media),
        tracks: Array.from(trackStates.values()).map((s) => s.info),
        activeTrackId,
        notice,
      };
    },
  };
}
