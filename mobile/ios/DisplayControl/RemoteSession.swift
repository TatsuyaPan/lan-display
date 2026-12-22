import Foundation
import Network
import WebKit

/// Only the active controller window can be paired. No arbitrary scripts or URLs
/// are received from the network. All commands and navigation run on main.
final class RemoteSession: ObservableObject {
    @Published var fullscreen = false {
        didSet {
            showExit = false
            syncViewerFullscreen()
        }
    }

    func syncViewerFullscreen() {
        guard !local else { return }
        web?.evaluateJavaScript("""
            if (document.querySelector('#manager-menu #fullscreen')) {
                document.documentElement.toggleAttribute('data-display-fullscreen', \(fullscreen));
                window.dispatchEvent(new Event('display-fullscreen-change'));
            }
            """, completionHandler: nil)
    }

    @Published var code = ""
    @Published var notice = ""
    @Published var presenting = false
    private(set) var roomName = ""
    var urls: [String] {
        guard let port = listener?.port else { return [] }
        return addresses().map { "http://\($0):\(port.rawValue)/remote" }
    }
    var local = false
    weak var web: WKWebView?
    private var cast: Cast?
    @Published var showExit = false
    private var hideExit: DispatchWorkItem?
    func revealExit() {
        guard fullscreen else { return }
        showExit = true
        hideExit?.cancel()
        let item = DispatchWorkItem { [weak self] in self?.showExit = false }
        hideExit = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 3.2, execute: item)
    }
    private var listener: NWListener?
    private var clients: [ObjectIdentifier: NWConnection] = [:]
    private let actions: Set<String> = [
        "pair", "play", "pause", "fullscreen", "exit", "previous", "next",
        "watch", "home", "left", "right", "full",
    ]
    private let icon = Bundle.main.url(forResource: "player", withExtension: "svg")
        .flatMap { try? Data(contentsOf: $0) }
    private let page = Bundle.main.url(forResource: "control", withExtension: "html")
        .flatMap { try? Data(contentsOf: $0) }
    private let script = Bundle.main.url(forResource: "action", withExtension: "js")
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) }

    private(set) var requiresCode = false

    func setAccess(_ required: Bool) {
        guard listener != nil else { return }
        cast?.stop()
        cast = nil
        for client in clients.values { client.cancel() }
        clients.removeAll()
        requiresCode = required
        code = required ? String(Int.random(in: 10000000...99999999)) : UUID().uuidString
    }

    func start() {
        guard listener == nil else { presenting = !code.isEmpty; return }
        do {
            guard page != nil, script != nil else { throw URLError(.fileDoesNotExist) }
            let host = try NWListener(using: .tcp)
            listener = host
            let name = "iOS-" + UUID().uuidString.prefix(8)
            host.service = NWListener.Service(name: name, type: "_unidt-display._tcp",
                txtRecord: NetService.data(fromTXTRecord: ["v": Data("1".utf8), "room": Data("1".utf8)]))
            host.stateUpdateHandler = { [weak self, weak host] state in
                guard let self, let host, self.listener === host else { return }
                switch state {
                case .ready:
                    guard host.port != nil, self.code.isEmpty else { return }
                    self.setAccess(UserDefaults.standard.bool(forKey: "requireRoomCode"))
                    self.roomName = name
                    self.presenting = true
                case .failed:
                    self.stop()
                    self.notice = "房间服务启动失败，请检查本地网络权限。"
                default: break
                }
            }
            host.newConnectionHandler = { [weak self, weak host] client in
                guard let self, let host, self.listener === host, self.clients.count < 16 else {
                    client.cancel()
                    return
                }
                self.clients[ObjectIdentifier(client)] = client
                client.start(queue: .main)
                self.read(client, Data())
                DispatchQueue.main.asyncAfter(deadline: .now() + 6) { [weak self, weak client] in
                    if let client { self?.finish(client) }
                }
            }
            host.start(queue: .main)
        } catch {
            notice = "房间服务启动失败"
        }
    }

    func stop() {
        cast?.stop()
        cast = nil
        listener?.cancel()
        listener = nil
        for client in clients.values { client.cancel() }
        clients.removeAll()
        code = ""
        presenting = false
        roomName = ""
        notice = ""
    }

    private func addresses() -> [String] {
        var head: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&head) == 0, let head else { return [] }
        defer { freeifaddrs(head) }
        var result = Set<String>()
        for item in sequence(first: head, next: { $0.pointee.ifa_next }) {
            guard let addr = item.pointee.ifa_addr, addr.pointee.sa_family == AF_INET else { continue }
            var buffer = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
            if getnameinfo(addr, socklen_t(addr.pointee.sa_len), &buffer, socklen_t(buffer.count),
                           nil, 0, NI_NUMERICHOST) == 0 {
                let ip = String(cString: buffer)
                if ip.range(of: #"^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)"#, options: .regularExpression) != nil {
                    result.insert(ip)
                }
            }
        }
        return result.sorted()
    }

    private func finish(_ client: NWConnection) {
        clients.removeValue(forKey: ObjectIdentifier(client))
        client.cancel()
    }

    private func read(_ client: NWConnection, _ partial: Data) {
        client.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [weak self, weak client] chunk, _, done, error in
            guard let self, let client, self.clients[ObjectIdentifier(client)] != nil else { return }
            guard error == nil, let chunk else { self.finish(client); return }
            let data = partial + chunk
            guard data.count <= 73728 else { self.finish(client); return }
            guard let end = data.range(of: Data("\r\n\r\n".utf8)) else {
                if done || data.count > 8192 { self.finish(client) } else { self.read(client, data) }
                return
            }
            guard end.lowerBound <= 8192 else { self.finish(client); return }
            let lines = String(decoding: data[..<end.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
            let request = lines[0].split(separator: " ")
            guard request.count == 3 else { self.finish(client); return }
            if request[0] == "GET", request[1] == "/player.svg", let icon = self.icon {
                self.reply(client, "200 OK", icon, "image/svg+xml")
                return
            }
            if request[0] == "GET", request[1] == "/" || request[1] == "/remote", let page = self.page {
                self.reply(client, "200 OK", page, "text/html")
                return
            }
            if request[0] == "GET", ["/app/shell.js","/app/quality.js","/app/recovery.js","/app/shell.css"].contains(String(request[1])),
               let file = Bundle.main.url(forResource: String(request[1].dropFirst(5)), withExtension: nil),
               let body = try? Data(contentsOf: file) {
                self.reply(client, "200 OK", body, request[1].hasSuffix(".js") ? "text/javascript" : "text/css")
                return
            }
            let command = String(request[1].dropFirst(8))
            guard request[0] == "POST", request[1].hasPrefix("/remote/"), (self.actions.contains(command) || command == "offer") else {
                self.reply(client, "404 Not Found")
                return
            }
            if command == "pair", !self.requiresCode, !self.code.isEmpty,
               lines.dropFirst().contains(where: { $0.lowercased() == "x-display-join: direct" }) {
                self.reply(client, "200 OK", Data((self.local ? "content" : "viewer").utf8), session: self.code)
                return
            }
            guard !self.code.isEmpty, lines.dropFirst().contains(where: { line in
                let parts = line.split(separator: ":", maxSplits: 1)
                return parts.count == 2 && parts[0].lowercased() == "x-display-code" &&
                    parts[1].trimmingCharacters(in: .whitespaces) == self.code
            }) else {
                self.reply(client, "403 Forbidden")
                return
            }
            if command == "offer" {
                let length = lines.dropFirst().first(where: { $0.lowercased().hasPrefix("content-length:") })
                guard let length, let size = Int(length.dropFirst(15).trimmingCharacters(in:.whitespaces)),
                      (1...65536).contains(size), let web = self.web else {
                    self.reply(client, "400 Bad Request"); return
                }
                let body = data[end.upperBound...]
                guard body.count >= size else {
                    if done { self.finish(client) } else { self.read(client, data) }
                    return
                }
                if self.cast == nil { self.cast = Cast(web) }
                self.cast?.offer(String(decoding:body.prefix(size),as:UTF8.self)) { [weak self, weak client] answer in
                    guard let self, let client, self.clients[ObjectIdentifier(client)] != nil else { return }
                    if let answer { self.reply(client,"200 OK",Data(answer.utf8),"application/sdp") }
                    else { self.reply(client,"503 Service Unavailable") }
                }
                return
            }
            self.perform(command) { [weak self] result in
                self?.reply(client, "200 OK", Data(result.utf8))
            }
        }
    }

    private func reply(_ client: NWConnection, _ status: String, _ body: Data = Data(), _ type: String = "text/plain", session: String? = nil) {
        let grant = session.map { "X-Display-Session: \($0)\r\n" } ?? ""
        let headers = "HTTP/1.1 \(status)\r\nContent-Type: \(type); charset=utf-8\r\nContent-Length: \(body.count)\r\n\(grant)Cache-Control: no-store\r\nX-Frame-Options: DENY\r\nConnection: close\r\n\r\n"
        client.send(content: Data(headers.utf8) + body, completion: .contentProcessed { [weak self] _ in
            self?.finish(client)
        })
    }

    private func perform(_ action: String, completion: @escaping (String) -> Void) {
        guard let web, let script else { completion("页面未就绪"); return }
        switch action {
        case "pair": completion(local ? "content" : "viewer")
        case "fullscreen", "exit":
            fullscreen = action == "fullscreen"
            completion(fullscreen ? "已进入全屏" : "已退出全屏")
        case "previous" where web.canGoBack:
            web.goBack()
            completion("已返回上一页")
        case "next" where web.canGoForward:
            web.goForward()
            completion("已进入下一页")
        default:
            web.evaluateJavaScript("(\(script))('\(action)')") { value, _ in
                completion(value as? String ?? "已请求切换")
            }
        }
    }
}
