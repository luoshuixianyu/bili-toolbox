import { useCallback, useEffect, useRef, useState } from 'react';
import type { BridgeSettings, CleanerStatus, ContentStatus, LineView } from '../lib/messaging/protocol';
import type { PlayMode } from '../lib/cleaner/collection';
import { DEFAULT_SETTINGS } from '../lib/messaging/protocol';

// ---------------------------------------------------------------- 原生 storage

type StorageDef<T> = { key: string; fallback: T };

export function defineStorage<T>(key: string, fallback: T): StorageDef<T> {
  return { key, fallback };
}

export const bridgeSettings = defineStorage<BridgeSettings>('bridge-settings', DEFAULT_SETTINGS);

export type OverlayTheme = 'dark' | 'light';
export const overlayTheme = defineStorage<OverlayTheme>('overlay-theme', 'dark');

async function storageGet<T>(def: StorageDef<T>): Promise<T> {
  const out = await chrome.storage.local.get(def.key);
  const v = out[def.key];
  if (v === undefined || v === null) return def.fallback;
  return typeof def.fallback === 'object' && def.fallback !== null ? { ...def.fallback, ...v } : (v as T);
}

async function storageSet<T>(def: StorageDef<T>, value: T): Promise<void> {
  await chrome.storage.local.set({ [def.key]: value });
}

export function useStorage<T>(def: StorageDef<T>) {
  const [value, setValue] = useState<T>(def.fallback);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let alive = true;
    void storageGet(def).then((v) => {
      if (alive) {
        setValue(v);
        setLoaded(true);
      }
    });
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && changes[def.key]) void storageGet(def).then(setValue);
    };
    chrome.storage.onChanged.addListener(listener);
    return () => {
      alive = false;
      chrome.storage.onChanged.removeListener(listener);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [def.key]);
  const update = useCallback(
    (next: T | ((prev: T) => T)) => {
      setValue((prev) => {
        const v = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
        void storageSet(def, v);
        return v;
      });
    },
    [def.key],
  );
  return [value, update, loaded] as const;
}

export function useSettings() {
  const [settings, update, loaded] = useStorage(bridgeSettings);
  return { settings, update, loaded };
}

// ---------------------------------------------------------------- 当前标签页

/** 扩展页、浏览器内置页不作为侧栏目标 */
function isInternalUrl(raw: string): boolean {
  return /^(chrome|edge|brave|opera|vivaldi|about|chrome-extension|edge-extension):/i.test(raw);
}

function isUsableTabUrl(raw: string): boolean {
  return /^https?:\/\//i.test(raw) && !isInternalUrl(raw);
}

function isVideoTabUrl(raw: string): boolean {
  return /^https?:\/\/(?:[^/]+\.)?(bilibili\.com\/(?:video|bangumi\/play|list\/watchlater)|youtube\.com\/(?:watch|shorts)|youtu\.be\/)/i.test(raw);
}

