import SwiftUI
import WebKit
import CoreImage.CIFilterBuiltins
import UniformTypeIdentifiers

@main
struct DisplayControl: App {
    var body: some Scene { WindowGroup { DeviceList() } }
}

private let actionBlue = Color(red: 0.10, green: 0.34, blue: 0.83)

struct ActionButton: View {
    enum Kind { case primary, secondary, source, utility, danger }
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dynamicTypeSize) private var typeSize
    let title: String
    let icon: String
    let kind: Kind
    let action: () -> Void

    init(_ title: String, _ icon: String, _ kind: Kind, action: @escaping () -> Void) {
        self.title = title
        self.icon = icon
        self.kind = kind
        self.action = action
    }

    var body: some View {
        let accent = scheme == .dark ? Color(red: 0.51, green: 0.75, blue: 1) : actionBlue
        let tint = kind == .danger ? (scheme == .dark ? Color.pink : Color(red: 0.75, green: 0.14, blue: 0.19)) : accent
        let hero = kind == .primary || kind == .secondary
        Button(role: kind == .danger ? .destructive : nil, action: action) {
            HStack(spacing: 12) {
                if !typeSize.isAccessibilitySize {
                    Image(systemName: icon).font(.title3.weight(.medium)).frame(minWidth: 24)
                }
                Text(title).font(kind == .source ? .body.weight(.medium) : .headline)
                    .foregroundStyle(kind == .primary ? .white : kind == .source ? Color.primary : tint)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if !typeSize.isAccessibilitySize && (hero || kind == .source) {
                    Image(systemName: kind == .source ? "chevron.right" : "arrow.right")
                        .font(kind == .source ? .footnote.bold() : .body.weight(.semibold))
                        .opacity(kind == .source ? 0.55 : 0.9)
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: hero ? 58 : 50)
            .contentShape(Rectangle())
        }
        .accessibilityLabel(title)
        .buttonStyle(ActionStyle(kind: kind, tint: tint))
        .listRowInsets(EdgeInsets(top: hero ? 14 : 5, leading: 14, bottom: hero ? 0 : 10, trailing: 14))
        .listRowSeparator(.hidden)
    }

    fileprivate struct ActionStyle: ButtonStyle {
        let kind: Kind
        let tint: Color
        @Environment(\.isEnabled) var enabled

        func makeBody(configuration: Configuration) -> some View {
            let fill = tint.opacity(kind == .source ? 0.055 : 0.10)
            return configuration.label
                .foregroundStyle(kind == .primary ? Color.white : tint)
                .background {
                    if kind == .primary {
                        LinearGradient(colors: [Color(red: 0.12, green: 0.39, blue: 0.90), actionBlue],
                                       startPoint: .leading, endPoint: .trailing)
                    } else { fill }
                }
                .clipShape(RoundedRectangle(cornerRadius: 15, style: .continuous))
                .opacity(enabled ? (configuration.isPressed ? 0.72 : 1) : 0.42)
        }
    }
}

private struct VersionSection: View {
    private let current = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "—"
    @State private var checking = false
    @State private var message: String?

    var body: some View {
        Section {
            HStack {
                Text("当前版本 v" + current).foregroundStyle(.secondary)
                Spacer()
                Button(checking ? "正在检查…" : "检查更新") {
                    checking = true
                    message = nil
                    Task {
                        defer { checking = false }
                        do {
                            let latest = try await ReleaseCheck.check(current: current)
                            message = latest.map { "发现新版本 v" + $0 } ?? "当前已是最新版本"
                        } catch {
                            message = "检查失败，请稍后重试或查看发布页"
                        }
                    }
                }
                .disabled(checking)
            }
            if let message {
                Text(message)
                Link(destination: ReleaseCheck.page) {
                    Label("前往发布页", systemImage: "arrow.up.right.square")
                }
            }
        }
    }
}

