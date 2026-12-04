/**
 * 字幕引擎：内容脚本里的单例。
 *
 * 串联：适配器（找媒体/轨道）→ SignalSampler（仲裁时钟）→
 *       每帧计算当前行 + 推送后端 + 上报后台。
 * 模块边界清晰，后续任何「新功能模块」都可以复用引擎或像它一样独立挂载。
 */
import type { LyricDoc, TrackInfo } from './lyric/types';
import { sourceMatchesMedia } from './lyric/types';
import { buildSnapshot, type PlaybackClock } from './lyric/timeline';
import { effectiveEndpoint, type ContentStatus, type LineView } from './messaging/protocol';
import { adapterRegistry, type SiteAdapter } from './capture/adapters';
import { SignalSampler } from './capture/sampler';
import type { MediaIdentity } from './capture/raw-signal';
import { PushClient } from './bridge/push-client';

export interface EngineOptions {
  settings: { offsetMs: number; pushEnabled: boolean; endpoint: string; token: string; pushIntervalMs: number; langPriority: string[]; preferHuman: boolean };
  reportStatus: (status: ContentStatus) => void;
  reportDoc: (docId: string, lines: LineView[]) => void;
  reportLine: (msg: { docId: string; index: number; t: number; paused: boolean; line: LineView | null; prev: string | null; next: string | null }) => void;
  log: (...args: unknown[]) => void;
}

export class SubtitleEngine {
  private adapter: SiteAdapter | null = null;
  private sampler: SignalSampler | null = null;
  private pushClient: PushClient | null = null;
  private detach: (() => void) | null = null;
  private doc: LyricDoc | null = null;
  private tracks: TrackInfo[] = [];
  private clock: PlaybackClock = { t: 0, paused: true, rate: 1, durationMs: 0, seq: 0 };
  private activeTrackId: string | null = null;
  private pushState = { ok: false, lastError: null as string | null, pushed: 0, lastPushedAt: null as number | null };
  private lastReportedIndex = -2;
  private lastReportAt = 0;
  private statusTimer: ReturnType<typeof setInterval> | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  /** 字幕与当前媒体不一致时最多自动重扫一次，避免死循环 */
  private mismatchRetried = false;
  /** 用户手动选择「不使用字幕」后，换页前不再自动选轨 */
  private muted = false;
  /** 当前会话是否已向网关推送过字幕（用于换视频/无字幕时精确清场） */
  private hubSessionActive = false;
  private seq = 0;

  constructor(private readonly opts: EngineOptions) {}

  get currentAdapter(): SiteAdapter | null {
    return this.adapter;
  }

  get currentDoc(): LyricDoc | null {
    return this.doc;
  }

  start(): void {
    this.stop();
    const adapter = adapterRegistry.resolve(new URL(location.href));
    if (!adapter) return;
    this.adapter = adapter;
    this.opts.log('[engine] 站点适配器：', adapter.id);
    this.detach = adapter.attach({
      log: this.opts.log,
      onPageEvent: (ev) => this.handlePageEvent(ev),
    });
    this.sampler = new SignalSampler(
      adapter,
      (result) => {
        this.clock = result.clock;
        this.onClock(result.clock, result.identity);
      },
      { intervalMs: 200, pushIntervalMs: Math.min(this.opts.settings.pushIntervalMs || 150, 250) },
    );
    this.sampler.start();
    // 适配器扫描是异步的，延迟拿轨道
    void this.refreshTracks();
    this.statusTimer = setInterval(() => this.reportStatus(), 1000);
    this.reportStatus();
  }

  stop(): void {
    this.sampler?.stop();
    this.sampler = null;
    this.detach?.();
    this.detach = null;
    if (this.statusTimer) clearInterval(this.statusTimer);
    this.statusTimer = null;
  }

  /** 页面关闭前清场：通知后端结束会话 */
  async shutdown(): Promise<void> {
    try {
      await this.pushClient?.end();
    } catch {
      /* best effort */
    }
    this.hubSessionActive = false;
    this.stop();
  }

  /** 接收后台转发的指令 */
  async command(cmd: { command: 'reload'; trackId?: string } | { command: 'seek'; index: number }): Promise<void> {
    if (cmd.command === 'reload') {
      if (cmd.trackId === '__none__') {
        this.muted = true;
        this.dropDoc();
        this.endHubSession(true);
        this.reportStatus();
        return;
      }
      this.muted = false;
      await this.refreshTracks(cmd.trackId);
      return;
    }
    if (cmd.command === 'seek') {
      const media = this.adapter?.getMedia();
      const line = this.doc?.lines[cmd.index];
      if (media && line) {
        media.currentTime = Math.max(0, line.from - this.opts.settings.offsetMs / 1000);
        if (media.paused) void media.play().catch(() => undefined);
        if (this.sampler) this.sampler.notify('sample');
      }
    }
  }

