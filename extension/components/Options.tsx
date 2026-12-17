import { useEffect, useState } from 'react';
import { useSettings } from './hooks';
import type { BridgeSettings } from '../lib/messaging/protocol';

export function Options() {
  const { settings, update, loaded } = useSettings();
  const [draft, setDraft] = useState<BridgeSettings>(settings);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (loaded) setDraft(settings);
  }, [loaded, settings]);

  const save = () => {
    update(draft);
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
    // 广播给所有内容脚本
    void chrome.tabs.query({}).then((tabs) => {
      for (const t of tabs) {
        if (t.id !== undefined) void chrome.tabs.sendMessage(t.id, { type: 'settings-changed' }).catch(() => undefined);
      }
    });
  };

  return (
    <div className="tb-root options">
      <header className="tb-header">
        <div className="tb-brand">
          <span className="tb-logo">哔</span>
          <div>
            <div className="tb-title">哔哩工具箱 · 设置</div>
            <div className="tb-sub">字幕模块</div>
          </div>
        </div>
      </header>

      <section className="tb-card">
        <h3 className="tb-h3">桥接后端</h3>
        <p className="tb-hint">
          留空时自动使用默认网关 <code>http://127.0.0.1:17860</code>（需托盘启动器或 `npm start` 已运行）。
          也可以填写其他地址；字幕与播放时钟会推送给后端，再由后端转给 Folia Now Playing。
        </p>
        <label className="tb-field">
          <span>后端地址</span>
          <input
            type="text"
            placeholder="http://127.0.0.1:17860"
            value={draft.endpoint}
            onChange={(e) => setDraft({ ...draft, endpoint: e.target.value })}
          />
        </label>
        <label className="tb-field">
          <span>共享 Token（可选）</span>
          <input
            type="text"
            placeholder="后端未启用鉴权时留空"
            value={draft.token}
            onChange={(e) => setDraft({ ...draft, token: e.target.value })}
          />
        </label>
        <div className="tb-inline">
          <label className="tb-check">
            <input
              type="checkbox"
              checked={draft.pushEnabled}
              onChange={(e) => setDraft({ ...draft, pushEnabled: e.target.checked })}
            />
            推送字幕与时钟
          </label>
          <label className="tb-check">
            <input
              type="checkbox"
              checked={draft.preferHuman}
              onChange={(e) => setDraft({ ...draft, preferHuman: e.target.checked })}
            />
            优先人工字幕
          </label>
        </div>
        <label className="tb-field">
          <span>推送节流（毫秒）</span>
          <input
            type="number"
            min={50}
            max={1000}
            value={draft.pushIntervalMs}
            onChange={(e) => setDraft({ ...draft, pushIntervalMs: Number(e.target.value) || 150 })}
          />
        </label>
      </section>

      <section className="tb-card">
        <h3 className="tb-h3">字幕选择</h3>
        <label className="tb-field">
          <span>语言优先级（逗号分隔，前缀匹配）</span>
          <input
            type="text"
            value={draft.langPriority.join(',')}
            onChange={(e) => setDraft({ ...draft, langPriority: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })}
          />
        </label>
        <label className="tb-field">
          <span>歌词偏移（毫秒，正数=字幕更晚出现）</span>
          <input
            type="number"
            step={100}
            value={draft.offsetMs}
            onChange={(e) => setDraft({ ...draft, offsetMs: Number(e.target.value) || 0 })}
          />
        </label>
        <label className="tb-check">
          <input
            type="checkbox"
            checked={draft.stripMusicNotes}
            onChange={(e) => setDraft({ ...draft, stripMusicNotes: e.target.checked })}
          />
          清理字幕中的音符符号（♪ ♫ 🎵 等，不改变时间轴）
        </label>
      </section>

      <section className="tb-card">
        <h3 className="tb-h3">权限与站点</h3>
        <p className="tb-hint">
          B 站与 YouTube 在安装时即获得权限。其他网站的通用字幕检测需要在侧栏点击「在此站点启用」，会按站点请求权限，不会一次性放开全部网站。
        </p>
      </section>

      <div className="tb-actions">
        <button className="tb-btn primary" onClick={save} disabled={!loaded}>
          保存
        </button>
        {saved && <span className="tb-saved">已保存</span>}
      </div>
    </div>
  );
}
