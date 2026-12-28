import { CaptionActions } from './CaptionActions';
import { SmartSubtitles, type Preview } from './SmartSubtitles';
import { PlaybackSources } from './PlaybackSources';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useActiveTab, useBridgeView, useSettings, formatTime } from './hooks';
import { useOverlayWindow } from './useOverlayWindow';
import { CleanerPanel, UnfollowConfirmation } from './CleanerPanel';
import { TOOLBOX_MODULES } from '../lib/toolbox/modules';
import { effectiveEndpoint, type BridgeSettings } from '../lib/messaging/protocol';

function Dot({ ok }: { ok: boolean }) {
  return <span className={`dot ${ok ? 'ok' : ''}`} />;
}

async function enableOnCurrentSite(tabId: number, tabUrl: string): Promise<string> {
  // 先用已缓存的 URL 同步发起权限请求（保留用户手势），再注入内容脚本
  let pattern = '';
  try {
    const u = new URL(tabUrl);
    pattern = `${u.protocol}//${u.hostname}/*`; // 匹配模式不支持端口
  } catch {
    /* 地址未知时走 activeTab 兜底 */
  }
  if (pattern) {
    const granted = await chrome.permissions.request({ origins: [pattern] });
    if (!granted) return '未授予该站点的权限；可重试，或在扩展详情页手动添加该站点权限。';
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content-scripts/content.js'] });
  } catch (e) {
    return `注入失败：${e instanceof Error ? e.message : String(e)}。请确认当前页是普通网页，且扩展有该站点权限。`;
  }
  return '';
}

