/**
 * 内容脚本入口（ISOLATED world）。
 * 负责：启动字幕引擎、上报状态给后台、响应侧栏指令。
 * 只做胶水，逻辑全部在 lib/ 里。
 */
import type { ContentScriptContext } from 'wxt/utils/content-script-context';
import { SubtitleEngine } from '../lib/engine';
import { CollectionEngine } from '../lib/cleaner/engine';
import type { BridgeSettings, ContentStatus, LineView, ExtMessage } from '../lib/messaging/protocol';
import { DEFAULT_SETTINGS } from '../lib/messaging/protocol';

function loadSettings(): Promise<BridgeSettings> {
  return chrome.storage.local.get('bridge-settings').then((out) => ({ ...DEFAULT_SETTINGS, ...(out['bridge-settings'] ?? {}) }));
}

export default defineContentScript({
  matches: [
    'https://www.bilibili.com/video/*',
    'https://www.bilibili.com/bangumi/play/*',
    'https://www.bilibili.com/list/watchlater*',
    'https://www.youtube.com/*',
    'https://m.youtube.com/*',
    'https://youtu.be/*',
  ],
  runAt: 'document_idle',
  world: 'ISOLATED',
  async main(ctx: ContentScriptContext) {
    const w = window as unknown as Record<string, unknown>;
    if (w.__TB_SUBTITLES_ACTIVE__) return;
    w.__TB_SUBTITLES_ACTIVE__ = true;
    if (window.top !== window) return; // 只在顶层文档运行

    // YouTube：注入主世界脚本（读取播放器内部对象 / 广告事件）
    if (/(^|\.)youtube\.com$/.test(location.hostname) || /(^|\.)youtu\.be$/.test(location.hostname)) {
      try {
        await injectScript('/youtube-page.js');
      } catch (e) {
        console.warn('[字幕模块] 主世界脚本注入失败', e);
      }
    }
    // B 站：注入主世界脚本（合集条目换集需要访问页面 Vue 组件）
    if (/(^|\.)bilibili\.com$/.test(location.hostname)) {
      try {
        await injectScript('/bilibili-page.js');
      } catch (e) {
        console.warn('[字幕模块] B 站主世界脚本注入失败', e);
      }
    }
    const log = (...args: unknown[]) => console.log('%c[字幕模块]', 'color:#7dd3fc', ...args);

    let status: ContentStatus | null = null;
    let docId: string | null = null;
    let lines: LineView[] | null = null;
    let activeLine = -1;

    const settings = await loadSettings();

    const send = (msg: ExtMessage) => {
      try {
        void chrome.runtime.sendMessage(msg).catch(() => undefined);
      } catch {
        /* 扩展上下文失效 */
      }
    };

    const engine = new SubtitleEngine({
      settings,
      log,
      reportStatus: (s) => {
        status = s;
        send({ type: 'status', status: s });
      },
      reportDoc: (id, ls) => {
        docId = id;
        lines = ls;
        activeLine = -1;
        send({ type: 'doc', docId: id, lines: ls });
      },
      reportLine: (m) => {
        activeLine = m.index;
        send({ type: 'line', ...m });
      },
    });
    engine.start();

    const collection = new CollectionEngine(log);
    void collection.start();

    // 侧栏 → 内容脚本
    chrome.runtime.onMessage.addListener((msg: ExtMessage, _sender, sendResponse) => {
      if (msg.type === 'get-state') {
        sendResponse({
          ok: true,
          status,
          lines,
          activeLine,
          url: location.href,
          tabId: msg.tabId ?? -1,
          cleaner: collection.status(),
        });
        return true;
      }
      if (msg.type === 'cmd') {
        if (msg.command === 'collection-mode') {
          void collection.setMode(msg.mode);
          sendResponse({ ok: true });
          return true;
        }
        if (msg.command === 'toggle-push') {
          sendResponse({ ok: true });
          return true;
        }
        void engine.command(
          msg.command === 'reload'
            ? { command: 'reload', trackId: msg.trackId }
            : { command: 'seek', index: msg.index, time: msg.time },
        );
        sendResponse({ ok: true });
        return true;
      }
      if (msg.type === 'settings-changed') {
        void loadSettings().then((s) => {
          engine.updateSettings(s);
          log('设置已更新');
        });
        sendResponse({ ok: true });
        return true;
      }
      return false;
    });

    setInterval(() => {
      const root = document.getElementById('ytd-player') as (HTMLElement & { loadModule?: (name: string) => void }) | null;
      root?.loadModule?.('captions');
    }, 2000);

    // 页面关闭：清场
    ctx.addEventListener(window, 'pagehide', () => {
      collection.stop();
      void engine.shutdown();
    });
  },
});