struct DeviceList: View {
    @AppStorage("requireRoomCode") private var requireCode = false
    @StateObject private var search = Discovery()
    @Environment(\.scenePhase) private var phase
    @State private var address = ""
    @State private var invalid = false
    @State private var target: URL?
    @State private var choosing = false
    @State private var enteringWebsite = false
    @State private var website = ""
    @State private var invalidWebsite = false
    @State private var online = false
    @State private var show = LocalShow.current()
    @State private var selecting = false
    @State private var importing = false
    @State private var allowAfterImport = false
    @State private var remove = false
    @State private var problem = ""

    @State private var scanning = false
    @State private var scannedRoom: URL?
    @State private var searching = false
    @State private var manual = false
    @State private var delayed = false
    @State private var scan = UUID()

    private var localSection: some View {
        Section {
            if importing {
                ProgressView("正在导入，请稍候…")
            } else {
                if let show {
                    Text(show.name).lineLimit(2)
                    ActionButton("继续展示", "play.circle", .secondary) { openLocal(allow: false) }
                } else {
                    Text("只在本机打开，稍后也能创建房间。")
                        .font(.subheadline).foregroundStyle(Color.primary.opacity(0.65))
                }
                ActionButton("打开 ZIP 或 HTML", "folder", .source) { allowAfterImport = false; selecting = true }
                ActionButton("打开在线网页", "globe", .source) { enteringWebsite = true }
                if show != nil {
                    ActionButton("移除副本", "trash", .danger) { remove = true }
                }
            }
        } header: { Text("本机展示") }
        .confirmationDialog("只移除应用内的副本，原文件不受影响。", isPresented: $remove, titleVisibility: .visible) {
            Button("移除", role: .destructive) {
                do { try LocalShow.select(nil); show = nil }
                catch { problem = error.localizedDescription }
            }
        }
        .fileImporter(isPresented: $selecting, allowedContentTypes: [.html, .zip]) { result in
            do {
                let file = try result.get()
                importing = true
                Task { @MainActor in
                    defer { importing = false }
                    do {
                        let content = try await Task.detached(priority: .userInitiated) {
                            let content = try LocalShow.read(file)
                            try LocalShow.select(content)
                            return content
                        }.value
                        show = content
                        target = content.entry
                    } catch {
                        problem = (error as? LocalShow.ImportFailure)?.message ?? "请检查文件权限，并使用未加密的 ZIP 或 HTML 文件。"
                    }
                }
            } catch { problem = error.localizedDescription }
        }
        .alert("无法打开文件", isPresented: Binding(get: { !problem.isEmpty }, set: { if !$0 { problem = "" } })) {
            Button("知道了") {}
        } message: { Text(problem) }
    }

    private func openLocal(allow: Bool) {
        allowAfterImport = allow
        if let show { target = show.entry } else { selecting = true }
    }

    private func openWebsite(share: Bool) {
        guard let url = displayURL(website) else { invalidWebsite = true; return }
        allowAfterImport = share
        online = true
        enteringWebsite = false
        target = url
    }

