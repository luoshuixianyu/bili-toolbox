/**
 * YouTube timedtext `fmt=json3` 解析。
 * 事件结构：{ tStartMs, dDurationMs, segs: [{ utf8, tOffsetMs? }] }
 * segs 带 tOffsetMs 时为词级时间。
 */
import type { LyricLine, LyricWord } from './types';

interface Json3Seg {
  utf8?: string;
  tOffsetMs?: number;
}

interface Json3Event {
  tStartMs?: number;
  dDurationMs?: number;
  segs?: Json3Seg[];
}

export function parseJson3(input: unknown): LyricLine[] {
  const events = (input as { events?: Json3Event[] } | null)?.events;
  if (!Array.isArray(events)) throw new Error('timedtext json3 缺少 events[]');
  const lines: LyricLine[] = [];
  for (const ev of events) {
    const from = (ev.tStartMs ?? 0) / 1000;
    const to = from + (ev.dDurationMs ?? 0) / 1000;
    const segs = ev.segs ?? [];
    const text = segs.map((s) => s.utf8 ?? '').join('').replace(/\n/g, ' ').trim();
    if (!text) continue;

    let words: LyricWord[] | undefined;
    if (segs.some((s) => typeof s.tOffsetMs === 'number')) {
      words = [];
      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i]!;
        const wordText = (seg.utf8 ?? '').replace(/\n/g, ' ').trim();
        if (!wordText) continue;
        const wFrom = from + (seg.tOffsetMs ?? 0) / 1000;
        const next = segs[i + 1];
        const wTo = next?.tOffsetMs !== undefined ? from + next.tOffsetMs / 1000 : to;
        words.push({ text: wordText, from: wFrom, to: Math.max(wTo, wFrom) });
      }
    }

    const line: LyricLine = { from, to: Math.max(to, from), text };
    if (words?.length) line.words = words;
    lines.push(line);
  }
  return lines;
}
