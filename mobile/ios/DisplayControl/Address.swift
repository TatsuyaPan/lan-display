import Foundation

func displayURL(_ input: String) -> URL? {
    let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.contains("\\"), let url = URL(string: text),
          ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
          let host = url.host, !host.isEmpty, url.user == nil, url.password == nil,
          (1...65535).contains(url.port ?? 80) else { return nil }
    return url
}

func roomInvitation(_ text: String) -> URL? {
    guard let url = displayURL(text),
          let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
          parts.percentEncodedPath == "/remote", parts.query == nil else { return nil }
    if let code = parts.percentEncodedFragment,
       code.range(of: "^code=[0-9]{8}$", options: .regularExpression) == nil { return nil }
    return url
}

func allowsNavigation(from target: URL, to url: URL, online: Bool) -> Bool {
    guard displayURL(url.absoluteString) != nil else { return false }
    return online || (url.scheme == target.scheme && url.host == target.host && url.port == target.port)
}
