'use strict';

/**
 * 端到端自检：核心纯函数 + 网关 HTTP / SSE 契约。
 * 运行：npm test
 * 零依赖，不访问 B 站、不依赖 Folia。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const core = require('../src/core');
const np = require('../src/now-playing');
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

  console.log('\n[2/3] 网关 HTTP 契约');
  config.adapters.console.enabled = false;
  config.adapters.foliaStage.enabled = false; // 本机 Folia 未开启，避免探测等待
  config.adapters.nowPlaying = { enabled: false }; // 测试不占用 9863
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

  const state = await get('/api/state');
  assert.strictEqual(state.lines.length, sample.body.length);
  assert.strictEqual(state.state.t, 4.0);
  console.log('  ✓ GET /api/state（完整快照）');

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
  } else {
    console.log('  - 跳过 WebSocket 冒烟（Node < 22）');
  }

  if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
  await new Promise(r => app.server.close(r));
  console.log(`\n全部通过：${passed} 项断言组 + 端到端 HTTP/SSE 检查\n`);
}

main().catch(e => { console.error('\n自检失败：', e); process.exit(1); });
