/**
 * 采集层：原始播放信号（RawPlaybackSignal）。
 * 站点适配器只负责「如实采样」，不做时间轴决策；决策交给 TimelineArbiter。
 */

export interface MediaIdentity {
  /** 'bilibili' | 'youtube' | ... */
  site: string;
  /** BV 号 / videoId */
  mediaId: string;
  /** 分 P 号 / 直播场次等上下文 */
  contextId?: string;
}

export type PlaybackState = 'playing' | 'paused' | 'buffering' | 'ended' | 'unavailable';

export type RawSignalEvent =
  | 'sample'
  | 'source-lost'
  | 'buffer-start'
  | 'buffer-end'
  | 'ad-start'
  | 'ad-end';

export interface RawPlaybackSignal {
  /** 毫秒；null 表示当前不可用 */
  positionMs: number | null;
  durationMs: number | null;
  playbackState: PlaybackState;
  rate: number;
  seeking: boolean;
  /** 当前媒体实例标识（用于识别换源） */
  sourceInstanceId: string;
  mediaIdentity: MediaIdentity | null;
  /** 0..1，采样可信度 */
  confidence: number;
  eventKind: RawSignalEvent;
  capturedAtMs: number;
}
