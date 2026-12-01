/**
 * 采集调度：把站点适配器 + 时间轴仲裁 + 节流推帧串起来。
 *
 * 与具体站点、具体传输方式都解耦：只调用 onSignal(clock)。
 * 内容脚本把 onSignal 映射到 bridge 客户端推送。
 */
import type { PlaybackClock } from '../lyric/timeline';
import type { MediaIdentity, RawPlaybackSignal } from './raw-signal';
import type { SiteAdapter } from './site-adapter';
import { TimelineArbiter } from './timeline-arbiter';

export interface SamplingOptions {
  /** 轮询间隔；事件驱动不受此限 */
  intervalMs?: number;
  /** 推帧节流：普通推进的最小间隔 */
  pushIntervalMs?: number;
  /** 位置跳变超过该值视为拖动，立即推 */
  seekThresholdSec?: number;
  media?: HTMLMediaElement | null;
}

const FORCE_EVENTS = ['play', 'pause', 'seeking', 'seeked', 'ratechange', 'loadedmetadata', 'emptied', 'ended'] as const;

export interface SamplingResult {
  clock: PlaybackClock;
  identity: MediaIdentity | null;
}

export class SignalSampler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly arbiter = new TimelineArbiter();
  private media: HTMLMediaElement | null = null;
  private lastPushAt = 0;
  private lastPosSec = -1;
  private lastPaused: boolean | null = null;
  private force = true;
  private seq = 0;
  private readonly onForce = (): void => {
    this.force = true;
  };
  private readonly onVis = (): void => {
    if (document.visibilityState === 'visible') this.force = true;
  };

  private readonly opts: Required<Omit<SamplingOptions, 'media'>> & { media: HTMLMediaElement | null };

  constructor(
    private readonly adapter: SiteAdapter,
    private readonly onSignal: (result: SamplingResult) => void,
    opts: SamplingOptions = {},
  ) {
    this.opts = {
      intervalMs: opts.intervalMs ?? 200,
      pushIntervalMs: opts.pushIntervalMs ?? 150,
      seekThresholdSec: opts.seekThresholdSec ?? 1,
      media: opts.media ?? null,
    };
  }

  start(): void {
    this.stop();
    this.bindMedia(this.adapter.getMedia() ?? this.opts.media);
    this.onSignal({ clock: { t: 0, paused: true, rate: 1, durationMs: 0, seq: this.seq }, identity: this.arbiter.currentIdentity });
    this.timer = setInterval(() => this.tick(), this.opts.intervalMs);
    document.addEventListener('visibilitychange', this.onVis);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.unbindMedia();
    document.removeEventListener('visibilitychange', this.onVis);
  }

  /** 媒体元素被页面替换（换 P / 换视频）时由适配器通知 */
  rebind(media: HTMLMediaElement | null): void {
    if (media !== this.media) this.bindMedia(media);
    this.force = true;
  }

  /** 外部事件（广告开始/结束等）直接喂给仲裁器 */
  notify(kind: RawPlaybackSignal['eventKind']): void {
    const signal = this.sample(kind);
    if (signal) this.arbiter.update(signal);
    this.force = true;
  }

  private bindMedia(media: HTMLMediaElement | null): void {
    this.unbindMedia();
    this.media = media;
    if (!media) return;
    for (const ev of FORCE_EVENTS) media.addEventListener(ev, this.onForce, { passive: true });
  }

  private unbindMedia(): void {
    if (!this.media) return;
    for (const ev of FORCE_EVENTS) this.media.removeEventListener(ev, this.onForce);
    this.media = null;
  }

  private sample(kind: RawPlaybackSignal['eventKind'] = 'sample'): RawPlaybackSignal | null {
    const media = this.media;
    const identity = this.adapter.getIdentity();
    const sourceInstanceId = this.adapter.getSourceInstanceId();
    const capturedAtMs = Date.now();
    if (!media || !media.isConnected) {
      return {
        positionMs: null,
        durationMs: null,
        playbackState: 'unavailable',
        rate: 1,
        seeking: false,
        sourceInstanceId,
        mediaIdentity: identity ? { site: this.adapter.id, ...identity } : null,
        confidence: 0,
        eventKind: 'source-lost',
        capturedAtMs,
      };
    }
    const hasMeta = media.readyState >= 1;
    const positionMs = hasMeta && Number.isFinite(media.currentTime) ? Math.max(0, media.currentTime * 1000) : null;
    const durationMs = Number.isFinite(media.duration) && media.duration > 0 ? media.duration * 1000 : null;
    const playbackState = media.ended
      ? 'ended'
      : media.seeking
        ? 'buffering'
        : media.paused
          ? 'paused'
          : 'playing';
    return {
      positionMs,
      durationMs,
      playbackState,
      rate: Number.isFinite(media.playbackRate) ? media.playbackRate : 1,
      seeking: media.seeking,
      sourceInstanceId,
      mediaIdentity: identity ? { site: this.adapter.id, ...identity } : null,
      confidence: hasMeta ? 1 : 0.5,
      eventKind: kind,
      capturedAtMs,
    };
  }

  private tick(): void {
    if (this.media && !this.media.isConnected) {
      // 页面替换了媒体元素：重新获取
      this.bindMedia(this.adapter.getMedia());
      this.force = true;
    }
    const signal = this.sample();
    if (!signal) return;
    const clock = this.arbiter.update(signal);
    const now = Date.now();
    const seek = this.lastPosSec >= 0 && Math.abs(clock.t - this.lastPosSec) > this.opts.seekThresholdSec;
    const stateChange = this.lastPaused !== null && clock.paused !== this.lastPaused;
    if (!this.force && !seek && !stateChange && now - this.lastPushAt < this.opts.pushIntervalMs) return;
    this.force = false;
    this.lastPushAt = now;
    this.lastPosSec = clock.t;
    this.lastPaused = clock.paused;
    this.seq += 1;
    this.onSignal({
      clock: {
        t: Math.round(clock.t * 1000) / 1000,
        paused: clock.paused,
        rate: clock.rate,
        durationMs: clock.durationMs,
        seq: this.seq,
        serverTime: now,
      },
      identity: clock.identity,
    });
  }
}
