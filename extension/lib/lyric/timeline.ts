/**
 * 时间轴：二分查找、快照、本地外推、偏移。
 * 纯函数，渲染端与网关共用。
 */
import type { LyricDoc, LyricLine } from './types';

export interface PlaybackClock {
  /** 秒 */
  t: number;
  paused: boolean;
  rate: number;
  durationMs: number;
  seq?: number;
  /** 采集端采样时的墙钟（毫秒） */
  serverTime?: number;
}

export interface WordProgress {
  index: number;
  /** 0..1，当前词内进度 */
  progress: number;
}

export interface Snapshot {
  hasSubtitle: boolean;
  id: string | null;
  title: string;
  artist: string;
  lang: string | null;
  langDoc: string | null;
  lineCount: number;
  durationMs: number;
  t: number;
  paused: boolean;
  rate: number;
  index: number;
  line: LyricLine | null;
  prev: string | null;
  next: string | null;
  translation: string | null;
  word: WordProgress | null;
  offsetMs: number;
  serverTime: number;
}

/** t 秒时命中的行下标；句间空档返回 -1 */
export function findLineIndex(lines: LyricLine[], t: number): number {
  if (!lines.length) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid]!.from <= t) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (ans < 0) return -1;
  return t <= lines[ans]!.to ? ans : -1;
}

/** 展示用：最后一个 from<=t 的行。首行前 -1；句间空档、末行后保持该行 */
export function findDisplayLineIndex(lines: LyricLine[], t: number): number {
  if (!lines.length) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid]!.from <= t) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/** 词级进度：当前行内命中第几个词、词内进度 */
export function wordProgressAt(line: LyricLine, t: number): WordProgress | null {
  if (!line.words?.length) return null;
  const i = line.words.findIndex((w) => t >= w.from && t <= w.to);
  if (i < 0) return null;
  const w = line.words[i]!;
  const span = Math.max(w.to - w.from, 0.001);
  return { index: i, progress: Math.min(1, Math.max(0, (t - w.from) / span)) };
}

export function applyOffset(line: LyricLine, offsetSec: number): LyricLine {
  const shifted: LyricLine = {
    ...line,
    from: Math.max(0, line.from + offsetSec),
    to: Math.max(0, line.to + offsetSec),
  };
  if (line.words) shifted.words = line.words.map((w) => ({ ...w, from: Math.max(0, w.from + offsetSec), to: Math.max(0, w.to + offsetSec) }));
  return shifted;
}

/** 偏移后的行集（渲染端按需调用；网关输出前也会应用） */
export function shiftedLines(doc: LyricDoc, offsetMs: number): LyricLine[] {
  if (!offsetMs) return doc.lines;
  const off = offsetMs / 1000;
  return doc.lines.map((l) => applyOffset(l, off));
}

/** 渲染端本地外推：SSE 推送间隔内也能平滑过句 */
export function clockAt(clock: Pick<PlaybackClock, 't' | 'paused' | 'rate' | 'serverTime' | 'durationMs'>, nowMs: number): number {
  if (clock.paused) return clock.t;
  const age = Math.max(0, (nowMs - (clock.serverTime ?? nowMs)) / 1000);
  const t = clock.t + age * (clock.rate || 1);
  const dur = clock.durationMs > 0 ? clock.durationMs / 1000 : Infinity;
  return Math.min(t, dur);
}

export function buildSnapshot(
  doc: LyricDoc | null,
  clock: PlaybackClock,
  opts?: { offsetMs?: number; serverTime?: number; holdGaps?: boolean },
): Snapshot {
  const offsetMs = opts?.offsetMs ?? 0;
  const t = Math.max(0, clock.t + offsetMs / 1000);
  const lines = doc?.lines ?? [];
  const hit = findLineIndex(lines, t);
  const index = opts?.holdGaps ? findDisplayLineIndex(lines, t) : hit;
  const line = index >= 0 ? lines[index]! : null;
  return {
    hasSubtitle: Boolean(doc && lines.length),
    id: doc?.id ?? null,
    title: doc?.meta.title ?? '',
    artist: doc?.meta.artist ?? '',
    lang: doc?.track.lang ?? null,
    langDoc: doc?.track.label ?? null,
    lineCount: lines.length,
    durationMs: clock.durationMs || doc?.meta.durationMs || 0,
    t,
    paused: clock.paused,
    rate: clock.rate || 1,
    index,
    line: line ? { from: line.from, to: line.to, text: line.text } : null,
    prev: index > 0 ? lines[index - 1]!.text : null,
    next: index >= 0 && index + 1 < lines.length ? lines[index + 1]!.text : null,
    translation: line ? (line.translation ?? (hit >= 0 ? nearestTranslation(doc, t) : null)) : null,
    word: line ? wordProgressAt(line, t) : null,
    offsetMs,
    serverTime: opts?.serverTime ?? clock.serverTime ?? Date.now(),
  };
}

function nearestTranslation(doc: LyricDoc | null, t: number): string | null {
  if (!doc) return null;
  // 翻译轨目前合并进行内 translation；保留接口以便未来独立轨
  let best: string | null = null;
  let bestDist = 0.6;
  for (const l of doc.lines) {
    if (!l.translation) continue;
    const dist = Math.abs(l.from - t);
    if (dist < bestDist) {
      best = l.translation;
      bestDist = dist;
    }
  }
  return best;
}
