/**
 * 工具箱模块注册表（UI 侧）。
 * 新功能模块只需在这里加一行，并在 entrypoints/content.ts 里挂载对应引擎。
 */
export type ModuleStatus = 'active' | 'planned';

export interface ToolboxModule {
  id: string;
  name: string;
  description: string;
  status: ModuleStatus;
}

export const TOOLBOX_MODULES: ToolboxModule[] = [
  {
    id: 'subtitles',
    name: '字幕桥接',
    description: '抓取 B 站 / YouTube / 通用视频字幕，同步播放进度并推送到后端与悬浮窗',
    status: 'active',
  },
  {
    id: 'player',
    name: '播放增强',
    description: '倍速记忆、快捷键、画中画、音量增强',
    status: 'planned',
  },
  {
    id: 'cleaner',
    name: '页面净化',
    description: 'B 站合集顺序/倒放播放：只改变自动播放方向，不改动页面列表（页面精简后续加入）',
    status: 'active',
  },
  {
    id: 'download',
    name: '下载与导出',
    description: '视频 / 字幕 / 弹幕导出',
    status: 'planned',
  },
];