    private var websiteForm: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("https://example.com", text: $website)
                        .accessibilityIdentifier("website")
                        .keyboardType(.URL).textInputAutocapitalization(.never)
                        .autocorrectionDisabled().onChange(of: website) { _ in invalidWebsite = false }
                    if invalidWebsite { Text("请输入有效的 HTTP 或 HTTPS 网页地址").foregroundStyle(.red) }
                } footer: {
                    Text(requireCode ? "加入房间需要控制码。" : "开房后，同一局域网的设备可直接观看和操作网页。")
                }
                Section {
                    ActionButton("打开并创建房间", "play.rectangle", .primary) { openWebsite(share: true) }
                    ActionButton("仅本机打开", "globe", .source) { openWebsite(share: false) }
                }
            }
            .navigationTitle("打开在线网页")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { enteringWebsite = false } } }
        }
    }

    private func startSearch() {
        searching = true
        delayed = false
        scan = UUID()
        search.start()
    }

    private var roomNames: [String] {
        search.displays.keys.sorted { a, b in
            let first = search.displays[a]?.path == "/remote"
            let second = search.displays[b]?.path == "/remote"
            return first == second ? a < b : first
        }
    }

    private var results: some View {
        Group {
            if search.displays.isEmpty {
                if !search.warning.isEmpty { Text(search.warning) }
                else if delayed { Text("还没找到房间。请确认在同一网络，并在播放设备上创建房间。") }
                else { ProgressView("正在搜索同一网络…") }
            }
            ForEach(roomNames, id: \.self) { name in
                if let url = search.displays[name] {
                    Button { target = url } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 5) {
                                Text(name).font(.headline).foregroundStyle(.primary)
                                Text((url.host ?? "") + ":" + String(url.port ?? 80)).font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            Text(url.path == "/remote" ? "加入房间" : "直接观看")
                                .lineLimit(1).minimumScaleFactor(0.8).layoutPriority(1)
                        }.frame(minHeight: 48).contentShape(Rectangle())
                    }.accessibilityIdentifier("display-" + name)
                }
            }
            DisclosureGroup("手动输入 URL", isExpanded: $manual) {
                TextField("http://192.168.1.10:12316", text: $address)
                    .keyboardType(.URL).textInputAutocapitalization(.never)
                    .autocorrectionDisabled().onSubmit(connect)
                    .onChange(of: address) { _ in invalid = false }
                if invalid { Text("请输入有效的 HTTP 或 HTTPS 地址").foregroundStyle(.red) }
                ActionButton("连接", "link", .secondary, action: connect)
            }
            Button {
                search.stop(); searching = false; manual = false; invalid = false
            } label: {
                Label("收起搜索", systemImage: "chevron.up").frame(maxWidth: .infinity, minHeight: 44)
            }
            .foregroundStyle(.secondary)
        }
        .task(id: scan) {
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            if !Task.isCancelled { delayed = true }
        }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ActionButton("创建被控房间", "play.rectangle", .primary) {
                        if show == nil { choosing = true } else { openLocal(allow: true) }
                    }
                    .disabled(importing)
                    .confirmationDialog("选择被控内容", isPresented: $choosing, titleVisibility: .visible) {
                        Button("打开 ZIP 或 HTML") { openLocal(allow: true) }
                        Button("打开在线网页") { enteringWebsite = true }
                    }
                    VStack(alignment: .leading, spacing: 8) {
                        Toggle("需要控制码", isOn: $requireCode).accessibilityIdentifier("require-code")
                            .tint(actionBlue)
                        Text(requireCode ? "加入房间时需要 8 位控制码。" : "同一局域网内的设备可直接观看和操作。")
                            .font(.subheadline).foregroundStyle(Color.primary.opacity(0.65))
                    }
                }
                Section {
                    ActionButton("搜索可控房间", "magnifyingglass", .secondary, action: startSearch)
                    ActionButton("扫码加入房间", "qrcode.viewfinder", .source) { scanning = true }
                    if searching { results }
                    else { Text("遥控同一网络的播放设备。").font(.subheadline).foregroundStyle(Color.primary.opacity(0.65)) }
                }
                localSection
                VersionSection()
            }
            .navigationTitle("展示台远控")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    HStack {
                        Image("Player").resizable().frame(width: 32, height: 32).clipShape(RoundedRectangle(cornerRadius: 8))
                        Text("展示台远控").font(.headline)
                    }
                }
            }
            .sheet(isPresented: $scanning, onDismiss: {
                if let room = scannedRoom {
                    scannedRoom = nil
                    target = room
                }
            }) {
                RoomScanner { room in
                    scannedRoom = room
                    scanning = false
                }
            }
            .sheet(isPresented: $enteringWebsite, onDismiss: { website = ""; invalidWebsite = false }) {
                websiteForm.presentationDetents([.medium, .large])
            }
            .onAppear { if searching { startSearch() } }
            .onDisappear { search.stop() }
            .onChange(of: phase) { value in
                if value == .active && target == nil && searching { startSearch() }
                if value == .background { search.stop() }
            }
            .navigationDestination(isPresented: Binding(get: { target != nil },
                                                       set: { if !$0 { target = nil; online = false } })) {
                if let url = target {
                    Controller(url: url, local: url.isFileURL ? show : nil,
                               online: online, initialControl: (online || url.isFileURL) && allowAfterImport)
                }
            }
        }
    }

    func connect() {
        target = displayURL(address)
        invalid = target == nil
    }
}

