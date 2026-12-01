'use strict';

/**
 * Folia Stage 连接发现与 HTTP 封装。
 * 文档依据：
 *  - docs/technical.md（歌词接口、Stage 入口）
 *  - test/manual/stage-client/API_SCHEMA.md（连接文件、端点、错误码）
 *  - /developer/stage-api（开发者文档）
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const DEFAULT_BASE_URL = 'http://127.0.0.1:32107';
const LYRIC_API_PORT = 32109;

/** 按文档列出的候选路径寻找 stage/connection.json */
function connectionCandidates(cfg) {
  const list = [];
  if (cfg && cfg.connectionFile) list.push(path.resolve(cfg.connectionFile));
  if (!cfg || cfg.autoDiscover !== false) {
    if (process.platform === 'win32') {
      const appData = process.env.APPDATA;
      if (appData) {
        // technical.md 里日志路径为 %APPDATA%\Folia\logs\...，故用户数据目录名取 Folia
        list.push(path.join(appData, 'Folia', 'stage', 'connection.json'));
        list.push(path.join(appData, 'folia-major', 'stage', 'connection.json'));
      }
      const local = process.env.LOCALAPPDATA;
      if (local) list.push(path.join(local, 'Folia', 'stage', 'connection.json'));
    } else if (process.platform === 'darwin') {
      list.push(path.join(os.homedir(), 'Library', 'Application Support', 'Folia', 'stage', 'connection.json'));
    } else {
      if (process.env.XDG_RUNTIME_DIR) list.push(path.join(process.env.XDG_RUNTIME_DIR, 'folia', 'stage.json'));
      list.push(path.join(os.homedir(), '.config', 'Folia', 'stage', 'connection.json'));
    }
  }
  return list;
}

/**
 * 返回 { baseUrl, token, file, source, pidAlive, warning } 或 null。
 * source: 'connection-file' | 'config' | 'env'
 */
function discoverConnection(cfg) {
  cfg = cfg || {};
  for (const file of connectionCandidates(cfg)) {
    try {
      if (!fs.existsSync(file)) continue;
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      const baseUrl = j.baseUrl || (j.port ? `http://127.0.0.1:${j.port}` : null);
      if (!baseUrl || !j.token) continue;
      let pidAlive = null;
      if (j.pid) {
        try { process.kill(Number(j.pid), 0); pidAlive = true; } catch (_) { pidAlive = false; }
      }
      return {
        baseUrl,
        token: j.token,
        file,
        source: 'connection-file',
        pidAlive,
        warning: pidAlive === false ? '连接文件里的 pid 已不存在，可能是残留文件；以 /stage/health 结果为准' : null
      };
    } catch (_) { /* 尝试下一个候选 */ }
  }
  const token = (cfg.token || process.env.FOLIA_STAGE_TOKEN || '').trim();
  if (token) {
    return {
      baseUrl: cfg.baseUrl || DEFAULT_BASE_URL,
      token,
      file: null,
      source: cfg.token ? 'config' : 'env',
      pidAlive: null,
      warning: null
    };
  }
  return null;
}

/** 带超时的 fetch；不抛异常，统一返回 { ok, status, json, text, error } */
async function stageFetch(baseUrl, token, pathname, opts, timeoutMs) {
  const o = opts || {};
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 2500);
  try {
    const headers = Object.assign({ Accept: 'application/json' }, o.headers || {});
    if (o.body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    const res = await fetch(String(baseUrl).replace(/\/$/, '') + pathname, {
      method: o.method || 'GET',
      headers,
      body: o.body,
      signal: ctrl.signal
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) { /* 非 JSON */ }
    return { ok: res.ok, status: res.status, json, text: text.slice(0, 800), error: null };
  } catch (e) {
    return { ok: false, status: 0, json: null, text: '', error: e && e.name === 'AbortError' ? 'timeout' : String(e && e.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

/** 只读探测：Stage 健康 + 状态 + 连接文件 + 歌词接口端口 */
async function probe(cfg) {
  const conn = discoverConnection(cfg);
  const out = {
    connection: conn ? Object.assign({}, conn, { token: conn.token ? conn.token.slice(0, 4) + '****' : null }) : null,
    stage: null,
    status: null,
    lyricApi: { url: `http://127.0.0.1:${LYRIC_API_PORT}/v1/lyric`, reachable: false }
  };
  const baseUrl = conn ? conn.baseUrl : (cfg && cfg.baseUrl) || DEFAULT_BASE_URL;
  const health = await stageFetch(baseUrl, null, '/stage/health', { method: 'GET' }, 1500);
  out.stage = { url: baseUrl, health: health.ok ? health.json : { error: health.error || health.status } };
  if (conn) {
    const st = await stageFetch(baseUrl, conn.token, '/stage/status', { method: 'GET' }, 1500);
    out.status = st.ok ? {
      enabled: st.json && st.json.enabled,
      modeEnabled: st.json && st.json.modeEnabled,
      source: st.json && st.json.source,
      activeEntryKind: st.json && st.json.activeEntryKind
    } : { error: st.error || st.status, body: st.json };
  }
  try {
    const r = await stageFetch(`http://127.0.0.1:${LYRIC_API_PORT}`, null, '/v1/lyric', { method: 'GET' }, 800);
    out.lyricApi.reachable = r.status > 0;
    out.lyricApi.sample = r.json === null ? null : (r.json && r.json.lines ? `${r.json.lines.length} 行` : r.text.slice(0, 120));
  } catch (_) { /* ignore */ }
  return out;
}

module.exports = {
  DEFAULT_BASE_URL,
  LYRIC_API_PORT,
  connectionCandidates,
  discoverConnection,
  stageFetch,
  probe
};
