'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { render } = require('./document');
const { translate, language } = require('./translate');
const { complete, validate, prompts, assist } = require('./provider');
const defaults = { enabled: false, url: 'http://127.0.0.1:11434/v1', model: '', target: '简体中文',
  correct: false, correctionMode: 'daily', segment: false, translate: false, glossary: '', ...prompts, key: '', translator: 'mymemory', sourceLang: 'auto', region: '', msKey: '' };

function settings(input, previous) {
  const next = { ...defaults };
  for (const k of Object.keys(next)) {
    if (typeof input[k] === typeof next[k]) next[k] = input[k];
  }
  if (!['daily','lyrics'].includes(next.correctionMode)) throw Error('请选择校正模式');
  next.msKey = next.msKey || (input.clearMsKey ? '' : previous.msKey);
  if (!['mymemory','microsoft'].includes(next.translator)) throw Error('请选择翻译服务');
  if (next.translate && (!language(next.target) || (next.sourceLang !== 'auto' && !language(next.sourceLang)))) throw Error('请使用有效的语言代码，例如 en 或 zh-CN');
  if (next.translate && next.translator === 'microsoft' && !next.msKey) throw Error('请填写微软翻译密钥');
  let url;
  try { url = new URL(next.url.trim()); } catch { throw new Error('API 地址无效'); }
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname)))) {
    throw new Error('仅支持 HTTPS 或本机 HTTP 地址');
  }
  next.url = url.href.replace(/\/+$/, '');
  if (!/\/(responses|chat\/completions)$/.test(next.url)) next.url += '/chat/completions';
  if (!next.key && previous.url === next.url && !input.clearKey) next.key = previous.key;
  if (next.enabled && (!next.model.trim() || !(next.correct || next.segment))) throw new Error('请填写模型并选择校正或断句。仅翻译时请关闭智能字幕。');
  return next;
}