export function useActiveTab(): number | null {
  const [tabId, setTabId] = useState<number | null>(null);
  const lastGoodTabId = useRef<number | null>(null);
  useEffect(() => {
    let disposed = false;

    const adopt = (tab: chrome.tabs.Tab | null | undefined): boolean => {
      if (disposed || !tab || tab.id === undefined) return false;
      const url = tab.url ?? '';
      if (!url || !isUsableTabUrl(url)) return false;
      lastGoodTabId.current = tab.id;
      setTabId(tab.id);
      return true;
    };

    const tryLastGood = async (): Promise<boolean> => {
      const id = lastGoodTabId.current;
      if (id === null) return false;
      const tab = await chrome.tabs.get(id).catch(() => null);
      if (tab && adopt(tab)) return true;
      lastGoodTabId.current = null;
      return false;
    };

    const fromBackground = async (): Promise<boolean> => {
      try {
        const reply = (await chrome.runtime.sendMessage({ type: 'get-state' })) as
          | { ok?: boolean; tabId?: number }
          | undefined;
        if (!reply?.ok || typeof reply.tabId !== 'number' || reply.tabId < 0) return false;
        const tab = await chrome.tabs.get(reply.tabId).catch(() => null);
        return Boolean(tab && adopt(tab));
      } catch {
        return false;
      }
    };

    const fromAllTabs = async (): Promise<boolean> => {
      try {
        const tabs = await chrome.tabs.query({});
        const usable = tabs.filter((t) => t.id !== undefined && isUsableTabUrl(t.url ?? ''));
        if (!usable.length) return false;
        // 单视频场景：只有一个普通标签时直接采用
        if (usable.length === 1) return adopt(usable[0]);
        const videos = usable.filter((t) => isVideoTabUrl(t.url ?? ''));
        const pool = videos.length ? videos : usable;
        pool.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
        return adopt(pool[0]);
      } catch {
        return false;
      }
    };

    const recover = async (): Promise<boolean> => {
      if (await tryLastGood()) return true;
      if (await fromBackground()) return true;
      return fromAllTabs();
    };

    const sync = async () => {
      try {
        const win = await chrome.windows.getCurrent();
        if (win?.id !== undefined) {
          const tabs = await chrome.tabs.query({ active: true, windowId: win.id });
          if (adopt(tabs[0])) return;
        }
      } catch {
        /* 回退到 lastFocusedWindow */
      }
      try {
        const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        if (adopt(tabs[0])) return;
      } catch {
        /* ignore */
      }
      await recover();
    };

    void sync();
    const onActivated = () => void sync();
    const onUpdated = () => void sync();
    const onRemoved = (removedId: number) => {
      if (lastGoodTabId.current === removedId) lastGoodTabId.current = null;
      setTabId((prev) => (prev === removedId ? null : prev));
      void recover();
    };
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    return () => {
      disposed = true;
      chrome.tabs.onActivated.removeListener(onActivated);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
    };
  }, []);
  return tabId;
}

// ---------------------------------------------------------------- 桥接状态轮询

interface StateReplyOk {
  ok: true;
  status: ContentStatus | null;
  lines: LineView[] | null;
  activeLine: number;
  url: string;
  cleaner: CleanerStatus | null;
}
interface StateReplyErr {
  ok: false;
  reason: string;
}

export interface BridgeView {
  tabId: number;
  status: ContentStatus | null;
  lines: LineView[] | null;
  activeLine: number;
  url: string;
  cleaner: CleanerStatus | null;
}

type QueryOutcome = 'ok' | 'no-status' | 'dead';

/** 与 content script / manifest 的 matches 对齐，用于判断能否安全 reload 自愈 */
function isDeclaredVideoPage(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.hostname === 'www.bilibili.com') {
      return /^\/(video|bangumi\/play|list\/watchlater)/.test(u.pathname);
    }
    if (/(^|\.)youtube\.com$/.test(u.hostname)) {
      return u.pathname === '/watch' || u.pathname.startsWith('/shorts/');
    }
    if (u.hostname === 'youtu.be') return true;
    return false;
  } catch {
    return false;
  }
}

