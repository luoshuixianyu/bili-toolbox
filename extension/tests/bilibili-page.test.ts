import { describe, expect, it } from 'vitest';
import { parsePageNumber, pickCidFromView, pickViewMeta, subtitleFitsDuration } from '@@/lib/capture/bilibili-page';

describe('parsePageNumber', () => {
  it('缺省与非法值按 1 处理', () => {
    expect(parsePageNumber('')).toBe(1);
    expect(parsePageNumber('?vd_source=x')).toBe(1);
    expect(parsePageNumber('?p=abc')).toBe(1);
    expect(parsePageNumber('?p=0')).toBe(1);
    expect(parsePageNumber('?p=-3')).toBe(1);
  });
  it('读取 p 参数', () => {
    expect(parsePageNumber('?p=2')).toBe(2);
    expect(parsePageNumber('?p=02&vd_source=x')).toBe(2);
  });
});

describe('pickCidFromView', () => {
  const data = {
    cid: 111,
    pages: [
      { cid: 111, page: 1 },
      { cid: 222, page: 2 },
    ],
  };

  it('按分 P 取 cid', () => {
    expect(pickCidFromView(data, 1)).toBe('111');
    expect(pickCidFromView(data, 2)).toBe('222');
    expect(pickCidFromView(data, 3)).toBeNull();
  });

  it('P1 可回退 data.cid，P>1 不回落 P1', () => {
    expect(pickCidFromView({ cid: 111 }, 1)).toBe('111');
    expect(pickCidFromView({ cid: 111 }, 2)).toBeNull();
  });

  it('数字/字符串归一化与空值', () => {
    expect(pickCidFromView({ pages: [{ cid: '333' }] }, 1)).toBe('333');
    expect(pickCidFromView(null, 1)).toBeNull();
    expect(pickCidFromView({ pages: [{ cid: '' }], cid: 111 }, 1)).toBe('111');
  });
});

describe('pickViewMeta', () => {
  it('标题/作者/当前 P cid 以接口为准', () => {
    const meta = pickViewMeta(
      {
        cid: 111,
        title: '  当前视频  ',
        owner: { name: ' UP主 ' },
        pages: [{ cid: 111 }, { cid: 222 }],
      },
      2,
    );
    expect(meta).toEqual({ cid: '222', title: '当前视频', artist: 'UP主' });
  });

  it('缺失字段回退为空值', () => {
    expect(pickViewMeta(null, 1)).toEqual({ cid: null, title: '', artist: '' });
    expect(pickViewMeta({}, 1)).toEqual({ cid: null, title: '', artist: '' });
  });
});

describe('subtitleFitsDuration', () => {
  it('正常字幕与略超时长通过', () => {
    expect(subtitleFitsDuration(260, 268)).toBe(true);
    expect(subtitleFitsDuration(300, 268)).toBe(true);
  });

  it('4 分钟视频配 20 分钟字幕被拒绝', () => {
    expect(subtitleFitsDuration(1200, 268)).toBe(false);
  });

  it('视频时长未知时不做限制', () => {
    expect(subtitleFitsDuration(1200, 0)).toBe(true);
    expect(subtitleFitsDuration(1200, Number.NaN)).toBe(true);
    expect(subtitleFitsDuration(Number.NaN, 268)).toBe(true);
  });
});