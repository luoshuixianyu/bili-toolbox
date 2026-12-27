'use strict';

/**
 * 字幕归一化与时间轴核心。
 * 与「采集端（浏览器页面）」和「渲染端（Folia / 悬浮窗 / Webhook）」完全解耦。
 * 这一层不依赖网络、不依赖 DOM，可单独单测。
 */

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : (fallback === undefined ? 0 : fallback);
}

function round(v, digits) {
  const p = Math.pow(10, digits === undefined ? 3 : digits);
  return Math.round(v * p) / p;
}

/** 兼容 B 站 body[] 以及通用 {from,to,content} / {start,end,text} 结构 */
function normalizeLine(raw, i) {
  const from = num(raw.from !== undefined ? raw.from : (raw.start !== undefined ? raw.start : raw.startTime));
  const rawTo = num(raw.to !== undefined ? raw.to : (raw.end !== undefined ? raw.end : raw.endTime), from);
  const text = String(raw.content !== undefined ? raw.content : (raw.text !== undefined ? raw.text : ''))
    .replace(/\r/g, '')
    .replace(/\n/g, ' / ')
    .trim();
  const line = { sid: raw.sid !== undefined ? raw.sid : i, from, to: Math.max(rawTo, from), text };
  if (raw.music !== undefined) line.music = raw.music;
  if (raw.location !== undefined) line.location = raw.location;
  if (raw.translation !== undefined) line.translation = String(raw.translation);
  if (raw.romanization !== undefined) line.romanization = String(raw.romanization);
  return line;
}

/**
 * 把采集端推来的字幕帧归一化成 SubtitleSet。
 * payload: { videoId,bvid,cid,lang,langDoc,ai,source,title,artist,durationMs, body|lines, translationLines }
 */
function normalizeSubtitle(payload) {
  const p = payload || {};
  const rawLines = Array.isArray(p.body) ? p.body : (Array.isArray(p.lines) ? p.lines : []);
  const lines = rawLines.map(normalizeLine).filter(l => l.text.length > 0).sort((a, b) => a.from - b.from);
  const translationLines = Array.isArray(p.translationLines)
    ? p.translationLines.map(normalizeLine).filter(l => l.text.length > 0).sort((a, b) => a.from - b.from)
    : [];
  return {
    id: p.videoId || [p.bvid || 'unknown', p.cid || '0', p.lang || 'unknown'].join(':'),
    bvid: p.bvid || null,
    cid: p.cid || null,
    lang: p.lang || 'unknown',
    langDoc: p.langDoc || p.lang || 'unknown',
    ai: Boolean(p.ai),
    source: p.source || 'unknown',
    title: p.title || '',
    artist: p.artist || '',
    durationMs: num(p.durationMs),
    lines,
    translationLines,
    receivedAt: Date.now()
  };
}

/** 二分：返回 t 秒时应显示的行下标；落在两句之间的空档返回 -1 */
function findLineIndex(lines, t) {
  if (!lines || !lines.length) return -1;
  let lo = 0, hi = lines.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].from <= t) { ans = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  if (ans < 0) return -1;
  return t > lines[ans].to ? -1 : ans;
}

/** 展示用：最后一个 from<=t 的行。首行前 -1；句间空档、末行后保持该行 */
function findDisplayLineIndex(lines, t) {
  if (!lines || !lines.length) return -1;
  let lo = 0, hi = lines.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].from <= t) { ans = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return ans;
}

function lrcTime(sec) {
  const s = Math.max(0, num(sec));
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return '[' + String(m).padStart(2, '0') + ':' + r.toFixed(2).padStart(5, '0') + ']';
}

/** 生成 Folia formatHint:'lrc' 可直接吃的 LRC 文本 */
function toLrc(lines) {
  if (!lines || !lines.length) return '';
  return lines.map(l => lrcTime(l.from) + l.text.replace(/\s*\/\s*/g, ' / ')).join('\n') + '\n';
}

