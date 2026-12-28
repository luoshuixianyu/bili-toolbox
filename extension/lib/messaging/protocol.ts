/**
 * 扩展内部消息协议：内容脚本 ↔ 后台 ↔ 侧栏 / 悬浮窗。
 * 所有消息都只有一个信封形状，type 区分分支。
 */
import type { TrackInfo } from '../lyric/types';
import type { AdapterStatus } from '../capture/site-adapter';
import type { CollectionEpisode, PlayMode } from '../cleaner/collection';

export interface BridgeSettings {
  /** 桥接后端地址；为空表示「不推送，只在扩展内显示」 */
  endpoint: string;
  /** 可选共享 token */
  token: string;
  /** 推送开关 */
  pushEnabled: boolean;
  /** 推送节流（毫秒） */
  pushIntervalMs: number;
  /** 歌词偏移（毫秒） */
  offsetMs: number;
  /** 语言优先级 */
  langPriority: string[];
  /** 优先人工字幕 */
  preferHuman: boolean;
  /** 过滤音符和音频识别标记，默认开启。独立于旧版只清理音符的选项。 */
  filterAudioMarkers: boolean;
}

export interface ContentStatus extends AdapterStatus {
  /** 页面退出时供扩展后台兜底清理网关来源。 */
  sessionId?: string;
  /** 内容脚本所在的标签页 URL */
  url: string;
  /** 当前媒体身份的人类可读描述 */
  mediaLabel: string;
  /** 当前字幕对应的视频标题（用于确认字幕来源） */
  title: string;
  /** 当前字幕语言的人类可读名 */
  langDoc: string | null;
  /** 当前时钟 */
  clock: { t: number; paused: boolean; rate: number; durationMs: number } | null;
  /** 推送状态 */
  push: { ok: boolean; lastError: string | null; pushed: number; lastPushedAt: number | null };
  /** 最近一次错误 */
  error?: string;
}

export interface LineView {
  index: number;
  from: number;
  to: number;
  text: string;
  translation?: string;
}

/** 页面优化模块：B 站合集播放方向状态 */
export interface CleanerStatus {
  mode: PlayMode;
  collection: {
    id: number;
    title: string;
    count: number;
    index: number;
    episode: CollectionEpisode;
  } | null;
  notice?: string;
  error?: string;
}

/** 内容脚本 → 后台：状态心跳（每 1s 或变化时）；tabId 由后台用 sender.tab.id 填充 */
export interface StatusMessage {
  type: 'status';
  status: ContentStatus;
}

/** 内容脚本 → 后台：当前字幕完整数据（侧栏字幕列表用） */
export interface DocMessage {
  type: 'doc';
  docId: string;
  lines: LineView[];
}

/** 内容脚本 → 后台：当前行变化（悬浮窗用） */
export interface LineMessage {
  type: 'line';
  docId: string;
  index: number;
  t: number;
  paused: boolean;
  line: { from: number; to: number; text: string; translation?: string } | null;
  prev: string | null;
  next: string | null;
}

/** 侧栏 → 后台：查状态 */
export interface GetStateMessage {
  type: 'get-state';
  tabId?: number;
}

/** 侧栏 → 后台：控制指令，由后台转发给内容脚本 */
export type CommandMessage =
  | { type: 'cmd'; tabId: number; command: 'reload'; trackId?: string }
  | { type: 'cmd'; tabId: number; command: 'seek'; index: number; time?: number }
  | { type: 'cmd'; tabId: number; command: 'collection-mode'; mode: PlayMode }
  | { type: 'cmd'; tabId: number; command: 'toggle-push' };

/** 侧栏 / 选项页 → 内容脚本：设置变化 */
export interface SettingsChangedMessage {
  type: 'settings-changed';
}

/** 后台 → 悬浮窗：当前行广播（附带 tabId） */
export interface BroadcastLine extends LineMessage {
  tabId: number;
}

export type ExtMessage = StatusMessage | DocMessage | LineMessage | GetStateMessage | CommandMessage | SettingsChangedMessage;

export type StateReply =
  | { ok: true; status: ContentStatus | null; lines: { index: number; from: number; to: number; text: string; translation?: string }[] | null; activeLine: number; tabId: number; url: string; cleaner: CleanerStatus | null }
  | { ok: false; reason: string };

export type CommandReply = { ok: boolean; reason?: string };

export const DEFAULT_SETTINGS: BridgeSettings = {
  endpoint: '',
  token: '',
  pushEnabled: true,
  pushIntervalMs: 150,
  offsetMs: 0,
  langPriority: ['zh-CN', 'zh-Hans', 'ai-zh', 'zh', 'en-US', 'en'],
  preferHuman: false,
  filterAudioMarkers: true,
};

/** 后端地址留空时使用的默认网关 */
export const DEFAULT_ENDPOINT = 'http://127.0.0.1:17860';

export function effectiveEndpoint(settings: Pick<BridgeSettings, 'endpoint'>): string {
  return settings.endpoint.trim() || DEFAULT_ENDPOINT;
}