private struct Invitation: View {
    @ObservedObject var session: RemoteSession
    let urls: [String]
    @State private var selected = ""
    @State private var copied = false
    @AppStorage("requireRoomCode") private var requireCode = false
    @AppStorage("includeRoomCode") private var includeCode = true

    private func qr(_ url: String) -> CGImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(url.utf8)
        filter.correctionLevel = "M"
        guard let image = filter.outputImage else { return nil }
        return CIContext().createCGImage(image, from: image.extent)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    Text("在另一台设备搜索 " + session.roomName).foregroundStyle(.secondary)
                    Toggle("需要控制码", isOn: $requireCode)
                        .frame(maxWidth: 290).accessibilityIdentifier("require-code")
                        .onChange(of: requireCode) { session.setAccess($0) }
                    if session.requiresCode {
                        Text("控制码  " + session.code).font(.title.bold().monospacedDigit()).minimumScaleFactor(0.7)
                            .accessibilityIdentifier("room-pin")
                    } else {
                        Text("同一局域网内的设备可直接观看和操作。").font(.subheadline).foregroundStyle(Color.primary.opacity(0.65))
                    }
                    if let address = urls.contains(selected) ? selected : urls.first {
                        if let image = qr(session.requiresCode && includeCode ? address + "#code=" + session.code : address) {
                            Image(decorative: image, scale: 1).interpolation(.none).resizable()
                                .frame(width: 168, height: 168).padding(20).background(.white)
                            if session.requiresCode {
                                Toggle("二维码包含控制码", isOn: $includeCode)
                                    .frame(maxWidth: 290).accessibilityIdentifier("include-code")
                                Text(includeCode ? "扫码即可控制本机，请仅向可信人员展示" : "扫码后需手动输入控制码")
                                    .font(.subheadline).foregroundStyle(Color.primary.opacity(0.65))
                            }
                        }
                        if urls.count > 1 {
                            Menu("切换网络地址") {
                                ForEach(urls, id: \.self) { url in
                                    Button(url) { selected = url; copied = false }
                                }
                            }
                        }
                        Text(address).font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("room-url")
                        ActionButton(copied ? "已复制" : "复制房间地址", copied ? "checkmark" : "doc.on.doc", .utility) {
                            UIPasteboard.general.string = address
                            copied = true
                        }.frame(maxWidth: 340)
                    } else { Text("请连接局域网后重新打开房间信息。") }
                    ActionButton("关闭房间", "power", .danger, action: session.stop).frame(maxWidth: 340)
                }.padding()
            }
            .navigationTitle("房间信息").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarTrailing) {
                    ToolbarAction(title: "知道了", symbol: "checkmark") { session.presenting = false }
                }.useActionBackground()
            }
        }
    }
}

private extension ToolbarContent {
    // The buttons draw their own backgrounds. Avoid a second glass capsule on iOS 26.
    @ToolbarContentBuilder func useActionBackground() -> some ToolbarContent {
        if #available(iOS 26, *) { sharedBackgroundVisibility(.hidden) }
        else { self }
    }
}

private struct ToolbarAction: View {
    let title: String
    let symbol: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) {
                    Image(systemName: symbol)
                    Text(title).font(.subheadline.bold())
                }.fixedSize()
                Image(systemName: symbol)
            }
            .padding(.horizontal, 12)
            .frame(minWidth: 44, minHeight: 40)
            .padding(.vertical, 2)
            .contentShape(Rectangle())
        }
        .buttonStyle(ActionButton.ActionStyle(kind: .primary, tint: actionBlue))
        .accessibilityLabel(title)
    }
}

