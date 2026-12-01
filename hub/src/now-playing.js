'use strict';

/**
 * Folia「Now Playing」适配器：在 127.0.0.1:9863 提供 /api/ws/lyric WebSocket，
 * 按 Folia 客户端协议推送 Track / Lyric / PlayerPauseState / PlayerProgress 事件。
 *
 * 零依赖：握手用 node:crypto 计算 Sec-WebSocket-Accept，帧编解码自行实现。
 * 协议单位以 Folia 客户端代码为准：
 * - Track/Lyric.duration：0 < x < 10000 会被当秒 ×1000；本模块按此规则换算。
 * - PlayerProgress.progress：一律毫秒。
 * - PlayerPauseState.seekbarCurrentPosition：已知时长时发秒，未知时长发毫秒。
 * - PlayerProgressReplay 之后必须紧跟 PlayerProgress。
 */

const http = require('node:http');
const crypto = require('node:crypto');
const core = require('./core');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const WS_PATH = '/api/ws/lyric';
const MAX_FRAME = 64 * 1024;

function acceptKey(key) {
  return crypto.createHash('sha1').update(String(key) + WS_GUID).digest('base64');
}

function encodeFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | opcode; // FIN=1；服务端帧不掩码
  return Buffer.concat([header, data]);
}

function encodeTextFrame(text) {
  return encodeFrame(0x1, Buffer.from(String(text), 'utf8'));
}

/** 解析客户端帧（可能半包）；返回已完成的帧与剩余字节 */
function decodeFrames(buffer, maxPayload = MAX_FRAME) {
  const frames = [];
  let offset = 0;
  while (buffer.length - offset >= 2) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let headerLen = 2;
    if (len === 126) {
      if (buffer.length - offset < 4) break;
      len = buffer.readUInt16BE(offset + 2);
      headerLen = 4;
    } else if (len === 127) {
      if (buffer.length - offset < 10) break;
      const big = buffer.readBigUInt64BE(offset + 2);
      if (big > BigInt(maxPayload)) throw new Error('WebSocket 帧过大');
      len = Number(big);
      headerLen = 10;
    }
    if (len > maxPayload) throw new Error('WebSocket 帧过大');
    const maskLen = masked ? 4 : 0;
    const total = headerLen + maskLen + len;
    if (buffer.length - offset < total) break;
    let payload = buffer.subarray(offset + headerLen + maskLen, offset + total);
    if (masked) {
      const mask = buffer.subarray(offset + headerLen, offset + headerLen + 4);
      const out = Buffer.alloc(len);
      for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i & 3];
      payload = out;
    }
    frames.push({ fin, opcode, payload });
    offset += total;
  }
  return { frames, rest: buffer.subarray(offset) };
}

/** Folia 客户端把 0<x<10000 的 duration 当秒；正常时长发送毫秒，极短视频发送秒 */
function foliaDuration(durationMs) {
  const ms = Math.max(0, Math.round(Number(durationMs) || 0));
  if (!ms) return 0;
  return ms < 10000 ? ms / 1000 : ms;
}

/** 已知时长时发秒（Folia 会 ×1000），未知时长发毫秒 */
function seekbarPosition(t, durationMs) {
  const sec = Math.max(0, Number(t) || 0);
  const ms = Math.max(0, Number(durationMs) || 0);
  if (ms > 0) return Math.min(sec, ms / 1000);
  return Math.round(sec * 1000);
}

function buildTrackEvent(set, durationMs) {
  return {
    event: 'Track',
    data: {
      title: set.title || '',
      author: set.artist || '',
      album: '',
      cover: '',
      duration: foliaDuration(durationMs),
      id: set.id || null
    }
  };
}

function buildLyricEvent(set, durationMs) {
  const lrc = core.toLrc(set.lines);
  const tLrc = core.toTranslationLrc(set) || '';
  return {
    event: 'Lyric',
    data: {
      lrc,
      translatedLyric: tLrc,
      // Folia 对非网易云来源按 QRC 解析 karaokeLyric，这里不能塞增强 LRC
      karaokeLyric: '',
      source: String(set.source || 'bilibili').toLowerCase(),
      title: set.title || '',
      author: set.artist || '',
      duration: foliaDuration(durationMs),
      hasLyric: Boolean(lrc.trim()),
      hasTranslatedLyric: Boolean(tLrc.trim()),
      hasKaraokeLyric: false
    }
  };
}

function buildPauseEvent(clock) {
  const t = Math.max(0, Number(clock.t) || 0);
  const durationMs = Number(clock.durationMs) || 0;
  return {
    event: 'PlayerPauseState',
    data: {
      isPaused: Boolean(clock.paused),
      seekbarCurrentPosition: seekbarPosition(t, durationMs),
      statePercent: durationMs > 0 ? Math.min(1, Math.max(0, t / (durationMs / 1000))) : 0
    }
  };
}

