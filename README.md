# 哔哩工具箱 · 字幕桥接

模块化浏览器工具箱，第一个模块是**字幕桥接**：从 B 站 / YouTube / 任意 HTML5 视频抓取带时间轴的文本，按播放时钟同步，推送到本地网关（可转 Folia Now Playing），并在扩展内提供侧栏与悬浮歌词窗。

- 扩展形态：WXT + React + TypeScript，Manifest V3
- 本地网关：Node 零依赖（`hub/`，可选；用于 Folia 与只读歌词接口）
- 构建产物：`dist/chrome-mv3/`（可直接加载）

---

## 一、快速开始

### 1. 加载扩展

1. 打开 `edge://extensions`（Chrome 为 `chrome://extensions`），开启开发者模式。
2. 「加载已解压的扩展程序」→ 选择本包 `dist/chrome-mv3`。
3. 打开 B 站视频或 YouTube 视频 → 点击工具栏「哔哩工具箱」→ 打开侧栏。
4. 侧栏应显示站点适配器、字幕轨道、字幕列表与当前行。

> 重新构建扩展后，需要在扩展管理页点「重新加载」，并刷新视频页面，否则页面里仍是旧内容脚本。

### 2. （可选）启动本地网关

只有需要 Folia 联动或对外提供 `/v1/lyric` 时才需要。推荐直接双击 **`hub\BiliHubTray.exe`**：托盘常驻、无控制台窗口，自带开机自启、重启后端与日志入口。

调试时也可以在终端运行：

```bash
cd hub
npm start          # 默认 http://127.0.0.1:17860；同时监听 ws://127.0.0.1:9863/api/ws/lyric
```

然后在扩展「设置 → 桥接后端」填 `http://127.0.0.1:17860` 并保存。

**Folia 联动（Now Playing 模式）**：

1. 保持网关运行（日志出现 `[NowPlaying] 监听 ws://127.0.0.1:9863/api/ws/lyric`）。
2. Folia → 设置 → 连接与集成 → 启用 **Now Playing**（Folia 固定连接 `ws://localhost:9863/api/ws/lyric`）。
3. 播放视频后，Folia 会显示标题与歌词，并跟随暂停、拖动与切 P。

> 新版 Folia 的 Stage API 已移除歌词时钟接口，因此不再使用 Stage 推送；旧的 `foliaStage` 适配器默认关闭。

---

## 二、目录结构

```
bili-toolbox/
├─ README.md                 本文件
├─ LICENSE                   MIT 许可证
├─ docs/
│  ├─ 整体方案.md             架构设计与路线图
│  └─ 参考项目调研.md         竞品与源码调研
├─ extension/                扩展源码（开发目录）
│  ├─ package.json
│  ├─ entrypoints/           background / content / youtube-page / sidepanel / options / overlay
│  ├─ components/            React 侧栏 / 设置 / 悬浮窗
│  ├─ lib/
│  │  ├─ lyric/              统一模型、解析器、时间轴、LRC
│  │  ├─ capture/            RawSignal、时间轴仲裁、采样器、站点适配器
│  │  ├─ bridge/             推送客户端（兼容旧网关帧）
│  │  ├─ messaging/          扩展内部消息协议
│  │  ├─ engine.ts           字幕引擎
│  │  └─ toolbox/            模块注册表
│  ├─ tests/                 Vitest 单测
│  └─ test/                  通用字幕测试页与零依赖服务器
├─ dist/
│  └─ chrome-mv3/            构建产物（加载这个目录）
└─ hub/                      本地网关（可选）
   ├─ gateway/server.js      /api/push、/events、/v1/lyric、/lrc
   ├─ src/                  core / folia / now-playing / adapters / overlay
   ├─ launcher/             BiliHubTray.cs + build.cmd（托盘启动器源码）
   ├─ BiliHubTray.exe       一键后台启动网关（无控制台）
   ├─ config.json
   └─ tests/smoke.js
```

---

## 三、开发与测试

```bash
cd extension
npm ci
npm run dev            # WXT 开发模式（生成 .output/chrome-mv3-dev，加载该目录）
npm run compile        # TypeScript 类型检查
npm test               # 51 项单元测试（解析器/时间轴/展示索引/LRC/仲裁器/JSON3/分P/播放器接口）
npm run build          # 生产构建到 extension/.output/chrome-mv3
npm run test:page      # 本地测试页 http://127.0.0.1:17990
```

构建后把 `extension/.output/chrome-mv3` 的内容同步到根 `dist/chrome-mv3`（本包已附带一份构建产物）。

网关自检：

```bash
cd hub
npm test               # 核心断言 + HTTP/SSE 端到端
npm run demo           # 离线演示，打开 http://127.0.0.1:17860/
npm run probe          # 探测本机 Folia Stage（旧版兼容）
```

---

## 四、已实现能力

| 能力 | 状态 |
| --- | --- |
| B 站视频 / 番剧字幕（AI 与人工、多语言、登录态） | ✅ 真机可用 |
| 播放时钟采样 + 时间轴仲裁（拖动 / 暂停 / 倍速 / 换视频） | ✅ |
| 通用 HTML5 `<track>` 字幕（任意站点） | ✅ |
| YouTube 字幕（json3 时间轴 + 词级；timedtext 被拦截时回退 DOM 轨道） | ✅ 待更多真机验证 |
| 侧栏字幕列表、点击跳转、字幕偏移 ±0.5s | ✅ |
| 悬浮窗（独立弹窗、黑白两档；上一行 / 当前行 / 下一行 / 译文 / 进度） | ✅ |
| 推送到本地网关（兼容旧 `/api/push` 帧） | ✅ |
| 歌词格式：VTT / SRT / LRC / 增强 LRC / B 站 JSON / YouTube JSON3 | ✅ |

详细架构、协议、配置与已知限制见 [`docs/整体方案.md`](docs/整体方案.md)。

---

## 五、安全说明

- 网关默认只绑 `127.0.0.1`，无鉴权；不要做端口转发或反向代理。
- B 站字幕 URL 带临时 `auth_key`，代码只在页面上下文取完 JSON 后回传；日志已去掉 query，不记录鉴权参数。
- 字幕/歌词内容默认只在本机流转；外部翻译能力尚未接入。
- 不要把浏览器里其它站点的 Cookie、API Key、Token 写入项目文件或日志。

---

## 六、许可

本项目以 [MIT License](LICENSE) 开源。
