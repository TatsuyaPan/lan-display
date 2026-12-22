# Electron 远控运行协议

当前协议版本为 **1**。Electron 主机提供 HTTP 等待页、WebSocket 信令和 WebRTC 媒体/控制通道。WebSocket 首条 `rooms` 消息包含 `protocolVersion: 1`。客户端 `join` 也应提交同一字段。主机拒绝它不支持的显式版本。移动端通过系统发现服务获取主机地址，使用 WKWebView 或 Android WebView 加载同一观看页。

## 局域网发现

主机在 HTTP 开始监听后通过 mDNS 公告 `_unidt-display._tcp.local.`。PTR 指向服务实例，SRV 提供实际端口和目标名，A 提供私网 IPv4，TXT 包含 `v=1`。创建被控房间后，公告增加 `room=1`，搜索结果指向 `/remote`。桌面端切换状态时撤销旧实例再公告新实例，关闭房间后恢复指向 `/` 的观看大厅。公告不包含房间令牌、目录或内容。换端口和退出时发送 TTL 为零的离线通知。桌面端每 10 秒查询一次，未续期的设备 30 秒后移除。iOS 使用 Bonjour，Android 使用 NSD。详见[自动发现说明](lan-discovery.md)。

## 主机生命周期

Electron 启动时分配一个房间并开始 LAN 服务。管理窗口的地址始终可用。服务默认使用固定端口 `12316`，也可以在管理窗口指定其他端口；设置会保留到下次启动。固定端口不可用时应用会报告冲突并保持服务停止，用户更换可用端口后恢复。运行中切换端口必须经过用户确认；确认后关闭旧端口服务和现有观看连接，再在新端口启动服务。没有打开网页时，`GET /` 提供等待页，`GET /api/rooms` 返回房间列表且 `ready` 为 `false`。内容窗口开始采集后，房间 `ready` 变为 `true`。停止或关闭内容会回到等待状态，LAN 服务和房间地址不变。退出 Electron 后服务关闭。

内容窗口打开后会在右上角显示连接信息浮层，沿用观看端的暗色菜单样式。浮层包含服务端口与局域网地址、采集分辨率和帧率、上传码率、WebRTC 连接数、编码、累计丢帧和丢包、抖动、RTT、限制原因及每个观看端的发送状态。多台观看端同时加入时，浮层保留汇总数据，每 5 秒轮换一个观看端的详情。小窗口优先显示采集结果、连接数和地址。观看端通过控制 DataChannel 每秒回传接收统计，主控端的发送统计来自 `RTCRtpSender`。应用菜单“主控”和快捷键 `CmdOrCtrl+Shift+I` 控制浮层显示或隐藏；浮层是内容窗口的子窗口，不参与内容页面的 WebRTC 捕获。内容窗口隐藏或最小化时，浮层随之隐藏，恢复时沿用菜单的显示设置。关闭内容窗口会同时销毁浮层。

“主控”菜单分别提供“内容全屏”和“退出内容全屏”。macOS 的进入快捷键为 `Control+Command+F`，Windows/Linux 为 `F11`；三个平台均可按 `Esc` 退出。菜单监听内容窗口的 `enter-full-screen` 和 `leave-full-screen` 事件，实时启用对应操作。

LAN 提供等待页、`/view` 和 `/app/*` 观看端资源、`/api/rooms` 只读状态、`/signal` 和 `/remote` 房间入口。原始导入网页仅由 loopback 内容服务提供。主机令牌只在本机内部使用。

### 验证发布包的连接信息浮层

解压发布包后，将 `DISPLAY_TEST_EXECUTABLE` 指向包内的可执行文件。测试使用临时配置和独立端口，覆盖隐藏、最小化、恢复、全屏、缩放、关闭和重新打开。未设置该变量时，测试加载工作区源码。

```sh
DISPLAY_TEST_EXECUTABLE="/路径/局域网展示台.app/Contents/MacOS/局域网展示台" \
  node --test --test-name-pattern="main-screen menu" tests/electron-runtime.cjs
```

