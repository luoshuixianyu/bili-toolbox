# 哔哩工具箱

浏览器扩展 + 本地网关 + 托盘桌面歌词窗，为 B 站、YouTube 与普通网页视频提供字幕同步、悬浮歌词、B 站合集顺序/倒放播放。当前版本 **v0.5.0**。

- 扩展：WXT + React + TypeScript（Manifest V3，Chrome / Edge）
- 本地网关：Node 零依赖，可选
- 桌面歌词窗：Windows 托盘程序（WinForms），无需 Folia
- 加载目录：`dist/chrome-mv3/`

## 功能概览

- **字幕桥接**：B 站视频/番剧、YouTube、任意带 HTML5 字幕轨的网页；支持 AI 与人工字幕、多语言。
- **播放同步**：拖动、暂停、倍速、切视频/切 P，字幕按真实播放时间跟随。
- **浏览器悬浮窗**：扩展内独立弹窗，不依赖后端，不置顶。
- **桌面歌词窗**：托盘程序的置顶歌词窗，支持拖动、缩放、锁定穿透、黑白主题。
- **页面优化**：B 站合集顺序/倒放播放，任意一条切换方向，换集无整页刷新。
- **Folia 联动**：Now Playing / PlayerCap / Stage API 三种接入，可选。
- **本地网关**：零依赖 Node 服务，提供推送、SSE 悬浮窗、只读歌词接口。
- **本地化**：字幕解析与推送均在本机完成，不经过第三方服务器。

## 两种悬浮窗

| | 浏览器悬浮窗 | 桌面歌词窗 |
| --- | --- | --- |
| 打开方式 | 扩展侧栏「打开悬浮窗」 | 托盘菜单 / 侧栏「桌面歌词窗」 |
| 置顶 | 否 | 是 |
| 依赖后端 | 否 | 是（托盘程序） |
| 交互 | 关闭 | 拖动、缩放、锁定穿透、黑白主题 |
| 适用 | 浏览器内使用 | 后台听歌、跨应用置顶显示 |

## 快速开始

1. 打开 `edge://extensions`（Chrome 为 `chrome://extensions`），开启开发者模式。
2. 「加载已解压的扩展程序」→ 选择 `dist/chrome-mv3`。
3. 需要桌面歌词窗或 Folia 联动时，双击 `hub/BiliHubTray.exe` 启动本地网关（Windows，托盘常驻）。
4. 扩展「设置 → 桥接后端」填 `http://127.0.0.1:17860`（留空也使用该默认地址）。
5. 打开视频，点击工具栏图标打开侧栏；字幕与歌词会按播放进度显示。

## 使用指南

### 字幕

- 侧栏选择字幕轨道；支持字幕偏移 ±0.5s、点击字幕行跳转。
- 无可用字幕时会自动清空，避免残留上一条视频的歌词。
- 轨道下拉中的「不使用字幕」可关闭当前视频字幕。

### 桌面歌词窗

- 托盘右键菜单：**显示歌词窗 / 锁定歌词窗 / 浅色歌词窗 / 关闭歌词窗**。
- 未锁定时可拖动窗口、拖四边/四角缩放；位置与大小会记住。
- 窗口右上角「锁定」按钮用于锁定；锁定后窗口点击穿透、不抢焦点，解锁与关闭只在托盘菜单操作。
- 「浅色歌词窗」切换黑白主题，重启后保持。
- 扩展侧栏「桌面歌词窗」可在后端运行时直接唤醒该窗口。

### 页面优化（B 站合集）

- 侧栏「页面优化」显示当前合集与集数。
- 「顺序播放」沿用 B 站默认连播；「倒放模式」从当前集向上（更旧）播放，到第一条停止。
- 只改变自动播放顺序，不移动或修改页面列表。

### Folia 联动（可选）

Folia → 设置 → 连接与集成 → 舞台模式，按需选择来源：

- **Now Playing**（9863）：标题与歌词跟随播放、暂停、切 P。
- **PlayerCap**（8765）：主窗口显示歌词、进度与播放状态。
- **Stage API**（32107）：网关通过静音音频媒体会话驱动妙控窗进度，适合需要置顶妙控窗的场景。

详细配置见 `hub/config.json`。

## 设置

扩展「设置」页可配置后端地址、推送开关、语言优先级、字幕偏移与悬浮窗主题。网关配置位于 `hub/config.json`，默认只监听 `127.0.0.1:17860`。

## 目录结构

```
bili-toolbox/
├─ README.md                 项目说明
├─ CHANGELOG.md              版本记录
├─ LICENSE                   MIT
├─ docs/                     架构与调研文档
├─ extension/                扩展源码、测试与配置
├─ hub/                      本地网关、托盘源码、配置与测试
│  └─ BiliHubTray.exe        托盘构建产物（可由 launcher/build.cmd 重建）
└─ dist/chrome-mv3/          扩展构建产物（可由源码重建）
```

## 开发与构建

```bash
cd extension
npm ci
npm run compile        # 类型检查
npm test               # 单元测试
npm run build          # 构建到 extension/.output/chrome-mv3
```

构建后把 `extension/.output/chrome-mv3` 同步到根 `dist/chrome-mv3`。

网关与托盘：

```bash
cd hub
npm test               # 网关断言 + HTTP/SSE 端到端
npm start              # 直接运行网关（默认 17860）
cd launcher
build.cmd              # 重新编译 BiliHubTray.exe（.NET Framework 4.x）
```

## 版本与更新

当前版本 **v0.5.0**。版本记录见 [CHANGELOG.md](CHANGELOG.md)，发布包见 [Releases](https://github.com/luoshuixianyu/bili-toolbox/releases)。

## 隐私与安全

- 网关默认只绑定 `127.0.0.1`，字幕数据仅在本机流转。
- 不读取或上传账号 Cookie；不向第三方服务发送字幕内容。

## 已知限制

- 桌面歌词窗仅支持 Windows；浏览器悬浮窗不支持置顶。
- 通用网页字幕依赖页面提供 HTML5 `<track>` 字幕轨，不覆盖所有站点。
- Folia 为可选外部程序，未安装时不影响字幕与桌面歌词窗使用。

## 致谢

- [Folia](https://github.com/chthollyphile/folia-major)：桌面歌词播放器。本项目的 Folia 联动基于其 Stage API、Now Playing 与 PlayerCap 接口，感谢项目作者与贡献者。

## 许可

本项目以 [MIT License](LICENSE) 开源。

## 反馈

问题与建议请提交到 [GitHub Issues](https://github.com/luoshuixianyu/bili-toolbox/issues)。