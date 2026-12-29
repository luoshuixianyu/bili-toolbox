'use strict';

/**
 * 本地网关：零依赖 Node HTTP 服务。
 *
 *   POST /api/push      采集端推入 subtitle / clock / end / languages
 *   GET  /events        SSE，悬浮窗订阅
 *   GET  /              悬浮窗页面
 *   GET  /api/state     当前完整快照（调试）
 *   GET  /api/health    健康检查 + 各适配器状态
 *   GET  /v1/lyric      Folia 兼容的只读歌词快照（给 lia.lines 这类消费者）
 *   GET  /lrc           导出当前 LRC
 *
 * 只绑定 127.0.0.1，无鉴权，不做任何路径穿越式静态服务。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const core = require('../src/core');
const { align } = require('../src/ai/document');
const { createPipeline } = require('../src/ai/pipeline');
const { createSources } = require('./sources');
const folia = require('../src/folia');
const { AdapterHost } = require('../src/adapters');
const { serveSilenceWav } = require('../src/silence-wav');

const ROOT = path.resolve(__dirname, '..');
const MAX_BODY = 2 * 1024 * 1024; // 与 Folia Stage 的 2 MiB 限制保持一致

function parseArgs(argv) {
  const out = { demo: false, probe: false, noFolia: false, port: null, config: null };
  for (const a of argv) {
    if (a === '--demo') out.demo = true;
    else if (a === '--probe') out.probe = true;
    else if (a === '--no-folia') out.noFolia = true;
    else if (a.startsWith('--port=')) out.port = Number(a.slice(7));
    else if (a.startsWith('--config=')) out.config = a.slice(9);
  }
  return out;
}

function loadConfig(file) {
  const p = file ? path.resolve(file) : path.join(ROOT, 'config.json');
  const j = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (process.env.BRIDGE_PORT) j.gateway.port = Number(process.env.BRIDGE_PORT);
  return j;
}

function log(msg) {
  const d = new Date();
  const ts = [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
  console.log(`[${ts}] ${msg}`);
}

function sendJson(res, status, obj, extraHeaders) {
  const body = JSON.stringify(obj === undefined ? null : obj);
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Bridge-Event'
  }, extraHeaders || {}));
  res.end(body);
}

function sendText(res, status, text, type) {
  const body = String(text);
  res.writeHead(status, {
    'Content-Type': type || 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('body too large (>2MiB)')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const s = Buffer.concat(chunks).toString('utf8');
      try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(new Error('invalid JSON: ' + e.message)); }
    });
    req.on('error', reject);
  });
}

function createServer(config, opts) {
  if (opts.noFolia) {
    const adapters = { ...config.adapters };
    for (const name of ['foliaStage', 'nowPlaying', 'playerCap', 'stageMedia']) {
      adapters[name] = { ...adapters[name], enabled: false };
    }
    config = { ...config, adapters };
  }
  const bus = new EventEmitter();
  bus.setMaxListeners(100);

  const state = {
    set: null,
    clock: { t: 0, paused: true, rate: 1, durationMs: 0, seq: 0, receivedAt: 0 },
    languages: [],
    lastPushAt: 0,
    lastEvent: null
  };
  const host = new AdapterHost(config, log);
  let lyricWindowSeq = 0;
  let lyricWindowAction = 'show';

  function snapshot() {
    return core.buildSnapshot(state.set, state.clock, {
      languages: state.languages,
      lastEvent: state.lastEvent,
      adapters: host.status()
    }, { holdGaps: true });
  }

  function refreshLyrics(view) {
    state.set = view;
    if (!view) return;
    const snap = snapshot();
    bus.emit('subtitle', snap);
    // Stage must merge updates because replacing a media session resets its clock.
    for (const adapter of host.adapters) {
      if (adapter.enabled && adapter.name === 'stageMedia') adapter.refreshLyrics(view);
      if (adapter.enabled && ['playerCap', 'nowPlaying'].includes(adapter.name)) {
        Promise.resolve(adapter.onSubtitle(view, snap)).catch(e => log(e.message));
      }
    }
  }
  const ai = createPipeline(opts.aiDir, refreshLyrics);
  const follow = () => ai.follow(state.sessionId, state.originalSet, state.clock);
  const sources = createSources(state, async (event) => {
    state.set = follow();
    const snap = snapshot();
    if (event === 'subtitle') {
      bus.emit('languages', state.languages);
      bus.emit('subtitle', snap);
      await host.onSubtitle(state.set, snap);
    } else if (event === 'clock') {
      host.onClock(snap);
      bus.emit('clock', snap);
    } else if (event === 'languages') {
      bus.emit('languages', state.languages);
    } else if (event === 'end') {
      bus.emit('end', snap);
      bus.emit('state', snap);
      await host.onEnd();
    }
  });

  async function handlePush(msg) {
    if (!['subtitle', 'clock', 'languages', 'end'].includes(msg.type)) {
      return { ok: false, error: '未知 type: ' + String(msg.type) };
    }
    const set = msg.type === 'subtitle' ? core.normalizeSubtitle(msg.payload || msg) : null;
    if (set && !set.lines.length) return { ok: false, error: '字幕为空' };
    const result = await sources.push(msg, set ? align(set) : null);
    const s = result.source;
    if (!s) return result;
    if (set) return { ok: true, id: set.id, lines: set.lines.length, adapters: host.status() };
    if (msg.type === 'languages') return { ok: true, count: s.languages.length };
    return { ok: true, t: s.clock.t, index: core.findDisplayLineIndex(s.set.lines, s.clock.t) };
  }

  const server = http.createServer(async (req, res) => {
    let pathname = '/';
    try { pathname = new URL(req.url, 'http://127.0.0.1').pathname; } catch (_) { /* keep */ }

    const localHost = ['127.0.0.1:' + req.socket.localPort, 'localhost:' + req.socket.localPort].includes(req.headers.host);
    if (pathname === '/settings' && req.method === 'GET' && localHost) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
        'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'"
      });
      return res.end(fs.readFileSync(path.join(ROOT, 'src/ai/settings.html')));
    }
    if (pathname === '/api/ai' && req.headers.origin &&
        !(localHost && req.headers.origin === 'http://' + req.headers.host) && !/^chrome-extension:\/\/[a-p]{32}$/.test(req.headers.origin)) {
      return sendJson(res, 403, { error: 'Access denied' });
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': pathname === '/api/ai'
          ? 'Content-Type, X-Toolbox-AI' : 'Content-Type, X-Bridge-Event',
        'Access-Control-Max-Age': '600'
      });
      return res.end();
    }

    if (pathname === '/api/ai') {
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(req.headers.host || '') ||
          req.headers['x-toolbox-ai'] !== '1') return sendJson(res, 403, { error: 'Access denied' });
      try {
        if (req.method === 'POST') {
          const body = await readBody(req);
          if (body.action === 'assist') {
            const abort = new AbortController();
            const cancel = () => abort.abort();
            const timeout = setTimeout(cancel, 120000);
            res.once('close', cancel);
            try {
              const answer = await ai.assist(body, abort.signal);
              if (!res.destroyed) return sendJson(res, 200, { answer });
            } catch (err) {
              if (!res.destroyed) return sendJson(res, 400, { error: abort.signal.aborted ? '生成超时，请重试' :
                err.code ? '模型连接失败，请检查后端配置' : err.message });
            } finally {
              clearTimeout(timeout);
              res.off('close', cancel);
            }
            return;
          }
          if (body.action === 'clear') ai.clear();
          else if (body.action === 'retry') ai.stop();
          else if (body.action === 'save' || body.action === 'quick') {
            ai.configure(body.options, body.configVersion, body.action === 'quick');
          }
          else return sendJson(res, 400, { error: 'Unknown action' });
          refreshLyrics(follow());
        }
        const status = ai.status();
        const rev = new URL(req.url, 'http://localhost').searchParams.get('revision');
        if (status.session && rev !== 'status' && String(status.revision) !== rev) {
          status.lines = state.set.lines.map(l => ({ index: l.sourceIndex, text: l.text, translation: l.translation, from: l.from, to: l.to }));
        }
        return sendJson(res, 200, status);
      } catch (e) {
        return sendJson(res, 400, { error: e.code ? 'Check API URL and local settings directory' : e.message });
      }
    }

    if (pathname === '/api/sources') {
      // 来源列表包含其他标签页的标题，只向扩展和本地网关提供。
      const origin = req.headers.origin;
      if (origin && !origin.startsWith('chrome-extension://') && !origin.startsWith('moz-extension://')
          && origin !== 'http://127.0.0.1:' + req.socket.localPort && origin !== 'http://localhost:' + req.socket.localPort) {
        return sendJson(res, 403, { error: '来源不允许' });
      }
      if (req.method === 'GET') return sendJson(res, 200, sources.list());
      if (req.method === 'POST') {
        try {
          const { id } = await readBody(req);
          const result = await sources.select(id);
          return result ? sendJson(res, 200, result) : sendJson(res, 404, { error: '来源已退出' });
        } catch (e) { return sendJson(res, 400, { error: e.message }); }
      }
    }

    if (req.method === 'POST' && pathname === '/api/push') {
      let msg;
      try { msg = await readBody(req); } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
      try { return sendJson(res, 200, await handlePush(msg)); }
      catch (e) { return sendJson(res, 500, { ok: false, error: String(e && e.message || e) }); }
    }

    if (req.method === 'GET' && (pathname === '/' || pathname === '/overlay' || pathname === '/overlay.html')) {
      try {
        const html = fs.readFileSync(path.join(ROOT, 'src', 'overlay', 'index.html'));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(html);
      } catch (e) { return sendText(res, 500, 'overlay missing: ' + e.message); }
    }

    if (req.method === 'GET' && pathname === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': '*'
      });
      res.write('retry: 1000\n\n');
      const write = (event, data) => {
        try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch (_) { /* 客户端断开 */ }
      };
      write('state', snapshot());
      const onClock = s => write('clock', s);
      const onSubtitle = s => write('subtitle', s);
      const onEnd = s => write('end', s);
      const onLangs = l => write('languages', l);
      bus.on('clock', onClock);
      bus.on('subtitle', onSubtitle);
      bus.on('end', onEnd);
      bus.on('languages', onLangs);
      bus.on('state', onSubtitle);
      const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch (_) { /* ignore */ } }, 15000);
      req.on('close', () => {
        clearInterval(hb);
        bus.off('clock', onClock);
        bus.off('subtitle', onSubtitle);
        bus.off('end', onEnd);
        bus.off('languages', onLangs);
        bus.off('state', onSubtitle);
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        version: '1.1.0',
        uptimeSec: Math.round(process.uptime()),
        hasSubtitle: Boolean(state.set),
        lastPushAt: state.lastPushAt,
        clockAgeMs: state.lastPushAt ? Date.now() - state.lastPushAt : null,
        adapters: host.status()
      });
    }

    if (req.method === 'GET' && pathname === '/api/now') {
      // 轻量快照：供托盘原生歌词窗轮询，避免每次拉取完整字幕列表
      const s = snapshot();
      return sendJson(res, 200, {
        hasSubtitle: s.hasSubtitle,
        title: s.title,
        artist: s.artist,
        line: s.line ? { from: s.line.from, to: s.line.to, text: s.line.text } : null,
        prev: s.prev,
        next: s.next,
        next2: s.next2,
        translation: s.translation,
        paused: s.paused,
        t: s.t,
        durationMs: s.durationMs,
        serverTime: s.serverTime,
        windowSeq: lyricWindowSeq,
        windowAction: lyricWindowAction
      });
    }

    if (req.method === 'POST' && pathname === '/api/lyric-window') {
      let msg;
      try { msg = await readBody(req); } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
      const action = msg && msg.action;
      if (action !== 'show' && action !== 'hide' && action !== 'toggle') {
        return sendJson(res, 400, { ok: false, error: 'action 必须是 show / hide / toggle' });
      }
      lyricWindowSeq += 1;
      lyricWindowAction = action;
      return sendJson(res, 200, { ok: true, seq: lyricWindowSeq, action });
    }

    if (req.method === 'GET' && pathname === '/api/state') {
      const s = snapshot();
      return sendJson(res, 200, {
        state: s,
        lines: state.set ? state.set.lines : [],
        translationLines: state.set ? state.set.translationLines : [],
        lrc: state.set ? core.toLrc(state.set.lines) : null
      });
    }

    if (req.method === 'GET' && pathname === '/api/languages') {
      return sendJson(res, 200, state.languages);
    }

    if (req.method === 'GET' && pathname === '/v1/lyric') {
      // 与 Folia 的只读歌词接口同形状；当前无歌词时返回 JSON null（不是 404 / 空对象）
      return sendJson(res, 200, core.buildV1Lyric(state.set));
    }

    if (req.method === 'GET' && pathname === '/lrc') {
      if (!state.set) return sendText(res, 200, '');
      return sendText(res, 200, core.toLrc(state.set.lines), 'text/plain; charset=utf-8');
    }

    // 静音 WAV：Folia Stage 媒体会话的音频源（?ms=视频时长）
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/stage-silence.wav') {
      return serveSilenceWav(req, res, req.url);
    }

    if (pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }

    return sendJson(res, 404, { error: 'Not found.' });
  });

  server.on('error', e => log('[网关] 服务错误：' + e.message));

  const cleanup = setInterval(() => sources.expire(Date.now()).catch(e => log(e.message)), 5000);
  cleanup.unref();
  server.once('close', () => { clearInterval(cleanup); ai.stop(); });
  return { server, bus, state, host, snapshot, handlePush };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig(args.config);
  if (args.port) config.gateway.port = args.port;

  if (args.probe) {
    const r = await folia.probe(config.adapters.foliaStage || {});
    console.log(JSON.stringify(r, null, 2));
    return;
  }

  args.aiDir = path.join(process.env.LOCALAPPDATA || require('os').homedir(), 'BiliHubTray', 'ai');
  const app = createServer(config, args);
  const port = config.gateway.port;
  const hostAddr = config.gateway.host || '127.0.0.1';

  app.server.listen(port, hostAddr, async () => {
    log(`网关已启动：http://${hostAddr}:${port}`);
    log(`悬浮窗：http://${hostAddr}:${port}/   调试快照：/api/state   健康检查：/api/health`);
    log(`Folia 兼容只读接口：http://${hostAddr}:${port}/v1/lyric`);
    const np = config.adapters.nowPlaying || {};
    if (np.enabled) {
      log(`Now Playing（Folia）：ws://${np.host || '127.0.0.1'}:${np.port || 9863}/api/ws/lyric`);
    }
    const pc = config.adapters.playerCap || {};
    if (pc.enabled) {
      log(`PlayerCap（Folia）：http://${pc.host || '127.0.0.1'}:${pc.port || 8765}/service-status`);
    }
    const sm = config.adapters.stageMedia || {};
    if (sm.enabled) {
      log(`Stage 媒体会话（妙控窗进度）：静音 WAV http://${hostAddr}:${port}/stage-silence.wav?ms=<视频时长>`);
      log('[StageMedia] Folia 需在 设置 → 连接与集成 → 舞台模式 选择来源 Stage API；连接失败时日志会给出提示');
    }
    if (config.adapters.foliaStage && config.adapters.foliaStage.enabled) {
      const r = await folia.probe(config.adapters.foliaStage);
      if (r.stage && r.stage.health && r.stage.health.enabled) {
        log(`[Folia] Stage 在线（source=${r.status && r.status.source || '?'}）`);
      } else {
        log('[Folia] Stage 当前未开启 —— 悬浮窗 / console / v1/lyric 仍可正常工作');
      }
    }
    if (args.demo) startDemo(app, config);
  });

  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    if (app.demoTimer) clearInterval(app.demoTimer);
    try { await app.host.onEnd(); } catch (_) { /* ignore */ }
    try { await app.host.close(); } catch (_) { /* ignore */ }
    app.server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