## 应用内直达

Android、iOS 和 Electron 控制端在首次打开根地址时发送 `X-Display-Client: app`。有被控房间时，主机将请求重定向到 `/remote`，仍执行原有验证。只有一个公开展示时直接打开 `/view`，未开始共享时原地等待。浏览器普通访问根地址仍显示观看大厅。该请求头仅选择入口，不赋予控制权限。

观看大厅根据 WebSocket 的 `rooms` 消息中 `remoteAvailable` 显示或收起加入链接。该字段只表示是否开房。未开房时，桌面主机的配对响应为 HTTP 403，带有 `X-Display-Room-State: closed`，此时页面提示重新加入。房间开启且需要验证时才显示控制码输入框。

## 房间配对和实时远控

扫码、搜索和手动输入房间地址都进入 `/remote`。控制端向 `POST /remote/pair` 发送 `X-Display-Join: direct`。房间默认免码，通过 `X-Display-Session` 返回本次开房的临时凭据，仅保存在页面内存中。开启验证后，配对必须通过 `X-Display-Code` 提交 8 位控制码，缺失或错误时返回 403。切换验证方式会更换凭据并断开现有连接。配对成功后直接加载共用的 WebRTC 观看页。后续 HTTP 请求在 `X-Display-Code` 中携带临时凭据或控制码。菜单通过 `POST /remote/fullscreen` 和 `POST /remote/exit` 切换被控端全屏。旧版动作接口保留兼容。

桌面主机返回 `X-Display-Room`，控制端向 `/signal` 发送带有 `room`、`protocolVersion` 和 `code` 的 `join` 消息。服务在加入时再次校验凭据。为本地文件开房时断开原观看连接，关闭房间时断开配对连接并恢复免码观看大厅。要结束内容共享，请停止渲染。以观看窗口或在线网页为目标时，使用单独的私有房间，不在大厅显示。

在线网页由内容窗口直接加载，使用独立的临时浏览会话，不带房间入口请求头。管理界面只显示站点主机和端口，网址不写入展示配置。「仅本机打开」不启动采集。开房后由独立的 WebRTC 投送窗口采集，页面跳转时保留连接并替换媒体轨道。关房即销毁投送窗口，在线网页留在本机。

移动主机使用动态端口，配对响应不含房间 ID。控制端通过 `POST /remote/offer` 提交 SDP 并校验凭据，接收视频并通过有序的 `input` DataChannel 回传输入。Android 使用 PixelCopy 采集展示区域，iOS 使用 WKWebView.takeSnapshot。关闭房间或切到后台时停止投送并使凭据失效。默认 HTTP 和 WebSocket 连接为明文，仅在可信局域网使用。

## 连接恢复

控制端、桌面投送端和观看大厅共用 `/app/recovery.js`。每次尝试单独持有 AbortController。重试前关闭旧连接、清除计时器和待发送输入，过期的协商响应不再生效。仅复用内存中的原房间凭据，自动恢复不会再次调用配对接口。

- WebSocket 客户端每 5 秒发送一次 `ping`，服务端回复 `pong`。每次检查发现超过 15 秒未收到消息时重建连接。服务端另外每 10 秒发 WebSocket 原生 Ping，在下次检查时移除未回复的连接。
- WebRTC 短暂断开后留出 3.5 秒等待自行恢复。输入通道关闭时短暂保留信令连接，以接收暂停共享、关闭房间或更改验证方式的通知。控制端在视频开始播放且输入通道可用后才确认恢复。
- 桌面投送端重连后重新注册房间，复用有效采集流。采集异常结束时重新采集。手机投送端通过有序数据通道尽力通知 `room-ended`，关闭后原凭据失效。若通知因断网丢失，控制端可能继续尝试旧地址，直到收到明确拒绝或用户退出。
- 运行 `node --test tests/recovery.cjs tests/rooms.cjs` 可检查信令静默、独立断线、采集恢复、手机连接重建、关闭房间和授权失效。

## WebSocket 信令

