# 哔哩工具箱 · 字幕模块（v0.1）

> 模块化浏览器工具箱，首个模块：**字幕桥接**。
> 目标：把 B 站 / YouTube / 任意 HTML5 视频的字幕抓出来，按播放时钟同步，推到本地后端（本包 `hub/` 网关 → Folia Stage）和扩展内悬浮窗。
> 技术栈：WXT 0.21 + React 19 + TypeScript + Vitest；MV3。

---

## 0. 三分钟跑起来

```bash
cd extension
npm install          # 已安装可跳过
npm run build        # 产出 .output/chrome-mv3
```

1. 浏览器打开 `chrome://extensions`（Edge 为 `edge://extensions`），开启开发者模式。
2. 「加载已解压的扩展程序」→ 选择 `.output/chrome-mv3`。
3. 打开 B 站视频或 YouTube 视频 → 点击工具栏图标打开侧栏 → 应看到适配器、字幕轨道、字幕列表与当前行。
4. （可选）启动本地网关，让字幕同时流向 Folia：

   推荐直接双击 `hub\BiliHubTray.exe`（托盘常驻、无控制台窗口）；调试时也可用：

```bash
cd ../hub
npm start            # 默认 http://127.0.0.1:17860
```

5. 扩展侧栏 → 设置 → 桥接后端填 `http://127.0.0.1:17860` → 保存。

开发模式（带热更新）：

```bash
npm run dev          # 生成 .output/chrome-mv3-dev，加载该目录
```

---

## 1. 当前已实现

| 能力 | 状态 |
| --- | --- |
| B 站视频 / 番剧字幕（AI 与人工、多语言切换、登录态） | ✅ |
| 播放进度采样 + 时间轴仲裁（拖动 / 暂停 / 倍速 / 分 P 换会话） | ✅ |
| 通用 HTML5 `<track>` 字幕（任意站点的文本轨） | ✅ |
| YouTube 字幕（json3 时间轴 + 词级；timedtext 被拦截时回退 DOM 轨道） | ✅（见 §5 限制） |
| YouTube 广告冻结、播放器选择器评分 | ✅ |
| 侧栏字幕列表、点击跳转、字幕偏移 ±0.5s | ✅ |
| 悬浮窗（独立窗口 / popup，上一行 / 当前行 / 下一行 / 译文） | ✅ |
| 推送到 `hub/` 本地网关（`/api/push` 兼容帧） | ✅ |
| 扩展内直接查看（不配置后端也能用） | ✅ |
| 歌词文件解析：VTT / SRT / LRC / 增强 LRC / B 站 JSON / YouTube json3 | ✅（lib/lyric） |
| 翻译轨 / 多源歌词联邦 / Folia Stage 直连 | ⏳ 下一阶段 |

---

## 2. 模块化工具箱设计

```
bili-toolbox/
├─ entrypoints/                 WXT 入口
│  ├─ background.ts             状态中枢：缓存各标签页状态、广播当前行
│  ├─ content.ts                字幕模块内容脚本（胶水）
│  ├─ youtube-page.ts           主世界脚本（YouTube 播放器内部对象/广告）
│  ├─ sidepanel/                工具箱侧栏（模块路由 + 字幕面板）
│  ├─ options/                  设置页
│  └─ overlay/                  歌词悬浮窗
├─ lib/
│  ├─ lyric/                    统一数据模型与纯函数
│  │  ├─ types.ts               LyricDoc / TrackInfo
│  │  ├─ parsers.ts             VTT/SRT/LRC/增强LRC/B站JSON + 格式识别
│  │  ├─ json3.ts               YouTube timedtext
│  │  ├─ timeline.ts            二分/快照/本地外推/词级进度
│  │  └─ lrc.ts                 LRC / tLrcContent 序列化
│  ├─ capture/                  采集层
│  │  ├─ raw-signal.ts          RawPlaybackSignal
│  │  ├─ timeline-arbiter.ts    广告/拖动/身份/漂移仲裁
│  │  ├─ sampler.ts             媒体采样 + 推帧节流
│  │  ├─ site-adapter.ts        适配器接口与注册表
│  │  └─ adapters/              bilibili / youtube / generic-track
│  ├─ bridge/push-client.ts     推送后端（兼容旧网关帧）
│  ├─ messaging/protocol.ts     扩展内部消息协议
│  ├─ engine.ts                 字幕引擎（适配器 → 仲裁 → 行/推送/上报）
│  └─ toolbox/modules.ts        工具箱模块注册表（UI）
├─ components/                  React 组件（侧栏/设置/悬浮窗）
├─ tests/                       Vitest 单测（27 项）
└─ test/                        本地测试页与零依赖服务器
```