export function SidePanel() {
  const tabId = useActiveTab();
  const { view, error, refresh, heal, sendCommand, setCollectionMode } = useBridgeView(tabId);
  const { settings, update } = useSettings();
  const { openOverlay } = useOverlayWindow();
  const [overlayMsg, setOverlayMsg] = useState('');
  const [desktopMsg, setDesktopMsg] = useState('');
  const [healMsg, setHealMsg] = useState('');
  const [activeModule, setActiveModule] = useState('subtitles');
  const [enableMsg, setEnableMsg] = useState('');
  const [tabUrl, setTabUrl] = useState('');

  useEffect(() => {
    if (tabId === null) return;
    void chrome.tabs
      .get(tabId)
      .then((t) => setTabUrl(t.url ?? ''))
      .catch(() => setTabUrl(''));
  }, [tabId]);

  const status = view?.status ?? null;
  const [preview, setPreview] = useState<Preview>({ lines: [] });
  const enhanced = preview.session && preview.session === status?.sessionId && preview.lines.length;
  const lines = enhanced ? preview.lines : view?.lines ?? [];
  const activeIndex = enhanced ? lines.findIndex((l, i) => l.index === view?.activeLine &&
    (lines[i+1]?.index !== l.index || (status?.clock?.t ?? 0) < l.to)) : view?.activeLine ?? -1;
  const tracks = status?.tracks ?? [];
  const activeTrack = status?.activeTrackId ?? '';
  // 后端地址留空时自动使用默认网关；状态按实际推送结果显示，避免未推送时误报离线
  const endpoint = effectiveEndpoint(settings);
  const pushAttempts = status?.push.pushed ?? 0;
  const pushOk = settings.pushEnabled && pushAttempts > 0 && Boolean(status?.push.ok) && Boolean(endpoint);
  const backendLabel = !settings.pushEnabled
    ? '推送已关闭'
    : pushAttempts === 0
      ? '等待推送'
      : pushOk
        ? '后端已连接'
        : '后端离线';

  const onSelectTrack = useCallback(
    (trackId: string) => {
      void sendCommand('reload', { trackId });
    },
    [sendCommand],
  );

  const onSeek = useCallback(
    (index: number, time?: number) => {
      void sendCommand('seek', { index, time });
    },
    [sendCommand],
  );

  const setOffset = useCallback(
    (deltaMs: number) => {
      const next: BridgeSettings = { ...settings, offsetMs: Math.round(settings.offsetMs + deltaMs) };
      update(next);
      void chrome.tabs.sendMessage(tabId ?? -1, { type: 'settings-changed' }).catch(() => undefined);
    },
    [settings, update, tabId],
  );

  const enableSite = useCallback(async () => {
    if (tabId === null) return;
    const msg = await enableOnCurrentSite(tabId, tabUrl || view?.url || '');
    setEnableMsg(msg);
    if (!msg) setTimeout(() => void refresh(), 600);
  }, [tabId, tabUrl, view?.url, refresh]);

  const wakeDesktopLyric = useCallback(async () => {
    try {
      const res = await fetch(`${endpoint.replace(/\/+$/, '')}/api/lyric-window`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'show' }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setDesktopMsg('已唤醒桌面歌词窗');
    } catch {
      setDesktopMsg('后端未运行，请先启动托盘程序 BiliHubTray');
    }
  }, [endpoint]);

  const activeLineText = activeIndex >= 0 ? (lines[activeIndex]?.text ?? '') : '';
  const activeTranslation = activeIndex >= 0 ? lines[activeIndex]?.translation : '';
  const clock = status?.clock;
  const progress = useMemo(() => {
    if (!clock || !clock.durationMs) return 0;
    return Math.min(100, (clock.t / (clock.durationMs / 1000)) * 100);
  }, [clock]);

  return (
    <div className="tb-root">
      <header className="tb-header">
        <div className="tb-brand">
          <span className="tb-logo">哔</span>
          <div className="tb-title">哔哩工具箱</div>
        </div>
        <button className="tb-icon-btn" title="设置" onClick={() => chrome.runtime.openOptionsPage()}>
          ⚙
        </button>
      </header>

      <nav className="tb-modules">
        {TOOLBOX_MODULES.filter(m => m.status === 'active').map((m) => (
          <button
            key={m.id}
            className={`tb-module-chip ${activeModule === m.id ? 'active' : ''} ${m.status !== 'active' ? 'disabled' : ''}`}
            onClick={() => setActiveModule(m.id)}
            title={m.description}
          >
            {m.name}
          </button>
        ))}
      </nav>

      {activeModule === 'cleaner' ? (
        <>
          <CleanerPanel cleaner={view?.cleaner ?? null} onMode={(mode) => void setCollectionMode(mode)} />
          <UnfollowConfirmation />
        </>
      ) : (
        <>
          <section className="tb-card">
            <div className="tb-row">
              <Dot ok={Boolean(status)} />
              <span className="tb-site">{status?.site ?? '等待页面'}</span>
              <Dot ok={pushOk} />
              <span className="tb-muted" title={status?.push.lastError ?? undefined}>
                {backendLabel}
              </span>
            </div>
            {status?.notice && <div className="tb-notice">{status.notice}</div>}
            {error && <div className="tb-notice warn">{error}</div>}
            {healMsg && <div className="tb-notice warn">{healMsg}</div>}
            {enableMsg && <div className="tb-notice warn">{enableMsg}</div>}
            {overlayMsg && <div className="tb-notice warn">{overlayMsg}</div>}
            {desktopMsg && <div className="tb-notice">{desktopMsg}</div>}
            <div className="tb-controls">
              <select
                className="tb-select"
                value={activeTrack}
                onChange={(e) => onSelectTrack(e.target.value)}
                disabled={!tracks.length}
              >
                {!tracks.length && <option value="">未发现字幕轨道</option>}
                <option value="__none__">不使用字幕</option>
                {tracks.map((t) => (
                  <option key={t.id} value={t.id} disabled={t.unavailable}>
                    {t.label} ({t.lang}){t.ai ? ' · AI' : ''}
                    {t.unavailable ? ' · 不可用' : ''}
                  </option>
                ))}
              </select>
              <button
                className="tb-btn"
                title="重新连接内容脚本；无响应时会尝试重新注入，必要时刷新页面"
                onClick={() => {
                  setHealMsg('');
                  void heal().then((msg) => setHealMsg(msg));
                }}
              >
                刷新
              </button>
              {!status && tabId !== null && (
                <button className="tb-btn primary" onClick={() => void enableSite()}>
                  在此站点启用
                </button>
              )}
            </div>
          </section>

          <section className="tb-card tb-now">
            <div className="tb-now-head">
              <span className="tb-muted">当前字幕</span>
              <div className="tb-step">
                {[-1,1].map(step => {
                  const next = lines[activeIndex+step];
                  return <button key={step} className="tb-btn mini" disabled={!next}
                    onClick={()=>next && onSeek(next.index, enhanced ? next.from : undefined)}>
                    {step===1?'下一句':'上一句'}</button>;
                })}
              </div>
              <span className="tb-mono">
                {clock ? `${formatTime(clock.t)} / ${clock.durationMs ? formatTime(clock.durationMs / 1000) : '--:--'}` : '--:--'}
              </span>
            </div>
            <div className="tb-progress">
              <div style={{ width: `${progress}%` }} />
            </div>
            <div className={`tb-line ${activeLineText ? '' : 'idle'}`}>{activeLineText || '等待字幕…'}</div>
            {activeTranslation && <div className="tb-trans">{activeTranslation}</div>}
            <div className="tb-offset">
              <div className="tb-offset-step"><span className="tb-muted">偏移</span>
              <button className="tb-btn mini" onClick={() => setOffset(-500)}>
                −0.5s
              </button>
              <span className="tb-mono">{(settings.offsetMs / 1000).toFixed(1)}s</span>
              <button className="tb-btn mini" onClick={() => setOffset(500)}>
                +0.5s
              </button>
              </div>
              <CaptionActions key={JSON.stringify([tabId,status?.sessionId,status?.url,status?.title,activeTrack,endpoint])}
                endpoint={endpoint} title={status?.title ?? ''} lines={lines} />
            </div>
          </section>

          {settings.pushEnabled && <PlaybackSources endpoint={endpoint} key={endpoint} />}
          {settings.pushEnabled && <SmartSubtitles key={endpoint + '-ai'} endpoint={endpoint} preview={setPreview} />}
          <footer className="tb-footer">
            <button
              className="tb-btn"
              onClick={() => {
                void openOverlay().then((msg) => setOverlayMsg(msg ?? ''));
              }}
              title="在新窗口中打开歌词悬浮窗"
            >
              浏览器悬浮窗
            </button>
            <button
              className="tb-btn"
              onClick={() => {
                void wakeDesktopLyric();
              }}
              title="唤醒托盘置顶歌词窗（需后端运行）"
            >
              桌面歌词窗
            </button>
          </footer>
        </>
      )}
    </div>
  );
}
