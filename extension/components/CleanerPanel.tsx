import type { CleanerStatus } from '../lib/messaging/protocol';
import type { PlayMode } from '../lib/cleaner/collection';

export function CleanerPanel({
  cleaner,
  onMode,
}: {
  cleaner: CleanerStatus | null;
  onMode: (mode: PlayMode) => void;
}) {
  if (!cleaner) {
    return (
      <section className="tb-card">
        <div className="tb-row">
          <span className="tb-site">合集播放</span>
        </div>
        <div className="tb-empty-text">当前页面不是 B 站视频，或内容脚本未连接。打开 B 站合集视频后可用。</div>
      </section>
    );
  }

  const c = cleaner.collection;
  const reverse = cleaner.mode === 'reverse';

  return (
    <section className="tb-card">
      <div className="tb-row">
        <span className="tb-site">合集播放</span>
        <span className="tb-mono">{reverse ? '倒放中' : '顺序播放'}</span>
      </div>

      {c ? (
        <>
          <div className="tb-title-line" title={c.title}>
            合集：{c.title || '未命名'}
          </div>
          <div className="tb-row">
            <span className="tb-muted">
              第 {c.index + 1} / 共 {c.count} 条
            </span>
          </div>
          <div className="tb-muted tb-ep-title" title={c.episode.title}>
            {c.episode.title}
          </div>
          <div className="tb-controls">
            <button
              className={`tb-btn ${reverse ? '' : 'primary'}`}
              onClick={() => onMode('forward')}
              title="播完自动进入下一条（更新）"
            >
              顺序播放
            </button>
            <button
              className={`tb-btn ${reverse ? 'primary' : ''}`}
              onClick={() => onMode('reverse')}
              title="从当前条目开始，播完自动进入上一条（更旧）"
            >
              倒放模式
            </button>
          </div>
          <div className="tb-notice">
            {reverse
              ? '倒放中：播完自动跳到上一条（更旧），到第一条停止。只改变播放顺序，页面列表位置不变。'
              : '顺序播放：沿用 B 站默认连播，播完进入下一条（更新）。切到倒放可向上播放。'}
          </div>
        </>
      ) : (
        <div className="tb-empty-text">当前视频不在合集中。打开 B 站合集视频后可用。</div>
      )}

      {cleaner.error && <div className="tb-notice warn">{cleaner.error}</div>}
      {cleaner.notice && <div className="tb-notice">{cleaner.notice}</div>}
    </section>
  );
}