function createPipeline(dir, notify) {
  const file = dir && path.join(dir, 'settings.json');
  const cache = dir && path.join(dir, 'cache');
  let config = defaults;
  try {
    if (file && fs.existsSync(file)) {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      // 旧配置没有选择过翻译服务，升级时不自动把字幕发送给新服务。
      if (!saved.translator) {
        saved.translate = false;
        if (!saved.correct && !saved.segment) saved.enabled = false;
      }
      config = settings(saved, defaults);
    }
  } catch { /* 配置异常时保持关闭 */ }
  let configVersion = Date.now();
  let job, revision = Date.now(), lastError = '';
  const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  function status() {
    const { key, msKey, ...options } = config;
    return { configVersion, prompts, hasMsKey: Boolean(msKey), metrics: job && { ...job.metrics, inFlight: job.pending.size }, options, hasKey: Boolean(key), revision, session: job?.id, done: job?.results.size || 0,
      total: job?.set.lines.length || 0, busy: Boolean(job?.running), error: lastError };
  }
  function stop() {
    if (job) {
      clearTimeout(job.timer);
      for (const ctrl of job.pending.keys()) ctrl.abort();
    }
    job = null;
    revision++;
    lastError = '';
  }
  function schedule(j, delay) {
    if (j !== job) return;
    clearTimeout(j.timer);
    j.timer = setTimeout(() => pump(j), delay);
  }
  function apply(j) {
    j.metrics.changed = 0;
    if (config.enabled && config.correct) {
      for (const [id, row] of j.results) {
        if (row.parts.map(p => p.text).join('') !== j.set.lines[id].text) j.metrics.changed++;
      }
    }
    j.view = render(j.set, j.results, config);
    revision++;
    notify(j.view);
  }
  function pump(j) {
    if (job !== j || !j.running) return;
    if (j.cooldown > Date.now()) return schedule(j, j.cooldown - Date.now());
    const lines = j.set.lines;
    while (j.pending.size < 2) {
      const rows = [];
      let chars = 0;
      for (let n = 0; n < lines.length && rows.length < (config.translate && config.translator === "mymemory" ? (j.first ? 1 : Math.min(6, j.limit)) : j.first ? 3 : j.limit); n++) {
        const id = (j.index + n) % lines.length;
        if (j.results.has(id) || j.failed.has(id) || j.reserved.has(id)) continue;
        const text = lines[id].text;
        if (rows.length && (id !== rows.at(-1).id + 1 || chars + text.length > j.budget)) break;
        chars += text.length;
        rows.push({ id, text });
      }
      if (!rows.length) {
        if (!j.pending.size) {
          j.running = false;
          j.metrics.elapsedMs = Date.now() - j.started;
          lastError = j.failed.size ? j.failed.size + ' 行未完成，已保留原文' : '';
        }
        break;
      }
      j.first = false;
      void run(j, rows);
    }
  }
  function backoff(j, rows, error) {
    for (const row of rows) {
      const tries = (j.attempts.get(row.id) || 0) + 1;
      j.attempts.set(row.id, tries);
      if (tries > 2) j.failed.add(row.id);
    }
    j.limit = Math.max(3, Math.floor(j.limit / 2));
    j.budget = Math.max(80, Math.floor(j.budget * 0.65));
    const delay = Math.max(error.retryAfter || 0, 500 * 2 ** (j.attempts.get(rows[0].id) - 1));
    j.cooldown = Math.max(j.cooldown, Date.now() + delay);
    lastError = error.status ? 'HTTP ' + error.status : '响应异常，正在重新调度';
  }
  async function run(j, rows) {
    const ctrl = new AbortController();
    const start = Date.now();
    j.pending.set(ctrl, rows);
    for (const row of rows) j.reserved.add(row.id);
    if (rows.some(r => j.attempts.has(r.id))) j.metrics.retries++;
    j.metrics.requests++;
    j.metrics.peak = Math.max(j.metrics.peak, j.pending.size);
    const timer = setTimeout(() => ctrl.abort(), config.translate ? 35000 : 20000);
    try {
      const first = rows[0].id;
      const context = j.set.lines.slice(Math.max(0, first - 2), first).map(l => l.text);
      const missingEdits = rows.filter(r => !j.edits.has(r.id));
      let valid = new Map();
      if (config.enabled && missingEdits.length) {
        valid = await complete({ ...config, translate: false }, missingEdits, context, ctrl.signal);
        if (job !== j || ctrl.cancelled) return;
        for (const [id, row] of valid) j.edits.set(id, row);
        // Save edits even if the independent translation service subsequently fails.
        if (valid.size && j.editPath) persist(j, j.editPath, j.edits, true);
      }
      for (const row of rows) {
        if (!config.enabled && !j.edits.has(row.id)) j.edits.set(row.id, { parts: [{text: row.text}] });
        if (j.edits.has(row.id)) valid.set(row.id, j.edits.get(row.id));
      }
      if (config.translate && valid.size) {
        await translate([...valid.values()].flatMap(row => row.parts), config, j.set.lang, ctrl.signal, j.translations);
        for (const [id, row] of valid) if (row.parts.some(p => !p.translation)) valid.delete(id);
      }
      if (job !== j || ctrl.cancelled) return;
      if (Number.isFinite(valid.reasoningTokens)) {
        j.metrics.reasoningTokens += valid.reasoningTokens;
        j.metrics.usageReports++;
      }
      if (valid.size) j.errors = 0;
      const missing = rows.filter(row => !valid.has(row.id));
      if (missing.length) backoff(j, missing, {});
      else {
        const ms = Date.now() - start;
        const delta = ms < 4800 ? 1 : ms > 9000 ? -2 : 0;
        j.limit = Math.max(4, Math.min(14, j.limit + delta));
        j.budget = Math.max(100, Math.min(300, j.budget + delta * 20));
        lastError = '';
      }
      if (!valid.size) return;
      for (const [id, value] of valid) j.results.set(id, value);
      if (!j.metrics.firstMs) j.metrics.firstMs = Date.now() - j.started;
      apply(j);
      if (cache && config.translate) persist(j, j.path, j.results, false);
    } catch (err) {
      if (job !== j || ctrl.cancelled) return;
      if ((err.status && err.status < 500 && ![408,429].includes(err.status)) ||
          ++j.errors >= 6 || err.retryAfter > 120000) {
        j.running = false;
        lastError = err.message === 'MyMemory' ? 'MyMemory 额度或语言对不可用，请检查翻译设置' : err.status ? 'HTTP ' + err.status : '连续请求失败，已暂停';
        for (const other of j.pending.keys()) { other.cancelled = true; other.abort(); }
      } else backoff(j, rows, err);
    } finally {
      clearTimeout(timer);
      j.pending.delete(ctrl);
      for (const row of rows) j.reserved.delete(row.id);
      if (j.running && job === j) schedule(j, 0);
    }
  }
  function persist(j, file, rows, editsOnly) {
    if (!file || j.queued.has(file)) return;
    j.queued.add(file);
    j.writes = j.writes.then(async () => {
      j.queued.delete(file);
      if (job !== j) return;
      await fs.promises.mkdir(cache, { recursive: true });
      if (job !== j) return;
      const data = JSON.stringify([...rows], editsOnly ? (k,v) => k === 'translation' ? undefined : v : undefined);
      const tmp = file + '.' + j.started + '.tmp';
      await fs.promises.writeFile(tmp, data, { mode: 0o600 });
      if (job === j) await fs.promises.rename(tmp, file);
      else await fs.promises.unlink(tmp);
    }).catch(() => { if (job === j) lastError = '无法写入缓存'; });
  }
  async function load(j) {
    async function restore(file, output, options) {
      if (!file) return;
      try {
        const saved = JSON.parse(await fs.promises.readFile(file, 'utf8'));
        if (job !== j) return;
        for (const [id, row] of saved) {
          if (!Number.isInteger(id) || !j.set.lines[id]) continue;
          const result = validate(row, j.set.lines[id].text, options);
          if (result) output.set(id, result);
        }
      } catch { /* Cache miss or invalid file. */ }
    }
    await Promise.all([restore(j.path, j.results, config),
      restore(j.editPath, j.edits, { ...config, translate:false })]);
    if (job !== j) return;
    j.metrics.cached = j.results.size;
    for (const id of j.edits.keys()) if (!j.results.has(id)) j.metrics.editHits++;
    if (j.editPath && j.results.size) {
      // Populate the edit layer from older combined cache files, without their translations.
      let migrated = false;
      for (const [id, row] of j.results) {
        if (j.edits.has(id)) continue;
        j.edits.set(id, { parts: row.parts.map(({ text }) => ({ text })) });
        migrated = true;
      }
      if (migrated) persist(j, j.editPath, j.edits, true);
    }
    if (!config.translate) {
      for (const [id, row] of j.edits) j.results.set(id, row);
    } else {
      for (const row of j.results.values()) {
        for (const part of row.parts) j.translations.set(part.text, Promise.resolve(part.translation));
      }
    }
    if (j.results.size) apply(j);
    schedule(j, 0);
  }
  function follow(id, set, clock) {
    if ((!config.enabled && !config.translate) || !set) {
      if (job) stop();
      return set;
    }
    if (job?.set !== set || job.id !== id) {
      stop();
      const { key, msKey, summaryPrompt, questionPrompt, ...options } = config;
      // Preserve v2 keys for existing daily results. Inactive prompts cannot affect the output.
      if (!config.enabled || !config.correct || config.correctionMode === 'daily') {
        delete options.correctionMode;
        delete options.lyricsPrompt;
      } else delete options.correctPrompt;
      const track = [set.source, set.id, set.cid, set.lang, set.lines];
      const digest = hash([2, options, ...track]);
      const { translate, translator, sourceLang, target, region, ...editOptions } = options;
      const editPath = cache && config.enabled &&
        path.join(cache, hash(['edits', editOptions, ...track]) + '.json');
      job = { id, set, view: set, results: new Map(), edits: new Map(), failed: new Set(), index: 0, running: true,
        pending: new Map(), reserved: new Set(), attempts: new Map(), cooldown: 0, errors: 0,
        started: Date.now(), limit: 10, budget: 200,
        editPath, queued: new Set(), translations: new Map(),
        metrics: { changed: 0, editHits: 0, requests: 0, peak: 0, retries: 0, cached: 0, reasoningTokens: 0, usageReports: 0 },
        first: true, writes: Promise.resolve(), path: cache && path.join(cache, digest + '.json') };
      void load(job);
    }
    const j = job;
    let lo = 0, hi = set.lines.length;
    while (lo < hi) {
      const m = (lo + hi) >>> 1;
      if (set.lines[m].from <= clock.t) lo = m + 1;
      else hi = m;
    }
    const index = Math.max(0, lo - 1);
    if (Math.abs(index - j.index) > 5 && j.pending.size && !j.results.has(index) && !j.reserved.has(index)) {
      j.first = true;
      j.translations.clear();
      for (const ctrl of j.pending.keys()) { ctrl.cancelled = true; ctrl.abort(); }
    }
    j.index = index;
    return j.view;
  }
  function configure(input, version, quick = false) {
    if (version !== configVersion) throw Error('设置已在其他窗口更新，请重新读取后再保存');
    if (quick) {
      const allowed = ['enabled','correct','segment','translate','target','correctionMode'];
      const keys = Object.keys(input);
      if (!keys.length || keys.some(k => !allowed.includes(k) || typeof input[k] !== typeof defaults[k])) {
        throw Error('快捷设置项无效');
      }
      input = { ...config, ...input };
    }
    const next = settings(input, config);
    if (dir) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(next), { mode: 0o600 });
    }
    stop();
    config = next;
    configVersion++;
  }
  function clear() {
    stop();
    if (cache && fs.existsSync(cache)) {
      for (const name of fs.readdirSync(cache)) {
        if (/^[a-f0-9]{64}\.json$/.test(name)) fs.unlinkSync(path.join(cache, name));
      }
    }
  }
  return { follow, stop, status, configure, clear, assist: (body, signal) => assist(config, body, signal) };
}
module.exports = { createPipeline };
