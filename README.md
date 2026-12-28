# 哔哩工具箱

在 Chrome 或 Edge 侧栏查看 B 站、YouTube 和带 HTML5 字幕轨的网页视频。可以一键导出整轨 SRT，也可以把字幕放到 Windows 桌面。需要翻译、校正、总结或提问时，再连接本地网关。

## 安装与升级

1. 在 [v1.0.0 发布页](https://github.com/luoshuixianyu/bili-toolbox/releases/tag/v1.0.0) 下载 **bili-toolbox-1.0.0-windows.zip** 并解压。GitHub 自动生成的 Source code (zip) 也包含构建好的扩展和托盘程序。
2. 打开 `edge://extensions` 或 `chrome://extensions`，开启开发者模式，点击「加载已解压的扩展程序」，选择解压后的 `dist/chrome-mv3`。
3. 打开有字幕的视频，点击工具栏的「哔哩工具箱」图标。已打开的播放页请刷新一次。

只看字幕、导出 SRT 或使用浏览器悬浮窗，无需启动后端。要用桌面歌词窗、智能处理或 Folia，请在 Windows 上安装 Node.js 18 或更新版本，双击 `hub/BiliHubTray.exe`。

**从旧版升级**时，先退出托盘，备份自己修改过的 `hub/config.json`。同时更新整个 `hub` 和 `dist/chrome-mv3`，重新启动托盘、重新加载扩展并刷新视频页。

## 使用字幕

- **字幕桥接**可以切换字幕轨、跳到上一句或下一句、调节显示偏移。点击「导出字幕」即可下载当前整轨 SRT，包含已有译文。若翻译尚未结束，请等处理完成再导出完整双语字幕。
- **AI 总结 / 提问**会打开弹窗。选择视频总结或输入问题，确认后才向配置的模型发送整轨字幕。此功能可单独使用，无需打开智能字幕。
- **字幕处理**中的智能字幕、校正原文、智能断句和双语翻译默认关闭。侧栏勾选后立即生效。音符和常见音频标记过滤默认开启，可在扩展设置中关闭。
- **播放来源**在多路视频同时播放时可自动跟随或锁定一路，控制桌面歌词窗与 Folia 的输出。侧栏仍跟随当前标签页。

## 配置翻译和模型

从侧栏「后端管理」或托盘「智能字幕设置」打开管理页，默认地址为 `http://127.0.0.1:17860/settings`。

| 需求 | 设置方法 |
| --- | --- |
| 双语翻译 | 选择 MyMemory 或 Microsoft Translator，再选目标语言。MyMemory 免密钥，有公共额度限制。微软服务需要自己的 Azure 密钥及对应资源区域，可选 F0 免费层。翻译独立于大模型。 |
| 校正和断句 | 填写兼容 Chat Completions 或 Responses 的地址、模型名和密钥，启用智能字幕并选择校正或断句。 |
| 提示词与术语 | 可编辑术语表和各项提示词，查看与恢复默认值。修改后点击「保存设置」。 |

**数据与费用**　启用翻译或调用模型会把相关字幕发送给所选服务，云端服务可能计费。网关将密钥以明文保存在当前用户的本机设置文件中。请勿分享个人配置、缓存或日志。

## 歌词窗与页面优化

- **桌面歌词窗**支持四种歌词排列，背景可选深色、浅色或透明底。右键歌词窗或打开托盘菜单，在「歌词字号」选择 20 至 48 px。锁定后鼠标可穿透，从托盘菜单解锁。
- **Folia 联动**可用 Now Playing、PlayerCap 或 Stage API。要显示增量译文，建议用 Now Playing 或 PlayerCap。Stage Media 保留原轨。
- **页面优化**支持 B 站合集顺序或倒序播放。「取消关注前确认」默认开启，在 UP 主主页和视频页取关时提示确认。

## 从源码构建

在 `extension/` 中运行 `npm ci`、`npm run compile` 和 `npm run build`，构建结果位于 `extension/.output/chrome-mv3`。在 `extension/` 和 `hub/` 中分别运行 `npm test`。Windows 托盘可在退出旧程序后运行 `hub/launcher/build.cmd` 重新构建。

## 反馈与许可

查看 [版本记录](https://github.com/luoshuixianyu/bili-toolbox/releases)，或到 [Issues](https://github.com/luoshuixianyu/bili-toolbox/issues) 反馈问题。Folia 联动使用 [Folia](https://github.com/chthollyphile/folia-major) 的公开接口。本项目采用 [MIT 许可证](LICENSE)。
