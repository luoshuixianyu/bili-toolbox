/**
 * 时间轴仲裁：把原始信号变成稳定的播放时钟。
 *
 * 解决的问题（来自 LyricStage / asbplayer 的调研）：
 * - 身份变化（B 站分 P、YouTube 换视频）→ 重置时间轴，绝不拼接两段
 * - 广告 / 缓冲 → 冻结在最后内容位置，歌词不跟广告跳
 * - 拖动 → 直接跳到新位置（seek 事务），禁止倒扫
 * - 采样抖动 → 锚点 + 速率外推，小幅漂移修正
 */
import type { MediaIdentity, RawPlaybackSignal } from './raw-signal';

export interface ArbitratedClock {
  /** 秒 */
  t: number;
  paused: boolean;
  rate: number;
  durationMs: number;
  /** 当前内容是否处于广告/缓冲等冻结状态 */
  frozen: boolean;
  identity: MediaIdentity | null;
}

const SEEK_THRESHOLD_MS = 1200;
const DRIFT_THRESHOLD_MS = 300;

export class TimelineArbiter {
  private anchorPosMs = 0;
  private anchorAtMs = 0;
  private rate = 1;
  private advancing = false;
  private durationMs = 0;
  private identityKey = '';
  private identity: MediaIdentity | null = null;
  private frozenPosMs = 0;
  private frozen = false;
  private freezeKind: 'ad' | 'buffer' | null = null;
  /** 最近一次「有效的非广告内容位置」 */
  private lastContentPosMs = 0;
  private lastSignal: RawPlaybackSignal | null = null;

  /** 处理一条原始信号，返回当前仲裁时钟 */
  update(signal: RawPlaybackSignal): ArbitratedClock {
    this.lastSignal = signal;
    const now = signal.capturedAtMs;
    const idKey = signal.mediaIdentity
      ? `${signal.mediaIdentity.site}:${signal.mediaIdentity.mediaId}:${signal.mediaIdentity.contextId ?? ''}`
      : '';

    // 身份变化：新会话，时间轴清零
    if (idKey && idKey !== this.identityKey) {
      this.identityKey = idKey;
      this.identity = signal.mediaIdentity;
      this.anchorPosMs = signal.positionMs ?? 0;
      this.anchorAtMs = now;
      this.frozenPosMs = this.anchorPosMs;
      this.frozen = false;
      this.advancing = signal.playbackState === 'playing';
    }

    if (signal.durationMs && signal.durationMs > 0) this.durationMs = signal.durationMs;
    if (Number.isFinite(signal.rate) && signal.rate > 0) this.rate = signal.rate;

    // 广告 / 缓冲：从已知的最后内容位置冻结，直到显式结束事件。
    // 不能沿用时间外推——内容暂停后外推值已经越过广告开始时刻（如 YouTube）。
    if (signal.eventKind === 'ad-start' || signal.eventKind === 'buffer-start') {
      const knownPos = Number.isFinite(signal.positionMs) && signal.positionMs !== null ? (signal.positionMs as number) : null;
      const lastKnown = this.lastContentPosMs;
      if (knownPos !== null && Math.abs(knownPos - this.contentPositionAt(now)) < 20000) {
        this.lastContentPosMs = knownPos;
      }
      this.frozenPosMs = lastKnown;
      this.anchorPosMs = lastKnown;
      this.frozen = true;
      this.freezeKind = signal.eventKind === 'ad-start' ? 'ad' : 'buffer';
      this.advancing = false;
      return this.clockAt(now);
    }
    if (signal.eventKind === 'ad-end' || signal.eventKind === 'buffer-end') {
      this.frozen = false;
      this.freezeKind = null;
      // 继续往下：用结束后的位置重新锚定
    }

    // 冻结期间（广告/缓冲）的普通采样一律忽略，防止广告进度污染时间轴
    if (this.freezeKind) {
      return this.clockAt(now);
    }

    if (signal.eventKind === 'source-lost' || signal.positionMs === null) {
      this.advancing = false;
      return this.clockAt(now);
    }

    this.lastContentPosMs = signal.positionMs;
    const predicted = this.contentPositionAt(now);
    const diff = Math.abs(signal.positionMs - predicted);

    // 拖动 / 大跳变：seek 事务，直接锚定新位置
    if (signal.seeking || diff > SEEK_THRESHOLD_MS) {
      this.anchorPosMs = signal.positionMs;
      this.anchorAtMs = now;
      this.frozenPosMs = signal.positionMs;
    } else if (diff > DRIFT_THRESHOLD_MS) {
      // 小幅漂移：以采样为准重新锚定
      this.anchorPosMs = signal.positionMs;
      this.anchorAtMs = now;
    }

    this.advancing = signal.playbackState === 'playing';
    if (signal.playbackState === 'ended') {
      this.anchorPosMs = signal.durationMs ?? this.anchorPosMs;
      this.anchorAtMs = now;
    }
    return this.clockAt(now);
  }

  clockAt(nowMs: number): ArbitratedClock {
    const pos = this.contentPositionAt(nowMs);
    const duration = this.durationMs;
    return {
      t: Math.max(0, (duration > 0 ? Math.min(pos, duration) : pos) / 1000),
      paused: !this.advancing || this.frozen,
      rate: this.rate,
      durationMs: duration,
      frozen: this.frozen,
      identity: this.identity,
    };
  }

  private contentPositionAt(nowMs: number): number {
    if (this.frozen) return this.frozenPosMs;
    if (!this.advancing) return this.anchorPosMs;
    return this.anchorPosMs + (nowMs - this.anchorAtMs) * this.rate;
  }

  get currentIdentity(): MediaIdentity | null {
    return this.identity;
  }

  get latestSignal(): RawPlaybackSignal | null {
    return this.lastSignal;
  }
}
