/**
 * 合集播放方向引擎：只改自动播放的遍历顺序，不修改页面元素。
 * - forward：沿用 B 站默认连播（下一条更新）
 * - reverse：拦截视频 ended，跳转到上一条（更旧），到第一条停止
 */
import type { CleanerStatus } from '../messaging/protocol';
import {
  episodeUrl,
  findEpisodeIndex,
  parseBvid,
  parseCollection,
  resolveNextIndex,
  type CollectionList,
  type CollectionEpisode,
  type PlayMode,
} from './collection';

const CACHE_KEY = 'tb:season-cache';
const MODE_KEY = 'cleaner-collection-mode';
const API = 'https://api.bilibili.com/x/web-interface/view?bvid=';

function readMode(): Promise<PlayMode> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get(MODE_KEY, (out) => {
        resolve(out?.[MODE_KEY] === 'reverse' ? 'reverse' : 'forward');
      });
    } catch {
      resolve('forward');
    }
  });
}

function readCache(): CollectionList | null {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const j = JSON.parse(raw) as CollectionList;
    return Array.isArray(j?.episodes) && j.episodes.length ? j : null;
  } catch {
    return null;
  }
}

function writeCache(list: CollectionList): void {
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify(list));
  } catch {
    /* 配额或隐私模式，忽略 */
  }
}

/** 合集列表里的目标条目；新版是带 data-key 的 div，旧布局回退到链接 */
function findEpisodeItem(bvid: string): HTMLElement | null {
  const item = document.querySelector<HTMLElement>(
    `.video-pod__item[data-key="${bvid}"], .pod-item[data-key="${bvid}"]`,
  );
  if (item) return item;
  return (
    document
      .querySelector('.video-pod, .list-box')
      ?.querySelector<HTMLElement>(`a[href*="/video/${bvid}"]`) ?? null
  );
}

