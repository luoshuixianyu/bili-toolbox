/**
 * LRC 序列化：给 Folia Stage 的 lyricSource.lrcContent / tLrcContent 用。
 * 时间精度 10ms（LRC 常见格式 [mm:ss.xx]）。
 */
import type { LyricLine } from './types';

export function lrcTimestamp(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `[${String(m).padStart(2, '0')}:${r.toFixed(2).padStart(5, '0')}]`;
}

export function toLrc(lines: LyricLine[]): string {
  if (!lines.length) return '';
  return lines.map((l) => `${lrcTimestamp(l.from)}${l.text.replace(/\s*\/\s*/g, ' / ')}`).join('\n') + '\n';
}

/** 增强 LRC：行内带 `<mm:ss.xx>` 词级标签（渲染端支持时使用） */
export function toEnhancedLrc(lines: LyricLine[]): string {
  if (!lines.length) return '';
  return lines
    .map((l) => {
      const head = lrcTimestamp(l.from);
      if (!l.words?.length) return `${head}${l.text}`;
      return head + l.words.map((w) => `<${lrcTimestamp(w.from).slice(1, -1)}>${w.text}`).join('');
    })
    .join('\n') + '\n';
}

/** 翻译轨 LRC（Folia tLrcContent） */
export function toTranslationLrc(lines: LyricLine[]): string | null {
  const translated = lines
    .filter((l) => l.translation)
    .map((l) => `${lrcTimestamp(l.from)}${l.translation}`);
  return translated.length ? translated.join('\n') + '\n' : null;
}
