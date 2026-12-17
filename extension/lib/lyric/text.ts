/**
 * 字幕文本清理：只处理文本内容，不涉及时间轴。
 */

/** 常见音符符号：♪ ♫ ♬ ♩ 🎵 🎶 🎼；不处理 ♭ ♮ ♯ 等变音记号 */
const MUSIC_NOTE_PATTERN = /[♩♪♫♬\u{1F3B5}\u{1F3B6}\u{1F3BC}]/gu;

export function stripMusicNotes(text: string): string {
  if (!text) return text;
  return text
    .replace(MUSIC_NOTE_PATTERN, '')
    .replace(/[ \t　]{2,}/g, ' ')
    .trim();
}