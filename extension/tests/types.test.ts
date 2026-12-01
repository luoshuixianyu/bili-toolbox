import { describe, expect, it } from 'vitest';
import { sourceMatchesMedia } from '@@/lib/lyric/types';

const src = (mediaId: string, contextId?: string) => ({
  kind: 'video' as const,
  site: 'bilibili',
  url: 'x',
  mediaId,
  contextId,
});

describe('sourceMatchesMedia', () => {
  it('同 bvid 不同 cid 不匹配（分 P 切换）', () => {
    expect(sourceMatchesMedia(src('BV1', '100'), { mediaId: 'BV1', contextId: '200' })).toBe(false);
  });

  it('mediaId 必须相等', () => {
    expect(sourceMatchesMedia(src('BV1', '100'), { mediaId: 'BV2', contextId: '100' })).toBe(false);
    expect(sourceMatchesMedia(src('BV1', '100'), { mediaId: 'BV1', contextId: '100' })).toBe(true);
  });

  it('适配器无 contextId 时不收紧，兼容 YouTube / 通用站点', () => {
    expect(sourceMatchesMedia(src('abc'), { mediaId: 'abc' })).toBe(true);
    expect(sourceMatchesMedia(src('BV1', '100'), { mediaId: 'BV1' })).toBe(true);
    expect(sourceMatchesMedia(src('BV1'), null)).toBe(true);
  });

  it('identity 有 cid 而字幕来源没有时不匹配', () => {
    expect(sourceMatchesMedia(src('BV1'), { mediaId: 'BV1', contextId: '200' })).toBe(false);
  });
});