  updateSettings(settings: EngineOptions['settings']): void {
    this.opts.settings = settings;
    if (this.doc) this.rebuildPushClient();
  }

  async refreshTracks(preferredId?: string): Promise<void> {
    if (!this.adapter) return;
    if (this.muted && !preferredId) return;
    try {
      this.tracks = await this.adapter.listTracks();
      const chosen = this.pickTrack(preferredId ?? undefined);
      this.opts.log('[engine] 轨道', this.tracks.map((t) => `${t.lang}${t.ai ? '(AI)' : ''}${t.unavailable ? '!' : ''}`), '→', chosen?.id);
      if (chosen) await this.loadTrack(chosen.id);
      else {
        // 无可用字幕：清空本地并通知网关，避免 Folia 继续显示上一条视频的歌词
        this.dropDoc();
        this.endHubSession(true);
        this.reportStatus();
      }
    } catch (e) {
      this.opts.log('[engine] 刷新轨道失败', e);
    }
  }

  private pickTrack(preferredId?: string): TrackInfo | null {
    const available = this.tracks.filter((t) => !t.unavailable);
    if (!available.length) return null;
    if (preferredId) {
      const hit = available.find((t) => t.id === preferredId);
      if (hit) return hit;
    }
    if (this.activeTrackId) {
      const keep = available.find((t) => t.id === this.activeTrackId);
      if (keep) return keep;
    }
    let pool = available;
    if (this.opts.settings.preferHuman) pool = [...pool].sort((a, b) => Number(Boolean(a.ai)) - Number(Boolean(b.ai)));
    for (const p of this.opts.settings.langPriority) {
      const lower = p.toLowerCase();
      const hit = pool.find((t) => t.lang.toLowerCase() === lower) ?? pool.find((t) => t.lang.toLowerCase().startsWith(lower));
      if (hit) return hit;
    }
    return pool[0] ?? null;
  }

  private async loadTrack(trackId: string): Promise<void> {
    if (!this.adapter) return;
    try {
      const doc = await this.adapter.loadDoc(trackId);
      const identity = this.adapter.getIdentity();
      if (!sourceMatchesMedia(doc.source, identity)) {
        // 防御：适配器缓存/异步扫描竞态导致字幕来自另一个视频（或同一视频的另一个分 P）
        this.opts.log(
          '[engine] 字幕与当前媒体不一致，丢弃并重扫',
          `${doc.source.mediaId}@${doc.source.contextId ?? '-'}`,
          '≠',
          `${identity?.mediaId}@${identity?.contextId ?? '-'}`,
        );
        this.dropDoc();
        if (!this.mismatchRetried) {
          this.mismatchRetried = true;
          this.scheduleRefresh(500);
        }
        this.reportStatus('字幕与当前视频不一致，正在重新扫描');
        return;
      }
      this.mismatchRetried = false;
      this.doc = doc;
      this.activeTrackId = trackId;
      this.lastReportedIndex = -2;
      this.opts.log('[engine] 字幕就绪', doc.id, doc.lines.length, '行');
      this.reportDoc(doc.id, doc.lines.map((l, index) => ({ index, from: l.from, to: l.to, text: l.text, translation: l.translation })));
      this.rebuildPushClient();
      if (this.pushClient?.enabled && this.opts.settings.pushEnabled) {
        const r = await this.pushClient.pushLanguages(this.tracks);
        this.opts.log('[engine] 推送轨道列表', r.ok ? 'ok' : r.error);
        if (doc) await this.pushClient.pushDoc(doc, this.clock, this.adapter.getIdentity() ? { site: this.adapter.id, ...this.adapter.getIdentity()! } : null);
        this.hubSessionActive = true;
      }
      this.reportStatus();
    } catch (e) {
      this.opts.log('[engine] 加载字幕失败', e);
      this.dropDoc();
      this.endHubSession();
      this.reportStatus(String(e instanceof Error ? e.message : e));
    }
  }

  private rebuildPushClient(): void {
    const s = this.opts.settings;
    const endpoint = effectiveEndpoint(s);
    this.pushClient = endpoint
      ? new PushClient({ endpoint, token: s.token || undefined, sessionId: `tab-${location.href.slice(0, 40)}` })
      : null;
    this.pushState.ok = Boolean(this.pushClient);
  }

