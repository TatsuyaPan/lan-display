# 第三方组件

| 组件 | 使用位置与许可 |
| --- | --- |
| [ZIPFoundation](https://github.com/weichsel/ZIPFoundation) 0.9.20 | iOS 解压 ZIP。保留上游源文件及 [MIT 许可证](mobile/ios/Vendor/ZIPFoundation/LICENSE)，使用精简的 [Apple 平台包配置](mobile/ios/Vendor/ZIPFoundation/Package.swift)。 |
| [Gradle Wrapper](mobile/android/gradle/wrapper/) | Android 构建启动脚本和 Wrapper JAR。采用 [Apache License 2.0](mobile/android/app/src/main/assets/ZXing-LICENSE.txt)。 |
| ZXing Core 和 ZXing Android Embedded | Android 二维码识别，由 [Gradle](mobile/android/app/build.gradle) 获取。应用资源中附有 [Apache License 2.0](mobile/android/app/src/main/assets/ZXing-LICENSE.txt)。 |

桌面端使用 Electron、multicast-dns、qrcode-generator、unzipper 和 ws 等依赖，版本、来源及许可信息见 [package-lock.json](package-lock.json)。Android 和 iOS 构建分别通过 [Gradle](mobile/android/app/build.gradle) 和 [Swift Package Manager](mobile/ios/Vendor/WebRTC/Package.swift) 获取 WebRTC。分发构建产物时，请同时保留所含依赖的许可证和声明。
