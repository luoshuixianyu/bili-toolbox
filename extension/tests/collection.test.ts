import { describe, expect, it } from 'vitest';
import {
  episodeUrl,
  findEpisodeIndex,
  parseBvid,
  parseCollection,
  resolveNextIndex,
} from '@@/lib/cleaner/collection';

const view = {
  ugc_season: {
    id: 6453496,
    title: '岁己歌切',
    sections: [
      {
        episodes: [
          { bvid: 'BV1old', title: '最早', arc: { pubdate: 100 }, page: { page: 1 } },
          { bvid: 'BV1mid', title: '中间', pubdate: 200, page: { page: 2 } },
          { bvid: 'BV1new', title: '最新', arc: { pubdate: 300 } },
        ],
      },
    ],
  },
};

describe('parseCollection', () => {
  it('拍平 sections 并保留 API 顺序', () => {
    const list = parseCollection(view);
    expect(list?.id).toBe(6453496);
    expect(list?.title).toBe('岁己歌切');
    expect(list?.episodes.map((e) => e.bvid)).toEqual(['BV1old', 'BV1mid', 'BV1new']);
    expect(list?.episodes[1]?.page).toBe(2);
    expect(list?.episodes[1]?.pubdate).toBe(200);
  });

  it('没有合集或没有条目时返回 null', () => {
    expect(parseCollection(null)).toBeNull();
    expect(parseCollection({})).toBeNull();
    expect(parseCollection({ ugc_season: { sections: [{ episodes: [] }] } })).toBeNull();
  });
});

describe('合集索引与方向', () => {
  const episodes = parseCollection(view)!.episodes;

  it('按 bvid 查找', () => {
    expect(findEpisodeIndex(episodes, 'BV1mid')).toBe(1);
    expect(findEpisodeIndex(episodes, 'BVnone')).toBe(-1);
    expect(findEpisodeIndex(episodes, null)).toBe(-1);
  });

  it('顺序向下、倒放向上，越界返回 -1', () => {
    expect(resolveNextIndex(0, 3, 'forward')).toBe(1);
    expect(resolveNextIndex(2, 3, 'forward')).toBe(-1);
    expect(resolveNextIndex(1, 3, 'reverse')).toBe(0);
    expect(resolveNextIndex(0, 3, 'reverse')).toBe(-1);
    expect(resolveNextIndex(-1, 3, 'forward')).toBe(-1);
    expect(resolveNextIndex(3, 3, 'reverse')).toBe(-1);
  });

  it('拼跳转地址，多 P 带 ?p=', () => {
    expect(episodeUrl({ bvid: 'BV1new', page: 1 })).toBe('https://www.bilibili.com/video/BV1new/');
    expect(episodeUrl({ bvid: 'BV1mid', page: 2 })).toBe('https://www.bilibili.com/video/BV1mid/?p=2');
  });
});

describe('parseBvid', () => {
  it('只识别视频路径', () => {
    expect(parseBvid('/video/BV1mBT36hEv4/')).toBe('BV1mBT36hEv4');
    expect(parseBvid('/video/BV1mBT36hEv4')).toBe('BV1mBT36hEv4');
    expect(parseBvid('/bangumi/play/ep123')).toBeNull();
    expect(parseBvid('/')).toBeNull();
  });
});