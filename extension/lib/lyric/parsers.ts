/**
 * 字幕 / 歌词格式解析器：全部输出 LyricLine[]。
 * 纯函数，零依赖。每种格式一个导出，便于单测与按需引用。
 */
import type { LyricLine, LyricWord } from './types';

// ------------------------------------------------------------------ WebVTT

const VTT_TIME = /^(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{1,3})$/;

function parseVttTimestamp(s: string): number | null {
  const m = VTT_TIME.exec(s.trim());
  if (!m) return null;
  const h = m[1] ? Number(m[1]) : 0;
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const ms = Number(m[4]!.padEnd(3, '0'));
  return h * 3600 + min * 60 + sec + ms / 1000;
}

/** 去除 VTT cue 内的样式标签与实体 */
export function stripSubtitleMarkup(text: string): string {
  return text
    .replace(/<\d{1,2}:\d{2}:\d{2}\.\d{3}>/g, '') // 词级时间标签（部分站点的 VTT 扩展）
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/​/g, '')
    .trim();
}

/**
 * WebVTT。cue 内换行合并为一行（用 ' / ' 分隔），与现有网关的显示约定一致。
 * 支持 `--translation--` 这类翻译轨（B 站的多语言 VTT 会带），这里统一并入 translation。
 */
export function parseVtt(input: string): LyricLine[] {
  const lines = input.replace(/\r\n?/g, '\n').split('\n');
  const out: LyricLine[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.includes('-->')) {
      const [lhs, rhs] = line.split('-->');
      const from = parseVttTimestamp(lhs!.trim());
      const to = parseVttTimestamp((rhs ?? '').trim().split(/\s+/)[0]!.trim());
      const body: string[] = [];
      i++;
      while (i < lines.length && lines[i]!.trim() !== '') {
        body.push(stripSubtitleMarkup(lines[i]!));
        i++;
      }
      if (from !== null && to !== null && body.length) {
        out.push({ from, to, text: body.filter(Boolean).join(' / ') });
      }
      continue;
    }
    i++;
  }
  return out;
}

// ------------------------------------------------------------------ SRT

export function parseSrt(input: string): LyricLine[] {
  return parseVtt(input.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2'));
}

// ------------------------------------------------------------------ LRC

const LRC_LINE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const LRC_WORD = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;

function fraction(frac: string | undefined): number {
  if (frac === undefined) return 0;
  return frac.length === 1 ? Number(frac) / 10 : frac.length === 2 ? Number(frac) / 100 : Number(frac) / 1000;
}

/**
 * 标准 LRC + 增强 LRC。
 * - 标准：`[mm:ss.xx]文本`，行级时间。
 * - 增强：行尾带 `<mm:ss.xx>` 词级标签，例如 `[00:12.00]Hello <00:12.30>world`。
 *   词级文本 = 该词标签之后、下一个词标签之前的文本。
 */
export function parseLrc(input: string): LyricLine[] {
  const out: LyricLine[] = [];
  for (const raw of input.replace(/\r\n?/g, '\n').split('\n')) {
    if (!raw.trim()) continue;
    const stamps: number[] = [];
    LRC_LINE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = LRC_LINE.exec(raw))) {
      stamps.push(Number(m[1]) * 60 + Number(m[2]) + fraction(m[3]));
    }
    if (!stamps.length) continue;
    const textPart = raw.replace(LRC_LINE, '').trim();
    if (!textPart) continue;

    // 增强 LRC 词级：<mm:ss.xx> 标签把行切成若干段。
    // 约定：第一个标签之前的文本并入第一个词（从行起点开始计时），
    // 常见两种写法都能覆盖：
    //   `[00:01.00]Hel<00:01.30>lo <00:02.00>world`  → Hello / world
    //   `[00:01.00]<00:01.30>He<00:01.60>llo`        → He / llo
    const words: LyricWord[] = [];
    LRC_WORD.lastIndex = 0;
    const tags: { at: number; start: number; end: number }[] = [];
    while ((m = LRC_WORD.exec(textPart))) {
      tags.push({
        at: Number(m[1]) * 60 + Number(m[2]) + fraction(m[3]),
        start: m.index,
        end: m.index + m[0].length,
      });
    }
    let plain = textPart;
    if (tags.length) {
      // 保留原始空格：直接去掉时间标签，而不是拼接 trim 后的片段
      LRC_WORD.lastIndex = 0;
      plain = textPart.replace(LRC_WORD, '').trim();
      const pieces: string[] = [];
      const first = tags[0]!;
      const prefix = textPart.slice(0, first.start).trim();
      for (let k = 0; k < tags.length; k++) {
        const segEnd = k + 1 < tags.length ? tags[k + 1]!.start : textPart.length;
        pieces.push(textPart.slice(tags[k]!.end, segEnd).trim());
      }
      const lineStart = stamps[0]!;
      for (let k = 0; k < tags.length; k++) {
        const text = k === 0 && prefix ? prefix + pieces[k]! : pieces[k]!;
        if (!text) continue;
        const from = k === 0 && prefix ? lineStart : tags[k]!.at;
        const to = k + 1 < tags.length ? tags[k + 1]!.at : from + 0.5;
        words.push({ text, from, to: Math.max(to, from) });
      }
    }

    // 一个文本行可能关联多个时间戳（`[00:01][00:30]chorus`）
    for (const from of stamps) {
      const line: LyricLine = { from, to: from + 5, text: plain };
      if (words.length) {
        const shift = from - stamps[0]!;
        line.words = words.map((w) => ({ ...w, from: w.from + shift, to: w.to + shift }));
        line.to = Math.max(...line.words.map((w) => w.to));
      }
      out.push(line);
    }
  }
  // LRC 只有起点，终点先给 5 秒，后续由 resolveLineEnds 用下一行起点修正
  return resolveLineEnds(out, true);
}

