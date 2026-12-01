/**
 * 适配器入口：内容脚本从这里拿到注册表。
 * 站点专用适配器先注册（优先），通用适配器最后。
 */
import { adapterRegistry } from '@@/lib/capture/site-adapter';
import { createBilibiliAdapter } from './bilibili';
import { createYouTubeAdapter } from './youtube';
import { createGenericTrackAdapter } from './generic-track';

export { adapterRegistry };
export type { SiteAdapter, AdapterContext, AdapterStatus, PageEvent } from '@@/lib/capture/site-adapter';

adapterRegistry.register(createBilibiliAdapter());
adapterRegistry.register(createYouTubeAdapter());
adapterRegistry.register(createGenericTrackAdapter());
