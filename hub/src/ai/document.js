'use strict';

function align(set) {
  const byTime = new Map(set.translationLines.map(l => [l.from, l.text]));
  const byId = new Map(set.translationLines.map(l => [l.sid, l]));
  const lines = set.lines.map((l, i) => {
    const match = byId.get(l.sid);
    const translation = l.translation || byTime.get(l.from) ||
      (match && Math.abs(match.from - l.from) < 0.25 ? match.text : '');
    return { ...l, original: l.text, sourceIndex: i, translation };
  });
  return project(set, lines);
}

function project(set, lines) {
  const translationLines = lines.filter(l => l.translation).map(l =>
    ({ sid: l.sid, from: l.from, to: l.to, text: l.translation }));
  return { ...set, lines, translationLines };
}

// 分句点由模型选择，时间由本地按字符比例估算，严格保持原句起止。
function render(set, results, config) {
  const lines = set.lines.flatMap((line, i) => {
    const row = results.get(i);
    if (!row) return [line];
    const parts = row.parts;
    const duration = line.to - line.from;
    const split = parts.length > 1 && duration >= parts.length * 0.65 &&
      (!line.translation || config.translate);
    const text = parts.map(p => p.text).join('');
    const translated = parts.map(p => p.translation).join(' ');
    const items = split ? parts : [{ text, translation: translated }];
    let start = line.from, chars = 0;
    return items.map((part, j) => {
      chars += part.text.length;
      const end = j === items.length - 1 ? line.to : line.from + duration * chars / text.length;
      const result = { ...line, from: start, to: end,
        sid: split ? String(line.sid) + '.' + j : line.sid,
        text: part.text, corrected: config.correct ? text : undefined,
        translation: config.translate ? part.translation : line.translation };
      start = end;
      return result;
    });
  });
  return project(set, lines);
}

module.exports = { align, render };
