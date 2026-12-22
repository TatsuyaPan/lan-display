import XCTest
import CoreImage

final class ConnectionTests: XCTestCase {
    @MainActor
    func testHomeButtons() {
        let app = XCUIApplication()
        app.launch()
        for title in ["创建被控房间", "搜索可控房间", "扫码加入房间", "打开 ZIP 或 HTML", "打开在线网页"] {
            let button = app.buttons[title]
            XCTAssertTrue(button.waitForExistence(timeout: 3), title)
            XCTAssertGreaterThanOrEqual(button.frame.height, 50, title)
            XCTAssertGreaterThan(button.frame.width, min(300, app.frame.width * 0.5), title)
        }
    }

    @MainActor
    func testScanRoom() {
        let app = XCUIApplication()
        app.launch()
        app.buttons["扫码加入房间"].tap()
        let photo = app.buttons["从图片识别"]
        XCTAssertTrue(photo.waitForExistence(timeout: 4))
        app.buttons["取消"].tap()
        XCTAssertTrue(app.buttons["搜索可控房间"].waitForExistence(timeout: 3))
    }

    @MainActor
    func testDiscoveryAndConnection() async throws {
        let name = ProcessInfo.processInfo.environment["LAN_TEST_DISPLAY"] ?? ""
        try XCTSkipIf(name.isEmpty, "Run with node mobile/tests/ios.cjs")
        let app = XCUIApplication()
        app.launch()
        XCTAssertFalse(app.textFields.firstMatch.exists)
        app.buttons["搜索可控房间"].tap()
        let device = app.buttons["display-" + name]
        XCTAssertTrue(device.waitForExistence(timeout: 15))
        device.tap()
        let web = app.webViews.firstMatch
        XCTAssertTrue(web.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["浏览器打开"].exists)
        let watch = app.buttons["观看"]
        let menu = app.buttons["菜单"]
        XCTAssertTrue(menu.waitForExistence(timeout: 10))
        XCTAssertFalse(watch.exists)
        menu.tap()
        XCTAssertTrue(app.staticTexts["画面已连接"].waitForExistence(timeout: 20))
        app.webViews.buttons["全屏"].firstMatch.tap()
        let exit = app.buttons["exit-fullscreen"]
        menu.tap()
        XCTAssertTrue(app.webViews.buttons["退出全屏"].firstMatch.waitForExistence(timeout: 3))
        app.buttons["收起菜单"].firstMatch.tap()
        XCTAssertFalse(exit.exists)
        app.coordinate(withNormalizedOffset: CGVector(dx:0.91,dy:0.08)).press(forDuration:0.95)
        XCTAssertTrue(exit.waitForExistence(timeout: 3))
        XCTAssertFalse(app.buttons["浏览器打开"].exists)
        exit.tap()
        XCTAssertTrue(app.buttons["浏览器打开"].waitForExistence(timeout: 3))
        web.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        menu.tap()
        XCTAssertTrue(app.staticTexts["画面已连接"].waitForExistence(timeout: 3))

        app.buttons["创建被控房间"].tap()
        let access = app.switches["require-code"].firstMatch
        XCTAssertTrue(access.waitForExistence(timeout: 5))
        if access.value as? String != "1" { access.tap() }
        let alert = app.staticTexts["room-pin"]
        XCTAssertTrue(alert.waitForExistence(timeout: 5))
        let text = alert.label + "\n" + app.staticTexts["room-url"].label
        let pin = String(text[try XCTUnwrap(text.range(of: #"控制码\s+\d{8}"#, options: .regularExpression))].suffix(8))
        let address = text[try XCTUnwrap(text.range(of: #"http://[0-9.]+:\d+"#, options: .regularExpression))]
        app.buttons["知道了"].tap()
        func command(_ action: String, code: String, status: Int = 200) async throws {
            var request = URLRequest(url: try XCTUnwrap(URL(string: "\(address)/remote/\(action)")))
            request.httpMethod = "POST"
            request.setValue(code, forHTTPHeaderField: "X-Display-Code")
            let (_, response) = try await URLSession.shared.data(for: request)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, status)
        }
        try await command("fullscreen", code: "00000000", status: 403)
        XCTAssertFalse(exit.exists)
        try await command("pair", code: pin)
        try await command("pause", code: pin)
        let resume = app.webViews.buttons["继续播放"]
        XCTAssertTrue(resume.waitForExistence(timeout: 3))
        try await command("play", code: pin)
        XCTAssertFalse(resume.exists)
        try await command("fullscreen", code: pin)
        XCTAssertFalse(exit.exists)
        app.coordinate(withNormalizedOffset: CGVector(dx:0.91,dy:0.08)).press(forDuration:0.95)
        XCTAssertTrue(exit.waitForExistence(timeout: 3))
        try await command("exit", code: pin)
        let stop = app.buttons["房间信息"]
        XCTAssertTrue(stop.waitForExistence(timeout: 3))
        try await command("home", code: pin)
        XCTAssertTrue(watch.waitForExistence(timeout: 5))
        stop.tap()
        app.buttons["关闭房间"].tap()
        XCTAssertTrue(app.buttons["创建被控房间"].waitForExistence(timeout: 3))
    }

    @MainActor
    func testOfflinePreview() { checkPreviewFailure("http://127.0.0.1:18436/") }

    @MainActor
    func testBlockedPreview() { checkPreviewFailure("http://127.0.0.1:1/") }

    @MainActor
    private func checkPreviewFailure(_ url: String) {
        let app = XCUIApplication()
        app.launch()
        app.buttons["打开在线网页"].tap()
        let field = app.textFields["website"]
        field.tap()
        field.typeText(url)
        app.buttons["仅本机打开"].tap()
        let retry = app.buttons["重试"]
        guard retry.waitForExistence(timeout: 6) else { XCTFail("Missing retry for failed preview"); return }
        XCTAssertFalse(app.buttons["全屏显示"].exists)
        XCTAssertFalse(app.buttons["创建被控房间"].exists)
        retry.tap()
        XCTAssertTrue(retry.waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["打开在线网页"].waitForExistence(timeout: 3))
    }

    @MainActor
    func testOnlineRoom() async throws {
        let url = ProcessInfo.processInfo.environment["LAN_TEST_SITE"] ?? ""
        try XCTSkipUnless(url.hasPrefix("http://"), "Run with node mobile/tests/ios.cjs")
        let app = XCUIApplication()
        app.launch()
        app.buttons["打开在线网页"].tap()
        let field = app.textFields["website"]
        field.tap()
        field.typeText(url)
        app.buttons["打开并创建房间"].tap()
        let close = app.buttons["知道了"]
        guard close.waitForExistence(timeout: 6) else { XCTFail("No room invitation"); return }
        close.tap()
        XCTAssertTrue(app.buttons["房间信息"].exists)
        let link = app.webViews.links["Online test"]
        guard link.waitForExistence(timeout: 5) else { XCTFail("Missing online page"); return }
        link.tap()
        XCTAssertTrue(app.webViews.staticTexts["Second page"].waitForExistence(timeout: 5))
        app.buttons["房间信息"].tap()
        app.buttons["关闭房间"].tap()
        XCTAssertTrue(app.buttons["创建被控房间"].waitForExistence(timeout: 3))
    }

    @MainActor
    func testLocalImport() async throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["LAN_TEST_DISPLAY"] == "local-files",
                          "Run sh mobile/tests/import-ios.sh on a test simulator")
        let app = XCUIApplication()
        app.launch()
        XCTAssertTrue(app.buttons["创建被控房间"].waitForExistence(timeout: 4))
        if app.buttons["移除副本"].exists {
            try XCTSkipUnless(app.staticTexts["LocalShowFixture.zip"].exists, "Keep existing content")
            app.buttons["移除副本"].tap()
            app.buttons["移除"].tap()
        }
        app.buttons["创建被控房间"].tap()
        app.sheets.buttons["打开 ZIP 或 HTML"].firstMatch.tap()
        let item = app.cells.matching(NSPredicate(format: "label BEGINSWITH %@", "LocalShowFixture")).firstMatch
        if !item.waitForExistence(timeout: 2) {
            let browse = app.tabBars.buttons.matching(NSPredicate(format: "label IN %@", ["浏览", "Browse"])).firstMatch
            if browse.exists && !browse.isSelected { browse.tap() }
        }
        if !item.waitForExistence(timeout: 2) {
            let phone = app.cells.matching(NSPredicate(format: "label CONTAINS 'iPhone'")).firstMatch
            if phone.exists { phone.tap() }
        }
        guard item.waitForExistence(timeout: 4) else { XCTFail("fixture not found"); return }
        item.tap()
        let access = app.switches["require-code"].firstMatch
        XCTAssertTrue(access.waitForExistence(timeout: 5))
        if access.value as? String != "1" { access.tap() }
        let alert = app.staticTexts["room-pin"]
        XCTAssertTrue(alert.waitForExistence(timeout: 5))
        if app.staticTexts["room-url"].exists {
            let address = app.staticTexts["room-url"].label
            let pin = String(alert.label.suffix(8))
            let toggle = app.switches["include-code"].firstMatch
            XCTAssertTrue(toggle.waitForExistence(timeout: 2))
            func checkQR() throws {
                let enabled = toggle.value as? String == "1"
                let expected = enabled ? address + "#code=" + pin : address
                let detector = try XCTUnwrap(CIDetector(ofType: CIDetectorTypeQRCode, context: nil,
                                                       options: [CIDetectorAccuracy: CIDetectorAccuracyHigh]))
                let image = try XCTUnwrap(CIImage(image: app.screenshot().image))
                let feature = try XCTUnwrap(detector.features(in: image).first as? CIQRCodeFeature)
                XCTAssertTrue(feature.messageString == expected)
            }
            try checkQR()
            let initial = toggle.value as? String
            toggle.tap()
            XCTAssertNotEqual(toggle.value as? String, initial)
            try checkQR()
            toggle.tap()
            access.tap()
            XCTAssertFalse(alert.exists)
            XCTAssertFalse(toggle.exists)
            var request = URLRequest(url: try XCTUnwrap(URL(string: address + "/pair")))
            request.httpMethod = "POST"
            request.setValue("direct", forHTTPHeaderField: "X-Display-Join")
            let (_, response) = try await URLSession.shared.data(for: request)
            let http = try XCTUnwrap(response as? HTTPURLResponse)
            XCTAssertEqual(http.statusCode, 200)
            let grant = try XCTUnwrap(http.value(forHTTPHeaderField: "X-Display-Session"))
            access.tap()
            XCTAssertTrue(alert.waitForExistence(timeout: 3))
            request.setValue(grant, forHTTPHeaderField: "X-Display-Code")
            let (_, stale) = try await URLSession.shared.data(for: request)
            XCTAssertEqual((stale as? HTTPURLResponse)?.statusCode, 403)
            access.tap()
        }
        app.buttons["知道了"].tap()
        XCTAssertTrue(app.webViews.staticTexts["资源加载成功"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["房间信息"].exists)
        app.webViews.links["下一页"].tap()
        XCTAssertTrue(app.webViews.staticTexts["第二页内容"].waitForExistence(timeout: 5))
        app.terminate()
        app.launch()
        XCTAssertTrue(app.staticTexts["LocalShowFixture.zip"].waitForExistence(timeout: 4))
        app.buttons["移除副本"].tap()
        app.buttons["移除"].tap()
    }
}