/** 翻译轨 LRC（供 Folia Stage 的 tLrcContent 使用，v1 只预留不启用） */
function toTranslationLrc(set) {
  if (!set || !set.translationLines || !set.translationLines.length) return null;
  return toLrc(set.translationLines);
}

/** 粗略合成逐字时间轴；对应 Folia 的 wordByWord:false（估算值，非原生） */
function synthWords(line) {
  const text = line.text;
  const dur = Math.max(line.to - line.from, 0.05);
  const tokens = text.match(/[\u3400-\u9fff]|[A-Za-z0-9'’\-]+|\s+|[^\s]/g) || [text];
  const total = tokens.reduce((a, t) => a + t.length, 0) || 1;
  let cursor = line.from;
  return tokens.map(t => {
    const w = dur * (t.length / total);
    const out = { text: t, startTime: round(cursor), endTime: round(cursor + w) };
    cursor += w;
    return out;
  });
}

/**
 * 输出 Folia GET /v1/lyric 兼容结构（只读消费者：lia.lines 等）。
 * 单位：行/字时间 = 秒，offset / clipStartMs = 毫秒。
 */
function buildV1Lyric(set) {
  if (!set || !set.lines || !set.lines.length) return null;
  const tMap = new Map();
  (set.translationLines || []).forEach(l => tMap.set(l.sid, l.text));
  const lines = set.lines.map((l, i) => {
    const out = {
      text: l.text,
      startTime: round(l.from),
      endTime: round(l.to),
      words: synthWords(l)
    };
    if (l.translation) out.translation = l.translation;
    else if (tMap.has(l.sid)) out.translation = tMap.get(l.sid);
    if (l.romanization) out.romanization = l.romanization;
    return out;
  });
  const data = { offset: 0, clipStartMs: 0, lines, wordByWord: false };
  if (set.title) data.title = set.title;
  if (set.artist) data.artist = set.artist;
  return data;
}

/** 给悬浮窗 / SSE / 调试用的统一快照；opts.holdGaps 时空档保持上一行 */
function buildSnapshot(set, clock, extra, opts) {
  const c = clock || {};
  const t = num(c.t);
  const hit = set ? findLineIndex(set.lines, t) : -1;
  const idx = set && opts && opts.holdGaps ? findDisplayLineIndex(set.lines, t) : hit;
  const line = set && idx >= 0 ? set.lines[idx] : null;
  let translation = null;
  if (line) {
    if (line.translation) translation = line.translation;
    else if (hit >= 0 && set.translationLines && set.translationLines.length) {
      const ti = findLineIndex(set.translationLines, t);
      if (ti >= 0) translation = set.translationLines[ti].text;
    }
  }
  return Object.assign({
    hasSubtitle: Boolean(set && set.lines.length),
    id: set ? set.id : null,
    bvid: set ? set.bvid : null,
    cid: set ? set.cid : null,
    lang: set ? set.lang : null,
    langDoc: set ? set.langDoc : null,
    ai: set ? set.ai : false,
    source: set ? set.source : null,
    title: set ? set.title : '',
    artist: set ? set.artist : '',
    lineCount: set ? set.lines.length : 0,
    durationMs: num(c.durationMs) || (set ? set.durationMs : 0),
    t: round(t),
    paused: Boolean(c.paused),
    rate: num(c.rate, 1) || 1,
    seq: num(c.seq),
    index: idx,
    line: line ? { from: line.from, to: line.to, text: line.text } : null,
    translation,
    prev: set && idx > 0 ? set.lines[idx - 1].text : null,
    next2: set && idx >= 0 && idx + 2 < set.lines.length ? set.lines[idx + 2].text : null,
    next: set && idx >= 0 && idx + 1 < set.lines.length ? set.lines[idx + 1].text : null,
    serverTime: Date.now()
  }, extra || {});
}

module.exports = {
  normalizeSubtitle,
  normalizeLine,
  findLineIndex,
  findDisplayLineIndex,
  lrcTime,
  toLrc,
  toTranslationLrc,
  synthWords,
  buildV1Lyric,
  buildSnapshot
};
