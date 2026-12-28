'use strict';
const httpClient = require('./http-client');

/**
 * 可替换渲染适配层。
 *
 * 每个适配器只实现三个钩子：onSubtitle(set, clock) / onClock(clock) / onEnd()
 * 新增一个渲染端（Fadia / PlayerCap / 自建 WS / OBS）＝ 新增一个同名形状的对象，
 * 不需要改采集端和网关。见 README「适配层」章节。
 *
 * 已实现：
 *   console     —— 终端打印当前行，永远可用，用作基线
 *   nowPlaying  —— Folia Now Playing WS（9863）
 *   playerCap   —— Nexus PlayerCap 兼容 WS（8765）
 *   stageMedia  —— Folia Stage 媒体会话：静音音频给妙控窗提供真实播放时钟
 *   foliaStage  —— Folia Stage API（POST /stage/lyrics + /stage/lyrics/clock + DELETE /stage/state）
 *   webhook     —— 通用 JSON POST，用于 Fadia 等未确认协议的端点
 * 由网关直接提供（非适配器）：
 *   overlay     —— SSE 悬浮窗
 *   v1/lyric    —— Folia 兼容的只读歌词快照
 */

const core = require('./core');
const folia = require('./folia');

function createConsoleAdapter(log) {
  let lastKey = '';
  return {
    name: 'console',
    enabled: true,
    async onSubtitle(set) {
      log(`[字幕] ${set.langDoc} (${set.lang})${set.ai ? ' · AI生成' : ''} · ${set.lines.length} 行 · 来源 ${set.source}`);
    },
    async onClock(clock) {
      const key = clock.id + ':' + clock.index;
      if (key === lastKey || clock.index < 0) return;
      lastKey = key;
      const mm = Math.floor(clock.t / 60);
      const ss = (clock.t % 60).toFixed(1).padStart(4, '0');
      log(`[${String(mm).padStart(2, '0')}:${ss}] ${clock.line ? clock.line.text : ''}${clock.translation ? '  ⟶  ' + clock.translation : ''}`);
    },
    async onEnd() { lastKey = ''; },
    status() { return { name: 'console', enabled: true, ok: true }; }
  };
}

