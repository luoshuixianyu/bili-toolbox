import { expect, it } from 'vitest';
import { serializeSubtitles } from '../lib/lyric/export';

const lines = [
  { index: 0, from: 0, to: 1, text: '' },
  { index: 1, from: 59.9999, to: 61.1234, text: '甲', translation: 'A' },
  { index: 2, from: 3600, to: 3602, text: '乙 < B' },
];
it('SRT 包含整轨，毫秒进位、跳过空行后连续编号', () => {
  expect(serializeSubtitles(lines, 'srt')).toBe('1\n00:01:00,000 --> 00:01:01,123\n甲\nA\n\n2\n01:00:00,000 --> 01:00:02,000\n乙 < B\n');
});
it('VTT 输出头部与转义文本', () => {
  expect(serializeSubtitles(lines, 'vtt', false)).toBe('WEBVTT\n\n00:01:00.000 --> 00:01:01.123\n甲\n\n01:00:00.000 --> 01:00:02.000\n乙 &lt; B\n');
});
it('TXT 支持双语、纯原文以及空轨提示', () => {
  expect(serializeSubtitles(lines, 'txt')).toBe('甲\nA\n乙 < B\n');
  expect(serializeSubtitles(lines, 'txt', false)).toBe('甲\n乙 < B\n');
  expect(() => serializeSubtitles([], 'txt')).toThrow('没有可导出的字幕');
});
