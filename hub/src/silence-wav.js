'use strict';

/**
 * 生成与视频等长的静音 WAV，供 Folia Stage 媒体会话使用。
 * 8kHz / 8-bit / 单声道，静音样本 0x80；支持 Range/HEAD，便于音频 seek。
 */

const SAMPLE_RATE = 8000;
const SILENCE_BYTE = 0x80;
const MAX_DURATION_MS = 4 * 60 * 60 * 1000;
const CACHE_LIMIT = 2;

const cache = new Map();

function normalizeDurationMs(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return 1000;
  const rounded = Math.round(n / 1000) * 1000;
  return Math.min(Math.max(rounded, 1000), MAX_DURATION_MS);
}

function buildSilenceWav(durationMs) {
  const ms = normalizeDurationMs(durationMs);
  if (cache.has(ms)) return cache.get(ms);
  const dataLen = Math.floor((SAMPLE_RATE * ms) / 1000);
  const buf = Buffer.alloc(44 + dataLen, SILENCE_BYTE);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataLen, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(SAMPLE_RATE, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataLen, 40);
  if (cache.size >= CACHE_LIMIT) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  cache.set(ms, buf);
  return buf;
}

function parseRange(header, total) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m) return null;
  const startRaw = m[1];
  const endRaw = m[2];
  if (startRaw === '' && endRaw === '') return null;
  let start;
  let end;
  if (startRaw === '') {
    const suffix = Number(endRaw);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number(startRaw);
    end = endRaw === '' ? total - 1 : Number(endRaw);
  }
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= total || end < start) return null;
  return { start, end: Math.min(end, total - 1) };
}

function serveSilenceWav(req, res, url) {
  let ms = 0;
  try {
    ms = new URL(url || '/', 'http://127.0.0.1').searchParams.get('ms') || 0;
  } catch (_) {
    ms = 0;
  }
  const buf = buildSilenceWav(ms);
  const total = buf.length;
  const range = req.headers.range ? parseRange(req.headers.range, total) : null;
  const headers = {
    'Content-Type': 'audio/wav',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store'
  };
  if (req.headers.range && !range) {
    res.writeHead(416, Object.assign(headers, { 'Content-Range': `bytes */${total}` }));
    return res.end();
  }
  if (range) {
    const chunk = buf.subarray(range.start, range.end + 1);
    res.writeHead(206, Object.assign(headers, {
      'Content-Range': `bytes ${range.start}-${range.end}/${total}`,
      'Content-Length': String(chunk.length)
    }));
    return req.method === 'HEAD' ? res.end() : res.end(chunk);
  }
  res.writeHead(200, Object.assign(headers, { 'Content-Length': String(total) }));
  return req.method === 'HEAD' ? res.end() : res.end(buf);
}

module.exports = {
  SAMPLE_RATE,
  normalizeDurationMs,
  buildSilenceWav,
  parseRange,
  serveSilenceWav
};