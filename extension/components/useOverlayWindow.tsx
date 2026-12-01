import { useCallback } from 'react';

/**
 * 打开歌词悬浮窗：独立 popup 窗口（第一版方案，不置顶）。
 * 返回值为空表示成功，否则是给侧栏展示的错误文案。
 */
export function useOverlayWindow() {
  const openOverlay = useCallback(async (): Promise<string | null> => {
    try {
      await chrome.windows.create({
        url: chrome.runtime.getURL('overlay.html'),
        type: 'popup',
        width: 720,
        height: 260,
      });
      return null;
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      console.error('[悬浮窗] 打开失败', e);
      return `悬浮窗打开失败：${detail}。可改用「独立窗口」。`;
    }
  }, []);

  return { openOverlay };
}