function buildProgressEvent(clock) {
  return {
    event: 'PlayerProgress',
    data: { progress: Math.max(0, Math.round((Number(clock.t) || 0) * 1000)) }
  };
}

function buildClearEvents() {
  return [
    { event: 'Track', data: null },
    { event: 'Lyric', data: null },
    { event: 'PlayerPauseState', data: { isPaused: true, seekbarCurrentPosition: 0, statePercent: 0 } }
  ];
}

function buildSubtitleEvents(set, clock) {
  const c = clock || {};
  const durationMs = Number(c.durationMs) || Number(set.durationMs) || 0;
  const normalized = { t: Math.max(0, Number(c.t) || 0), paused: Boolean(c.paused), durationMs };
  return [
    buildTrackEvent(set, durationMs),
    buildLyricEvent(set, durationMs),
    buildPauseEvent(normalized),
    buildProgressEvent(normalized)
  ];
}

/**
 * 时钟事件：seek（>1.2s）发 Replay + Progress；暂停翻转发 PauseState；
 * 其余按 progressIntervalMs 节流发送 Progress。
 */
function buildClockEvents(prev, clock, now, intervalMs) {
  const t = Math.max(0, Number(clock.t) || 0);
  const paused = Boolean(clock.paused);
  const durationMs = Number(clock.durationMs) || (prev && prev.durationMs) || 0;
  const p = prev || {};
  const seek = p.t != null && Math.abs(t - p.t) > 1.2;
  const pauseChanged = p.paused != null && paused !== p.paused;
  const due = seek || pauseChanged || p.lastProgressAt == null || now - p.lastProgressAt >= intervalMs;
  const events = [];
  if (seek) events.push({ event: 'PlayerProgressReplay', data: {} });
  if (pauseChanged) events.push(buildPauseEvent({ t, paused, durationMs }));
  if (due) events.push(buildProgressEvent({ t }));
  return {
    events,
    state: { t, paused, durationMs, lastProgressAt: due ? now : p.lastProgressAt }
  };
}

/** 零依赖 WebSocket 服务：只接受 /api/ws/lyric，绑定本机回环地址 */
function createNowPlayingServer(cfg, log, onClient) {
  const c = cfg || {};
  const host = c.host || '127.0.0.1';
  const port = Number.isInteger(Number(c.port)) ? Number(c.port) : 9863;
  const logger = log || (() => {});
  const clients = new Set();
  const st = { listening: false, clients: 0, sent: 0, lastError: null };
  let server = null;
  let actualPort = port;

  function drop(conn) {
    if (conn.closed) return;
    conn.closed = true;
    clients.delete(conn);
    st.clients = clients.size;
    try {
      conn.socket.destroy();
    } catch (_) {
      /* ignore */
    }
  }

  function sendTo(conn, event, data) {
    try {
      conn.socket.write(encodeTextFrame(JSON.stringify({ event, data })));
      st.sent++;
    } catch (_) {
      drop(conn);
    }
  }

  function broadcast(event, data) {
    if (!clients.size) return;
    const frame = encodeTextFrame(JSON.stringify({ event, data }));
    for (const conn of Array.from(clients)) {
      try {
        conn.socket.write(frame);
        st.sent++;
      } catch (_) {
        drop(conn);
      }
    }
  }

  function handleUpgrade(req, socket) {
    let pathname = '/';
    try {
      pathname = new URL(req.url || '/', `http://${host}`).pathname;
    } catch (_) {
      pathname = '/';
    }
    const upgrade = String(req.headers.upgrade || '').toLowerCase();
    const key = req.headers['sec-websocket-key'];
    const version = String(req.headers['sec-websocket-version'] || '');
    if (pathname !== WS_PATH) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    if (upgrade !== 'websocket' || !key || version !== '13') {
      socket.write('HTTP/1.1 426 Upgrade Required\r\nSec-WebSocket-Version: 13\r\n\r\n');
      socket.destroy();
      return;
    }
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${acceptKey(key)}`,
        '',
        ''
      ].join('\r\n'),
    );
    try {
      socket.setNoDelay(true);
    } catch (_) {
      /* ignore */
    }
    const conn = { socket, buffer: Buffer.alloc(0), closed: false };
    clients.add(conn);
    st.clients = clients.size;
    if (onClient) {
      try {
        onClient((event, data) => sendTo(conn, event, data));
      } catch (e) {
        logger(`[NowPlaying] 回放当前状态失败：${e && e.message}`);
      }
    }
    socket.on('data', (chunk) => {
      conn.buffer = Buffer.concat([conn.buffer, chunk]);
      let parsed;
      try {
        parsed = decodeFrames(conn.buffer);
      } catch (_) {
        drop(conn);
        return;
      }
      conn.buffer = parsed.rest;
      for (const frame of parsed.frames) {
        if (frame.opcode === 0x9) {
          try {
            conn.socket.write(encodeFrame(0xa, frame.payload));
          } catch (_) {
            drop(conn);
          }
        } else if (frame.opcode === 0x8) {
          try {
            conn.socket.write(encodeFrame(0x8, Buffer.alloc(0)));
          } catch (_) {
            /* ignore */
          }
          drop(conn);
          return;
        }
      }
    });
    socket.on('close', () => drop(conn));
    socket.on('error', () => drop(conn));
  }

  function start() {
    return new Promise((resolve) => {
      if (server) return resolve(st.listening);
      server = http.createServer((req, res) => {
        if (req.url === '/health') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, clients: clients.size }));
          return;
        }
        res.writeHead(426, { 'Content-Type': 'text/plain' });
        res.end('Upgrade Required');
      });
      server.on('upgrade', handleUpgrade);
      server.on('error', (e) => {
        st.lastError = e && e.code ? `${e.code}: ${e.message}` : String((e && e.message) || e);
        logger(`[NowPlaying] 监听失败（${host}:${port}）：${st.lastError}；网关继续运行`);
        st.listening = false;
        server = null;
        resolve(false);
      });
      server.listen(port, host, () => {
        st.listening = true;
        actualPort = server.address().port;
        logger(`[NowPlaying] 监听 ws://${host}:${actualPort}${WS_PATH}`);
        resolve(true);
      });
    });
  }

  function close() {
    for (const conn of Array.from(clients)) {
      try {
        conn.socket.write(encodeFrame(0x8, Buffer.alloc(0)));
      } catch (_) {
        /* ignore */
      }
      drop(conn);
    }
    return new Promise((resolve) => {
      if (!server) return resolve();
      const s = server;
      server = null;
      st.listening = false;
      try {
        s.close(() => resolve());
      } catch (_) {
        resolve();
      }
      setTimeout(resolve, 300).unref();
    });
  }

  function status() {
    return {
      name: 'nowPlaying',
      enabled: true,
      listening: st.listening,
      host,
      port: actualPort,
      clients: clients.size,
      sent: st.sent,
      lastError: st.lastError
    };
  }

  return { start, close, broadcast, status, WS_PATH };
}

