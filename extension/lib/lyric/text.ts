/**
 * 字幕文本清理：只处理文本内容，不涉及时间轴。
 */

/** 常见音符符号：♪ ♫ ♬ ♩ 🎵 🎶 🎼；不处理 ♭ ♮ ♯ 等变音记号 */
const MUSIC_NOTE_PATTERN = /[♩♪♫♬\u{1F3B5}\u{1F3B6}\u{1F3BC}]\uFE0F?/gu;

// 只处理完整括号中的已知标记，保留正文中的 AI、音乐及曲名。
const AUDIO_TAG = /(?:\[([^\]\n]{1,40})\]|【([^】\n]{1,40})】|\(([^)\n]{1,40})\)|（([^）\n]{1,40})）)/gu;
const AUDIO_LABEL = /^(?:背景音乐|音乐|音樂|伴奏|掌声|笑声|杂音|静音|音效|music|backgroundmusic|applause|laughter|inaudible|silence|AI(?:自动)?(?:语音|音频)?(?:识别|字幕|转写)|自动生成字幕|AI-generatedcaptions)$/iu;

export function stripMusicNotes(text: string): string {
  if (!text) return text;
  return text
    .replace(AUDIO_TAG, (tag, a, b, c, d) =>
      AUDIO_LABEL.test((a ?? b ?? c ?? d).trim().replace(/\s+/g, '')) ? '' : tag)
    .replace(MUSIC_NOTE_PATTERN, '')
    .replace(/[ \t　]{2,}/g, ' ')
    .trim();
}