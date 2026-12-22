# 局域网展示台 · LAN Display

在电脑上打开一个网页，用手机扫码就能看见同一画面，直接点按、拖动或翻页。也可以让平板播放内容，由电脑远程操作。适合展厅大屏、课堂演示和多人评审。

网页只在播放设备上运行。局域网展示台通过 WebRTC 把画面传给各个观看端，再把操作送回播放设备。所有人看到同一页、同一个计时器和同一组交互结果。观看端无需复制网页文件或安装应用，局域网内无需另搭服务器。

[下载最新版本](https://github.com/TatsuyaPan/lan-display/releases/latest) · [快速上手](#快速上手) · [图文操作指南](docs/lan-discovery.md) · [桌面操作与排障](docs/electron-usage.md) · [通信协议](docs/electron-runtime.md) · [MIT 许可](LICENSE)

| 播放端 · 创建或搜索房间 | 控制端 · 浏览器内远程翻页 |
| --- | --- |
| ![桌面管理窗口](docs/images/manager.png) | ![浏览器通过 WebRTC 观看内置示例的第二页](docs/images/viewer.png) |

## 快速上手

**[图文教程 · 电脑开房 → 手机扫码 → 翻页与全屏 → 停止共享](docs/lan-discovery.md#使用步骤)** · [下载演示 ZIP](https://github.com/TatsuyaPan/lan-display/releases/download/v1.1.0/lan-display-1.1.0-demo.zip)

让手机和电脑接入同一个可信局域网。从 [GitHub Releases](https://github.com/TatsuyaPan/lan-display/releases/latest) 下载适用于 Windows x64、macOS（Apple 芯片）或 Android 的安装包。iPhone 和 iPad 可使用 Safari 加入，原生应用请用 Xcode 构建。

1. **电脑开房。** 勾选「需要控制码」，点「创建被控房间」→「打开 ZIP 或 HTML」，选择下载好的演示 ZIP（无需解压）或源码中的 [local-show.html](mobile/examples/local-show.html)。电脑会显示一个带计时器的三页演示。
2. **手机加入。** 用系统相机扫描电脑管理窗口里的二维码，在浏览器中打开。也可复制房间地址发到手机上打开，按提示输入电脑显示的 8 位控制码。
3. **试试同步。** 在手机画面上点「暂停」，两端计时器会一起停下。点「下一页」，电脑和手机都会显示「切换页面」。让另一台设备加入，也能看到当前页。
4. **结束展示。** 在电脑上关闭房间，再点「停止渲染」或退出应用。仅关闭本地文件的房间会恢复免码观看大厅。

> **仅在可信局域网内使用。** 默认免码，能访问房间的设备都可以观看和操作。开启验证后，二维码默认包含控制码。需要分开发送时，请取消「二维码包含控制码」。HTTP 配对和部分 WebSocket 消息是明文，请勿将端口开放到公网或共享敏感页面。

### 从源码启动

如需从源码启动桌面端，请安装 Node.js 22.12 或更高版本和 npm，然后执行以下命令。

```sh
git clone https://github.com/TatsuyaPan/lan-display.git
cd lan-display
npm ci
npm start
```

## 支持的设备与功能

| 设备 | 作为播放端 | 作为控制端 |
| --- | --- | --- |
| Windows、macOS | HTML、ZIP、网页文件夹、在线网址 | 搜索房间或输入网址，支持鼠标和键盘 |
| Android 8+、iOS / iPadOS 16+ | HTML、ZIP、在线网址，应用须保持在前台 | 搜索房间、扫码、识别二维码图片或输入网址 |
| 支持 WebRTC 的浏览器 | 仅用于观看和控制 | 用房间链接加入，支持鼠标或触屏 |

- **本地和在线内容**。单文件 HTML 可直接打开。带图片、脚本或样式的项目请保留相对路径，连同入口文件一起压成 ZIP。在线网页可先在播放设备登录，再创建房间。
- **多端观看**。电脑播放时，各观看端可以独立设置分辨率、画质、编码偏好和左右半屏裁切。移动端只投送应用内网页画面，不传送系统音频。
- **全屏与连接状态**。在观看端菜单里分别控制本机和播放设备的全屏状态。桌面端按 `Ctrl+Shift+I`（macOS 为 `⌘⇧I`）可查看帧率、码率和丢包情况。
- **断线恢复**。短时断网时保留观看页，原房间和地址仍有效时会自动重连。更换端口、切换验证方式或重开房间后请重新加入。

### 检查更新

从 v1.1.0 起，在电脑管理窗口或手机应用首页底部点「检查更新」，可以查看是否有新版本。点「前往发布页」后，自行选择安装包并更新。应用不会自动检查、下载或安装。详见[操作截图](docs/lan-discovery.md#检查更新)。

还在用 v1.0.0？请先到 [GitHub 发布页](https://github.com/TatsuyaPan/lan-display/releases/latest) 手动升级。

### 连不上时

搜索依赖 mDNS。找不到设备时，先检查本地网络权限，再尝试直接打开播放端提供的房间地址，例如 `http://192.168.1.10:12316/remote`。请替换为实际地址，移动端端口会变化。若地址能打开却没有画面，请检查 Wi-Fi 客户端隔离和防火墙是否限制 WebRTC 的 UDP 流量。详见[网络与使用范围](docs/lan-discovery.md#网络与使用范围)。

## 开发与构建

当前桌面端和移动端版本均为 **1.1.0**。桌面应用和各移动端共用 [观看页](webrtc/) 与 [远控页面](electron/remote/)。[Electron 主进程](electron/main.cjs) 管理窗口和采集，[局域网服务](server/) 负责设备发现、内容服务和信令。

在仓库根目录执行以下命令。测试需要 Python 3、图形桌面以及可用的默认端口 `12316`，请先退出正在运行的展示台。

```sh
npm ci
npx playwright install chromium
npm test
```

| 命令 | 用途 |
| --- | --- |
| `npm run example` | 用 Python 3 生成单页和带独立资源的 ZIP 示例，输出到 `dist/mobile-local/` |
| `npm run desktop:package:mac` | 在 macOS 构建 DMG 和 ZIP |
| `npm run desktop:package:win` | 构建 Windows x64 安装程序和 ZIP |
| `cd mobile/android && ./gradlew assembleDebug` | 构建 Android 调试 APK，需 JDK 17 或 21 和 Android SDK 36.1 |

桌面构建产物在 `dist/`。iOS 请用 Xcode 打开 [DisplayControl.xcodeproj](mobile/ios/DisplayControl.xcodeproj)。移动端构建、签名和测试见[源码构建](docs/lan-discovery.md#源码构建)。

## 许可

项目原创代码与文档采用 [MIT License](LICENSE)。随仓库提供的第三方组件保留各自许可，详见[第三方说明](THIRD_PARTY.md)。
