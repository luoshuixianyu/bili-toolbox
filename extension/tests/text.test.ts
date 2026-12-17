import { describe, expect, it } from 'vitest';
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