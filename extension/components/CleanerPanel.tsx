import { useEffect, useState } from 'react';
import type { CleanerStatus } from '../lib/messaging/protocol';
import type { PlayMode } from '../lib/cleaner/collection';
import { supportsUnfollow, UNFOLLOW_CONFIRMATION_KEY } from '../lib/cleaner/unfollow';
import { ensureUnfollowGuard } from '../lib/cleaner/unfollow-install';

function connectionError(step: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (/^blocked\.?$/i.test(message.trim())) {
    return `${step}被浏览器阻止（Blocked）。请在当前页打开地址栏旁的「扩展」拼图，检查「允许在此站点使用扩展」，开启后刷新页面。此开关影响该站点上所有已获授权的扩展。`;
  }
  return `${step}失败，${message}`;
}

export function UnfollowConfirmation() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const [status, setStatus] = useState('');
  const [retry, setRetry] = useState(0);
  const [requestError, setRequestError] = useState('');

  useEffect(() => {
    let revision = 0;
    const check = async () => {
      const current = ++revision;
      if (!enabled) return;
      setRequestError('');
      setStatus('正在检测当前页…');
      try {
        const [tab] = await chrome.tabs.query({ currentWindow: true, active: true });
        if (revision !== current) return;
        if (!tab?.id) return setStatus('未找到当前标签页');
        if (tab.url && !supportsUnfollow(tab.url)) return setStatus('当前页不是 B 站个人主页或普通视频页');
        const ready = await ensureUnfollowGuard(tab.id, tab.url);
        if (revision !== current) return;
        if (ready) return setStatus('当前页取关保护已加载');
        if (!tab.url) return setStatus('未接入保护，Edge 未提供当前页网址。若在 UP 主主页，请点击下方按钮。');
        setStatus('未接入保护，当前页脚本未启用。请刷新后重试。');
      } catch (error) {
        if (revision === current) setStatus('未接入保护，' + connectionError('检测当前页', error));
      }
    };
    const updated = (_: number, info: { status?: string; url?: string }, tab: chrome.tabs.Tab) => {
      if (tab.active && (info.status || info.url)) void check();
    };
    void check();
    chrome.tabs.onActivated.addListener(check);
    chrome.tabs.onUpdated.addListener(updated);
    return () => {
      ++revision;
      chrome.tabs.onActivated.removeListener(check);
      chrome.tabs.onUpdated.removeListener(updated);
    };
  }, [enabled, retry]);

  const reconnect = async () => {
    setRequestError('');
    let step = '申请个人主页访问权限';
    try {
      const granted = await chrome.permissions.request({ origins: ['https://space.bilibili.com/*'] });
      if (!granted) return setRequestError('未获得个人主页访问权限。');
      step = '读取当前标签页';
      const [tab] = await chrome.tabs.query({ currentWindow: true, active: true });
      if (!tab?.id) return setRequestError('未找到当前标签页。');
      step = '检查个人主页';
      // 只在用户主动操作时探测当前标签页，先核对站点再补载。
      const [probe] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => location.hostname === 'space.bilibili.com' ? location.origin + location.pathname : '',
      });
      if (!probe?.result || !supportsUnfollow(probe.result)) return setRequestError('请先切换到 UP 主个人主页。');
      step = '加载取关保护';
      await ensureUnfollowGuard(tab.id, probe.result);
      setRetry((n) => n + 1);
    } catch (error) {
      setRequestError(connectionError(step, error));
    }
  };

  useEffect(() => {
    let mounted = true;
    void chrome.storage.local.get(UNFOLLOW_CONFIRMATION_KEY).then((stored) => {
      if (mounted) setEnabled(stored[UNFOLLOW_CONFIRMATION_KEY] !== false);
    }).catch(() => {
      if (mounted) setFailed(true);
    });
    return () => { mounted = false; };
  }, []);

  const save = async (next: boolean) => {
    setEnabled(null);
    setFailed(false);
    try {
      await chrome.storage.local.set({ [UNFOLLOW_CONFIRMATION_KEY]: next });
      setEnabled(next);
    } catch {
      setEnabled(enabled);
      setFailed(true);
    }
  };

  return (
    <section className="tb-card">
      <label className="tb-row">
        <span>取消关注前确认</span>
        <input type="checkbox" checked={enabled === true} disabled={enabled === null}
          onChange={(event) => void save(event.target.checked)} />
      </label>
      <div className="tb-muted">在 B 站个人主页或普通视频页取消关注 UP 主前确认。</div>
      {enabled && <div role="status" className={status.startsWith('未接入') ? 'tb-notice warn' : 'tb-muted'}>{status}</div>}
      {enabled && status.startsWith('未接入') && (
        <>
          <button type="button" onClick={() => void reconnect()}>连接 UP 主主页</button>
          {requestError && <div className="tb-notice warn">{requestError}</div>}
        </>
      )}
      {failed && <div className="tb-notice warn">无法读取或保存设置，请重开侧栏后重试。</div>}
    </section>
  );
}

export function CleanerPanel({
  cleaner,
  onMode,
}: {
  cleaner: CleanerStatus | null;
  onMode: (mode: PlayMode) => void;
}) {
  if (!cleaner) {
    return (
      <section className="tb-card">
        <div className="tb-row">
          <span className="tb-site">合集播放</span>
        </div>
        <div className="tb-empty-text">当前页面不是 B 站视频，或内容脚本未连接。打开 B 站合集视频后可用。</div>
      </section>
    );
  }

  const c = cleaner.collection;
  const reverse = cleaner.mode === 'reverse';

  return (
    <section className="tb-card">
      <div className="tb-row">
        <span className="tb-site">合集播放</span>
        <span className="tb-mono">{reverse ? '倒放中' : '顺序播放'}</span>
      </div>

      {c ? (
        <>
          <div className="tb-title-line" title={c.title}>
            合集：{c.title || '未命名'}
          </div>
          <div className="tb-row">
            <span className="tb-muted">
              第 {c.index + 1} / 共 {c.count} 条
            </span>
          </div>
          <div className="tb-muted tb-ep-title" title={c.episode.title}>
            {c.episode.title}
          </div>
          <div className="tb-controls">
            <button
              className={`tb-btn ${reverse ? '' : 'primary'}`}
              onClick={() => onMode('forward')}
              title="播完自动进入下一条（更新）"
            >
              顺序播放
            </button>
            <button
              className={`tb-btn ${reverse ? 'primary' : ''}`}
              onClick={() => onMode('reverse')}
              title="从当前条目开始，播完自动进入上一条（更旧）"
            >
              倒放模式
            </button>
          </div>
          <div className="tb-notice">
            {reverse
              ? '倒放中：播完自动跳到上一条（更旧），到第一条停止。只改变播放顺序，页面列表位置不变。'
              : '顺序播放：沿用 B 站默认连播，播完进入下一条（更新）。切到倒放可向上播放。'}
          </div>
        </>
      ) : (
        <div className="tb-empty-text">当前视频不在合集中。打开 B 站合集视频后可用。</div>
      )}

      {cleaner.error && <div className="tb-notice warn">{cleaner.error}</div>}
      {cleaner.notice && <div className="tb-notice">{cleaner.notice}</div>}
    </section>
  );
}
