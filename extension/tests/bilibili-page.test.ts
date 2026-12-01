import { describe, expect, it } from 'vitest';
import { parsePageNumber, pickCidFromView } from '@@/lib/capture/bilibili-page';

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