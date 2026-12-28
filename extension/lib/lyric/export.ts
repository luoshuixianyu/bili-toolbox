import type { LineView } from '../messaging/protocol';

export type SubtitleFormat = 'srt' | 'vtt' | 'txt';

function timestamp(ms: number, format: SubtitleFormat) {
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');
  const time = [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60];
  return time.map(v => pad(v)).join(':') + (format === 'srt' ? ',' : '.') + pad(ms % 1000, 3);
}

export function serializeSubtitles(lines: readonly LineView[], format: SubtitleFormat, bilingual = true) {
  const cues: string[] = [];
  for (const line of lines) {
    const text = [line.text, bilingual ? line.translation : '']
      .map(v => v?.trim().replace(/[\r\n]+/g, '\n')).filter(Boolean).join('\n');
    if (!text) continue;
    if (format === 'txt') {
      cues.push(text);
      continue;
    }
    const start = Math.max(0, Math.round(line.from * 1000));
    const end = Math.max(start + 1, Math.round(line.to * 1000));
    if (!Number.isFinite(start) || !Number.isFinite(end)) throw Error('字幕时间无效，请尝试 TXT');
    const index = format === 'srt' ? String(cues.length + 1) + '\n' : '';
    const body = format === 'vtt' ? text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : text;
    cues.push(index + timestamp(start, format) + ' --> ' + timestamp(end, format) + '\n' + body);
  }
  if (!cues.length) throw Error('没有可导出的字幕');
  return (format === 'vtt' ? 'WEBVTT\n\n' : '') + cues.join(format === 'txt' ? '\n' : '\n\n') + '\n';
}

export function downloadSubtitles(title: string, lines: readonly LineView[], format: SubtitleFormat, bilingual: boolean) {
  const content = serializeSubtitles(lines, format, bilingual);
  const type = format === 'vtt' ? 'text/vtt' : format === 'srt' ? 'application/x-subrip' : 'text/plain';
  const url = URL.createObjectURL(new Blob([content], { type: type + ';charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = (title.replace(/[\\/:*?"<>|\p{Cc}]/gu, '_').slice(0, 110).replace(/[. ]+$/, '') || '字幕') + '.' + format;
  document.body.append(a);
  try { a.click(); } finally {
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}
