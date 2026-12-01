import { describe, expect, it } from 'vitest';
import { parseJson3 } from '@@/lib/lyric/json3';

describe('parseJson3', () => {
  it('解析事件与文本，过滤空行', () => {
    const lines = parseJson3({
      events: [
        { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: 'Hello' }, { utf8: ' world' }] },
        { tStartMs: 2000, dDurationMs: 1500, segs: [{ utf8: '\n' }] },
        { tStartMs: 4000, dDurationMs: 1000, segs: [{ utf8: 'Next' }] },
      ],
    });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ from: 0, to: 2, text: 'Hello world' });
    expect(lines[1]).toMatchObject({ from: 4, to: 5, text: 'Next' });
  });

  it('segs 带 tOffsetMs 时生成词级时间', () => {
    const lines = parseJson3({
      events: [{ tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: 'a', tOffsetMs: 0 }, { utf8: 'b', tOffsetMs: 800 }] }],
    });
    const l = lines[0]!;
    expect(l.words).toHaveLength(2);
    expect(l.words![0]).toMatchObject({ text: 'a', from: 1, to: 1.8 });
    expect(l.words![1]).toMatchObject({ text: 'b', from: 1.8, to: 3 });
  });

  it('缺少 events 时抛错', () => {
    expect(() => parseJson3({})).toThrow();
  });
});
