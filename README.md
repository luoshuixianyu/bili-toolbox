# 哔哩工具箱

模块化浏览器工具箱。当前提供**字幕桥接**与**页面净化**：从 B 站 / YouTube / 通用 HTML5 视频抓取字幕，按播放时钟同步到侧栏与悬浮窗；B 站合集支持顺序/倒放播放。

- 扩展：WXT + React + TypeScript（Manifest V3）
- 本地网关：Node 零依赖，可选，用于 Folia 联动与只读歌词接口
- 加载目录：`dist/chrome-mv3/`

## 功能

- B 站视频 / 番剧字幕（AI 与人工、多语言、登录态）
- YouTube 字幕（json3 时间轴与词级，支持 PoToken 场景）
- 通用 HTML5 `<track>` 字幕（任意站点）
- 播放时钟同步：拖动、暂停、倍速、换视频/切 P
- 侧栏字幕列表、点击跳转、±0.5s 偏移；独立悬浮歌词窗
- 推送到本地网关，支持 Folia 的 Now Playing / PlayerCap / Stage API
- Folia 妙控窗进度：静音音频 Stage 媒体会话，自动跟随浏览器进度
- 页面净化：B 站合集顺序/倒放播放，只改自动播放方向，不改页面列表

## 快速开始

1. 打开 `edge://extensions`（Chrome 为 `chrome://extensions`），开启开发者模式。
2. 「加载已解压的扩展程序」→ 选择 `dist/chrome-mv3`。
3. 打开视频页，点击工具栏图标打开侧栏；字幕会按播放进度显示在侧栏与悬浮窗。

### 可选：本地网关与 Folia

需要 Folia 联动时，双击 `hub/BiliHubTray.exe` 启动后台网关（托盘常驻、无控制台），在扩展「设置 → 桥接后端」填 `http://127.0.0.1:17860`（留空也使用该默认地址）。

Folia → 设置 → 连接与集成 → 舞台模式，按需选择来源：

- **Now Playing**（9863）：标题与歌词跟随播放、暂停、切 P。
- **PlayerCap**（8765）：主窗口显示歌词、进度与播放状态。
- **Stage API**（32107）：网关通过静音音频媒体会话驱动妙控窗进度，适合需要置顶妙控窗的场景。

详细配置见 `hub/config.json` 与 [`docs/整体方案.md`](docs/整体方案.md)。

## 开发

```bash
cd extension
npm ci
npm run dev        # WXT 开发模式
npm run compile    # 类型检查
npm test           # 单元测试
npm run build      # 构建到 extension/.output/chrome-mv3
```

构建后将 `.output/chrome-mv3` 的内容同步到根 `dist/chrome-mv3`。网关测试：`cd hub && npm test`。

## 版本

当前版本 **v0.3.0**。更新记录见 [Releases](https://github.com/luoshuixianyu/bili-toolbox/releases)。

## 安全

- 网关默认只绑定 `127.0.0.1`，字幕数据仅在本机流转。

## 致谢

- [Folia](https://github.com/chthollyphile/folia-major)：桌面歌词播放器。本项目的 Folia 联动基于其 Stage API、Now Playing 与 PlayerCap 接口，感谢项目作者与贡献者。

## 许可

本项目以 [MIT License](LICENSE) 开源。