import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: '哔哩工具箱',
    short_name: 'BiliToolbox',
    description: '模块化浏览器工具箱：字幕桥接（B 站 / YouTube / 通用视频）、播放增强等。',
    version: '0.5.3',
    permissions: ['storage', 'activeTab', 'scripting', 'sidePanel'],
    host_permissions: [
      'https://www.bilibili.com/*',
      'https://space.bilibili.com/*',
      'https://api.bilibili.com/*',
      'https://*.hdslb.com/*',
      'https://www.youtube.com/*',
      'https://m.youtube.com/*',
    ],
    optional_host_permissions: ['<all_urls>'],
    action: {
      default_title: '哔哩工具箱',
    },
    side_panel: {
      default_path: 'sidepanel.html',
    },
    minimum_chrome_version: '102',
    web_accessible_resources: [
      {
        resources: ['overlay.html', 'youtube-page.js', 'bilibili-page.js', 'assets/*', 'chunks/*'],
        matches: ['https://www.bilibili.com/*', 'https://www.youtube.com/*', 'https://m.youtube.com/*'],
      },
    ],
  },
  alias: {
    '@@': new URL('./', import.meta.url).pathname,
  },
});