/** Folia Now Playing 适配器：把网关的 subtitle/clock/end 翻译成 Folia 事件 */
function createNowPlayingAdapter(cfg, log) {
  const c = cfg || {};
  const enabled = c.enabled === true;
  const interval = Math.min(10000, Math.max(250, Number(c.progressIntervalMs) || 1000));
  const logger = log || (() => {});
  let set = null;
  let clock = null;
  let prev = { t: null, paused: null, durationMs: 0, lastProgressAt: 0 };

  const server = createNowPlayingServer(c, logger, (send) => {
    if (!set || !clock) return;
    for (const ev of buildSubtitleEvents(set, clock)) send(ev.event, ev.data);
  });

  if (enabled) {
    void server.start().catch((e) => logger(`[NowPlaying] 启动异常：${e && e.message}`));
  }

  return {
    name: 'nowPlaying',
    enabled,
    onSubtitle(s, snap) {
      set = s;
      const c0 = snap || {};
      clock = {
        t: Math.max(0, Number(c0.t) || 0),
        paused: Boolean(c0.paused),
        durationMs: Number(c0.durationMs) || Number(s.durationMs) || 0
      };
      prev = { t: clock.t, paused: clock.paused, durationMs: clock.durationMs, lastProgressAt: Date.now() };
      for (const ev of buildSubtitleEvents(set, clock)) server.broadcast(ev.event, ev.data);
    },
    onClock(snap) {
      if (!set || !snap) return;
      try {
        const next = {
          t: Math.max(0, Number(snap.t) || 0),
          paused: Boolean(snap.paused),
          durationMs: Number(snap.durationMs) || (clock && clock.durationMs) || 0
        };
        const { events, state } = buildClockEvents(prev, next, Date.now(), interval);
        for (const ev of events) server.broadcast(ev.event, ev.data);
        prev = state;
        clock = next;
      } catch (e) {
        logger(`[NowPlaying] clock 处理异常：${e && e.message}`);
      }
    },
    onEnd() {
      set = null;
      clock = null;
      prev = { t: null, paused: null, durationMs: 0, lastProgressAt: 0 };
      for (const ev of buildClearEvents()) server.broadcast(ev.event, ev.data);
    },
    status() {
      return Object.assign({ name: 'nowPlaying', enabled }, server.status());
    },
    close() {
      return server.close();
    }
  };
}

module.exports = {
  WS_PATH,
  acceptKey,
  encodeFrame,
  encodeTextFrame,
  decodeFrames,
  foliaDuration,
  seekbarPosition,
  buildTrackEvent,
  buildLyricEvent,
  buildPauseEvent,
  buildProgressEvent,
  buildClearEvents,
  buildSubtitleEvents,
  buildClockEvents,
  createNowPlayingServer,
  createNowPlayingAdapter
};