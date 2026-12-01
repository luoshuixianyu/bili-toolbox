/**
 * 后台 Service Worker：字幕模块的状态中枢。
 *
 * - 接收内容脚本上报的 status / doc / line，按标签页缓存（MV3 可能休眠，缓存丢失后
 *   由侧栏/悬浮窗向内容脚本直接查询兜底）
 * - 把当前行广播给悬浮窗（浮动窗口页面）
 * - 侧栏打开时设置 sidePanel
 */
import type { ContentStatus, ExtMessage, LineView } from '../lib/messaging/protocol';

interface TabState {
  status: ContentStatus | null;
  docId: string | null;
  lines: LineView[] | null;
  activeLine: number;
  url: string;
  updatedAt: number;
}

const tabs = new Map<number, TabState>();

function blank(url = ''): TabState {
  return { status: null, docId: null, lines: null, activeLine: -1, url, updatedAt: Date.now() };
}

export default defineBackground(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);

  // MV3 SW 重启后 tabs 映射会丢失，仅作缓存；侧栏查询会向内容脚本兜底
  chrome.tabs.onRemoved.addListener((tabId) => tabs.delete(tabId));
  chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status === 'loading') tabs.set(tabId, blank(info.url ?? ''));
  });

  chrome.runtime.onMessage.addListener((msg: ExtMessage, sender, sendResponse) => {
    const tabId = sender.tab?.id;

    if (msg.type === 'status') {
      if (tabId === undefined) return false;
      const t = tabs.get(tabId) ?? blank();
      t.status = msg.status;
      t.url = msg.status.url;
      t.updatedAt = Date.now();
      tabs.set(tabId, t);
      return false;
    }

    if (msg.type === 'doc') {
      if (tabId === undefined) return false;
      const t = tabs.get(tabId) ?? blank();
      t.docId = msg.docId;
      t.lines = msg.lines;
      t.activeLine = -1;
      tabs.set(tabId, t);
      return false;
    }

    if (msg.type === 'line') {
      if (tabId === undefined) return false;
      const t = tabs.get(tabId) ?? blank();
      t.activeLine = msg.index;
      tabs.set(tabId, t);
      // 广播给所有扩展页面（悬浮窗 / 选项页）
      chrome.runtime.sendMessage({ ...msg, type: 'broadcast-line', tabId }).catch(() => undefined);
      return false;
    }

    if (msg.type === 'get-state') {
      let id = msg.tabId ?? -1;
      if (id < 0) {
        // 悬浮窗没有「当前标签页」概念：返回最近更新的视频标签页
        let best = -1;
        let bestAt = 0;
        for (const [tabId2, t] of tabs) {
          if (t.updatedAt > bestAt && t.status) {
            best = tabId2;
            bestAt = t.updatedAt;
          }
        }
        id = best;
      }
      const t = tabs.get(id) ?? blank();
      sendResponse({ ok: true, status: t.status, lines: t.lines, activeLine: t.activeLine, url: t.url, tabId: id });
      return true;
    }

    return false;
  });
});
