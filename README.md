# 哔哩工具箱

在 Chrome 或 Edge 侧栏同步查看 B 站、YouTube 和带字幕轨的网页视频字幕，也可以把字幕显示在 Windows 置顶歌词窗。B 站合集支持顺序和倒序自动播放。

## 安装扩展

1. 打开 [最新版本 v0.5.3](https://github.com/luoshuixianyu/bili-toolbox/releases/tag/v0.5.3)，在 **Assets** 中下载 **Source code (zip)** 并解压。
2. 打开 `chrome://extensions` 或 `edge://extensions`，开启开发者模式，点击「加载已解压的扩展程序」，选择解压后的 `dist/chrome-mv3`。
3. 打开有字幕的视频，点击工具栏的「哔哩工具箱」图标打开侧栏。已打开的播放页可刷新一次。

升级时请同时更新扩展和整个 hub 目录。先退出旧托盘并备份本机配置，再启动新版托盘、重新加载扩展并刷新视频页。

## 使用功能

- **字幕桥接**可切换字幕轨、点击字幕跳转，也可用「打开悬浮窗」在独立浏览器窗口查看字幕。
- **桌面歌词窗**需要 Windows 和 Node.js 18 或更新版本。双击 `hub/BiliHubTray.exe` 启动本地网关，再点击侧栏的「桌面歌词窗」。右键歌词窗或打开托盘菜单，在「歌词排列」中选择仅当前句、当前句和下一句、前后各一句或当前句和后两句。支持缩放和深浅主题。锁定后可以点击穿透，在托盘菜单解锁。
- **播放来源**在网关收到字幕后出现在「字幕桥接」中。同时播放多个视频时，可自动跟随或锁定一路输出到桌面歌词窗和 Folia。侧栏预览仍跟随当前标签页。
- **页面优化**可切换 B 站合集的自动播放方向，页面上的合集列表保持原有顺序。默认开启「取消关注前确认」，在 UP 主主页和普通视频页取关时会提示确认。若 Edge 阻止脚本，请在地址栏旁的扩展菜单检查当前站点的扩展开关。
- **音符清理**可在扩展设置里开启，去除字幕中的 ♪、♫、🎵 等符号，保留原有的字幕时间轴。
- **Folia 联动**可通过本地网关使用 Now Playing、PlayerCap 或 Stage API。

本地网关默认监听 `127.0.0.1:17860`，字幕默认在本机处理。

## 从源码构建

在 `extension/` 中运行 `npm ci` 和 `npm run build`，构建结果位于 `extension/.output/chrome-mv3`。扩展和网关分别在 `extension/` 与 `hub/` 中运行 `npm test`。

## 反馈与许可

查看 [版本发布记录](https://github.com/luoshuixianyu/bili-toolbox/releases)，或到 [Issues](https://github.com/luoshuixianyu/bili-toolbox/issues) 反馈问题。Folia 联动使用 [Folia](https://github.com/chthollyphile/folia-major) 的公开接口。本项目采用 [MIT 许可证](LICENSE)。