function createFoliaStageAdapter(cfg, log) {
  const c = cfg || {};
  const st = {
    name: 'foliaStage',
    enabled: c.enabled !== false,
    connected: false,
    baseUrl: null,
    tokenMasked: null,
    connectionSource: null,
    sessionUpdatedAt: null,
    lastError: null,
    pushCount: 0,
    clockCount: 0,
    lastClockAt: 0,
    lastT: 0,
    lastPaused: null,
    busy: false,
    needsResync: false,
    set: null,
    clock: null
  };
  let token = null;

  function markError(msg) {
    if (st.lastError !== msg) log(`[Folia] ${msg}`);
    st.lastError = msg;
  }

  async function connect() {
    const conn = folia.discoverConnection({
      autoDiscover: c.autoDiscover !== false,
      connectionFile: c.connectionFile || null,
      baseUrl: c.baseUrl,
      token: c.token || null
    });
    if (!conn) {
      st.connected = false;
      markError('未找到 stage/connection.json，也未配置 token（Folia 未开启 Stage API 时属正常）');
      return false;
    }
    const h = await folia.stageFetch(conn.baseUrl, null, '/stage/health', { method: 'GET' }, c.requestTimeoutMs || 2500);
    if (!h.ok || !h.json) {
      st.connected = false;
      markError(`/stage/health 不可达：${h.error || h.status}`);
      return false;
    }
    if (h.json.enabled === false) {
      st.connected = false;
      markError('Stage API 服务未启用（设置 → 连接与集成 → Stage Mode）');
      return false;
    }
    st.baseUrl = conn.baseUrl;
    token = conn.token;
    st.tokenMasked = token ? token.slice(0, 4) + '****' : null;
    st.connectionSource = conn.source;
    st.connected = true;
    st.lastError = null;
    if (h.json.modeEnabled === false) markError('Stage API 在线但舞台模式未启用，画面可能不刷新');
    else log(`[Folia] 已连接 ${conn.baseUrl}（连接信息来源：${conn.source}）`);
    if (conn.warning) markError(conn.warning);
    return true;
  }

  function buildBody() {
    const set = st.set;
    const clock = st.clock || { t: 0, paused: true, durationMs: 0 };
    if (!set) return null;
    const durationMs = Math.round(clock.durationMs || set.durationMs || 0);
    const body = {
      title: set.title || 'Bilibili ' + (set.bvid || ''),
      artist: set.artist || 'Bilibili',
      // 关键：首次推送必须带 positionMs，否则后续 /stage/lyrics/clock 返回
      // 409 STAGE_LYRICS_SESSION_UNCLOCKED
      positionMs: Math.max(0, Math.round((clock.t || 0) * 1000)),
      paused: Boolean(clock.paused),
      lyricSource: {
        type: 'local',
        lrcContent: core.toLrc(set.lines),
        formatHint: 'lrc'
      }
    };
    if (durationMs > 0) body.durationMs = durationMs;
    // 预留：Folia local lyricSource 原生支持翻译轨；v1 不产生该字段
    const tLrc = core.toTranslationLrc(set);
    if (tLrc) body.lyricSource.tLrcContent = tLrc;
    return body;
  }

  async function pushLyrics() {
    if (!st.set) return;
    const body = buildBody();
    if (!body) return;
    const r = await folia.stageFetch(st.baseUrl, token, '/stage/lyrics',
      { method: 'POST', body: JSON.stringify(body) }, c.requestTimeoutMs || 2500);
    if (r.ok && r.json && r.json.lyricsSession) {
      st.sessionUpdatedAt = r.json.lyricsSession.updatedAt || null;
      st.pushCount++;
      st.needsResync = false;
      st.lastError = null;
      st.lastClockAt = Date.now();
      log(`[Folia] 已推送歌词会话（${st.set.lines.length} 行 LRC，updatedAt=${st.sessionUpdatedAt}）`);
    } else {
      const code = r.json && (r.json.code || r.json.error);
      markError(`POST /stage/lyrics 失败：${r.status} ${code || r.error || r.text}`);
      if (r.status === 401 || r.status === 403) st.connected = false;
    }
  }

  async function pushClock(force) {
    if (!st.set || !st.connected || st.busy) return;
    const now = Date.now();
    const interval = c.clockIntervalMs || 3000;
    const snap = st.clock;
    if (!snap) return;
    const seek = Math.abs(snap.t - st.lastT) > 1.2;
    const stateChange = snap.paused !== st.lastPaused && st.lastPaused !== null;
    if (!force && !seek && !stateChange && !st.needsResync && now - st.lastClockAt < interval) return;
    if (st.needsResync || !st.sessionUpdatedAt) { await pushLyrics(); return; }
    st.busy = true;
    try {
      const body = {
        positionMs: Math.max(0, Math.round(snap.t * 1000)),
        paused: Boolean(snap.paused),
        sessionUpdatedAt: st.sessionUpdatedAt
      };
      if (snap.durationMs > 0) body.durationMs = Math.round(snap.durationMs);
      const r = await folia.stageFetch(st.baseUrl, token, '/stage/lyrics/clock',
        { method: 'POST', body: JSON.stringify(body) }, c.requestTimeoutMs || 2500);
      if (r.ok) {
        st.clockCount++;
        st.lastError = null;
      } else {
        const code = r.json && (r.json.code || r.json.error);
        if (['STAGE_LYRICS_SESSION_INACTIVE', 'STAGE_LYRICS_SESSION_UNCLOCKED', 'STAGE_LYRICS_SESSION_CHANGED'].indexOf(code) >= 0) {
          st.sessionUpdatedAt = null;
          st.needsResync = true;
          markError(`会话失效（${code}），下次时钟重新推送歌词会话`);
        } else if (r.status === 401 || r.status === 403) {
          st.connected = false;
          markError('token 失效，将在下一次时钟尝试重新发现连接');
        } else {
          markError(`POST /stage/lyrics/clock 失败：${r.status} ${code || r.error || r.text}`);
        }
      }
      st.lastClockAt = now;
      st.lastT = snap.t;
      st.lastPaused = snap.paused;
    } finally {
      st.busy = false;
    }
  }

  return {
    name: 'foliaStage',
    enabled: st.enabled,
    async onSubtitle(set, clock) {
      if (!st.enabled) return;
      st.set = set;
      st.clock = clock;
      st.sessionUpdatedAt = null;
      st.lastT = clock ? clock.t : 0;
      st.lastPaused = clock ? clock.paused : true;
      if (!st.connected) await connect();
      if (st.connected) await pushLyrics();
    },
    async onClock(clock) {
      if (!st.enabled) return;
      st.clock = clock;
      if (!st.connected) {
        // Folia 未开启时不要每个时钟帧都去连一次；5 秒探测一次即可
        if (Date.now() - (connect._lastAt || 0) < 5000) return;
        connect._lastAt = Date.now();
        await connect();
        if (!st.connected) return;
      }
      await pushClock(false);
    },
    async onEnd() {
      if (!st.enabled) return;
      if (st.connected && c.clearOnEnd !== false) {
        const r = await folia.stageFetch(st.baseUrl, token, '/stage/state', { method: 'DELETE' }, c.requestTimeoutMs || 2500);
        if (r.ok) log('[Folia] 已清空 Stage 状态');
        else markError(`DELETE /stage/state 失败：${r.status} ${r.error || ''}`);
      }
      st.set = null; st.clock = null; st.sessionUpdatedAt = null;
    },
    status() {
      return {
        name: 'foliaStage',
        enabled: st.enabled,
        ok: st.connected,
        connected: st.connected,
        baseUrl: st.baseUrl,
        token: st.tokenMasked,
        connectionSource: st.connectionSource,
        sessionUpdatedAt: st.sessionUpdatedAt,
        pushCount: st.pushCount,
        clockCount: st.clockCount,
        lastError: st.lastError
      };
    }
  };
}