客户端连接 `ws://<主机地址>/signal`，连接后先收到以下消息。

```json
{
  "type": "rooms",
  "protocolVersion": 1,
  "rooms": [{ "id": "<room-id>", "name": "展厅", "ready": true, "viewers": 1 }]
}
```

观看端发送 `{"type":"join","room":"<room-id>","protocolVersion":1}`，主机内部使用令牌加入同一房间。成功后返回 `joined`，之后由主机向每个观看端发送 `offer`，观看端返回 `answer`。双方使用 `candidate` 交换 ICE 候选，目标字段 `to` 由服务端校验并转发。新观看端会收到当前直播流，不需要重新打开主机内容。

主要消息类型如下。

- `rooms` 提供房间名称、在线状态和观看人数。
- `join` / `joined` 用于加入房间及分配连接角色。
- `host-ready` / `host-stop` 通知本机采集成功或停止，服务据此更新等待页状态。
- `viewer-joined` / `viewer-left` 通知观看端加入或离开。
- `offer` / `answer` / `candidate` 传递 WebRTC SDP 与 ICE 信令。
- `host-offline` / `room-closed` 通知主机停止共享或房间关闭。
- `server-moved` 通知观看端服务端口已变化；客户端应停止当前媒体连接，并使用管理窗口显示的新地址重新加入房间。
- `error` 提供拒绝消息的原因。

## WebRTC 与控制数据通道

iOS/iPadOS 观看端使用 `{"type":"control","to":"<host-id>","input":{...}}` 将操作、质量请求和统计通过已有 WebSocket 按序传递，兼容 WKWebView 中数据通道已开启但后续消息无法送达的情况。服务端仅转发当前已就绪房间的观看端发往该房间主机的请求，以实际连接 ID 填写 `from`，限制每条消息为 16 KiB。主机仅处理已有共享流且对应数据通道已打开的请求。默认 HTTP 下 WebSocket 消息为明文，仅适用于可信局域网。

视频和可用的页面音频由 Electron 内容窗口的 `webContents` 采集，通过 WebRTC 发送。当前实现请求 60 fps，并按每个观看端独立设置分辨率、码率和编码偏好。观看端可选 `source`、1080p、720p、540p，画质可选 high、medium、low。发送端通过 `quality-applied` 回执报告编码参数，接收端仍应以实际 RTP 统计为准。

主机为每个观看端建立名为 `input` 的可靠有序 DataChannel，使用以下 JSON 消息。

```json
{"kind":"pointer","event":"pointerdown","x":0.42,"y":0.58,"button":0}
{"kind":"pointer","event":"pointermove","x":0.44,"y":0.60,"button":-1}
{"kind":"pointer","event":"pointerup","x":0.44,"y":0.60,"button":0}
{"kind":"wheel","x":0.44,"y":0.60,"deltaY":120}
{"kind":"key","event":"keydown","key":"A","code":"KeyA","shiftKey":false,"ctrlKey":false,"altKey":false,"metaKey":false}
{"kind":"key","event":"keyup","key":"A","code":"KeyA"}
{"kind":"text","text":"输入文本"}
{"kind":"release"}
{"kind":"quality","resolution":"720","quality":"medium","codec":"auto"}
```

指针 `x`、`y` 为内容视口归一化坐标，范围 0 到 1。鼠标按钮索引为 0 左键、1 中键、2 右键。修饰键字段可选。`release` 用于断线、失焦或停止时释放该观看端拥有的按键和鼠标按钮。观看端应合并同一帧内连续的 `pointermove`，但必须按顺序保留按下、抬起、键盘、滚轮和释放消息。

## 网络与安全边界

客户端需能访问主机 TCP 端口，并允许 WebRTC ICE 建立局域网 UDP 直连。运行壳承载普通静态网页资源。依赖服务器 API、受限第三方 iframe 或特殊浏览器插件的站点需要相应的运行环境。导入网页在启用 sandbox、关闭 Node 集成的独立 Chromium 窗口中运行。