export function useBridgeView(tabId: number | null) {
  const [view, setView] = useState<BridgeView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const healing = useRef(false);
  const recovering = useRef(false);
  const lastRecoveryAt = useRef(0);
  const reloadedTabs = useRef<Map<number, number>>(new Map());

  const query = useCallback(async (): Promise<QueryOutcome> => {
    if (tabId === null || tabId < 0) {
      setError('请切换到视频标签页');
      return 'dead';
    }
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) {
      setError('当前标签页已关闭，正在寻找视频页…');
      return 'dead';
    }
    const url = tab.url ?? '';
    if (!url || isInternalUrl(url)) {
      setError('当前是扩展或浏览器内置页面，请切回视频标签页');
      return 'dead';
    }

    const applyReply = (reply: StateReplyOk | StateReplyErr | undefined): QueryOutcome => {
      if (reply?.ok) {
        setView({ tabId, status: reply.status, lines: reply.lines, activeLine: reply.activeLine, url: reply.url, cleaner: reply.cleaner ?? null });
        setError(null);
        return reply.status ? 'ok' : 'no-status';
      }
      setError(reply?.reason ?? '内容脚本未响应');
      return 'dead';
    };

    try {
      return applyReply(await chrome.tabs.sendMessage(tabId, { type: 'get-state', tabId }));
    } catch {
      // 内容脚本无响应：自动重注入 → 重试 → 必要时刷新一次
      if (recovering.current || Date.now() - lastRecoveryAt.current < 5000) {
        setError('内容脚本未响应，正在自动恢复…');
        return 'dead';
      }
      recovering.current = true;
      lastRecoveryAt.current = Date.now();
      try {
        setError('内容脚本未响应，正在自动恢复…');
        try {
          await chrome.scripting.executeScript({ target: { tabId }, files: ['content-scripts/content.js'] });
        } catch {
          /* 没有该站点权限时注入失败，继续尝试刷新 */
        }
        await new Promise((r) => setTimeout(r, 700));
        try {
          return applyReply(await chrome.tabs.sendMessage(tabId, { type: 'get-state', tabId }));
        } catch {
          /* 仍无响应 */
        }

        const lastReload = reloadedTabs.current.get(tabId) ?? 0;
        if (isDeclaredVideoPage(url) && Date.now() - lastReload > 30000) {
          reloadedTabs.current.set(tabId, Date.now());
          setError('页面无响应，已自动刷新，正在恢复字幕…');
          try {
            await chrome.tabs.reload(tabId);
          } catch {
            /* ignore */
          }
          return 'dead';
        }
        setError('内容脚本未响应，请点「刷新」或切回视频页');
        return 'dead';
      } finally {
        recovering.current = false;
      }
    }
  }, [tabId]);

  /** 刷新按钮的自愈动作：重注入内容脚本，必要时 reload 页面 */
  const heal = useCallback(async (): Promise<string> => {
    if (tabId === null || tabId < 0) return '请先切换到视频标签页';
    if (healing.current) return '正在修复，请稍候…';
    healing.current = true;
    try {
      const first = await query();
      if (first === 'ok') return '已刷新';

      const targetTab = await chrome.tabs.get(tabId).catch(() => null);
      if (!targetTab) return '当前标签页已关闭，请切回视频标签页';
      if (isInternalUrl(targetTab.url ?? '')) return '当前是扩展或浏览器内置页面，请切回视频标签页';
      if (Date.now() - lastRecoveryAt.current < 3000) return '正在自动恢复，请稍候…';

      let injected = false;
      try {
        await chrome.scripting.executeScript({ target: { tabId }, files: ['content-scripts/content.js'] });
        injected = true;
      } catch {
        injected = false;
      }

      if (injected) {
        for (let i = 0; i < 5; i++) {
          await new Promise((r) => setTimeout(r, 500));
          if ((await query()) === 'ok') return '内容脚本已重新连接';
        }
      }

      const tab = await chrome.tabs.get(tabId).catch(() => null);
      const url = tab?.url ?? '';
      if (!isDeclaredVideoPage(url)) {
        return first === 'no-status'
          ? '内容脚本已连接但尚未上报状态；若在视频页请稍候，或手动刷新页面'
          : '无法在此页面注入内容脚本；通用站点请先点「在此站点启用」，其余请刷新页面';
      }
      await chrome.tabs.reload(tabId);
      return '内容脚本无响应，已重新加载页面（播放进度按页面默认恢复）';
    } finally {
      healing.current = false;
    }
  }, [tabId, query]);

  useEffect(() => {
    void query();
    if (timer.current) clearInterval(timer.current);
    timer.current = setInterval(() => void query(), 1000);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [query]);

  const sendCommand = useCallback(
    async (command: 'reload' | 'seek', arg?: { trackId?: string; index?: number; time?: number }) => {
      if (tabId === null) return;
      try {
        await chrome.tabs.sendMessage(
          tabId,
          command === 'reload'
            ? { type: 'cmd', command: 'reload', trackId: arg?.trackId }
            : { type: 'cmd', command: 'seek', index: arg?.index ?? 0, time: arg?.time },
        );
      } catch (e) {
        setError(String(e));
      }
      void query();
    },
    [tabId, query],
  );

  const setCollectionMode = useCallback(
    async (mode: PlayMode) => {
      if (tabId === null) return;
      try {
        await chrome.tabs.sendMessage(tabId, { type: 'cmd', command: 'collection-mode', mode });
      } catch (e) {
        setError(String(e));
      }
      void query();
    },
    [tabId, query],
  );

  // 切换标签页时不要继续展示上一个标签页的内容
  const currentView = view && view.tabId === tabId ? view : null;
  return { view: currentView, error, refresh: query, heal, sendCommand, setCollectionMode };
}

export function formatTime(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export function useQueryParam(name: string): string | null {
  const [v] = useState(() => new URLSearchParams(location.search).get(name));
  return v;
}
