/**
 * 推送客户端：把 doc / clock / end 帧发给桥接后端。
 * 后端为本工作区的 `bilibili-lyrics-bridge` 网关（协议帧与其 /api/push 兼容）。
 */
import type { LyricDoc } from '../lyric/types';
import type { PlaybackClock } from '../lyric/timeline';
import type { MediaIdentity } from '../capture/raw-signal';

export interface PushClientOptions {
  endpoint: string;
  token?: string;
  sessionId: string;
  timeoutMs?: number;
}

export interface PushResult {
  ok: boolean;
  status?: number;
  needsSubtitle?: boolean;
  error?: string;
}

export class PushClient {
  private readonly base: string;
  private readonly timeoutMs: number;

  constructor(private readonly opts: PushClientOptions) {
    this.base = opts.endpoint.replace(/\/+$/, '');
    this.timeoutMs = opts.timeoutMs ?? 3000;
  }

  get enabled(): boolean {
    return Boolean(this.base);
  }

  async send(payload: Record<string, unknown>): Promise<PushResult> {
    if (!this.base) return { ok: false, error: '未配置后端地址' };
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.opts.token) headers['X-Bridge-Token'] = this.opts.token;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const res = await fetch(`${this.base}/api/push`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...payload, sessionId: this.opts.sessionId }),
        signal: ctrl.signal,
        keepalive: payload.type === 'end',
      });
      if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
      const needsSubtitle = payload.type === 'clock' && (await res.json().catch(() => null))?.needsSubtitle === true;
      return { ok: true, status: res.status, needsSubtitle };
    } catch (e) {
      return { ok: false, error: e instanceof Error && e.name === 'AbortError' ? '超时' : String(e) };
    } finally {
      clearTimeout(timer);
    }
  }

  pushLanguages(tracks: unknown[]): Promise<PushResult> {
    // `languages` 是旧网关字段，`tracks` 是新协议字段，两者同时发
    return this.send({ type: 'languages', languages: tracks, tracks });
  }

  pushDoc(doc: LyricDoc, clock: PlaybackClock, identity: MediaIdentity | null): Promise<PushResult> {
    return this.send({
      type: 'subtitle',
      doc,
      clock,
      identity,
      // 兼容旧网关：同时提供 payload 形状
      payload: legacyPayload(doc, identity),
    });
  }

  pushClock(clock: PlaybackClock, identity: MediaIdentity | null): Promise<PushResult> {
    return this.send({ type: 'clock', clock, identity });
  }

  end(): Promise<PushResult> {
    return this.send({ type: 'end' });
  }
}

/** 旧网关（bilibili-lyrics-bridge v0.1）消费的 payload 形状 */
function legacyPayload(doc: LyricDoc, identity: MediaIdentity | null): Record<string, unknown> {
  return {
    videoId: doc.source.mediaId,
    bvid: identity?.site === 'bilibili' ? identity.mediaId : undefined,
    cid: identity?.contextId,
    lang: doc.track.lang,
    langDoc: doc.track.label,
    ai: Boolean((doc.track as { ai?: boolean }).ai),
    source: doc.source.site,
    title: doc.meta.title,
    artist: doc.meta.artist,
    durationMs: doc.meta.durationMs,
    body: doc.lines.map((l, i) => ({
      sid: i,
      from: l.from,
      to: l.to,
      content: l.text,
      ...(l.translation ? { translation: l.translation } : {}),
    })),
  };
}