/** 行终点修正：若 to 超过下一行 from，截断到下一行 from（歌词场景默认行为） */
export function resolveLineEnds(lines: LyricLine[], clampToNext: boolean): LyricLine[] {
  if (!clampToNext) return lines;
  const sorted = [...lines].sort((a, b) => a.from - b.from);
  for (let i = 0; i < sorted.length - 1; i++) {
    const cur = sorted[i]!;
    const next = sorted[i + 1]!;
    if (next.from > cur.from && cur.to > next.from) {
      cur.to = next.from;
      if (cur.words) cur.words = cur.words.filter((w) => w.from < cur.to);
    }
  }
  return sorted;
}

// ------------------------------------------------------------------ B 站字幕 JSON

interface BiliBodyItem {
  from?: number;
  to?: number;
  content?: string;
  music?: number;
}

export function parseBiliJson(input: unknown): LyricLine[] {
  const body = Array.isArray(input)
    ? input
    : (input as { body?: BiliBodyItem[] } | null)?.body;
  if (!Array.isArray(body)) throw new Error('B 站字幕缺少 body[]');
  return body
    .map((item) => ({
      from: Number(item.from) || 0,
      to: Number(item.to) || Number(item.from) || 0,
      text: String(item.content ?? '').replace(/\r?\n/g, ' / ').trim(),
    }))
    .filter((l) => l.text.length > 0);
}

// ------------------------------------------------------------------ 自动识别

export function detectFormat(input: string): 'vtt' | 'srt' | 'lrc' {
  const head = input.slice(0, 2000);
  if (/-->/.test(head)) {
    const arrow = head.split('\n').find((l) => l.includes('-->')) ?? '';
    return arrow.includes(',') ? 'srt' : 'vtt';
  }
  if (/\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?/.test(head) && /^\s*\[/.test(head)) return 'lrc';
  return 'vtt';
}

/** 通用文本解析入口：按自动识别选择解析器 */
export function parseText(input: string): { format: 'vtt' | 'srt' | 'lrc'; lines: LyricLine[] } {
  const format = detectFormat(input);
  const lines = format === 'srt' ? parseSrt(input) : format === 'lrc' ? parseLrc(input) : parseVtt(input);
  return { format, lines };
}
