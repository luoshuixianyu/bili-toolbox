import { describe, expect, it } from 'vitest';
import {
  playerInfoUrl,
  subtitlesFromPlayerInfo,
  hasPlayableSubtitle,
  choosePlayerSubtitles,
} from '@@/lib/capture/adapters/bilibili';

describe('playerInfoUrl', () => {
  it('wbi 与 plain 两种端点', () => {
    expect(playerInfoUrl('BV12tYw6qE2F', '42355392577', 'wbi')).toBe(
      'https://api.bilibili.com/x/player/wbi/v2?bvid=BV12tYw6qE2F&cid=42355392577',
    );
    expect(playerInfoUrl('BV12tYw6qE2F', '42355392577', 'plain')).toBe(
      'https://api.bilibili.com/x/player/v2?bvid=BV12tYw6qE2F&cid=42355392577',
    );
  });

  it('bvid 为空时仍可构造（番剧等场景）', () => {
    expect(playerInfoUrl(null, '123', 'wbi')).toContain('bvid=&cid=123');
  });
});

describe('subtitlesFromPlayerInfo', () => {
  const track = { lan: 'ai-zh', lan_doc: '中文', subtitle_url: '//aisubtitle.hdslb.com/x.json' };

  it('code 为 0 时返回字幕列表', () => {
    expect(subtitlesFromPlayerInfo({ code: 0, data: { subtitle: { subtitles: [track] } } })).toEqual([track]);
    expect(subtitlesFromPlayerInfo({ code: 0, data: {} })).toEqual([]);
  });

  it('请求失败返回 null，区分“没有字幕”', () => {
    expect(subtitlesFromPlayerInfo({ code: -101 })).toBeNull();
    expect(subtitlesFromPlayerInfo(null)).toBeNull();
    expect(subtitlesFromPlayerInfo('nope')).toBeNull();
  });
});

describe('hasPlayableSubtitle / choosePlayerSubtitles', () => {
  const empty = [{ lan: 'ai-zh', lan_doc: '中文', subtitle_url: '' }];
  const playable = [{ lan: 'ai-zh', lan_doc: '中文', subtitle_url: '//aisubtitle.hdslb.com/x.json' }];

  it('可播放判定只看 subtitle_url', () => {
    expect(hasPlayableSubtitle(empty)).toBe(false);
    expect(hasPlayableSubtitle(playable)).toBe(true);
    expect(hasPlayableSubtitle(null)).toBe(false);
    expect(hasPlayableSubtitle([])).toBe(false);
  });

  it('wbi 可播放时优先 wbi', () => {
    expect(choosePlayerSubtitles(playable, empty)).toEqual({ items: playable, source: 'wbi' });
  });

  it('wbi 为空时回退 plain', () => {
    expect(choosePlayerSubtitles(empty, playable)).toEqual({ items: playable, source: 'plain' });
    expect(choosePlayerSubtitles(null, playable)).toEqual({ items: playable, source: 'plain' });
  });

  it('都不可播放时保留任一轨道列表，便于侧栏提示', () => {
    expect(choosePlayerSubtitles(empty, null)).toEqual({ items: empty, source: 'wbi' });
    expect(choosePlayerSubtitles(null, empty)).toEqual({ items: empty, source: 'plain' });
    expect(choosePlayerSubtitles(null, null)).toEqual({ items: [], source: 'none' });
  });
});