**新增一个功能模块的步骤**：在 `lib/toolbox/modules.ts` 加一行 → 新建 `lib/<module>/` 与入口/组件 → 侧栏自动出现。字幕模块就是按这个约定落地的第一个模块。

---

## 3. 采集架构（为什么不是直接读 currentTime）

```
站点适配器（RawSignalProducer）
  └─ 只如实采样：位置/时长/状态/速率/媒体身份/广告事件
        ↓
TimelineArbiter
  ├─ 身份变化 → 新会话（分 P / 换视频）
  ├─ 广告 / 缓冲 → 冻结在最后内容位置
  ├─ 拖动 → 直接锚定新位置，禁止倒扫
  └─ 漂移修正 → 锚点 + 速率外推
        ↓
Bridge 协议（clock 帧，150ms 节流）
```

这一层来自调研结论（LyricStage / asbplayer），已在单测中覆盖广告、拖动、暂停、身份切换、丢源。

---

## 4. 与现有网关的兼容

`lib/bridge/push-client.ts` 默认发送**新协议字段**（`doc` / `clock` / `identity`），同时附带旧网关需要的 `payload` 形状（`bvid/cid/lang/body[]`）与 `languages` 字段。本包 `hub/gateway/server.js` 无需修改即可消费：

- `type: subtitle` → 归一化 `body[]` → 悬浮窗 / `/v1/lyric` / Folia Stage
- `type: clock` → 时间轴
- `type: end` → 清场

注意：旧网关是**单会话**模型，两个标签页同时推送会互相覆盖；扩展侧是每标签页独立状态。

---

## 5. 已知限制

| 限制 | 说明 |
| --- | --- |
| YouTube timedtext 可能被 PoToken 拦截 | 匿名 timedtext 失败时回退 `video.textTracks`（只有浏览器已加载的 cue，可能随播放滚动）；登录态、页面 API 轨道在部分视频上不可得 |
| YouTube DOM 轨道是增量加载的 | 可能只有少量 cue；标题/时长取自页面 |
| 硬字幕 / 直播 | 没有文本轨，当前不支持（规划中：ASR） |
| 通用站点需要手动授权 | 安装时只授予 B 站/YouTube；其他站点在侧栏点「在此站点启用」，按源请求权限 |
| 悬浮窗不是真置顶 | 当前是独立 popup 窗口（黑白两档）；真置顶+鼠标穿透需要 Tauri 壳（见 `整体方案.md`） |
| Folia 对接 | 通过本地网关的 Now Playing 模式（`ws://localhost:9863`）；需保持网关常驻 |
| 单会话网关 | 多标签同时播放时后端只认最后推送者 |

---

## 6. 测试

```bash
npm test              # Vitest：解析器 / 时间轴 / LRC / 仲裁器 / json3（27 项）
npm run compile       # TypeScript 类型检查
npm run test:page     # http://127.0.0.1:17990 通用字幕测试页
```

测试页用法：打开页面 → 播放 → 扩展侧栏「在此站点启用」→ 授予 `127.0.0.1` 权限 → 侧栏出现字幕列表，当前行随静音音轨推进。

---

## 7. 下一步

1. **YouTube 轨道可靠性**：接入 `ytInitialPlayerResponse` / PoToken 兜底，或与 asbplayer 的检测思路对齐（只参考设计）。
2. **翻译轨**：同站第二字幕轨对齐，输出 `translation` 行与 `tLrcContent`。
3. **Folia 直连**：网关内新增适配器，把 `LyricDoc` 转成 Stage LRC 推送，验证真机。
4. **Tauri 悬浮窗**：复用 `overlay.html`，加置顶/穿透/托盘。
5. **更多工具箱模块**：播放增强、页面净化、下载导出。

---

## 8. 相关文档

- 上级方案：`../docs/整体方案.md`（含附录 A 调研修订）
- 调研报告：`../docs/参考项目调研.md`
- 本地网关：`../hub/`（HTTP + SSE + Folia Stage 适配器，零依赖）
- 构建产物：`../dist/chrome-mv3/`
