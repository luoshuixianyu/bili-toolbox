'use strict';

/**
 * 端到端自检：核心纯函数 + 网关 HTTP / SSE 契约。
 * 运行：npm test
 * 零依赖，不访问 B 站、不依赖 Folia。
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const core = require('../src/core');
const np = require('../src/now-playing');
const pc = require('../src/player-cap');
const sm = require('../src/stage-media');
const sw = require('../src/silence-wav');
const { createServer } = require('../gateway/server');

const ROOT = path.resolve(__dirname, '..');
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const sample = JSON.parse(fs.readFileSync(path.join(ROOT, 'samples', 'demo.json'), 'utf8'));

let passed = 0;
function ok(name, fn) {
  fn();
  passed++;
  console.log('  ✓ ' + name);
}

async function main() {
  console.log('\n[1/3] 核心纯函数');
  const set = core.normalizeSubtitle(sample);
  ok('归一化行数与 id', () => {
    assert.strictEqual(set.lines.length, sample.body.length);
    assert.strictEqual(set.id, sample.videoId);
    assert.strictEqual(set.lang, sample.lang);
    assert.strictEqual(set.ai, true);
  });
  ok('按 from 升序', () => {
    for (let i = 1; i < set.lines.length; i++) assert.ok(set.lines[i].from >= set.lines[i - 1].from);
  });
  ok('二分命中 / 句间空档', () => {
    assert.strictEqual(core.findLineIndex(set.lines, 1.0), 0);
    assert.strictEqual(core.findLineIndex(set.lines, 4.0), 1);
    assert.strictEqual(core.findLineIndex(set.lines, 3.25), -1);
    assert.strictEqual(core.findLineIndex([], 1), -1);
  });
  ok('展示索引：空档 / 首尾', () => {
    assert.strictEqual(core.findDisplayLineIndex(set.lines, 3.25), 0);
    assert.strictEqual(core.findDisplayLineIndex(set.lines, 0), -1);
    assert.strictEqual(core.findDisplayLineIndex(set.lines, 9999), set.lines.length - 1);
    assert.strictEqual(core.findDisplayLineIndex([], 1), -1);
  });
  ok('buildSnapshot holdGaps', () => {
    const base = { t: 3.25, paused: false, rate: 1, durationMs: 42000 };
    assert.strictEqual(core.buildSnapshot(set, base).index, -1);
    const held = core.buildSnapshot(set, base, undefined, { holdGaps: true });
    assert.strictEqual(held.index, 0);
    assert.strictEqual(held.line.text, '字幕桥接已启动');
  });
  ok('LRC 时间戳格式', () => {
    const lrc = core.toLrc(set.lines);
    assert.ok(lrc.startsWith('[00:00.50]字幕桥接已启动'));
    assert.ok(lrc.indexOf('[00:03.40]') > 0);
  });
  ok('v1/lyric 兼容结构', () => {
    const v1 = core.buildV1Lyric(set);
    assert.strictEqual(v1.offset, 0);
    assert.strictEqual(v1.clipStartMs, 0);
    assert.strictEqual(v1.wordByWord, false);
    assert.strictEqual(v1.lines.length, set.lines.length);
    assert.ok(v1.lines[0].words.length > 0, '逐字时间应由 Folia 语义合成');
    assert.strictEqual(v1.title, set.title);
    assert.strictEqual(core.buildV1Lyric(null), null);
  });
  ok('快照字段齐全', () => {
    const s = core.buildSnapshot(set, { t: 4.0, paused: false, rate: 1, durationMs: 42000, seq: 1 });
    assert.strictEqual(s.index, 1);
    assert.strictEqual(s.line.text, '从 B 站页面读取字幕列表');
    assert.ok(s.prev && s.next);
    assert.strictEqual(s.durationMs, 42000);
  });
  ok('Now Playing 握手与帧编码', () => {
    assert.strictEqual(np.acceptKey('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
    assert.deepStrictEqual([...np.encodeTextFrame('hi')], [0x81, 0x02, 0x68, 0x69]);
    const f126 = np.encodeTextFrame('x'.repeat(126));
    assert.strictEqual(f126[0], 0x81);
    assert.strictEqual(f126[1], 126);
    assert.strictEqual(f126.readUInt16BE(2), 126);
    const f64k = np.encodeTextFrame('x'.repeat(70000));
    assert.strictEqual(f64k[1], 127);
    assert.strictEqual(f64k.readBigUInt64BE(2), 70000n);
  });
  ok('Now Playing 帧解码（带掩码 ping 与半包）', () => {
    const mask = Buffer.from([1, 2, 3, 4]);
    const payload = Buffer.from('hi');
    const masked = Buffer.from(payload.map((b, i) => b ^ mask[i & 3]));
    const frame = Buffer.concat([Buffer.from([0x89, 0x80 | payload.length]), mask, masked]);
    const parsed = np.decodeFrames(frame);
    assert.strictEqual(parsed.frames.length, 1);
    assert.strictEqual(parsed.frames[0].opcode, 9);
    assert.strictEqual(parsed.frames[0].payload.toString(), 'hi');
    const half = np.decodeFrames(frame.subarray(0, 3));
    assert.strictEqual(half.frames.length, 0);
    assert.strictEqual(half.rest.length, 3);
  });
  ok('Now Playing 字幕事件与单位', () => {
    const events = np.buildSubtitleEvents(set, { t: 4, paused: false, durationMs: 42000 });
    assert.deepStrictEqual(events.map(e => e.event), ['Track', 'Lyric', 'PlayerPauseState', 'PlayerProgress']);
    assert.strictEqual(events[0].data.duration, 42000);
    assert.strictEqual(events[2].data.seekbarCurrentPosition, 4);
    assert.strictEqual(events[3].data.progress, 4000);
    assert.ok(events[1].data.lrc.startsWith('[00:00.50]'));
    assert.strictEqual(events[1].data.hasKaraokeLyric, false);
    assert.strictEqual(np.buildTrackEvent(set, 8000).data.duration, 8);
    assert.strictEqual(np.buildPauseEvent({ t: 4, paused: true, durationMs: 0 }).data.seekbarCurrentPosition, 4000);
    const cleared = np.buildClearEvents();
    assert.strictEqual(cleared[0].data, null);
    assert.strictEqual(cleared[1].data, null);
  });
  ok('Now Playing 时钟事件', () => {
    const base = { t: null, paused: null, durationMs: 42000, lastProgressAt: 0 };
    const first = np.buildClockEvents(base, { t: 2, paused: false, durationMs: 42000 }, 1000, 1000);
    assert.deepStrictEqual(first.events.map(e => e.event), ['PlayerProgress']);
    const throttled = np.buildClockEvents(first.state, { t: 2.2, paused: false, durationMs: 42000 }, 1500, 1000);
    assert.strictEqual(throttled.events.length, 0);
    const due = np.buildClockEvents(first.state, { t: 3.0, paused: false, durationMs: 42000 }, 2200, 1000);
    assert.deepStrictEqual(due.events.map(e => e.event), ['PlayerProgress']);
    const paused = np.buildClockEvents(due.state, { t: 3.0, paused: true, durationMs: 42000 }, 2300, 1000);
    assert.deepStrictEqual(paused.events.map(e => e.event), ['PlayerPauseState', 'PlayerProgress']);
    const seek = np.buildClockEvents(paused.state, { t: 30, paused: true, durationMs: 42000 }, 2400, 1000);
    assert.deepStrictEqual(seek.events.map(e => e.event), ['PlayerProgressReplay', 'PlayerProgress']);
  });
  ok('PlayerCap 事件与单位', () => {
    const song = pc.buildSongInfo(set);
    assert.strictEqual(song.type, 'song_info_update');
    assert.strictEqual(song.data.name, set.title);
    const all = pc.buildAllLyrics(set, { t: 4, paused: false, durationMs: 42000 });
    assert.strictEqual(all.type, 'all_lyrics');
    assert.strictEqual(all.data.count, set.lines.length);
    assert.strictEqual(all.data.duration, 42);
    assert.strictEqual(all.data.position, 4);
    assert.strictEqual(all.data.lyrics[0].play_time, 0.5);
    assert.strictEqual(all.data.lyrics[0].text, '字幕桥接已启动');
    assert.deepStrictEqual(pc.buildLyricUpdate({ t: 12.5 }), { type: 'lyric_update', data: { position: 12.5 } });
    assert.strictEqual(pc.buildPause({ t: 3 }).type, 'playback_pause');
    assert.strictEqual(pc.buildResume({ t: 3 }).data.position, 3);
    assert.deepStrictEqual(pc.buildClearEvents().map(e => e.type), ['lyric_idle', 'player_clear']);
    const events = pc.buildSubtitleEvents(set, { t: 5, paused: false, durationMs: 42000 }).map(e => e.type);
    assert.deepStrictEqual(events, ['song_info_update', 'all_lyrics', 'playback_resume', 'lyric_update']);
  });
  ok('PlayerCap 时钟事件', () => {
    const prev = { t: null, paused: null, lastUpdateAt: 0 };
    const first = pc.buildClockEvents(prev, { t: 2, paused: false }, 1000, 1000);
    assert.deepStrictEqual(first.events.map(e => e.type), ['lyric_update']);
    const throttled = pc.buildClockEvents(first.state, { t: 2.2, paused: false }, 1500, 1000);
    assert.strictEqual(throttled.events.length, 0);
    const due = pc.buildClockEvents(first.state, { t: 3.0, paused: false }, 2200, 1000);
    assert.deepStrictEqual(due.events.map(e => e.type), ['lyric_update']);
    const paused = pc.buildClockEvents(due.state, { t: 3.0, paused: true }, 2300, 1000);
    assert.deepStrictEqual(paused.events.map(e => e.type), ['playback_pause', 'lyric_update']);
    const seek = pc.buildClockEvents(paused.state, { t: 30, paused: true }, 2400, 1000);
    assert.deepStrictEqual(seek.events.map(e => e.type), ['lyric_update']);
    assert.strictEqual(seek.events[0].data.position, 30);
  });
  ok('静音 WAV：头与时长', () => {
    const buf = sw.buildSilenceWav(2000);
    assert.strictEqual(buf.length, 44 + 16000);
    assert.strictEqual(buf.toString('ascii', 0, 4), 'RIFF');
    assert.strictEqual(buf.toString('ascii', 8, 12), 'WAVE');
    assert.strictEqual(buf.readUInt16LE(22), 1, '单声道');
    assert.strictEqual(buf.readUInt32LE(24), sw.SAMPLE_RATE);
    assert.strictEqual(buf.readUInt16LE(34), 8, '8-bit');
    assert.strictEqual(buf.readUInt32LE(40), 16000, 'data 长度');
    assert.strictEqual(buf[44], 0x80, '静音样本 0x80');
    assert.strictEqual(sw.normalizeDurationMs(0), 1000);
    assert.strictEqual(sw.normalizeDurationMs(999999999), 4 * 60 * 60 * 1000);
  });
  ok('静音 WAV：Range 解析', () => {
    assert.deepStrictEqual(sw.parseRange('bytes=0-99', 1000), { start: 0, end: 99 });
    assert.deepStrictEqual(sw.parseRange('bytes=900-', 1000), { start: 900, end: 999 });
    assert.deepStrictEqual(sw.parseRange('bytes=-100', 1000), { start: 900, end: 999 });
    assert.strictEqual(sw.parseRange('bytes=1000-', 1000), null);
    assert.strictEqual(sw.parseRange('items=0-1', 1000), null);
  });
  ok('Stage 媒体会话请求体', () => {
    const body = sm.buildSessionBody(set, { t: 4, paused: false, durationMs: 42000 }, 'http://127.0.0.1:17860/');
    assert.strictEqual(body.audioUrl, 'http://127.0.0.1:17860/stage-silence.wav?ms=42000');
    assert.strictEqual(body.durationMs, 42000);
    assert.strictEqual(body.lyricsFormat, 'lrc');
    assert.ok(body.lyricsText.startsWith('[00:00.50]'));
    assert.strictEqual(body.title, set.title);
  });
  ok('Stage 双语保留每句起止时间，英文译文不作为罗马音', () => {
    const pair = { from: 15.25, to: 18.1, text: '现在开始', translation: 'Let us begin' };
    const body = sm.buildSessionBody({ lines: [pair] }, { durationMs: 42000 });
    const doc = JSON.parse(body.lyricsText);
    assert.equal(doc.format, 'folia-lyricdata');
    assert.equal(doc.version, 1);
    const line = doc.lyrics.lines[0];
    assert.equal(line.fullText, pair.text);
    assert.equal(line.translation, pair.translation);
    assert.equal(line.startTime, pair.from);
    assert.equal(line.endTime, pair.to);
    assert.equal(line.words[0].text, pair.text);
    assert.ok(body.audioUrl.endsWith('ms=42000'));
  });
  ok('Stage 媒体控制决策', () => {
    const first = sm.decideControl({ t: null, paused: null }, { t: 2, paused: false });
    assert.strictEqual(first.events.length, 0);
    const seek = sm.decideControl(first.state, { t: 30, paused: false });
    assert.deepStrictEqual(seek.events, [{ action: 'seek', positionMs: 30000 }]);
    const pause = sm.decideControl(seek.state, { t: 31, paused: true });
    assert.deepStrictEqual(pause.events, [{ action: 'pause' }]);
    const resume = sm.decideControl(pause.state, { t: 31, paused: false });
    assert.deepStrictEqual(resume.events, [{ action: 'resume' }, { action: 'seek', positionMs: 31000 }]);
  });

  console.log('\n[2/3] 网关 HTTP 契约');
  config.adapters.console.enabled = false;
  config.adapters.foliaStage.enabled = false; // 本机 Folia 未开启，避免探测等待
  config.adapters.nowPlaying = { enabled: false }; // 测试不占用 9863
  config.adapters.playerCap = { enabled: false }; // 测试不占用 8765
  config.adapters.stageMedia = { enabled: false }; // 测试不访问 Folia
  config.adapters.webhook.enabled = false;
  const app = createServer(config, {});
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.server.address().port;

  const post = (obj) => fetch(base + '/api/push', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj)
  }).then(r => r.json());
  const get = (p) => fetch(base + p).then(r => r.json());

  const rLang = await post({ type: 'languages', languages: sample.languages });
  ok('POST /api/push languages', () => assert.strictEqual(rLang.count, sample.languages.length));

  const rSub = await post({ type: 'subtitle', payload: sample });
  assert.strictEqual(rSub.ok, true, JSON.stringify(rSub));
  assert.strictEqual(rSub.lines, sample.body.length);
  console.log('  ✓ POST /api/push subtitle');

  const rClock = await post({ type: 'clock', clock: { t: 4.0, paused: false, rate: 1, durationMs: 42000, seq: 7 } });
  assert.strictEqual(rClock.ok, true);
  assert.strictEqual(rClock.index, 1, '00:04.0 应命中第 2 行');
  console.log('  ✓ POST /api/push clock → 时间轴命中');

  const v1 = await get('/v1/lyric');
  assert.ok(v1 && v1.lines.length === sample.body.length);
  assert.strictEqual(v1.wordByWord, false);
  console.log('  ✓ GET /v1/lyric（Folia 只读形状）');

  const lrc = await fetch(base + '/lrc').then(r => r.text());
  assert.ok(lrc.startsWith('[00:00.50]'));
  console.log('  ✓ GET /lrc（LRC 导出）');

  const wav = await fetch(base + '/stage-silence.wav?ms=2000');
  assert.strictEqual(wav.status, 200);
  assert.ok((wav.headers.get('content-type') || '').indexOf('audio/wav') >= 0);
  assert.strictEqual(Number(wav.headers.get('content-length')), 16044);
  assert.strictEqual((await wav.arrayBuffer()).byteLength, 16044);
  const wavRange = await fetch(base + '/stage-silence.wav?ms=2000', { headers: { Range: 'bytes=0-99' } });
  assert.strictEqual(wavRange.status, 206);
  assert.strictEqual(wavRange.headers.get('content-range'), 'bytes 0-99/16044');
  assert.strictEqual((await wavRange.arrayBuffer()).byteLength, 100);
  const wavHead = await fetch(base + '/stage-silence.wav?ms=2000', { method: 'HEAD' });
  assert.strictEqual(wavHead.status, 200);
  assert.strictEqual(Number(wavHead.headers.get('content-length')), 16044);
  console.log('  ✓ GET/HEAD /stage-silence.wav（200 / 206 / Range）');

  const state = await get('/api/state');
  assert.strictEqual(state.lines.length, sample.body.length);
  assert.strictEqual(state.state.t, 4.0);
  console.log('  ✓ GET /api/state（完整快照）');

  const now = await get('/api/now');
  assert.strictEqual(now.hasSubtitle, true);
  assert.strictEqual(now.line.text, '从 B 站页面读取字幕列表');
  assert.strictEqual(now.prev, '字幕桥接已启动');
  assert.ok(typeof now.serverTime === 'number');
  assert.strictEqual(now.windowSeq, 0);
  console.log('  ✓ GET /api/now（托盘歌词窗轻量快照）');

  const winRes = await fetch(base + '/api/lyric-window', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'show' }),
  });
  const win = await winRes.json();
  assert.strictEqual(win.ok, true);
  assert.strictEqual(win.seq, 1);
  const now2 = await get('/api/now');
  assert.strictEqual(now2.windowSeq, 1);
  assert.strictEqual(now2.windowAction, 'show');
  console.log('  ✓ POST /api/lyric-window → /api/now 唤醒序列');

  const health = await get('/api/health');
  assert.strictEqual(health.ok, true);
  assert.ok(Array.isArray(health.adapters));
  console.log('  ✓ GET /api/health（适配器状态）');

  const preflight = await fetch(base + '/api/push', { method: 'OPTIONS' });
  assert.strictEqual(preflight.status, 204);
  console.log('  ✓ OPTIONS 预检（CORS）');

  const missing = await fetch(base + '/nope');
  assert.strictEqual(missing.status, 404);
  console.log('  ✓ 未知路径 404');

  console.log('\n[2.5/3] Stage 媒体适配器（假 Stage API）');
  const seen = [];
  const fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/stage/player/time') res.end(JSON.stringify({ positionMs: 6000, durationMs: 42000 }));
      else res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  const fakeBase = `http://127.0.0.1:${fake.address().port}`;
  const sma = sm.createStageMediaAdapter(
    { enabled: true, autoDiscover: false, baseUrl: fakeBase, token: 't', publicBase: 'http://127.0.0.1:17860' },
    () => {}
  );
  sma.onSubtitle(set, { t: 5, paused: false, durationMs: 42000 });
  await new Promise(r => setTimeout(r, 150));
  sma.onClock({ t: 6, paused: false, durationMs: 42000 });
  sma.onClock({ t: 20, paused: false, durationMs: 42000 });
  sma.onClock({ t: 20, paused: true, durationMs: 42000 });
  await new Promise(r => setTimeout(r, 150));
  assert.ok(seen.some(r => r.method === 'POST' && r.url === '/stage/session'
    && r.body.audioUrl === 'http://127.0.0.1:17860/stage-silence.wav?ms=42000'
    && r.body.lyricsFormat === 'lrc' && r.body.lyricsText.startsWith('[00:00.50]')), '应推送媒体会话');
  assert.ok(seen.some(r => r.method === 'POST' && r.url === '/stage/player/control'
    && r.body.action === 'seek' && r.body.positionMs === 20000), 'seek 应对齐到 20s');
  assert.ok(seen.some(r => r.method === 'POST' && r.url === '/stage/player/control'
    && r.body.action === 'pause'), '暂停应下发 pause');
  assert.ok(seen.some(r => r.method === 'GET' && r.url === '/stage/player/time'), '应读取播放器时间');
  const translated = { ...set, lines: set.lines.map(l => ({...l, translation:'Translation'})),
    translationLines: set.lines.map(l => ({from:l.from, text:'Translation'})) };
  sma.refreshLyrics(translated);
  sma.refreshLyrics(translated);
  sma.onClock({t:27, paused:true, durationMs:42000});
  await new Promise(r => setTimeout(r, 2200));
  const sessions = seen.filter(r => r.url === '/stage/session');
  assert.equal(sessions.length, 2);
  assert.equal(JSON.parse(sessions[1].body.lyricsText).lyrics.lines[0].translation, 'Translation');
  const replay = seen.slice(seen.indexOf(sessions[1])+1);
  assert.ok(replay.some(r => r.body?.positionMs === 27000));
  assert.ok(replay.some(r => r.body?.action === 'pause'));
  sma.refreshLyrics(set);
  sma.onEnd();
  await new Promise(r => setTimeout(r, 100));
  assert.ok(seen.some(r => r.method === 'DELETE' && r.url === '/stage/state'), '结束应清理 Stage 状态');
  sma.close();
  // 模拟用户从 PlayerCap 切回 Stage。Folia 只在 Stage 启用后写出连接文件。
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'stage-switch-'));
  const connectionFile = path.join(dir, 'connection.json');
  const switched = sm.createStageMediaAdapter({enabled:true, autoDiscover:false, connectionFile,
    baseUrl:fakeBase, publicBase:'http://127.0.0.1:17860'}, () => {});
  try {
    seen.length = 0;
    switched.onSubtitle(set, {t:8, paused:true, durationMs:42000});
    switched.refreshLyrics(translated);
    await new Promise(r => setTimeout(r, 150));
    assert.equal(seen.length, 0);
    fs.writeFileSync(connectionFile, JSON.stringify({token:'test', baseUrl:fakeBase}));
    switched.onClock({t:35, paused:true, durationMs:42000});
    await new Promise(r => setTimeout(r, 3000));
    const calls = seen.filter(r => r.url === '/stage/session');
    assert.equal(calls.length, 1);
    assert.equal(JSON.parse(calls[0].body.lyricsText).lyrics.lines[0].translation, 'Translation');
    assert.ok(seen.some(r => r.body?.positionMs === 35000));
    assert.ok(seen.some(r => r.body?.action === 'pause'));
  } finally {
    switched.close();
    fs.rmSync(dir, {recursive:true, force:true});
  }
  await new Promise(r => fake.close(r));
  console.log('  ✓ stageMedia 会话语义（session / seek / pause / time / delete）');

  console.log('\n[3/3] SSE 与清场');
  const ctrl = new AbortController();
  const sse = await fetch(base + '/events', { signal: ctrl.signal });
  assert.strictEqual(sse.status, 200);
  assert.ok((sse.headers.get('content-type') || '').indexOf('text/event-stream') >= 0);
  const reader = sse.body.getReader();
  const chunk = new TextDecoder().decode((await reader.read()).value || new Uint8Array());
  assert.ok(chunk.indexOf('event: state') >= 0, '首个事件应为 state');
  assert.ok(chunk.indexOf('"hasSubtitle":true') >= 0, 'state 应携带当前字幕');
  console.log('  ✓ GET /events（SSE 首帧携带当前状态）');
  ctrl.abort();

  await post({ type: 'end' });
  const afterEnd = await get('/v1/lyric');
  assert.strictEqual(afterEnd, null, '清场后应返回 JSON null');
  const health2 = await get('/api/health');
  assert.strictEqual(health2.hasSubtitle, false);
  console.log('  ✓ POST /api/push end → /v1/lyric 返回 null');

  const select = (id) => fetch(base + '/api/sources', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id })
  });
  const doc = (sessionId, t) => post({ sessionId, type: 'subtitle', payload: { ...sample, title: sessionId }, clock: { t, paused: false } });
  const tick = (sessionId, t, paused = false) => post({ sessionId, type: 'clock', clock: { t, paused } });
  const end = (sessionId) => post({ sessionId, type: 'end' });
  await doc('A', 1);
  await doc('B', 4);
  await post({ type: 'languages', sessionId: 'B', languages: ['en'] });
  await tick('A', 1.5);
  await tick('B', 5);
  assert.strictEqual((await get('/api/now')).t, 1.5);
  assert.deepStrictEqual(app.state.languages, []);
  await tick('A', 2, true);
  assert.strictEqual((await get('/api/now')).title, 'B');
  assert.deepStrictEqual(app.state.languages, ['en']);
  assert.strictEqual((await select('A')).status, 200);
  await tick('B', 6);
  assert.strictEqual((await get('/api/now')).t, 2);
  await end('B');
  assert.strictEqual((await get('/api/sources')).locked, 'A');
  await doc('B', 8);
  await select(null);
  assert.strictEqual((await get('/api/now')).t, 8);
  await select('B');
  await end('B');
  assert.strictEqual((await get('/api/sources')).locked, null);
  assert.strictEqual((await get('/api/now')).title, 'A');
  assert.strictEqual((await select('B')).status, 404);
  assert.strictEqual((await tick('B', 9)).needsSubtitle, true);
  assert.strictEqual((await get('/api/sources')).sources.length, 1);
  await end('A');
  assert.strictEqual((await get('/api/now')).hasSubtitle, false);
  console.log('  ✓ 多来源独立进度、自动接管、锁定、关闭和迟到时钟');

  // 同一份视频和标题来自不同页面，连续交错上报也不能混用进度。
  const { createSources } = require('../gateway/sources');
  const output = {};
  const events = [];
  const manager = createSources(output, event => events.push([event, output.clock.t]));
  const send = (sessionId, t, type = 'clock') => manager.push({
    sessionId, type, clock: { t, paused: false }
  }, type === 'subtitle' ? set : null);
  await send('first', 1, 'subtitle');
  await send('second', 100, 'subtitle');
  await send('third', 200, 'subtitle');
  for (let i = 1; i <= 100; i++) {
    await Promise.all([send('second', 100 + i / 10), send('first', i / 10), send('third', 200 + i / 10)]);
  }
  assert.strictEqual(events.length, 101);
  assert(events.every(([, t]) => t <= 10));
  await manager.select('third');
  assert.strictEqual(output.clock.t, 210);
  await manager.expire(Date.now() + 91000);
  assert.deepStrictEqual(manager.list(), { active: null, locked: null, sources: [] });
  assert.strictEqual(events.at(-1)[0], 'end');
  console.log('  ✓ 同一视频三路并发、300 次交错推送和断线过期清理');

  if (typeof WebSocket === 'function') {
    const srv = np.createNowPlayingServer({ host: '127.0.0.1', port: 0 }, () => {});
    assert.strictEqual(await srv.start(), true);
    const url = `ws://127.0.0.1:${srv.status().port}${np.WS_PATH}`;
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error('WebSocket 连接失败'));
    });
    const got = new Promise((resolve) => { ws.onmessage = (e) => resolve(JSON.parse(e.data)); });
    srv.broadcast('Track', { title: '测试', author: 'x' });
    const msg = await got;
    assert.strictEqual(msg.event, 'Track');
    assert.strictEqual(msg.data.title, '测试');
    ws.close();
    await srv.close();
    console.log('  ✓ Now Playing WebSocket 冒烟');

    const cap = pc.createPlayerCapServer({ host: '127.0.0.1', port: 0 }, () => {});
    assert.strictEqual(await cap.start(), true);
    const capBase = `http://127.0.0.1:${cap.status().port}`;
    const capStatus = await (await fetch(capBase + '/service-status')).json();
    assert.ok(Array.isArray(capStatus.data.player_support));
    for (const pathname of ['/ws', '/bili-toolbox/ws']) {
      const cws = new WebSocket(`ws://127.0.0.1:${cap.status().port}${pathname}`);
      await new Promise((resolve, reject) => {
        cws.onopen = resolve;
        cws.onerror = () => reject(new Error('PlayerCap WebSocket 连接失败'));
      });
      const cgot = new Promise((resolve) => { cws.onmessage = (e) => resolve(JSON.parse(e.data)); });
      cap.broadcast({ type: 'song_info_update', data: { name: '测试' } });
      const cmsg = await cgot;
      assert.strictEqual(cmsg.type, 'song_info_update');
      cws.close();
    }
    await cap.close();
    console.log('  ✓ PlayerCap /service-status 与 WebSocket 冒烟');
  } else {
    console.log('  - 跳过 WebSocket 冒烟（Node < 22）');
  }

  if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
  await new Promise(r => app.server.close(r));
  console.log(`\n全部通过：${passed} 项断言组 + 端到端 HTTP/SSE 检查\n`);
}

main().catch(e => { console.error('\n自检失败：', e); process.exit(1); });
