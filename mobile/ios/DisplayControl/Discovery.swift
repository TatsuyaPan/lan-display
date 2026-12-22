import Foundation

final class Discovery: NSObject, ObservableObject, NetServiceBrowserDelegate, NetServiceDelegate {
    @Published private(set) var displays: [String: URL] = [:]
    @Published private(set) var warning = ""
    private var browser: NetServiceBrowser?
    private var services: [String: NetService] = [:]

    func start() {
        stop()
        warning = ""
        let search = NetServiceBrowser()
        browser = search
        search.delegate = self
        search.searchForServices(ofType: "_unidt-display._tcp.", inDomain: "local.")
    }

    func stop() {
        browser?.delegate = nil
        browser?.stop()
        browser = nil
        for service in services.values {
            service.delegate = nil
            service.stop()
        }
        services.removeAll()
        displays.removeAll()
    }

    func netServiceBrowser(_ sender: NetServiceBrowser, didNotSearch error: [String: NSNumber]) {
        warning = "无法搜索，请检查本地网络权限后重试。"
    }

    func netServiceBrowser(_ sender: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
        services[service.name] = service
        service.delegate = self
        service.resolve(withTimeout: 6)
    }

    func netServiceBrowser(_ sender: NetServiceBrowser, didRemove service: NetService, moreComing: Bool) {
        services.removeValue(forKey: service.name)?.stop()
        displays.removeValue(forKey: service.name)
    }

    func netServiceDidResolveAddress(_ service: NetService) {
        guard services[service.name] === service,
              let txt = service.txtRecordData(),
              NetService.dictionary(fromTXTRecord: txt)["v"] == Data("1".utf8) else { return }
        let route = NetService.dictionary(fromTXTRecord: txt)["room"] == Data("1".utf8) ? "/remote" : "/"
        for address in service.addresses ?? [] {
            var ip = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
            let found = address.withUnsafeBytes { bytes -> Bool in
                guard bytes.count >= MemoryLayout<sockaddr_in>.size else { return false }
                var addr = bytes.loadUnaligned(as: sockaddr_in.self)
                return addr.sin_family == AF_INET &&
                    inet_ntop(AF_INET, &addr.sin_addr, &ip, socklen_t(ip.count)) != nil
            }
            if found, let url = displayURL("http://\(String(cString: ip)):\(service.port)\(route)") {
                displays[service.name] = url
                break
            }
        }
    }
}
