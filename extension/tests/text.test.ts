import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '@@/lib/messaging/protocol';
import { stripMusicNotes } from '@@/lib/lyric/text';

describe('stripMusicNotes', () => {
  it('去掉前后音符并保留歌词', () => {
    expect(stripMusicNotes('♪ 歌词 ♪')).toBe('歌词');
    expect(stripMusicNotes('🎵Hello🎶')).toBe('Hello');
  });

  it('纯音符返回空串', () => {
    expect(stripMusicNotes('♪♪♪')).toBe('');
    expect(stripMusicNotes('  🎵 🎶  ')).toBe('');
  });

  it('清理后合并多余空格', () => {
    expect(stripMusicNotes('歌词  ♪  副歌')).toBe('歌词 副歌');
  });

  it('不修改普通文本与变音记号', () => {
    expect(stripMusicNotes('C# 与 ♭ 保持原样')).toBe('C# 与 ♭ 保持原样');
    expect(stripMusicNotes('正常字幕')).toBe('正常字幕');
    expect(stripMusicNotes('')).toBe('');
  });
});
it('默认过滤音频标记，保留正文和普通括号', () => {
  expect(DEFAULT_SETTINGS.filterAudioMarkers).toBe(true);
  expect(stripMusicNotes('【AI 识别】[音乐] 这一句 (applause)')).toBe('这一句');
  expect(stripMusicNotes('[Music] （掌声）🎵️')).toBe('');
  expect(stripMusicNotes('我用 AI 识别音乐（现场版）[AI]')).toBe('我用 AI 识别音乐（现场版）[AI]');
});
