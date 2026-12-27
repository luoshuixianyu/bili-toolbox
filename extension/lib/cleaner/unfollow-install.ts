import { supportsUnfollow, UNFOLLOW_STATUS } from './unfollow';

// 不能仅依赖 tab.url。权限受限时，Edge 可能只返回标签页 ID。
export async function ensureUnfollowGuard(tabId: number, url?: string): Promise<boolean> {
  const ping = () => chrome.tabs.sendMessage(tabId, { type: UNFOLLOW_STATUS }, { frameId: 0 });
  const status = await ping().catch(() => undefined);
  if (typeof status === 'boolean') return status;
  if (!url || !supportsUnfollow(url)) return false;
  await chrome.scripting.executeScript({
    target: { tabId }, files: ['content-scripts/bilibili-unfollow.js'],
  });
  return (await ping()) === true;
}
