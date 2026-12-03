'use strict';

/**
 * Nexus PlayerCap 兼容服务：让 Folia 以「PlayerCap 外部播放源」方式接收字幕与进度。
 *
 * 协议（从 Folia 0.8.2 客户端代码确认）：
 * - GET /service-status → { data: { player_support: ['bili-toolbox'] } }
 * - WS /ws 或 /<player>/ws，消息 JSON { type, data }
 * - song_info_update { name|title, singer, cover? }
 * - all_lyrics { count, title?, duration(秒), position(秒), lyrics: [{ index, play_time(秒), text, sub_text? }] }
 * - lyric_update { position(秒) }
 * - playback_pause / playback_resume { position?(秒) }
 * - lyric_idle / player_clear
 *
 * 复用 now-playing.js 的 WebSocket 握手/帧实现，零依赖。
 */

const http = require('node:http');
const { acceptKey, encodeFrame, encodeTextFrame, decodeFrames } = require('./now-playing');

const WS_PATH = '/ws';
const MAX_FRAME = 64 * 1024;

function isWsPath(pathname) {
  return pathname === WS_PATH || /^\/[^/]+\/ws$/.test(pathname);
}

function buildSongInfo(set) {
  return {
    type: 'song_info_update',
    data: {
      name: set.title || '',
      singer: set.artist || '',
      title: set.title || '',
    },
  };
}

function buildAllLyrics(set, clock) {
  const c = clock || {};
  const lines = Array.isArray(set.lines) ? set.lines : [];
  return {
    type: 'all_lyrics',
    data: {
      count: lines.length,
      title: set.title || '',
      duration: Math.max(0, Number(set.durationMs) || 0) / 1000,
      position: Math.max(0, Number(c.t) || 0),
      lyrics: lines.map((line, index) => ({
        index,
        play_time: Math.max(0, Number(line.from) || 0),
        text: line.text,
        ...(line.translation ? { sub_text: line.translation } : {}),
      })),
    },
  };
}

function buildLyricUpdate(clock) {
  return { type: 'lyric_update', data: { position: Math.max(0, Number(clock.t) || 0) } };
}

function buildPause(clock) {
  return { type: 'playback_pause', data: { position: Math.max(0, Number(clock.t) || 0) } };
}

function buildResume(clock) {
  return { type: 'playback_resume', data: { position: Math.max(0, Number(clock.t) || 0) } };
}

function buildClearEvents() {
  return [{ type: 'lyric_idle', data: {} }, { type: 'player_clear', data: {} }];
}

function buildSubtitleEvents(set, clock) {
  const c = clock || {};
  const normalized = { t: Math.max(0, Number(c.t) || 0), paused: Boolean(c.paused), durationMs: Number(c.durationMs) || 0 };
  return [
    buildSongInfo(set),
    buildAllLyrics(set, normalized),
    normalized.paused ? buildPause(normalized) : buildResume(normalized),
    buildLyricUpdate(normalized),
  ];
}

function buildClockEvents(prev, clock, now, intervalMs) {
  const t = Math.max(0, Number(clock.t) || 0);
  const paused = Boolean(clock.paused);
  const p = prev || {};
  const seek = p.t != null && Math.abs(t - p.t) > 1.2;
  const pauseChanged = p.paused != null && paused !== p.paused;
  const due = seek || pauseChanged || p.lastUpdateAt == null || now - p.lastUpdateAt >= intervalMs;
  const events = [];
  if (pauseChanged) events.push(paused ? buildPause({ t }) : buildResume({ t }));
  if (due) events.push(buildLyricUpdate({ t }));
  return { events, state: { t, paused, lastUpdateAt: due ? now : p.lastUpdateAt } };
}

