'use strict';

/**
 * Stage 媒体会话适配器：用「静音音频」给 Folia 主播放器一个真实播放时钟，
 * 让妙控窗的进度条正常前进；浏览器 seek/暂停时通过 Stage 播放器控制接口对齐。
 *
 * 依赖 Folia Stage API（32107，Bearer token）：
 * - POST /stage/session { title, artist, audioUrl, lyricsText, lyricsFormat, durationMs }
 * - POST /stage/player/control { action: 'seek'|'pause'|'resume', positionMs? }
 * - GET  /stage/player/time
 * - DELETE /stage/state
 */

const core = require('./core');
const folia = require('./folia');

function buildSessionBody(set, clock, publicBase) {
  const durationMs = Math.max(1000, Math.round(Number((clock && clock.durationMs) || set.durationMs) || 3600000));
  const base = String(publicBase || 'http://127.0.0.1:17860').replace(/\/+$/, '');
  return {
    title: set.title || 'Bilibili',
    artist: set.artist || 'Bilibili',
    audioUrl: `${base}/stage-silence.wav?ms=${durationMs}`,
    lyricsText: core.toLrc(set.lines),
    lyricsFormat: 'lrc',
    durationMs,
  };
}

function decideControl(prev, clock) {
  const t = Math.max(0, Number(clock.t) || 0);
  const paused = Boolean(clock.paused);
  const p = prev || {};
  const events = [];
  const seek = p.t != null && Math.abs(t - p.t) > 1.2;
  const pauseChanged = p.paused != null && paused !== p.paused;
  if (pauseChanged) events.push({ action: paused ? 'pause' : 'resume' });
  if (seek || (pauseChanged && !paused)) events.push({ action: 'seek', positionMs: Math.round(t * 1000) });
  return { events, state: { t, paused } };
}

function createStageMediaAdapter(cfg, log) {
  const c = cfg || {};
  const enabled = c.enabled === true;
  const logger = log || (() => {});
  const publicBase = c.publicBase || 'http://127.0.0.1:17860';
  const syncInterval = Math.min(10000, Math.max(500, Number(c.syncIntervalMs) || 1500));
  const driftThresholdMs = Math.max(100, Number(c.driftThresholdMs) || 500);

  let conn = null;
  let set = null;
  let clock = null;
  let prev = { t: null, paused: null };
  let sessionAt = 0;
  let lastError = null;
  let lastControl = null;
  let busy = false;
  let lastDriftCheck = 0;
  let seekTimers = [];
  let nextDiscoverAt = 0;
  let discoverWarnAt = 0;

  function discover() {
    if (conn) return conn;
    const now = Date.now();
    if (now < nextDiscoverAt) return null;
    nextDiscoverAt = now + 2000;
    conn = folia.discoverConnection(c);
    if (conn) {
      logger(`[stageMedia] 已发现 Stage 连接 ${conn.baseUrl}（${conn.source}）`);
    } else if (now - discoverWarnAt > 60000) {
      discoverWarnAt = now;
      logger('[stageMedia] 未发现 Stage 连接：请开启舞台模式并选择 Stage API，或在配置里填写 token');
    }
    return conn;
  }

  async function api(pathname, opts) {
    const d = discover();
    if (!d) return null;
    const r = await folia.stageFetch(d.baseUrl, d.token, pathname, opts, Number(c.requestTimeoutMs) || 2500);
    if (!r.ok) {
      lastError = r.error ? r.error : `HTTP ${r.status}`;
      if (r.status === 401 || r.status === 403) conn = null;
      return null;
    }
    lastError = null;
    return r.json;
  }

  async function control(action, positionMs) {
    if (!enabled || !set) return;
    const payload = { action };
    if (action === 'seek') payload.positionMs = Math.max(0, Math.round(Number(positionMs) || 0));
    const json = await api('/stage/player/control', { method: 'POST', body: JSON.stringify(payload) });
    lastControl = { action, positionMs: payload.positionMs, ok: Boolean(json), at: Date.now() };
    if (!json) logger(`[stageMedia] 播放器控制失败：${action} ${lastError || ''}`);
  }

  async function seekTo(t) {
    await control('seek', (Number(t) || 0) * 1000);
  }

  /** 会话加载是异步的：按当前浏览器时钟对齐一次进度，并让播放/暂停状态一致 */
  async function alignPlayback() {
    if (!set || !clock) return;
    await seekTo(clock.t);
    await control(clock.paused ? 'pause' : 'resume', 0);
  }

  async function pushSession() {
    if (!set) return;
    const body = buildSessionBody(set, clock || { t: 0, paused: true }, publicBase);
    const json = await api('/stage/session', { method: 'POST', body: JSON.stringify(body) });
    if (!json) {
      logger(`[stageMedia] 推送媒体会话失败：${lastError || 'unknown'}`);
      return;
    }
    sessionAt = Date.now();
    logger(`[stageMedia] 媒体会话已推送：${body.title} · ${Math.round(body.durationMs / 1000)} 秒`);
    for (const t of seekTimers) clearTimeout(t);
    seekTimers = [
      setTimeout(() => void alignPlayback(), Number(c.seekAfterSessionMs) || 800),
      setTimeout(() => void alignPlayback(), 2600),
    ];
  }

  async function syncDrift() {
    if (!set || !clock || clock.paused || busy) return;
    const now = Date.now();
    if (now - lastDriftCheck < syncInterval) return;
    lastDriftCheck = now;
    busy = true;
    try {
      const json = await api('/stage/player/time', { method: 'GET' });
      const posMs = json && Number(json.positionMs);
      if (Number.isFinite(posMs)) {
        const drift = Math.abs(posMs / 1000 - clock.t);
        if (drift > driftThresholdMs / 1000) await seekTo(clock.t);
      }
    } finally {
      busy = false;
    }
  }

  return {
    name: 'stageMedia',
    enabled,
    onSubtitle(s, snap) {
      set = s;
      const c0 = snap || {};
      clock = {
        t: Math.max(0, Number(c0.t) || 0),
        paused: Boolean(c0.paused),
        durationMs: Number(c0.durationMs) || Number(s.durationMs) || 0,
      };
      prev = { t: clock.t, paused: clock.paused };
      lastDriftCheck = 0;
      if (enabled) void pushSession();
    },
    onClock(snap) {
      if (!set || !snap) return;
      const next = {
        t: Math.max(0, Number(snap.t) || 0),
        paused: Boolean(snap.paused),
        durationMs: Number(snap.durationMs) || (clock && clock.durationMs) || 0,
      };
      const { events, state } = decideControl(prev, next);
      prev = state;
      clock = next;
      if (!enabled) return;
      for (const ev of events) void control(ev.action, ev.action === 'seek' ? ev.positionMs : 0);
      void syncDrift();
    },
    onEnd() {
      set = null;
      clock = null;
      prev = { t: null, paused: null };
      sessionAt = 0;
      lastDriftCheck = 0;
      for (const t of seekTimers) clearTimeout(t);
      seekTimers = [];
      if (enabled) void api('/stage/state', { method: 'DELETE' });
    },
    status() {
      return {
        name: 'stageMedia',
        enabled,
        connected: Boolean(conn),
        baseUrl: conn ? conn.baseUrl : null,
        connectionSource: conn ? conn.source : null,
        sessionAt: sessionAt || null,
        lastError,
        lastControl,
      };
    },
    close() {
      for (const t of seekTimers) clearTimeout(t);
      seekTimers = [];
    },
  };
}

module.exports = {
  buildSessionBody,
  decideControl,
  createStageMediaAdapter,
};