struct Controller: View {
    let url: URL
    let local: LocalShow?
    let online: Bool
    let initialControl: Bool
    @State private var failed = false
    @Environment(\.scenePhase) private var phase
    @Environment(\.colorScheme) private var scheme
    @StateObject private var session = RemoteSession()
    private func updateIdleTimer() {
        UIApplication.shared.isIdleTimerDisabled = phase == .active && (online || local != nil || session.fullscreen || !session.code.isEmpty)
    }
    var body: some View {
        let display = DisplayWebView(url: url, local: local, online: online, failed: $failed, session: session)
        ZStack(alignment: .topTrailing) {
            display
                .ignoresSafeArea(.container, edges: session.fullscreen ? .all : [])
                .accessibilityHidden(failed)
            if failed {
                VStack(spacing: 16) {
                    Text(online ? "网页加载失败，请检查网址和网络。" : "连接失败，请检查房间地址和网络。")
                        .multilineTextAlignment(.center)
                    ActionButton("重试", "arrow.clockwise", .utility) {
                        guard let web = session.web else { return }
                        failed = false
                        display.loadTarget(in: web)
                    }.frame(maxWidth: 240)
                }
                .padding()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color(.systemBackground))
            } else if session.fullscreen && session.showExit {
                Button { session.fullscreen = false } label: {
                    Image(systemName: "arrow.down.right.and.arrow.up.left")
                        .frame(width: 48, height: 48)
                        .foregroundStyle(.white)
                        .background(Color(red: 0.09, green: 0.15, blue: 0.26).opacity(0.87),
                                    in: RoundedRectangle(cornerRadius: 13))
                }
                .accessibilityLabel("退出全屏")
                .accessibilityIdentifier("exit-fullscreen")
                .padding(10)
            }
        }
        .navigationTitle("")
        .tint(scheme == .dark ? Color(red: 0.51, green: 0.75, blue: 1) : actionBlue)
        .onAppear {
            session.local = online || local != nil
            if initialControl && phase == .active { session.start() }
        }
        .toolbar(session.fullscreen && !failed ? .hidden : .visible, for: .navigationBar)
        .statusBarHidden(session.fullscreen)
        .persistentSystemOverlays(session.fullscreen ? .hidden : .automatic)
        .onAppear { updateIdleTimer() }
        .onDisappear { session.stop(); UIApplication.shared.isIdleTimerDisabled = false }
        .onChange(of: session.code) { _ in updateIdleTimer() }
        .onChange(of: session.fullscreen) { _ in updateIdleTimer() }
        .onChange(of: phase) { value in
            if value == .background { session.stop() }
            updateIdleTimer()
        }
        .sheet(isPresented: $session.presenting) { Invitation(session: session, urls: session.urls) }
        .alert("房间服务", isPresented: Binding(get: { !session.notice.isEmpty }, set: { if !$0 { session.notice = "" } })) {
            Button("知道了", role: .cancel) {}
        } message: { Text(session.notice) }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                HStack(spacing: 6) {
                    if !failed {
                        Button { session.fullscreen = true } label: {
                            toolIcon("arrow.up.left.and.arrow.down.right")
                        }.accessibilityLabel("全屏显示")
                    }
                    if !session.code.isEmpty || (!failed && (online || local != nil || url.path != "/remote")) {
                        ToolbarAction(title: session.code.isEmpty ? "创建被控房间" : "房间信息",
                                      symbol: session.code.isEmpty ? "play.rectangle" : "qrcode",
                                      action: session.start)
                    }
                    if let local, local.pages.count > 1 {
                        Menu {
                            ForEach(local.pages, id: \.self) { path in
                                Button(path) {
                                    session.web?.loadFileURL(local.root.appendingPathComponent(path),
                                                             allowingReadAccessTo: local.root)
                                }
                            }
                        } label: { toolIcon("doc.on.doc") }.accessibilityLabel("选择页面")
                    } else if online && !failed {
                        Menu {
                            Button("后退") { session.web?.goBack() }
                            Button("前进") { session.web?.goForward() }
                            Button("刷新") { session.web?.reload() }
                        } label: { toolIcon("ellipsis.circle") }.accessibilityLabel("网页操作")
                    } else if local == nil && !online {
                        Link(destination: url) { toolIcon("safari") }.accessibilityLabel("浏览器打开")
                    }
                }
            }.useActionBackground()
        }
    }

    private func toolIcon(_ name: String) -> some View {
        let tint = scheme == .dark ? Color(red: 0.51, green: 0.75, blue: 1) : actionBlue
        return Image(systemName: name)
            .font(.body.weight(.medium))
            .foregroundStyle(tint)
            .frame(width: 44, height: 44)
            .background(tint.opacity(0.10), in: RoundedRectangle(cornerRadius: 13))
            .contentShape(Rectangle())
    }
}

