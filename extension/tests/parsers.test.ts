import { describe, expect, it } from 'vitest';
import { parseVtt, parseSrt, parseLrc, parseBiliJson, detectFormat, stripSubtitleMarkup } from '@@/lib/lyric/parsers';

describe('parseVtt', () => {
  it('解析基本 cue 与多行文本', () => {
    const vtt = `WEBVTT

00:00:01.000 --> 00:00:03.500
Hello world

00:00:04.000 --> 00:00:06.000
<i>Second</i>
line`;
    const lines = parseVtt(vtt);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ from: 1, to: 3.5, text: 'Hello world' });
    expect(lines[1]).toMatchObject({ from: 4, to: 6, text: 'Second / line' });
  });

  it('支持小时字段与逗号毫秒', () => {
    const lines = parseVtt('01:02:03.250 --> 01:02:05.000\nx');
    expect(lines[0]).toMatchObject({ from: 3723.25, to: 3725 });
  });

  it('去掉词级时间标签', () => {
    const lines = parseVtt('00:00:00.000 --> 00:00:02.000\n<00:00:00.100>a <00:00:01.000>b');
    expect(lines[0]!.text).toBe('a b');
  });
});

describe('parseSrt', () => {
  it('解析 SRT 序号与逗号毫秒', () => {
    const srt = `1
00:00:01,000 --> 00:00:02,000
First

2
00:00:03,000 --> 00:00:04,500
Second`;
    const lines = parseSrt(srt);
    expect(lines).toHaveLength(2);
    expect(lines[0]!.text).toBe('First');
    expect(lines[1]!).toMatchObject({ from: 3, to: 4.5 });
  });
});

describe('parseLrc', () => {
  it('标准 LRC：行终点由下一行起点修正', () => {
    const lines = parseLrc('[00:01.00]one\n[00:03.50]two\n[00:06.00]three');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({ from: 1, to: 3.5, text: 'one' });
    expect(lines[2]!.to).toBeGreaterThan(6);
  });

  it('一个文本关联多个时间戳', () => {
    const lines = parseLrc('[00:01.00][00:10.00]chorus');
    expect(lines.map((l) => l.from)).toEqual([1, 10]);
  });

  it('增强 LRC 词级时间', () => {
    const lines = parseLrc('[00:01.00]Hel<00:01.30>lo <00:02.00>world');
    const l = lines[0]!;
    expect(l.text).toBe('Hello world');
    expect(l.words).toHaveLength(2);
    expect(l.words![0]).toMatchObject({ text: 'Hello', from: 1, to: 2 });
    expect(l.words![1]).toMatchObject({ text: 'world', from: 2 });
  });
});

describe('parseBiliJson', () => {
  it('解析 body[] 并过滤空行', () => {
    const lines = parseBiliJson({
      body: [
        { from: 0.56, to: 1.76, content: 'Sai qui' },
        { from: 2, to: 3, content: '' },
        { from: 3.2, to: 4, content: 'Two\nlines' },
      ],
    });
    expect(lines).toHaveLength(2);
    expect(lines[0]!.text).toBe('Sai qui');
    expect(lines[1]!.text).toBe('Two / lines');
  });

  it('也接受裸数组', () => {
    expect(parseBiliJson([{ from: 0, to: 1, content: 'x' }])).toHaveLength(1);
  });
});

describe('detectFormat', () => {
  it('识别 vtt / srt / lrc', () => {
    expect(detectFormat('WEBVTT\n\n00:00:01.000 --> 00:00:02.000')).toBe('vtt');
    expect(detectFormat('1\n00:00:01,000 --> 00:00:02,000')).toBe('srt');
    expect(detectFormat('[00:01.00]hello')).toBe('lrc');
  });
});

describe('stripSubtitleMarkup', () => {
  it('去除标签与实体', () => {
    expect(stripSubtitleMarkup('Tom &amp; <b>Jerry</b>')).toBe('Tom & Jerry');
  });
});

import { parseText } from '@@/lib/lyric/parsers';

describe('parseText（自动识别入口）', () => {
  it('自动选择解析器', () => {
    expect(parseText('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nx').format).toBe('vtt');
    expect(parseText('1\n00:00:01,000 --> 00:00:02,000\ny').format).toBe('srt');
    expect(parseText('[00:01.00]z').lines).toHaveLength(1);
  });
});
