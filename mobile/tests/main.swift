import Foundation
for room in ["http://192.168.1.8:12316/remote", "https://display.local/remote#code=01234567"] {
    assert(roomInvitation(" " + room + "\n")?.absoluteString == room)
}
for bad in ["text", "javascript:alert(1)", "https://example.com/",
            "https://example.com/view", "http://a@host/remote", "http://host:0/remote",
            "http://host/remote?code=01234567", "http://host/remote#code=1234",
            "http://host/remote#code=12345678&other", "http://host/%72emote"] {
    assert(roomInvitation(bad) == nil, bad)
}
assert(displayURL("http://192.168.0.8:12316")?.port == 12316)
assert(displayURL(" https://display.local/view?room=abc ")?.path == "/view")
for bad in ["javascript:alert(1)", "file:///x", "http://a@evil.com", "http://a:0",
            "https://a:65536", "invalid", "http://127.0.0.1\\@example.com"] {
    assert(displayURL(bad) == nil, bad)
}

let site = displayURL("https://example.org/remote?theme=dark#page1")!
let next = displayURL("https://www.example.org/landing")!
assert(allowsNavigation(from: site, to: next, online: true))
assert(!allowsNavigation(from: site, to: next, online: false))
assert(!allowsNavigation(from: site, to: URL(string:"file:///tmp/test")!, online: true))
assert(!allowsNavigation(from: site, to: URL(string:"https://user:pass@example.org/")!, online: true))

func checkVersions() throws {
    func newer(_ tag: String, prerelease: Bool = false, draft: Bool = false) throws -> String? {
        let data = try JSONSerialization.data(withJSONObject: ["tag_name": tag, "prerelease": prerelease, "draft": draft])
        return try ReleaseCheck.newerVersion(in: data, current: "1.9.5")
    }
    for (tag, expected) in [("v1.10.0", "1.10.0"), ("1.9.6", "1.9.6"), ("v1.9.5", nil),
                            ("v1.8.99", nil), ("v2.0.0", "2.0.0")] {
        let result = try newer(tag)
        precondition(result == expected)
    }
    for tag in ["v1.2.3-beta", "1.2", "1..3", "invalid"] {
        do { _ = try newer(tag); fatalError(tag) } catch {}
    }
    do { _ = try newer("v9.0.0", prerelease: true); fatalError("prerelease") } catch {}
    do { _ = try newer("v9.0.0", draft: true); fatalError("draft") } catch {}
}
try checkVersions()
