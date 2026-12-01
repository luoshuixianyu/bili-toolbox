import { useCallback, useEffect, useState } from 'react';
import type { ContentStatus, LineView } from '../lib/messaging/protocol';
import { formatTime, overlayTheme, useStorage } from './hooks';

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
  /** 提供时只关闭 PiP 窗口，不走标签页/浏览器窗口兜底 */
  onClose?: () => void;
}

const EMPTY: OverlayState = { status: null, lines: null, activeLine: -1, url: '', tabId: -1 };

export function Overlay({ hostWindow, onClose }: OverlayProps = {}) {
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

  const closeOverlay = useCallback(() => {
    if (onClose) {
      onClose();
      return;
    }
    try {
      window.close();
    } catch {
      // 普通标签页中脚本无权关闭窗口，走下面的扩展 API 兜底
    }
    // window.close() 成功时页面已卸载，定时器不会执行
    window.setTimeout(() => {
      if (typeof chrome === 'undefined' || !chrome.tabs?.getCurrent) return;
      chrome.tabs
        .getCurrent()
        .then((tab) => {
          if (tab?.id != null) return chrome.tabs.remove(tab.id);
          return chrome.windows.getCurrent().then((win) => {
            if (win?.id != null) return chrome.windows.remove(win.id);
          });
        })
        .catch(() => undefined);
    }, 60);
  }, [onClose]);

  const status = state.status;
  const lines = state.lines ?? [];
  const index = state.activeLine;
  const cur = index >= 0 ? lines[index] : undefined;
  const prev = index > 0 ? lines[index - 1] : undefined;
  const next = index >= 0 && index + 1 < lines.length ? lines[index + 1] : undefined;
  const clock = status?.clock;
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
      <button className="ov-close" onClick={closeOverlay} title="关闭悬浮窗" aria-label="关闭悬浮窗">
        ×
      </button>

      <main className="ov-stage">
        <div className="ov-prev">{prev?.text ?? ''}</div>
        <div className={`ov-cur ${cur ? '' : 'idle'}`} style={{ fontSize: '26px' }}>
          {cur?.text ?? (status ? '等待字幕…' : '打开视频后，这里会显示字幕')}
        </div>
        {cur?.translation && <div className="ov-trans">{cur.translation}</div>}
        <div className="ov-next">{next?.text ?? ''}</div>
      </main>

      <footer className="ov-foot">
        <span className="ov-dotlang">{status?.langDoc ?? '—'}</span>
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