/** 请求主世界桥接调用 B 站页面内部的换集函数；1.2 秒无回执视为失败 */
function requestPageSwitch(bvid: string): Promise<boolean> {
  return new Promise((resolve) => {
    const id = `tb-bili-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      resolve(ok);
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window) return;
      const d = event.data as { source?: string; type?: string; id?: string; ok?: boolean } | null;
      if (!d || d.source !== 'tb-page' || d.type !== 'tb-bili-select-result' || d.id !== id) return;
      done(Boolean(d.ok));
    };
    window.addEventListener('message', onMessage);
    window.postMessage({ source: 'tb-content', type: 'tb-bili-select', id, bvid }, location.origin);
    window.setTimeout(() => done(false), 1200);
  });
}

export class CollectionEngine {
  private log: (...args: unknown[]) => void;
  private mode: PlayMode = 'forward';
  private list: CollectionList | null = null;
  private bvid: string | null = null;
  private index = -1;
  private error: string | undefined;
  private notice: string | undefined;
  private fetching = false;
  private poll: number | null = null;
  private started = false;

  constructor(log: (...args: unknown[]) => void) {
    this.log = log;
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.mode = await readMode();
    // 捕获阶段拦住 B 站默认连播；只有 reverse 模式生效
    document.addEventListener('ended', this.onEnded, true);
    this.poll = window.setInterval(() => void this.tick(), 1000);
    void this.tick();
  }

  stop(): void {
    this.started = false;
    document.removeEventListener('ended', this.onEnded, true);
    if (this.poll !== null) {
      clearInterval(this.poll);
      this.poll = null;
    }
  }

  status(): CleanerStatus | null {
    if (!parseBvid(location.pathname)) return null;
    const episode = this.list && this.index >= 0 ? this.list.episodes[this.index] : null;
    return {
      mode: this.mode,
      collection:
        this.list && episode
          ? {
              id: this.list.id,
              title: this.list.title,
              count: this.list.episodes.length,
              index: this.index,
              episode,
            }
          : null,
      notice: this.notice,
      error: this.error,
    };
  }

  async setMode(mode: PlayMode): Promise<void> {
    this.mode = mode;
    return new Promise((resolve) => {
      try {
        chrome.storage.local.set({ [MODE_KEY]: mode }, () => resolve());
      } catch {
        resolve();
      }
    });
  }

  private onEnded = (event: Event): void => {
    if (this.mode !== 'reverse' || !this.list || this.index < 0) return;
    if (!(event.target instanceof HTMLVideoElement)) return;
    // 只处理主播放器，忽略合集卡片/推荐位的悬停预览视频
    if (!event.target.closest('#bilibili-player, .bpx-player-container')) return;
    // 先阻止 B 站自己的“下一集”，再按倒放方向跳转
    event.stopImmediatePropagation();
    event.preventDefault();
    const next = resolveNextIndex(this.index, this.list.episodes.length, 'reverse');
    if (next < 0) {
      this.notice = '已到合集最早一条，停止自动播放';
      this.log('[cleaner] 已到合集起点，停止');
      return;
    }
    const target = this.list.episodes[next];
    if (!target) return;
    this.notice = undefined;
    void this.navigateTo(target);
  };

  /** 优先调用页面内部换集（MAIN world 桥接），其次点条目，最后整页跳转 */
  private async navigateTo(episode: CollectionEpisode): Promise<void> {
    const from = this.bvid;
    const bridged = await requestPageSwitch(episode.bvid);
    if (bridged) {
      this.log('[cleaner] 页面内部切换', episode.bvid);
      window.setTimeout(() => {
        if (from && parseBvid(location.pathname) === from) this.clickItem(episode, '内部切换后 URL 未变化');
      }, 1800);
      return;
    }
    this.log('[cleaner] 页面内部切换不可用，尝试点击条目');
    this.clickItem(episode, '点击后 URL 未变化');
  }

  private clickItem(episode: CollectionEpisode, failReason: string): void {
    const item = findEpisodeItem(episode.bvid);
    const target = item?.querySelector<HTMLElement>('.simple-base-item, .title-txt, .title') ?? item;
    if (!target) {
      this.toUrl(episode, '未找到合集条目');
      return;
    }
    target.click();
    const from = this.bvid;
    window.setTimeout(() => {
      if (from && parseBvid(location.pathname) === from) this.toUrl(episode, failReason);
    }, 1200);
  }

  private toUrl(episode: CollectionEpisode, reason: string): void {
    this.log(`[cleaner] ${reason}，整页跳转`, episodeUrl(episode));
    location.assign(episodeUrl(episode));
  }

  private async tick(): Promise<void> {
    const bvid = parseBvid(location.pathname);
    if (!bvid) {
      this.bvid = null;
      this.list = null;
      this.index = -1;
      return;
    }
    if (bvid !== this.bvid) {
      this.bvid = bvid;
      this.index = -1;
      this.notice = undefined;
      this.error = undefined;
      const cached = readCache();
      if (cached && findEpisodeIndex(cached.episodes, bvid) >= 0) {
        this.list = cached;
      } else {
        this.list = null;
        await this.load(bvid);
      }
    }
    if (this.list) {
      const idx = findEpisodeIndex(this.list.episodes, bvid);
      if (idx >= 0) this.index = idx;
      else if (!this.fetching) {
        this.index = -1;
        this.list = null;
      }
    }
  }

  private async load(bvid: string): Promise<void> {
    if (this.fetching) return;
    this.fetching = true;
    try {
      const res = await fetch(API + encodeURIComponent(bvid), { credentials: 'include' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { code?: number; message?: string; data?: unknown };
      if (json.code !== 0) throw new Error(json.message || `接口返回 ${json.code}`);
      const list = parseCollection(json.data as Parameters<typeof parseCollection>[0]);
      if (!list) {
        this.list = null;
        this.index = -1;
        this.notice = undefined;
        return;
      }
      this.list = list;
      this.index = findEpisodeIndex(list.episodes, bvid);
      this.notice = this.index >= 0 ? undefined : '当前视频不在合集列表中';
      writeCache(list);
      this.log('[cleaner] 合集已加载', list.title, list.episodes.length, '条，当前', this.index + 1);
    } catch (e) {
      this.list = null;
      this.index = -1;
      this.error = `合集信息获取失败：${e instanceof Error ? e.message : String(e)}`;
    } finally {
      this.fetching = false;
    }
  }
}