# 哔哩工具箱

浏览器扩展 + 本地网关 + 桌面歌词窗：为 B 站、YouTube 与普通网页视频提供字幕同步、悬浮歌词，以及 B 站合集顺序/倒放播放。当前版本 **v0.5.2**。

- 扩展：WXT + React + TypeScript（Manifest V3，Chrome / Edge）
- 本地网关：Node 零依赖，可选
- 桌面歌词窗：Windows 托盘程序，无需 Folia
- 加载目录：`dist/chrome-mv3/`

## 功能

- B 站视频/番剧、YouTube、带 HTML5 字幕轨的网页字幕抓取，按播放时间同步。
- 浏览器悬浮窗与 Windows 桌面歌词窗（置顶、缩放、锁定穿透、黑白主题）。
- B 站合集顺序/倒放播放，换集无整页刷新。
- 可选清理 AI 字幕中的音符符号（♪ ♫ 🎵 等），不改变时间轴。
- 可选 Folia 联动：Now Playing / PlayerCap / Stage API。
- 字幕、歌词与播放数据只在本机流转。

## 快速开始

1. 打开 `edge://extensions`（Chrome 为 `chrome://extensions`），开启开发者模式，加载 `dist/chrome-mv3`。
2. 需要桌面歌词窗时，双击 `hub/BiliHubTray.exe` 启动本地网关（Windows，托盘常驻）。
3. 扩展「设置 → 桥接后端」填 `http://127.0.0.1:17860`（留空也使用默认地址）。
4. 打开视频，使用侧栏字幕；托盘菜单可显示桌面歌词窗。

## 桌面歌词窗

- 托盘右键：显示 / 锁定 / 浅色 / 关闭歌词窗。
- 未锁定时可拖动、拖四边缩放；右上角「锁定」后点击穿透、不抢焦点，解锁只在托盘菜单操作。
- 扩展侧栏「桌面歌词窗」可直接唤醒。

## 开发与构建

```bash
cd extension
npm ci
npm run compile
npm test
npm run build      # 产物在 extension/.output/chrome-mv3
```

网关与托盘：

```bash
cd hub
npm test
npm start          # 网关，默认 17860
cd launcher && build.cmd
```

## 版本与反馈

当前版本 **v0.5.2**，更新见 [Releases](https://github.com/luoshuixianyu/bili-toolbox/releases)；问题与建议请提交到 [Issues](https://github.com/luoshuixianyu/bili-toolbox/issues)。

## 隐私与安全

- 网关默认只绑定 `127.0.0.1`，不读取或上传账号 Cookie，字幕数据仅在本机处理。

## 致谢与许可

- 感谢 [Folia](https://github.com/chthollyphile/folia-major)：桌面歌词播放器，本项目的 Folia 联动基于其公开接口。
- 本项目以 [MIT License](LICENSE) 开源。