function createWebhookAdapter(cfg, log) {
  const c = cfg || {};
  const st = { name: 'webhook', enabled: Boolean(c.enabled && c.url), url: c.url || '', lastError: null, sent: 0 };
  async function post(payload) {
    if (!st.enabled) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2000);
    try {
      const r = await httpClient.request(st.url, {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json', 'X-Bridge-Event': payload.event }, c.headers || {}),
        body: JSON.stringify(payload),
        signal: ctrl.signal
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      st.sent++;
      st.lastError = null;
    } catch (e) {
      st.lastError = String(e && e.message || e);
    } finally { clearTimeout(timer); }
  }
  return {
    name: 'webhook',
    enabled: st.enabled,
    async onSubtitle(set) { await post({ event: 'subtitle', set }); },
    async onClock(clock) { await post({ event: 'clock', clock }); },
    async onEnd() { await post({ event: 'end' }); },
    status() { return { name: 'webhook', enabled: st.enabled, ok: st.enabled && !st.lastError, url: st.url, sent: st.sent, lastError: st.lastError }; }
  };
}

const { createNowPlayingAdapter } = require('./now-playing');
const { createPlayerCapAdapter } = require('./player-cap');
const { createStageMediaAdapter } = require('./stage-media');

class AdapterHost {
  constructor(config, log) {
    this.config = config || {};
    this.log = log || (() => {});
    this.adapters = [];
    const a = (this.config.adapters || {});
    if (!a.console || a.console.enabled !== false) this.adapters.push(createConsoleAdapter(this.log));
    this.adapters.push(createNowPlayingAdapter(a.nowPlaying || {}, this.log));
    this.adapters.push(createPlayerCapAdapter(a.playerCap || {}, this.log));
    const gw = this.config.gateway || {};
    const gwHost = !gw.host || gw.host === '0.0.0.0' || gw.host === '::' ? '127.0.0.1' : gw.host;
    const selfBase = `http://${gwHost}:${gw.port || 17860}`;
    const sm = a.stageMedia || {};
    this.adapters.push(createStageMediaAdapter(
      Object.assign({}, sm, { publicBase: sm.publicBase || selfBase }),
      this.log
    ));
    this.adapters.push(createFoliaStageAdapter(a.foliaStage || {}, this.log));
    this.adapters.push(createWebhookAdapter(a.webhook || {}, this.log));
  }
  async onSubtitle(set, clock) {
    for (const ad of this.adapters) {
      if (!ad.enabled) continue;
      try { await ad.onSubtitle(set, clock); } catch (e) { this.log(`[${ad.name}] onSubtitle 异常：${e && e.message}`); }
    }
  }
  /** 时钟是高频事件：不 await，避免 Folia 的 HTTP 延迟拖慢采集端；适配器内部自行串行化 */
  onClock(clock) {
    for (const ad of this.adapters) {
      if (!ad.enabled) continue;
      Promise.resolve(ad.onClock(clock)).catch(e => this.log(`[${ad.name}] onClock 异常：${e && e.message}`));
    }
  }
  async onEnd() {
    for (const ad of this.adapters) {
      if (!ad.enabled) continue;
      try { await ad.onEnd(); } catch (e) { this.log(`[${ad.name}] onEnd 异常：${e && e.message}`); }
    }
  }
  status() { return this.adapters.map(a => a.status()); }
  async close() {
    for (const ad of this.adapters) {
      if (typeof ad.close !== 'function') continue;
      try { await ad.close(); } catch (e) { this.log(`[${ad.name}] close 异常：${e && e.message}`); }
    }
  }
}

module.exports = { AdapterHost, createConsoleAdapter, createFoliaStageAdapter, createWebhookAdapter, createNowPlayingAdapter, createPlayerCapAdapter, createStageMediaAdapter };