  private handlePageEvent(ev: { kind: string }): void {
    if (ev.kind === 'ad-start' || ev.kind === 'ad-end') {
      this.sampler?.notify(ev.kind);
      return;
    }
    if (ev.kind === 'tracks-changed') {
      if (!this.muted) void this.refreshTracks();
      return;
    }
    if (ev.kind === 'identity' || ev.kind === 'source-lost') {
      this.sampler?.rebind(this.adapter?.getMedia() ?? null);
      if (ev.kind === 'identity') {
        this.muted = false;
        this.dropDoc();
        this.endHubSession();
        this.tracks = [];
        this.mismatchRetried = false;
        this.scheduleRefresh(800);
        this.reportStatus();
      }
    }
  }

  private scheduleRefresh(delayMs = 800): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.refreshTracks();
    }, delayMs);
  }

  private onClock(clock: PlaybackClock, identity: MediaIdentity | null): void {
    // 字幕来源与当前媒体身份不一致：说明换视频/换分 P 后旧 doc 尚未清掉
    if (this.doc && !sourceMatchesMedia(this.doc.source, identity) && !this.mismatchRetried) {
      this.mismatchRetried = true;
      this.opts.log(
        '[engine] 媒体身份变化，清除旧字幕',
        `${this.doc.source.mediaId}@${this.doc.source.contextId ?? '-'}`,
        '→',
        `${identity?.mediaId}@${identity?.contextId ?? '-'}`,
      );
      this.dropDoc();
      this.endHubSession();
      this.tracks = [];
      this.scheduleRefresh(500);
      this.reportStatus();
    }
    this.seq += 1;
    if (!this.doc) {
      // 尚无字幕：仍推送时钟（后端用于会话心跳）
      return;
    }
    const snapshot = buildSnapshot(this.doc, clock, { offsetMs: this.opts.settings.offsetMs, serverTime: Date.now(), holdGaps: true });
    const now = Date.now();
    if (snapshot.index !== this.lastReportedIndex || now - this.lastReportAt > 500) {
      this.lastReportedIndex = snapshot.index;
      this.lastReportAt = now;
      this.opts.reportLine({
        docId: this.doc.id,
        index: snapshot.index,
        t: snapshot.t,
        paused: snapshot.paused,
        line: snapshot.line ? { ...snapshot.line, index: snapshot.index } : null,
        prev: snapshot.prev,
        next: snapshot.next,
      });
    }
    if (this.pushClient?.enabled && this.opts.settings.pushEnabled) {
      void this.pushClient.pushClock(clock, this.adapter?.getIdentity() ? { site: this.adapter!.id, ...this.adapter!.getIdentity()! } : null).then((r) => {
        this.pushState.pushed += 1;
        this.pushState.ok = r.ok;
        this.pushState.lastError = r.ok ? null : (r.error ?? null);
        this.pushState.lastPushedAt = Date.now();
      });
    }
  }

  private reportDoc(docId: string, lines: LineView[]): void {
    this.opts.reportDoc(docId, lines);
  }

  /** 丢弃当前字幕文档，并通知内容脚本清空 lines（复用 doc 消息，协议不变） */
  private dropDoc(): void {
    this.doc = null;
    this.activeTrackId = null;
    this.lastReportedIndex = -2;
    this.lastReportAt = 0;
    this.reportDoc('', []);
  }

  /**
   * 通知网关清空当前会话。
   * 默认只在本会话推送过字幕时发 end；force=true 且页面可见时，
   * 即使从未推送过也清场（新标签页打开无字幕视频，避免 Folia 残留上一条歌词）。
   */
  private endHubSession(force = false): void {
    const shouldClear = this.hubSessionActive || (force && document.visibilityState === 'visible');
    this.hubSessionActive = false;
    if (!shouldClear) return;
    if (!this.opts.settings.pushEnabled) return;
    if (!this.pushClient) this.rebuildPushClient();
    if (!this.pushClient?.enabled) return;
    void this.pushClient.end().then((r) => {
      if (!r.ok) this.opts.log('[engine] 清空网关会话失败', r.error);
    });
  }

  private reportStatus(error?: string): void {
    const adapterStatus = this.adapter?.getStatus();
    const status: ContentStatus = {
      ...(adapterStatus ?? { site: 'none', mediaFound: false, identityLabel: '-', tracks: [], activeTrackId: null }),
      url: location.href,
      mediaLabel: adapterStatus?.identityLabel ?? '-',
      activeTrackId: this.muted ? '__none__' : (adapterStatus?.activeTrackId ?? null),
      title: this.doc?.meta.title ?? '',
      langDoc: this.doc?.track.label ?? null,
      clock: { t: this.clock.t, paused: this.clock.paused, rate: this.clock.rate, durationMs: this.clock.durationMs },
      push: { ...this.pushState, ok: this.pushState.ok },
      error,
    };
    this.opts.reportStatus(status);
  }
}
