import { describe, expect, it } from 'vitest';
import { findLineIndex, findDisplayLineIndex, wordProgressAt, clockAt, buildSnapshot } from '@@/lib/lyric/timeline';
import { createDoc } from '@@/lib/lyric/types';
import { toLrc, toTranslationLrc, toEnhancedLrc } from '@@/lib/lyric/lrc';

const LINES = [
  { from: 0, to: 2, text: 'a' },
  { from: 3, to: 5, text: 'b', translation: 'B' },
  { from: 5, to: 7, text: 'c' },
];

describe('findLineIndex', () => {
  it('命中与空档', () => {
    expect(findLineIndex(LINES, 1)).toBe(0);
    expect(findLineIndex(LINES, 2.5)).toBe(-1);
    expect(findLineIndex(LINES, 4)).toBe(1);
    expect(findLineIndex(LINES, 0)).toBe(0);
  });
});

describe('findDisplayLineIndex', () => {
  const L2 = [
    { from: 1, to: 2, text: 'x' },
    { from: 3, to: 4, text: 'y' },
  ];
  it('首行前 -1、空档保持上一行、末行后保持末行', () => {
    expect(findDisplayLineIndex([], 1)).toBe(-1);
    expect(findDisplayLineIndex(L2, 0.5)).toBe(-1);
    expect(findDisplayLineIndex(L2, 1)).toBe(0);
    expect(findDisplayLineIndex(L2, 2)).toBe(0);
    expect(findDisplayLineIndex(L2, 2.5)).toBe(0);
    expect(findDisplayLineIndex(L2, 3)).toBe(1);
    expect(findDisplayLineIndex(L2, 99)).toBe(1);
  });
});

describe('wordProgressAt', () => {
  it('按词级时间计算进度', () => {
    const line = { from: 0, to: 2, text: 'ab', words: [{ text: 'a', from: 0, to: 1 }, { text: 'b', from: 1, to: 2 }] };
    expect(wordProgressAt(line, 0.5)).toEqual({ index: 0, progress: 0.5 });
    expect(wordProgressAt(line, 1.5)?.index).toBe(1);
    expect(wordProgressAt({ from: 0, to: 1, text: 'x' }, 0.5)).toBeNull();
  });
});

describe('clockAt', () => {
  it('播放时按速率外推，暂停时恒定', () => {
    expect(clockAt({ t: 10, paused: false, rate: 2, serverTime: 1000, durationMs: 0 }, 2000)).toBe(12);
    expect(clockAt({ t: 10, paused: true, rate: 1, serverTime: 1000, durationMs: 0 }, 5000)).toBe(10);
  });
  it('不超过时长', () => {
    expect(clockAt({ t: 59, paused: false, rate: 1, serverTime: 0, durationMs: 60000 }, 5000)).toBe(60);
  });
});

describe('buildSnapshot', () => {
  const doc = createDoc({
    source: { kind: 'video', site: 'test', url: 'x', mediaId: 'm' },
    track: { id: 't', lang: 'zh', label: '中文', kind: 'original', format: 'vtt' },
    meta: { title: 'T' },
    lines: LINES,
  });
  it('偏移应用后命中正确行', () => {
    const snap = buildSnapshot(doc, { t: 2.6, paused: true, rate: 1, durationMs: 7000 }, { offsetMs: 500 });
    expect(snap.index).toBe(1);
    expect(snap.translation).toBe('B');
    expect(snap.prev).toBe('a');
    expect(snap.next).toBe('c');
  });
  it('无字幕时 hasSubtitle=false', () => {
    const snap = buildSnapshot(null, { t: 0, paused: true, rate: 1, durationMs: 0 });
    expect(snap.hasSubtitle).toBe(false);
    expect(snap.index).toBe(-1);
  });
  it('holdGaps：空档保持上一行，默认模式仍为空档', () => {
    const clock = { t: 2.5, paused: true, rate: 1, durationMs: 7000 };
    expect(buildSnapshot(doc, clock).index).toBe(-1);
    const held = buildSnapshot(doc, clock, { holdGaps: true });
    expect(held.index).toBe(0);
    expect(held.line?.text).toBe('a');
    expect(held.prev).toBeNull();
    expect(held.next).toBe('b');
  });
  it('holdGaps：末行后保持末行', () => {
    const held = buildSnapshot(doc, { t: 8, paused: true, rate: 1, durationMs: 7000 }, { holdGaps: true });
    expect(held.index).toBe(2);
    expect(held.line?.text).toBe('c');
    expect(held.next).toBeNull();
  });
  it('holdGaps：首行前仍为 -1', () => {
    const lateDoc = createDoc({
      source: { kind: 'video', site: 'test', url: 'x', mediaId: 'm' },
      track: { id: 't', lang: 'zh', label: '中文', kind: 'original', format: 'vtt' },
      meta: { title: 'T' },
      lines: [{ from: 1, to: 2, text: 'x' }],
    });
    const held = buildSnapshot(lateDoc, { t: 0.5, paused: true, rate: 1, durationMs: 0 }, { holdGaps: true });
    expect(held.index).toBe(-1);
    expect(held.line).toBeNull();
  });
  it('holdGaps：偏移把时间推进空档时按展示索引持留', () => {
    const clock = { t: 2.6, paused: true, rate: 1, durationMs: 7000 };
    expect(buildSnapshot(doc, clock, { offsetMs: -500 }).index).toBe(-1);
    expect(buildSnapshot(doc, clock, { offsetMs: -500, holdGaps: true }).index).toBe(0);
    expect(buildSnapshot(doc, clock, { offsetMs: 500, holdGaps: true }).index).toBe(1);
  });
  it('holdGaps：空档持留时不借用下一行译文', () => {
    const held = buildSnapshot(doc, { t: 2.5, paused: true, rate: 1, durationMs: 7000 }, { holdGaps: true });
    expect(held.line?.text).toBe('a');
    expect(held.translation).toBeNull();
  });
});

describe('LRC 生成', () => {
  it('格式与翻译轨', () => {
    expect(toLrc(LINES)).toBe('[00:00.00]a\n[00:03.00]b\n[00:05.00]c\n');
    expect(toTranslationLrc(LINES)).toBe('[00:03.00]B\n');
    expect(toEnhancedLrc([{ from: 0, to: 2, text: 'ab', words: [{ text: 'a', from: 0, to: 1 }, { text: 'b', from: 1.5, to: 2 }] }])).toContain('<00:01.50>b');
  });
});
