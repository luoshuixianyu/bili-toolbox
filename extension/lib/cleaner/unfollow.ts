export const UNFOLLOW_CONFIRMATION_KEY = 'cleaner-confirm-unfollow';
export const UNFOLLOW_STATUS = 'unfollow-guard-status';

export function supportsUnfollow(url: string) {
  return /^https:\/\/(?:space\.bilibili\.com\/\d+(?:[/?#]|$)|www\.bilibili\.com\/video\/)/i.test(url);
}

export function isUnfollowClick(event: MouseEvent) {
  for (const node of event.composedPath()) {
    if (node === document.body) break;
    if (!(node instanceof HTMLElement)) continue;
    // 主页图标和视频页 SVG 的点击都会经过外层按钮。视频按钮还会附带粉丝数。
    if (node.matches('.space-follow-btn, .follow-btn-inner .already-btn, .follow-btn-wrapper')) {
      const label = node.textContent?.replace(/\s/g, '') ?? '';
      if (/^(已关注|互相关注|特别关注)/.test(label) || node.matches('.already-btn')) return true;
    }
    // 浮层可能被挂到 body 下，不能依赖它仍在关注按钮内。
    if (node.matches('li, button, a, [role="menuitem"], [class*="popover"], [class*="menu"], [class*="dropdown"], [class*="follow"]')
        || node.closest('.vui_popover, .van-followed, .follow_dropdown, [role="menu"]')) {
      const label = node.getAttribute('aria-label') || node.textContent;
      if (/^(取消关注|取关)$/.test(label?.replace(/\s/g, '') ?? '')) return true;
    }
  }
  return false;
}