function createPlayerCapServer(cfg, log, onClient) {
  const c = cfg || {};
  const host = c.host || '127.0.0.1';
  const port = Number.isInteger(Number(c.port)) ? Number(c.port) : 8765;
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

  function sendTo(conn, event) {
    try {
      conn.socket.write(encodeTextFrame(JSON.stringify(event)));
      st.sent++;
    } catch (_) {
      drop(conn);
    }
  }

  function broadcast(event) {
    if (!clients.size) return;
    const frame = encodeTextFrame(JSON.stringify(event));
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
    if (!isWsPath(pathname)) {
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
        '',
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
        onClient((event) => sendTo(conn, event));
      } catch (e) {
        logger(`[PlayerCap] 回放当前状态失败：${e && e.message}`);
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
        if (req.url === '/service-status') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: { player_support: ['bili-toolbox'] } }));
          return;
        }
        res.writeHead(426, { 'Content-Type': 'text/plain' });
        res.end('Upgrade Required');
      });
      server.on('upgrade', handleUpgrade);
      server.on('error', (e) => {
        st.lastError = e && e.code ? `${e.code}: ${e.message}` : String((e && e.message) || e);
        logger(`[PlayerCap] 监听失败（${host}:${port}）：${st.lastError}；网关继续运行`);
        st.listening = false;
        server = null;
        resolve(false);
      });
      server.listen(port, host, () => {
        st.listening = true;
        actualPort = server.address().port;
        logger(`[PlayerCap] 监听 ws://${host}:${actualPort}${WS_PATH}`);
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
      name: 'playerCap',
      enabled: true,
      listening: st.listening,
      host,
      port: actualPort,
      clients: clients.size,
      sent: st.sent,
      lastError: st.lastError,
    };
  }

  return { start, close, broadcast, status, WS_PATH };
}

function createPlayerCapAdapter(cfg, log) {
  const c = cfg || {};
  const enabled = c.enabled === true;
  const interval = Math.min(10000, Math.max(250, Number(c.progressIntervalMs) || 1000));
  const logger = log || (() => {});
  let set = null;
  let clock = null;
  let prev = { t: null, paused: null, lastUpdateAt: 0 };

  const server = createPlayerCapServer(c, logger, (send) => {
    if (!set || !clock) return;
    for (const ev of buildSubtitleEvents(set, clock)) send(ev);
  });

  if (enabled) {
    void server.start().catch((e) => logger(`[PlayerCap] 启动异常：${e && e.message}`));
  }

  return {
    name: 'playerCap',
    enabled,
    onSubtitle(s, snap) {
      set = s;
      const c0 = snap || {};
      clock = {
        t: Math.max(0, Number(c0.t) || 0),
        paused: Boolean(c0.paused),
        durationMs: Number(c0.durationMs) || Number(s.durationMs) || 0,
      };
      prev = { t: clock.t, paused: clock.paused, lastUpdateAt: Date.now() };
      for (const ev of buildSubtitleEvents(set, clock)) server.broadcast(ev);
    },
    onClock(snap) {
      if (!set || !snap) return;
      try {
        const next = {
          t: Math.max(0, Number(snap.t) || 0),
          paused: Boolean(snap.paused),
          durationMs: Number(snap.durationMs) || (clock && clock.durationMs) || 0,
        };
        const { events, state } = buildClockEvents(prev, next, Date.now(), interval);
        for (const ev of events) server.broadcast(ev);
        prev = state;
        clock = next;
      } catch (e) {
        logger(`[PlayerCap] clock 处理异常：${e && e.message}`);
      }
    },
    onEnd() {
      set = null;
      clock = null;
      prev = { t: null, paused: null, lastUpdateAt: 0 };
      for (const ev of buildClearEvents()) server.broadcast(ev);
    },
    status() {
      return Object.assign({ name: 'playerCap', enabled }, server.status());
    },
    close() {
      return server.close();
    },
  };
}

module.exports = {
  WS_PATH,
  isWsPath,
  buildSongInfo,
  buildAllLyrics,
  buildLyricUpdate,
  buildPause,
  buildResume,
  buildClearEvents,
  buildSubtitleEvents,
  buildClockEvents,
  createPlayerCapServer,
  createPlayerCapAdapter,
};