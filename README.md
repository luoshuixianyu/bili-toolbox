# 哔哩工具箱 · B站与 YouTube 桌面字幕

**Bilibili & YouTube subtitles in an always-on-top desktop overlay for Windows**

把 B站（哔哩哔哩 / Bilibili）、YouTube 和其他网页视频的字幕放到 Windows 桌面置顶悬浮窗。切到笔记、文档或游戏窗口时，字幕仍跟随视频进度。锁定浮窗后，鼠标可以直接点击下方的窗口。

工具箱读取网页已有的 CC 字幕、平台生成的 AI 字幕和 HTML5 文本轨，不录音，也不做语音识别。可以在 Chrome 或 Edge 侧栏切换字幕轨、一键导出 SRT，按需开启双语翻译。

## 把 B 站字幕放到桌面悬浮窗（置顶、鼠标穿透）

1. [安装浏览器扩展](#安装与升级)，在 Windows 上安装 Node.js 18 或更新版本，双击 `hub/BiliHubTray.exe`。
2. 播放有字幕的视频，打开「哔哩工具箱」侧栏，在「字幕桥接」中选好字幕轨，点击「桌面歌词窗」。
3. 把浮窗拖到合适的位置。右键选择「歌词窗背景」里的「透明底」，再勾选「锁定歌词窗」。要移动或调整窗口，在系统托盘菜单取消勾选即可。

### English quick start

Load `dist/chrome-mv3` as an unpacked extension in Chrome or Edge. On Windows, install Node.js 18 or later and run `hub/BiliHubTray.exe`. Play a video with captions, select a subtitle track in the sidebar, then click **桌面歌词窗** to open the floating window. Enable **锁定歌词窗** for click-through mode. Use the system tray menu to unlock it.

The extension reads existing captions, including platform-generated subtitles. It can export a full SRT file without the desktop app. Optional bilingual subtitles and AI features use the services you configure.

## 安装与升级

1. 在 [v1.1.0 发布页](https://github.com/luoshuixianyu/bili-toolbox/releases/tag/v1.1.0) 下载 **bili-toolbox-1.1.0-windows.zip** 并解压。GitHub 自动生成的 Source code (zip) 也包含构建好的扩展和托盘程序。
2. 打开 `edge://extensions` 或 `chrome://extensions`，开启开发者模式，点击「加载已解压的扩展程序」，选择解压后的 `dist/chrome-mv3`。
3. 打开有字幕的视频，点击工具栏的「哔哩工具箱」图标。已打开的播放页请刷新一次。

只看字幕、导出 SRT 或使用浏览器悬浮窗，无需启动后端。要用桌面歌词窗、智能处理或 Folia，请在 Windows 上安装 Node.js 18 或更新版本，双击 `hub/BiliHubTray.exe`。

**从旧版升级**时，先退出托盘，备份自己修改过的 `hub/config.json`。同时更新整个 `hub` 和 `dist/chrome-mv3`，重新启动托盘、重新加载扩展并刷新视频页。

## 使用字幕

- **字幕桥接**可以切换字幕轨、跳到上一句或下一句、调节显示偏移。点击「导出字幕」即可下载当前整轨 SRT，包含已有译文。若翻译尚未结束，请等处理完成再导出完整双语字幕。
- **AI 总结 / 提问**会打开弹窗。选择视频总结或输入问题，确认后才向配置的模型发送整轨字幕。此功能可单独使用，无需打开智能字幕。
- **字幕处理**中的智能字幕、校正原文、智能断句和双语翻译默认关闭。开启「智能字幕」后，在下方选择「校正原文」或「智能断句」。只需要翻译时，单独勾选「双语翻译」即可。音符和常见音频标记过滤默认开启，可在扩展设置中关闭。
- **播放来源**在多路视频同时播放时可自动跟随或锁定一路，控制桌面歌词窗与 Folia 的输出。侧栏仍跟随当前标签页。

## 配置翻译和模型

从侧栏「后端管理」或托盘「智能字幕设置」打开管理页，默认地址为 `http://127.0.0.1:17860/settings`。

| 需求 | 设置方法 |
| --- | --- |
| 双语翻译 | 选择 MyMemory 或 Microsoft Translator，再选目标语言。MyMemory 免密钥，有公共额度限制。微软服务需要自己的 Azure 密钥及对应资源区域，可选 F0 免费层。翻译独立于大模型。 |
| 校正和断句 | 填写兼容 Chat Completions 或 Responses 的地址、模型名和密钥，启用智能字幕并选择校正或断句。「日常模式」侧重错字、标点和专名，「歌词模式」侧重保留反复、衬词、方言和混唱。两种模式均使用已配置的模型。 |
| 提示词与术语 | 可编辑术语表和各项提示词，查看与恢复默认值。修改后点击「保存设置」。 |

处理完成后，侧栏显示处理句数和实际改动的原文句数。更换目标语言时，工具箱会复用本机已缓存的校正结果。若要清空缓存，建议先关闭智能字幕和双语翻译并保存，避免立即重新请求。

**数据与费用**　启用翻译或调用模型会把相关字幕发送给所选服务，云端服务可能计费。网关将密钥以明文保存在当前用户的本机设置文件中。请勿分享个人配置、缓存或日志。

## 歌词窗与页面优化

- **桌面歌词窗**支持四种歌词排列，背景可选深色、浅色或透明底。右键歌词窗或打开托盘菜单，在「歌词字号」选择 20 至 48 px。锁定后鼠标可穿透，从托盘菜单解锁。
- **Folia 联动**可用 Now Playing、PlayerCap 或 Stage API。使用妙控窗时，建议选择 Stage API。开启双语翻译后，网关会分批更新双语歌词，并跟随网页播放器同步播放、暂停和跳转进度。
- **页面优化**支持 B 站合集顺序或倒序播放。「取消关注前确认」默认开启，在 UP 主主页和视频页取关时提示确认。

## 常见问题

### 怎么把 B 站字幕放到桌面上，只显示文字？

打开「桌面歌词窗」，将「歌词窗背景」设为「透明底」，在「歌词排列」中选择只显示当前句，再锁定窗口。需要保留上下文时，也可以显示前后句。

### 字幕怎么置顶，才能不被游戏挡住？

桌面歌词窗打开后会自动置顶。若独占全屏游戏挡住字幕，可以试试窗口化或无边框窗口模式。锁定控制的是鼠标穿透，无法保证浮窗覆盖所有全屏应用。

### YouTube 视频没有字幕轨，能实时生成字幕吗？

不能。工具箱可以读取 YouTube 已提供的自动字幕。若视频没有可用的文本字幕轨，工具箱无法直接从声音生成字幕。

## 从源码构建

在 `extension/` 中运行 `npm ci`、`npm run compile` 和 `npm run build`，构建结果位于 `extension/.output/chrome-mv3`。在 `extension/` 和 `hub/` 中分别运行 `npm test`。Windows 托盘可在退出旧程序后运行 `hub/launcher/build.cmd` 重新构建。

## 反馈与许可

查看 [版本记录](https://github.com/luoshuixianyu/bili-toolbox/releases)，或到 [Issues](https://github.com/luoshuixianyu/bili-toolbox/issues) 反馈问题。Folia 联动使用 [Folia](https://github.com/chthollyphile/folia-major) 的公开接口。本项目采用 [MIT 许可证](LICENSE)。
