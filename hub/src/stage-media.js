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

// Folia 0.8.2 的本地歌词解析器优先识别 FIA 文档。显式 translation
// 避免中英双行 LRC 把英语误判为罗马音。时间与 Folia 的 Line 一样用秒。
function bilingualLyrics(lines) {
  return JSON.stringify({
    format: 'folia-lyricdata', version: 1, song: {},
    lyrics: {
      isWordByWord: false,
      lines: lines.filter(l => l.text.trim()).map(l => {
        const startTime = Math.max(0, l.from);
        const endTime = Math.max(startTime + 0.001, l.to);
        return { startTime, endTime, fullText: l.text, translation: l.translation || undefined,
          words: [{ text: l.text, startTime, endTime }] };
      }),
    },
  });
}

function buildSessionBody(set, clock, publicBase) {
  const durationMs = Math.max(1000, Math.round(Number((clock && clock.durationMs) || set.durationMs) || 3600000));
  const base = String(publicBase || 'http://127.0.0.1:17860').replace(/\/+$/, '');
  const body = {
    title: set.title || 'Bilibili',
    artist: set.artist || 'Bilibili',
    audioUrl: `${base}/stage-silence.wav?ms=${durationMs}`,
    lyricsText: core.toLrc(set.lines),
    lyricsFormat: 'lrc',
    durationMs,
  };
  if (set.lines.some(l => l.translation)) {
    const bilingual = { ...body, lyricsText: bilingualLyrics(set.lines) };
    // Stage 的 JSON 请求限制为 2 MiB。大文档回退到紧凑的单行双语。
    if (Buffer.byteLength(JSON.stringify(bilingual)) <= 2 * 1024 * 1024) return bilingual;
    body.lyricsText = core.toLrc(set.lines.map(l => l.translation
      ? { ...l, text: l.text + '  /  ' + l.translation } : l));
  }
  return body;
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
  let publishTimer = null;
  let publishAt = 0;
  let publishing = false;
  let generation = 0;
  let lastLyrics = null;
  let closed = false;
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
      if (!r.status || r.status === 401 || r.status === 403) {
        conn = null;
        sessionAt = 0;
        lastLyrics = null;
        scheduleSession(2500);
      }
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
  async function alignPlayback(id) {
    if (!set || !clock || id !== generation || closed) return;
    await seekTo(clock.t);
    if (!clock || id !== generation || closed) return;
    await control(clock.paused ? 'pause' : 'resume', 0);
  }

  function cancelTimers() {
    clearTimeout(publishTimer);
    publishTimer = null;
    for (const timer of seekTimers) clearTimeout(timer);
    seekTimers = [];
  }

  function scheduleSession(delay) {
    if (!enabled || closed || !set) return;
    const due = Date.now() + delay;
    if (publishTimer && publishAt <= due) return;
    clearTimeout(publishTimer);
    publishAt = due;
    publishTimer = setTimeout(() => {
      publishTimer = null;
      void pushSession();
    }, delay);
    publishTimer.unref();
  }

  async function pushSession() {
    if (!set || closed) return;
    if (publishing) return scheduleSession(150);
    // 切回 Stage API 时 Folia 才重新创建连接文件。暂停中也可恢复。
    if (!discover()) return scheduleSession(2500);
    const id = generation;
    const body = buildSessionBody(set, clock || { t: 0, paused: true }, publicBase);
    if (lastLyrics === body.lyricsText) return;
    publishing = true;
    let json;
    try {
      json = await api('/stage/session', { method: 'POST', body: JSON.stringify(body) });
    } finally {
      publishing = false;
    }
    if (id !== generation || closed) return;
    if (!json) {
      logger(`[stageMedia] 推送媒体会话失败：${lastError || 'unknown'}`);
      return;
    }
    lastLyrics = body.lyricsText;
    sessionAt = Date.now();
    logger(`[stageMedia] 媒体会话已推送：${body.title} · ${Math.round(body.durationMs / 1000)} 秒`);
    for (const t of seekTimers) clearTimeout(t);
    seekTimers = [
      setTimeout(() => void alignPlayback(id), 200),
      setTimeout(() => void alignPlayback(id), Number(c.seekAfterSessionMs) || 800),
      setTimeout(() => void alignPlayback(id), 2600),
    ];
  }

  async function syncDrift() {
    if (!set || !clock || !sessionAt || busy || publishing) return;
    const now = Date.now();
    if (now - lastDriftCheck < syncInterval) return;
    lastDriftCheck = now;
    busy = true;
    try {
      const id = generation;
      const json = await api('/stage/player/time', { method: 'GET' });
      if (!json || id !== generation || closed || !clock) return;
      const posMs = json && Number(json.positionMs);
      if (Number.isFinite(posMs)) {
        const drift = Math.abs(posMs / 1000 - clock.t);
        if (drift > driftThresholdMs / 1000) await seekTo(clock.t);
        if (id !== generation || !clock || closed) return;
        if (clock.paused && json.playerState === 'PLAYING') await control('pause');
        if (!clock.paused && json.playerState === 'PAUSED') await control('resume');
      }
    } finally {
      busy = false;
    }
  }

  return {
    name: 'stageMedia',
    enabled,
    refreshLyrics(view) {
      if (!set || !view || closed) return;
      set = view;
      // 缓存命中会合并到首次推送。后续将连续翻译批次合并，避免逐句重建媒体。
      if (!sessionAt) return scheduleSession(100);
      const elapsed = Date.now() - sessionAt;
      const complete = view.translationLines?.length === view.lines.length;
      const firstTranslation = view.translationLines?.length && !lastLyrics?.startsWith('{');
      const interval = firstTranslation || complete ? 1800 : 12000;
      scheduleSession(Math.max(350, interval - elapsed));
    },
    onSubtitle(s, snap) {
      generation++;
      cancelTimers();
      lastLyrics = null;
      sessionAt = 0;
      set = s;
      const c0 = snap || {};
      clock = {
        t: Math.max(0, Number(c0.t) || 0),
        paused: Boolean(c0.paused),
        durationMs: Number(c0.durationMs) || Number(s.durationMs) || 0,
      };
      prev = { t: clock.t, paused: clock.paused };
      lastDriftCheck = 0;
      scheduleSession(60);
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
      if (!enabled || !sessionAt || closed || publishing) return;
      for (const ev of events) void control(ev.action, ev.action === 'seek' ? ev.positionMs : 0);
      void syncDrift();
    },
    onEnd() {
      generation++;
      cancelTimers();
      lastLyrics = null;
      set = null;
      clock = null;
      prev = { t: null, paused: null };
      sessionAt = 0;
      lastDriftCheck = 0;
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
      closed = true;
      cancelTimers();
    },
  };
}

module.exports = {
  buildSessionBody,
  decideControl,
  createStageMediaAdapter,
};
