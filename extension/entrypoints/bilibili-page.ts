/**
 * B 站主世界桥接：调用页面内部的合集切换函数。
 *
 * 合集列表条目是 Vue 组件（`.video-pod__item[data-key=BV…]`），
 * 组件及父链上的 `handleItemClick(info)` 就是真实点击使用的换集入口。
 * 隔离世界读不到 `__vue__`，因此由本脚本在 MAIN world 执行，并通过
 * window.postMessage 与内容脚本通信。
 */
interface BiliEpisodeInfo {
  bvid?: string;
  [key: string]: unknown;
}

interface BiliPlaylistComponent {
  $parent?: BiliPlaylistComponent | null;
  parent?: BiliPlaylistComponent | null;
  _props?: { info?: BiliEpisodeInfo };
  props?: { info?: BiliEpisodeInfo };
  handleItemClick?: (info: BiliEpisodeInfo) => void;
}

interface BiliElement extends HTMLElement {
  __vue__?: BiliPlaylistComponent;
  __vueParentComponent?: BiliPlaylistComponent;
}

export default defineUnlistedScript(() => {
  const w = window as unknown as Record<string, unknown>;
  if (w.__TB_BILI_BRIDGE__) return;
  w.__TB_BILI_BRIDGE__ = true;

  const reply = (id: string, ok: boolean, reason?: string) => {
    window.postMessage({ source: 'tb-page', type: 'tb-bili-select-result', id, ok, reason }, location.origin);
  };

  window.addEventListener(
    'message',
    (event: MessageEvent) => {
      if (event.source !== window) return;
      const data = event.data as { source?: string; type?: string; id?: string; bvid?: string } | null;
      if (!data || data.source !== 'tb-content' || data.type !== 'tb-bili-select') return;
      if (!data.id || typeof data.bvid !== 'string' || !/^BV[0-9A-Za-z]+$/.test(data.bvid)) return;

      try {
        const selector = `.video-pod__item[data-key="${CSS.escape(data.bvid)}"], .pod-item[data-key="${CSS.escape(data.bvid)}"]`;
        const item = document.querySelector<BiliElement>(selector);
        const comp = item?.__vue__ ?? item?.__vueParentComponent;
        const info = comp?._props?.info ?? comp?.props?.info;
        if (!item || !comp || info?.bvid !== data.bvid) {
          reply(data.id, false, 'item-not-found');
          return;
        }
        let target: BiliPlaylistComponent | null | undefined = comp;
        while (target && typeof target.handleItemClick !== 'function') {
          target = target.$parent ?? target.parent;
        }
        if (!target) {
          reply(data.id, false, 'handler-not-found');
          return;
        }
        target.handleItemClick?.(info);
        reply(data.id, true);
      } catch (e) {
        reply(data.id, false, e instanceof Error ? e.message : String(e));
      }
    },
    { passive: true },
  );
});