import { isUnfollowClick, supportsUnfollow, UNFOLLOW_CONFIRMATION_KEY, UNFOLLOW_STATUS } from '../lib/cleaner/unfollow';

export default defineContentScript({
  matches: ['https://space.bilibili.com/*', 'https://www.bilibili.com/video/*'],
  runAt: 'document_start',
  main(ctx) {
    let enabled = true;
    let changed = false;

    // 在页面注册事件和异步读取设置之前安装。确认后原始事件继续传播，只执行一次。
    ctx.addEventListener(window, 'click', (event) => {
      if (!enabled || !supportsUnfollow(location.href) || !isUnfollowClick(event)) return;
      if (window.confirm('哔哩工具箱：确定要取消关注这位 UP 主吗？')) return;
      event.stopImmediatePropagation();
      event.preventDefault();
    }, { capture: true, passive: false });

    const update = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local' || !(UNFOLLOW_CONFIRMATION_KEY in changes)) return;
      changed = true;
      enabled = changes[UNFOLLOW_CONFIRMATION_KEY].newValue !== false;
    };
    const report = (msg: { type?: string }, _: chrome.runtime.MessageSender, reply: (result: boolean) => void) => {
      if (msg?.type === UNFOLLOW_STATUS) reply(enabled && supportsUnfollow(location.href));
    };
    chrome.runtime.onMessage.addListener(report);
    chrome.storage.onChanged.addListener(update);
    ctx.onInvalidated(() => {
      chrome.storage.onChanged.removeListener(update);
      chrome.runtime.onMessage.removeListener(report);
    });
    void chrome.storage.local.get(UNFOLLOW_CONFIRMATION_KEY).then((stored) => {
      if (!changed) enabled = stored[UNFOLLOW_CONFIRMATION_KEY] !== false;
    });
  },
});
