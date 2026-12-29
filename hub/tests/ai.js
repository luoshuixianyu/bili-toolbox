'use strict';
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { createServer } = require('../gateway/server');
const { validate } = require('../src/ai/provider');

async function main() {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bili-ai-'));
  const calls = [];
  const httpClient = require('../src/http-client');
  const original = httpClient.request;
  let memoryCalls = 0, modelCalls = 0;
  httpClient.request = async (url, init) => {
    const host = new URL(url).hostname;
    if (host === 'api.cognitive.microsofttranslator.com') {
      assert.equal(init.headers['Ocp-Apim-Subscription-Key'], 'ms-only');
      return Response.json(JSON.parse(init.body).map(({Text}) => ({
        translations: [{text:Text === 'Codex' ? '工具' : Text.startsWith('X') ? 'Test' : '翻译'}]
      })));
    }
    if (host === 'api.mymemory.translated.net') {
      memoryCalls++;
      assert.equal(new URL(url).searchParams.get('langpair'),'en|zh-CN');
      return Response.json({responseStatus:200,responseData:{translatedText:'独立翻译'}});
    }
    assert.equal(host, '127.0.0.1');
    return original(url,init);
  };
  let fail = false;
  let transient = false;
  const model = http.createServer(async (req, res) => {
    modelCalls++;
    let data = '';
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    const input = JSON.parse(body.input ?? body.messages[1].content);
    if (input.transcript) {
      const answer = [body.instructions ?? body.messages[0].content,input.transcript,input.question].join('|');
      return res.end(JSON.stringify(body.input ? { output_text:answer } : {choices:[{message:{content:answer}}]}));
    }
    if (req.url === '/v1/responses') {
      const rows = JSON.parse(body.input).rows.map(r => ({ id: r.id, parts: [{ text: r.text }] }));
      const content = [{ type: 'output_text', text: JSON.stringify({ rows }) }];
      return res.end(JSON.stringify({ output: [{ type: 'reasoning' }, { type: 'message', content }] }));
    }
    const messages = body.messages;
    const { rows } = JSON.parse(messages[1].content);
    calls.push({ rows, prompt: messages[0].content, url: req.url });
    if (transient) { transient = false; res.writeHead(503); return res.end(); }
    if (fail) { res.writeHead(429); return res.end(); }
    if (calls.length <= 2) await wait(350);
    const output = rows.map(({ id, text }) => ({ id, parts: [
      { text: 'Codex' }, { text: text.slice(1) }
    ] }));
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ rows: output }) } }] }));
  });
  const app = createServer({ adapters: { console: { enabled: false } } }, { noFolia: true, aiDir: dir });
  try {
    for (const server of [model, app.server]) {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
    }
    const base = 'http://127.0.0.1:' + app.server.address().port;
    const api = async (route, body) => {
      const r = await fetch(base + route, { method: body ? 'POST' : 'GET',
        headers: { 'X-Toolbox-AI': '1', 'Content-Type': 'application/json', Origin: 'chrome-extension://' + 'a'.repeat(32) },
        body: JSON.stringify(body) });
      assert.equal(r.status, 200);
      return r.json();
    };
    const until = async fn => {
      for (let i = 0; i < 150; i++) { if (await fn()) return; await wait(15); }
      throw new Error('Timed out');
    };
    assert(!app.host.adapters.some(a => a.enabled));
    const broken = http.createServer((_req,res) => {
      res.writeHead(200, {'Content-Length':'200'});
      res.write('partial');
      setImmediate(() => res.destroy());
    });
    broken.listen(0,'127.0.0.1');
    await once(broken,'listening');
    try {
      await assert.rejects(original('http://127.0.0.1:'+broken.address().port,{signal:AbortSignal.timeout(2000)}));
    } finally { broken.close(); }
    const initial = await api('/api/ai');
    for (const key of ['enabled','correct','segment','translate']) assert.equal(initial.options[key],false);
    assert.equal(Object.keys(initial.prompts).length,11);
    const options = { translator:'microsoft',msKey:'ms-only',target:'English',correctPrompt:'修正专有名词',url: 'http://127.0.0.1:' + model.address().port + '/v1', model: 'test', enabled: true,
      segment: true, translate: true, correct: true, key: 'test-only', glossary: 'Codex', prompt: 'simple English' };
    const save = async changes => api('/api/ai', { action: 'save',
      configVersion: (await api('/api/ai')).configVersion, options: { ...options, ...changes } });
    const reply = await save({});
    assert(!JSON.stringify(reply).includes('test-only'));
    assert(!JSON.stringify(reply).includes('ms-only'));
    assert.equal(reply.hasMsKey,true);
    const quick = (status, options) => api('/api/ai', { action:'quick', configVersion:status.configVersion, options });
    const disabled = await quick(reply,{enabled:false});
    assert.equal(disabled.options.enabled,false);
    assert.equal(disabled.options.translate,true);
    assert.equal(disabled.options.correctPrompt,options.correctPrompt);
    assert(disabled.hasKey && disabled.hasMsKey);
    const stale = await fetch(base+'/api/ai',{method:'POST',headers:{'X-Toolbox-AI':'1','Content-Type':'application/json'},
      body:JSON.stringify({action:'save',configVersion:reply.configVersion,options})});
    assert.equal(stale.status,400);
    assert.equal((await api('/api/ai')).options.enabled,false);
    await quick(disabled,{enabled:true});
    assert.equal((await api('/api/ai')).options.enabled,true);
    const payload = { videoId: 'test', body: Array.from({ length: 22 }, (_, i) =>
      ({ from: i * 4, to: i * 4 + 4, content: 'X sample ' + i })) };
    const doc = sessionId => app.handlePush({ sessionId, type: 'subtitle', payload, clock: { t: 8, paused: false } });
    await doc('A');
    await until(() => calls.length);
    assert.equal(calls[0].rows[0].id, 2);
    assert.equal(calls[0].url, '/v1/chat/completions');
    assert(calls[0].prompt.includes('simple English'));
    assert(calls[0].prompt.includes('修正专有名词'));
    assert(!calls[0].prompt.includes('translation'));
    assert.equal((await api('/api/now')).line.text, 'X sample 2');
    await app.handlePush({ type: 'clock', sessionId: 'A', clock: { t: 68, paused: false } });
    await until(() => calls.length >= 2);
    await until(() => calls.some(c => c.rows[0].id === 17));
    await until(async () => (await api('/api/ai')).done === 22);
    const now = await api('/api/now');
    assert.equal(now.t, 68);
    assert.equal(now.line.text, 'Codex');
    assert.equal(now.translation, '工具');
    const state = await api('/api/state');
    assert.equal(state.translationLines.length, 44);
    const np = require('../src/now-playing').buildSubtitleEvents(state, {t:68})[1].data;
    assert(np.lrc.includes('[01:08.00]Codex'));
    assert(np.translatedLyric.includes('[01:08.00]工具'));
    const cap = require('../src/player-cap').buildAllLyrics(state, {t:68});
    assert.equal(cap.data.lyrics[34].play_time,68);
    assert.equal(cap.data.lyrics[34].sub_text,'工具');
    assert.equal(state.lines[34].original, 'X sample 17');
    assert.equal(state.lines[35].to, 72);
    assert.equal((await api('/v1/lyric')).lines[34].translation, '工具');
    await until(() => fs.readdirSync(path.join(dir,'cache')).some(f => {
      try { return JSON.parse(fs.readFileSync(path.join(dir,'cache',f))).length === 22; } catch { return false; }
    }));
    const count = calls.length;
    await doc('B');
    await api('/api/sources', { id: 'B' });
    await until(async () => (await api('/api/ai')).done === 22);
    assert.equal(calls.length, count);
    await save({ enabled: false, translate:false });
    assert.equal((await api('/api/now')).line.text, 'X sample 2');
    const transcript = '[00:01] 第一行\\n[02:14] 最后一行';
    const summary = await api('/api/ai',{action:'assist',mode:'summary',transcript});
    assert.equal(summary.answer,initial.prompts.summaryPrompt+'|'+transcript+'|');
    assert.equal((await api('/api/ai')).options.enabled,false);
    await save({enabled:false,translate:false,url:options.url+'/responses/',questionPrompt:'仅按字幕回答'});
    const question = await api('/api/ai',{action:'assist',mode:'question',transcript,question:'最后说什么？'});
    assert.equal(question.answer,'仅按字幕回答|'+transcript+'|最后说什么？');
    assert.equal((await api('/api/now')).line.text,'X sample 2');
    await save({ url: options.url + '/responses/' });
    await until(async () => (await api('/api/now')).translation === 'Test');
    const prior = modelCalls;
    await save({ target: 'French' });
    await until(async () => (await api('/api/ai')).done === 22);
    assert.equal(modelCalls, prior);
    assert.equal((await api('/api/ai')).metrics.editHits,22);
    transient = true;
    await quick(await api('/api/ai'),{correctionMode:'lyrics'});
    await until(async () => (await api('/api/ai')).done === 22);
    const metrics = (await api('/api/ai')).metrics;
    assert.equal(metrics.peak, 2);
    assert(metrics.retries >= 1);
    assert.equal(metrics.cached, 0);
    assert(calls.at(-1).prompt.includes(initial.prompts.lyricsPrompt));
    assert(!calls.at(-1).prompt.includes(options.correctPrompt));
    assert.equal(metrics.changed,22);
    fail = true;
    await save({ target: 'ja', correctPrompt:'force new model request' });
    await until(async () => (await api('/api/ai')).error === 'HTTP 429');
    assert.equal((await api('/api/now')).line.text, 'X sample 2');
    const before = modelCalls;
    await save({enabled:false,correct:false,segment:false,translator:'mymemory',sourceLang:'en',target:'zh-CN',model:''});
    await until(async () => (await api('/api/ai')).done === 22);
    assert.equal((await api('/api/now')).translation, '独立翻译');
    assert.equal(modelCalls,before);
    assert.equal(memoryCalls,22);
    const { translate } = require('../src/ai/translate');
    const memo = new Map();
    const parts = ['repeat','unique','repeat','repeat'].map(text=>({text}));
    const cfg = {translator:'mymemory',sourceLang:'en',target:'zh-CN'};
    await Promise.all([translate(parts.slice(0,2),cfg,'en',undefined,memo),
      translate(parts.slice(2),cfg,'en',undefined,memo)]);
    assert.equal(memoryCalls,24);
    assert(parts.every(p=>p.translation==='独立翻译'));
    assert(!validate({ parts: [{ text: 'rewrite' }] }, 'original', { correct: false }));
    const denied = await fetch(base + '/api/ai', { headers: { Origin: 'https://example.org','X-Toolbox-AI':'1' } });
    assert.equal(denied.status, 403);
    console.log('AI integration passed');
  } finally {
    httpClient.request = original;
    app.server.close();
    model.close();
    await app.host.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
