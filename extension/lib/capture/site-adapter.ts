/**
 * 站点适配器接口与注册表。
 *
 * 每个适配器 = 一个站点的「原始信号生产器」+「字幕/歌词来源」+「元数据」。
 * 新增站点只需新增一个文件并 register，采集调度、时钟、推送、UI 全部复用。
 * 适配器内部不要跨模块引用：它会被打包进内容脚本。
 */
import type { LyricDoc, TrackInfo } from '../lyric/types';
import type { RawSignalEvent } from './raw-signal';

/** 从页面读到的状态，供侧栏展示 */
export interface AdapterStatus {
  site: string;
  mediaFound: boolean;
  identityLabel: string;
  tracks: TrackInfo[];
  activeTrackId: string | null;
  notice?: string;
  error?: string;
}

export interface PageEvent {
  /** tracks-changed：字幕轨集合变化（如新页面没有可用字幕），需要刷新/清场 */
  kind: RawSignalEvent | 'identity' | 'tracks-changed';
  mediaId?: string;
  contextId?: string;
}

/** 站点脚本暴露给适配器的播放器控制能力（可选） */
export interface PageBridgeApi {
  /** 播放器上报的广告开始 / 结束 */
  onAd(kind: 'start' | 'end'): void;
  log(...args: unknown[]): void;
}

export interface AdapterContext {
  /** 媒体元素发生变化（换 P / 换视频 / 首次找到） */
  onPageEvent(ev: PageEvent): void;
  /** 调试输出 */
  log(...args: unknown[]): void;
}

export interface SiteAdapter {
  /** 'bilibili' | 'youtube' | 'generic-track' */
  readonly id: string;
  /** 展示名 */
  readonly label: string;
  matches(url: URL): boolean;

  /** 绑定页面，返回卸载函数。适配器内部负责找媒体元素、监听身份变化 */
  attach(ctx: AdapterContext): () => void;

  /** 找到媒体元素（video 或 audio） */
  getMedia(): HTMLMediaElement | null;

  /** 当前媒体身份；无法识别时返回 null */
  getIdentity(): { mediaId: string; contextId?: string } | null;

  /** 当前媒体实例标识（换源检测用） */
  getSourceInstanceId(): string;

  /** 可用字幕/歌词轨道 */
  listTracks(): Promise<TrackInfo[]>;

  /** 拉取并解析成 LyricDoc */
  loadDoc(trackId: string): Promise<LyricDoc>;

  /** 页面元数据 */
  getMeta(): Promise<{ title: string; artist?: string; coverUrl?: string }>;

  /** 适配器自身状态（侧栏展示） */
  getStatus(): AdapterStatus;
}

class AdapterRegistry {
  private readonly adapters: SiteAdapter[] = [];

  register(adapter: SiteAdapter): void {
    if (this.adapters.some((a) => a.id === adapter.id)) return;
    this.adapters.push(adapter);
  }

  /** 站点专用适配器优先（先注册者优先），通用适配器放最后 */
  resolve(url: URL): SiteAdapter | null {
    return this.adapters.find((a) => a.matches(url)) ?? null;
  }

  list(): SiteAdapter[] {
    return [...this.adapters];
  }
}

export const adapterRegistry = new AdapterRegistry();
