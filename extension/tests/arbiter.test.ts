import { describe, expect, it } from 'vitest';
import { TimelineArbiter } from '@@/lib/capture/timeline-arbiter';
import type { RawPlaybackSignal } from '@@/lib/capture/raw-signal';

let now = 0;
function sig(overrides: Partial<RawPlaybackSignal> = {}): RawPlaybackSignal {
  return {
    positionMs: 0,
    durationMs: 60000,
    playbackState: 'playing',
    rate: 1,
    seeking: false,
    sourceInstanceId: 's1',
    mediaIdentity: { site: 'test', mediaId: 'v1' },
    confidence: 1,
    eventKind: 'sample',
    capturedAtMs: now,
    ...overrides,
  };
}

describe('TimelineArbiter', () => {
  it('按速率外推', () => {
    now = 1000;
    const a = new TimelineArbiter();
    a.update(sig({ positionMs: 1000 }));
    expect(a.clockAt(3000).t).toBeCloseTo(3, 5);
  });

  it('暂停时冻结', () => {
    now = 1000;
    const a = new TimelineArbiter();
    a.update(sig({ positionMs: 1000 }));
    a.update(sig({ positionMs: 1000, playbackState: 'paused', capturedAtMs: 2000 }));
    expect(a.clockAt(9000).t).toBeCloseTo(1, 5);
  });

  it('拖动超过阈值直接跳转，不产生倒扫', () => {
    now = 1000;
    const a = new TimelineArbiter();
    a.update(sig({ positionMs: 1000 }));
    a.update(sig({ positionMs: 10000, seeking: true, capturedAtMs: 2000 }));
    expect(a.clockAt(2000).t).toBeCloseTo(10, 5);
  });

  it('广告开始冻结在最后内容位置，广告期间采样被忽略，广告结束恢复', () => {
    now = 1000;
    const a = new TimelineArbiter();
    a.update(sig({ positionMs: 5000 }));
    // 最后有效内容位置 5s，2 秒后进入广告：冻结在 5s，而不是外推出的 7s
    a.update(sig({ positionMs: 0, eventKind: 'ad-start', capturedAtMs: 3000 }));
    expect(a.clockAt(6000).t).toBeCloseTo(5, 5);
    // 广告播放期间位置乱跳，不跟随
    a.update(sig({ positionMs: 500, eventKind: 'sample', capturedAtMs: 5000 }));
    expect(a.clockAt(6000).t).toBeCloseTo(5, 5);
    // 广告结束，回到内容位置
    a.update(sig({ positionMs: 7500, eventKind: 'ad-end', capturedAtMs: 7000, playbackState: 'playing' }));
    expect(a.clockAt(7000).t).toBeCloseTo(7.5, 5);
  });

  it('身份变化重置时间轴', () => {
    now = 1000;
    const a = new TimelineArbiter();
    a.update(sig({ positionMs: 30000 }));
    a.update(sig({ positionMs: 0, mediaIdentity: { site: 'test', mediaId: 'v2', contextId: 'p2' }, capturedAtMs: 2000 }));
    expect(a.clockAt(2000).t).toBe(0);
  });

  it('source-lost 不推进', () => {
    now = 1000;
    const a = new TimelineArbiter();
    a.update(sig({ positionMs: 2000 }));
    a.update(sig({ positionMs: null, playbackState: 'unavailable', eventKind: 'source-lost', capturedAtMs: 3000 }));
    expect(a.clockAt(9000).t).toBeCloseTo(2, 5);
  });
});
