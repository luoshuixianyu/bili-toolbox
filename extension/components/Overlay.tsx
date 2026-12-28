import { useEffect, useState } from 'react';
import type { ContentStatus, LineView } from '../lib/messaging/protocol';
import { effectiveEndpoint } from '../lib/messaging/protocol';
import { formatTime, overlayTheme, useStorage, useSettings } from './hooks';

interface OverlayState {
  status: ContentStatus | null;
  lines: LineView[] | null;
  activeLine: number;
  url: string;
  tabId: number;
}

interface OverlayProps {
  /** Document PiP 窗口：计时器与主题写在该窗口的 document 上 */
  hostWindow?: Window;
}

const EMPTY: OverlayState = { status: null, lines: null, activeLine: -1, url: '', tabId: -1 };

export function Overlay({ hostWindow }: OverlayProps = {}) {
  const [state, setState] = useState<OverlayState>(EMPTY);
  const [theme, setTheme] = useStorage(overlayTheme);
  const timerHost = hostWindow ?? window;

  useEffect(() => {
    let alive = true;
    const poll = () => {
      chrome.runtime
        .sendMessage({ type: 'get-state' })
        .then((reply: OverlayState & { ok?: boolean }) => {
          if (alive && reply?.ok) setState(reply);
        })
        .catch(() => undefined);
    };
    poll();
    const timer = timerHost.setInterval(poll, 500);
    return () => {
      alive = false;
      try {
        timerHost.clearInterval(timer);
      } catch {
        /* 窗口可能已销毁 */
      }
    };
  }, [timerHost]);

  useEffect(() => {
    try {
      (hostWindow ?? window).document.documentElement.dataset.theme = theme;
    } catch {
      /* 窗口可能已销毁 */
    }
  }, [theme, hostWindow]);

  const { settings } = useSettings();
  const endpoint = effectiveEndpoint(settings).replace(/\/+$/, '');
  type Gateway = { hasSubtitle: boolean; line: LineView | null; prev?: string; next?: string;
    translation?: string; t: number; durationMs: number; paused: boolean };
  const [gateway, setGateway] = useState<Gateway | null>(null);
  useEffect(() => {
    if (!settings.pushEnabled || !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(endpoint)) return;
    let alive = true;
    let timer: number;
    const poll = async () => {
      try {
        const response = await fetch(endpoint + '/api/now', { cache: 'no-store', signal: AbortSignal.timeout(1200) });
        const data: Gateway = await response.json();
        if (alive) setGateway(data.hasSubtitle ? data : null);
      } catch { if (alive) setGateway(null); }
      if (alive) timer = timerHost.setTimeout(poll, 250);
    };
    void poll();
    return () => { alive = false; timerHost.clearTimeout(timer); setGateway(null); };
  }, [endpoint, settings.pushEnabled, timerHost]);

  const status = state.status;
  const lines = state.lines ?? [];
  const index = state.activeLine;
  const cur = gateway ? gateway.line : index >= 0 ? lines[index] : undefined;
  const prev = gateway ? { text: gateway.prev } : index > 0 ? lines[index - 1] : undefined;
  const next = gateway ? { text: gateway.next } : index >= 0 && index + 1 < lines.length ? lines[index + 1] : undefined;
  const clock = gateway ?? status?.clock;
  const translation = gateway ? gateway.translation : cur?.translation;
  const progress = clock && clock.durationMs ? Math.min(100, (clock.t / (clock.durationMs / 1000)) * 100) : 0;
  const light = theme === 'light';

  return (
    <div className={`ov-root ${light ? 'light' : ''}`}>
      <button
        className="ov-theme"
        onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
        title={light ? '切换到黑底' : '切换到白底'}
        aria-label="切换底色"
      >
        {light ? '☾' : '☀'}
      </button>

      <main className="ov-stage">
        <div className="ov-prev">{prev?.text ?? ''}</div>
        <div className={`ov-cur ${cur ? '' : 'idle'}`} style={{ fontSize: '26px' }}>
          {cur?.text ?? (status ? '等待字幕…' : '打开视频后，这里会显示字幕')}
        </div>
        {translation && <div className="ov-trans">{translation}</div>}
        <div className="ov-next">{next?.text ?? ''}</div>
      </main>

      <footer className="ov-foot">
        <span className="ov-dotlang">{gateway ? '网关同步' : status?.langDoc ?? '—'}</span>
        <div className="ov-track">
          <div style={{ width: `${progress}%` }} />
        </div>
        <span className="ov-time">
          {clock ? `${formatTime(clock.t)} / ${clock.durationMs ? formatTime(clock.durationMs / 1000) : '--:--'}` : '--:--'}
          {clock?.paused ? ' ⏸' : ''}
        </span>
      </footer>
    </div>
  );
}