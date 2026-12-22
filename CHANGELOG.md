# 更新日志

## [1.1.0](https://github.com/TatsuyaPan/lan-display/releases/tag/v1.1.0)

- 桌面端、Android 和 iOS 应用新增[检查更新](docs/lan-discovery.md#检查更新)。仅在手动点击时查询最新正式版，点「前往发布页」后可自行选择安装包。应用不会下载或安装更新。
- [图文操作指南](docs/lan-discovery.md)补充了开房、扫码、翻页、全屏、停止共享和检查更新的操作截图，并说明了手动连接与排障步骤。

v1.0.0 没有检查更新入口，请先从[发布页](https://github.com/TatsuyaPan/lan-display/releases/latest)手动升级。

## [1.0.0](https://github.com/TatsuyaPan/lan-display/releases/tag/v1.0.0)

局域网展示台首次独立发布，桌面端与移动端统一从 1.0.0 开始，采用 MIT 许可。

- 在 Windows、macOS、Android、iPhone 或 iPad 上打开本地 HTML、ZIP 和在线网页，桌面端还可导入文件夹。
- 通过局域网搜索、扫描二维码或输入房间地址加入。支持可选的 8 位控制码。
- 多台设备通过 WebRTC 观看同一个网页，直接点击、拖动、滚动和控制全屏。电脑作为播放端时还支持键盘输入、按观看端设置画质和左右半屏裁切。
- 短暂断网后自动尝试恢复连接。可从连接信息面板查看帧率、码率和延迟。
- 随版本提供可离线操作的三页演示，用于验证翻页、暂停和恢复播放。

使用前请阅读[房间与网络说明](docs/lan-discovery.md)。仅在可信局域网内使用，默认免码，建议开房前勾选「需要控制码」。