struct DisplayWebView: UIViewRepresentable {
    let url: URL
    let local: LocalShow?
    let online: Bool
    @Binding var failed: Bool
    let session: RemoteSession

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        if online {
            config.websiteDataStore = .nonPersistent()
        } else {
            let content = config.userContentController
            content.add(context.coordinator, name: "displayFullscreen")
            // WKWebView on iPhone does not consistently support element fullscreen.
            // Intercept only a user tap on the existing viewer's fullscreen button.
            content.addUserScript(WKUserScript(source: """
                document.addEventListener('click', event => {
                  if (!event.isTrusted || event.target.id !== 'fullscreen' ||
                      !document.querySelector('#manager-menu #fullscreen')) return;
                  event.preventDefault();
                  event.stopImmediatePropagation();
                  document.getElementById('manager-toggle')?.click();
                  window.webkit.messageHandlers.displayFullscreen.postMessage('toggle');
                }, true);
                """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        let web = WKWebView(frame: .zero, configuration: config)
        let hold = UILongPressGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.reveal(_:)))
        hold.minimumPressDuration = 0.7
        hold.delaysTouchesBegan = true
        hold.cancelsTouchesInView = true
        hold.delegate = context.coordinator
        web.addGestureRecognizer(hold)
        session.web = web
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.navigationDelegate = context.coordinator
        loadTarget(in: web)
        return web
    }

    func loadTarget(in web: WKWebView) {
        if let local { web.loadFileURL(url, allowingReadAccessTo: local.root) }
        else {
            var request = URLRequest(url: url)
            if !online && (url.path.isEmpty || url.path == "/") {
                request.setValue("app", forHTTPHeaderField: "X-Display-Client")
            }
            web.load(request)
        }
    }
    func updateUIView(_ view: WKWebView, context: Context) {}
    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "displayFullscreen")
        view.navigationDelegate = nil
        view.stopLoading()
        view.loadHTMLString("", baseURL: nil)
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler, UIGestureRecognizerDelegate {
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard parent.session.fullscreen, let view = gestureRecognizer.view else { return false }
            let point = touch.location(in: view)
            return point.x >= view.bounds.width - 90 && point.y <= 90
        }
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
        @objc func reveal(_ gesture: UILongPressGestureRecognizer) {
            if gesture.state == .began { parent.session.revealExit() }
        }
        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            if message.frameInfo.isMainFrame && message.body as? String == "toggle" {
                parent.session.fullscreen.toggle()
            }
        }

        let parent: DisplayWebView
        init(_ parent: DisplayWebView) { self.parent = parent }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let url = action.request.url
            if let local = parent.local {
                let allowed = url?.isFileURL == true &&
                    url?.standardizedFileURL.path.hasPrefix(local.root.path + "/") == true
                decisionHandler(allowed ? .allow : .cancel)
                return
            }
            guard let url, allowsNavigation(from: parent.url, to: url, online: parent.online) else {
                decisionHandler(.cancel)
                return
            }
            if parent.online && action.targetFrame == nil {
                decisionHandler(.cancel)
                webView.load(action.request)
            } else {
                decisionHandler(.allow)
            }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                     withError error: Error) {
            reportFailure(error)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            reportFailure(error)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            showFailure()
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            if parent.session.fullscreen { parent.session.syncViewerFullscreen() }
            // WebKit may complete a blocked request with a placeholder document.
            if parent.local == nil, displayURL(webView.url?.absoluteString ?? "") == nil {
                showFailure()
            }
        }

        private func reportFailure(_ error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { showFailure() }
        }

        private func showFailure() {
            parent.session.fullscreen = false
            parent.failed = true
        }
    }
}