function startDemo(app, config) {
  const sample = JSON.parse(fs.readFileSync(path.join(ROOT, 'samples', 'demo.json'), 'utf8'));
  log('[DEMO] 使用离线样例字幕，模拟 0 开始的播放时钟（按 Ctrl+C 退出）');
  const set = core.normalizeSubtitle(sample);
  app.state.set = set;
  app.state.clock = { t: 0, paused: false, rate: 1, durationMs: set.durationMs, seq: 0, receivedAt: Date.now() };
  app.state.languages = sample.languages || [];
  const snap = app.snapshot();
  app.host.onSubtitle(set, snap).catch(e => log('[DEMO] 适配器异常：' + e.message));
  app.bus.emit('subtitle', snap);
  const start = Date.now();
  app.demoTimer = setInterval(() => {
    const total = (set.durationMs || 60000) / 1000;
    const t = ((Date.now() - start) / 1000) % Math.max(total, 1);
    app.state.clock = { t, paused: false, rate: 1, durationMs: set.durationMs, seq: app.state.clock.seq + 1, receivedAt: Date.now() };
    app.state.lastPushAt = Date.now();
    app.state.lastEvent = 'clock';
    const s = app.snapshot();
    app.host.onClock(s);
    app.bus.emit('clock', s);
  }, 100);
}

if (require.main === module) {
  main().catch(e => { console.error('启动失败：', e); process.exit(1); });
}

module.exports = { createServer, loadConfig };
