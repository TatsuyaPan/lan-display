import Foundation

enum ReleaseCheck {
    static let page = URL(string: "https://github.com/TatsuyaPan/lan-display/releases/latest")!
    private static let api = URL(string: "https://api.github.com/repos/TatsuyaPan/lan-display/releases/latest")!

    private struct Release: Decodable {
        let tag_name: String
        let prerelease: Bool
        let draft: Bool
    }

    private static func parts(_ version: String) throws -> [Int] {
        let digits = version.hasPrefix("v") ? version.dropFirst() : version[...]
        let fields = digits.split(separator: ".", omittingEmptySubsequences: false)
        guard fields.count == 3 else { throw URLError(.cannotParseResponse) }
        return try fields.map { field in
            guard field.count <= 9, field.utf8.allSatisfy({ (48...57).contains($0) }),
                  let number = Int(field) else { throw URLError(.cannotParseResponse) }
            return number
        }
    }

    static func newerVersion(in data: Data, current: String) throws -> String? {
        let release = try JSONDecoder().decode(Release.self, from: data)
        guard !release.draft, !release.prerelease else { throw URLError(.badServerResponse) }
        let latest = try parts(release.tag_name)
        return try parts(current).lexicographicallyPrecedes(latest)
            ? latest.map(String.init).joined(separator: ".") : nil
    }

    static func check(current: String) async throws -> String? {
        var request = URLRequest(url: api, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        request.httpShouldHandleCookies = false
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        return try newerVersion(in: data, current: current)
    }
}
