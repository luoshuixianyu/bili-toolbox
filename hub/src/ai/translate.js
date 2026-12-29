'use strict';
const httpClient = require('../http-client');
const aliases = { '简体中文':'zh-Hans', '繁體中文':'zh-Hant', '繁体中文':'zh-Hant', English:'en',
  '日本語':'ja', '한국어':'ko', '中文':'zh-Hans', '英文':'en', '英语':'en', '日语':'ja', French:'fr',
  'zh-CN':'zh-Hans', 'zh-TW':'zh-Hant', zh:'zh-Hans' };

function language(value) {
  const s = String(value || '').trim().replace(/^ai-/i, '');
  return Object.hasOwn(aliases,s) ? aliases[s] : (/^[a-z]{2,3}(-[a-z]{2,4})?$/i.test(s) ? s : '');
}

async function request(url, options, signal) {
  const response = await httpClient.request(url, { ...options, signal, redirect:'error' });
  if (!response.ok) {
    const error = new Error('HTTP ' + response.status);
    error.status = response.status;
    error.retryAfter = Number(response.headers.get('retry-after')) * 1000;
    throw error;
  }
  return response.json();
}

async function requestParts(parts, config, lang, signal) {
  const to = language(config.target);
  const from = config.sourceLang === 'auto' ? language(lang) : language(config.sourceLang);
  if (!parts.length) return;
  if (config.translator === 'microsoft') {
    const url = new URL('https://api.cognitive.microsofttranslator.com/translate?api-version=3.0');
    url.searchParams.set('to', to);
    if (from) url.searchParams.set('from', from);
    const headers = { 'Content-Type':'application/json', 'Ocp-Apim-Subscription-Key':config.msKey };
    if (config.region) headers['Ocp-Apim-Subscription-Region'] = config.region;
    const result = await request(url, {method:'POST',headers, body:JSON.stringify(parts.map(p => ({Text:p.text})))}, signal);
    if (!Array.isArray(result) || result.length !== parts.length) throw Error('翻译行数不符');
    parts.forEach((p,i) => { p.translation = result[i]?.translations?.[0]?.text?.trim().replace(/[\r\n]+/g,' '); });
    return;
  }
  const locale = s => ({'zh-Hans':'zh-CN','zh-Hant':'zh-TW'}[s] || s);
  for (const part of parts) {
    if (part.translation) continue;
    const source = from || (/[ぁ-ヿ]/u.test(part.text) ? 'ja' : /[一-龥]/u.test(part.text) ? 'zh-Hans' : 'en');
    if (source === to) { part.translation = part.text; continue; }
    const chunks = [];
    let chunk = '';
    for (const char of part.text) {
      if (Buffer.byteLength(chunk + char) > 490) { chunks.push(chunk); chunk = ''; }
      chunk += char;
    }
    chunks.push(chunk);
    const translated = [];
    for (const q of chunks) {
      const query = new URLSearchParams({q,langpair:locale(source)+'|'+locale(to)});
      const data = await request('https://api.mymemory.translated.net/get?' + query, {}, signal);
      if (Number(data.responseStatus) !== 200 || data.quotaFinished) {
        const err = new Error('MyMemory');
        err.status = data.quotaFinished ? 403 : Number(data.responseStatus) || 502;
        throw err;
      }
      const text = data.responseData?.translatedText?.trim();
      if (!text) throw Error('缺少译文');
      translated.push(text);
    }
    part.translation = translated.join(' ').replace(/[\r\n]+/g,' ');
  }
}
// One memo per track and language pair. Keep row boundaries and share in-flight requests.
async function translate(parts, config, lang, signal, memo = new Map()) {
  const fresh = [];
  const waiting = [];
  for (const part of parts) {
    if (part.translation) continue;
    let promise = memo.get(part.text);
    if (!promise) {
      promise = new Promise((resolve, reject) => fresh.push({part, resolve, reject}));
      fresh.at(-1).promise = promise;
      memo.set(part.text, promise);
    }
    waiting.push(promise.then(text => { part.translation = text; }));
  }
  const batch = config.translator === 'microsoft' ? fresh.length : 1;
  let failed;
  async function worker() {
    while (fresh.length && !failed) {
      const items = fresh.splice(0, batch);
      try {
        await requestParts(items.map(item => item.part), config, lang, signal);
        for (const item of items) {
          if (!item.part.translation) throw Error('缺少译文');
          item.resolve(item.part.translation);
        }
      } catch (err) {
        failed = err;
        for (const item of items.concat(fresh.splice(0))) {
          if (memo.get(item.part.text) === item.promise) memo.delete(item.part.text);
          item.reject(err);
        }
      }
    }
  }
  // Two scheduler slots, each with at most two independent MyMemory requests.
  const completed = Promise.allSettled(waiting);
  await Promise.all([worker(), worker()]);
  const rejected = (await completed).find(r => r.status === 'rejected');
  if (rejected) throw rejected.reason;
}
module.exports = { translate, language };
