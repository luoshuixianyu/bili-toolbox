'use strict';

// 每个页面维护一套字幕和时钟。只有选中的来源会触发下游事件。
function createSources(output, publish) {
  const sessions = new Map();
  let active = null;
  let locked = null;
  let counter = 0;

  function blank() {
    return {
      set: null, languages: [], lastPushAt: 0, lastEvent: null,
      clock: { t: 0, paused: true, rate: 1, durationMs: 0, seq: 0, receivedAt: 0 }
    };
  }

  function choose() {
    if (locked && sessions.get(locked)?.set) return locked;
    locked = null;
    const current = sessions.get(active);
    const now = Date.now();
    const playing = s => !s.clock.paused && now - s.lastPushAt < 8000;
    if (current?.set && playing(current)) return active;
    const ready = [...sessions.values()].filter(s => s.set);
    return ready.find(playing)?.id ?? (current?.set ? active : ready[0]?.id ?? null);
  }

  function update(id, event) {
    const next = choose();
    const changed = next !== active;
    if (!changed && (!next || id !== next)) return;
    active = next;
    const source = sessions.get(active);
    const { set, clock, languages, lastPushAt, lastEvent } = source || blank();
    Object.assign(output, { sessionId: active, originalSet: set, set, clock, languages, lastPushAt, lastEvent });
    return publish(changed ? (source ? 'subtitle' : 'end') : event);
  }

  function list() {
    return {
      active, locked,
      sources: [...sessions.values()].filter(s => s.set).map(s => ({
        id: s.id, number: s.number, title: s.set.title || s.set.id,
        t: s.clock.t, paused: s.clock.paused
      }))
    };
  }

  async function select(id) {
    if (id !== null && !sessions.get(id)?.set) return null;
    locked = id;
    await update(null);
    return list();
  }

  async function push(msg, set) {
    const id = typeof msg.sessionId === 'string' && msg.sessionId ? msg.sessionId : 'legacy';
    let s = sessions.get(id);
    if (msg.type === 'end') {
      if (sessions.delete(id)) await update(id, 'end');
      return { ok: true };
    }
    if (msg.type === 'clock' && !s?.set) return { ok: true, needsSubtitle: true };
    if (!s) {
      if (sessions.size >= 64) return { ok: false, error: '播放来源数量已达上限' };
      s = { ...blank(), id, number: ++counter };
      sessions.set(id, s);
    }
    if (msg.type === 'languages') s.languages = Array.isArray(msg.languages) ? msg.languages : [];
    if (set) s.set = set;
    const c = msg.clock || (msg.type === 'clock' ? msg : null);
    if (c) {
      s.clock = {
        t: Number(c.t) || 0, paused: Boolean(c.paused), rate: Number(c.rate) || 1,
        durationMs: Number(c.durationMs) || s.clock.durationMs || 0,
        seq: Number(c.seq) || s.clock.seq + 1, receivedAt: Date.now()
      };
    }
    s.lastPushAt = Date.now();
    s.lastEvent = msg.type;
    await update(id, msg.type);
    return { ok: true, source: s };
  }

  // 正常退出由 end 立即清理。为后台标签页的一分钟定时器节流留出余量。
  async function expire(now) {
    for (const [id, s] of sessions) {
      if (now - s.lastPushAt > 90000) sessions.delete(id);
    }
    if (active) await update(null);
  }

  return { push, select, list, expire };
}

module.exports = { createSources };
