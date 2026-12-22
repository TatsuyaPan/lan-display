import Foundation
import ZIPFoundation

struct LocalShow: Codable, Sendable {
    let id: UUID
    let name: String
    let pages: [String]
    private static let files = FileManager.default
    private static let saved = "local-presentation"
    private static let limit = 512 * 1024 * 1024
    private static var base: URL {
        files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Shows", isDirectory: true)
    }
    var root: URL { Self.base.appendingPathComponent(id.uuidString, isDirectory: true) }
    var entry: URL { root.appendingPathComponent(pages[0]) }

    static func current() -> LocalShow? {
        guard let data = UserDefaults.standard.data(forKey: saved),
              let show = try? JSONDecoder().decode(Self.self, from: data),
              !show.pages.isEmpty, files.fileExists(atPath: show.entry.path) else { return nil }
        return show
    }

    static func select(_ show: LocalShow?) throws {
        let old = current()
        if let show {
            UserDefaults.standard.set(try JSONEncoder().encode(show), forKey: saved)
        } else {
            UserDefaults.standard.removeObject(forKey: saved)
        }
        if let old, old.id != show?.id { try? files.removeItem(at: old.root) }
    }

    struct ImportFailure: LocalizedError {
        var message: String
        var errorDescription: String? { message }
        init(_ message: String) { self.message = message }
    }

    static func read(_ source: URL) throws -> LocalShow {
        let access = source.startAccessingSecurityScopedResource()
        defer { if access { source.stopAccessingSecurityScopedResource() } }
        let id = UUID()
        var root = base.appendingPathComponent(id.uuidString, isDirectory: true)
        try files.createDirectory(at: root, withIntermediateDirectories: true)
        do {
            var attributes = URLResourceValues()
            attributes.isExcludedFromBackup = true
            try root.setResourceValues(attributes)
            let info = try source.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey])
            guard info.isRegularFile == true, info.isSymbolicLink != true, let size = info.fileSize,
                  size > 0, size <= limit else { throw ImportFailure("请选择不超过 512 MB 的非空文件") }
            let name = source.lastPathComponent
            var pages: [String] = []
            switch source.pathExtension.lowercased() {
            case "html", "htm":
                try files.copyItem(at: source, to: root.appendingPathComponent(name))
                pages = [name]
            case "zip":
                pages = try unpack(source, root: root)
            default: throw ImportFailure("请选择 ZIP、HTML 或 HTM 文件")
            }
            guard !pages.isEmpty else { throw ImportFailure("没有找到 HTML 入口") }
            return LocalShow(id: id, name: name, pages: pages)
        } catch {
            try? files.removeItem(at: root)
            throw error
        }
    }

    private static func rank(_ path: String) -> Int {
        let parts = path.split(separator: "/")
        let name = parts.last?.lowercased()
        return (name == "index.html" ? 0 : name == "index.htm" ? 100 : 200) + parts.count
    }

    private static func unpack(_ source: URL, root: URL) throws -> [String] {
        let archive = try Archive(url: source, accessMode: .read)
        var remaining = 2 * limit
        var pages: [String] = []
        for (index, item) in archive.enumerated() {
            guard index < 10000 else { throw ImportFailure("ZIP 文件数超过 10000") }
            if item.type == .directory { continue }
            // Finder sometimes writes UTF-8 names without the ZIP UTF-8 flag.
            var path = item.path(using: .utf8)
            while path.hasPrefix("./") { path.removeFirst(2) }
            let parts = path.components(separatedBy: "/")
            if parts.first == "__MACOSX" || parts.last?.hasPrefix("._") == true { continue }
            guard item.type == .file, parts.count <= 40, !path.contains("\\"), !path.contains(":"),
                  !path.contains("\0"), !parts.contains(where: { ["", ".", ".."].contains($0) }) else {
                throw ImportFailure("ZIP 包含不安全的文件路径")
            }
            guard item.uncompressedSize <= UInt64(remaining) else { throw ImportFailure("解压内容超过 1 GB") }
            let url = root.appendingPathComponent(path)
            try files.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            guard !files.fileExists(atPath: url.path), files.createFile(atPath: url.path, contents: nil)
                else { throw ImportFailure("文件路径重复或不可写") }
            let output = try FileHandle(forWritingTo: url)
            defer { try? output.close() }
            var written = 0
            let crc = try archive.extract(item) { data in
                guard data.count <= remaining else { throw ImportFailure("解压内容超过 1 GB") }
                try output.write(contentsOf: data)
                remaining -= data.count
                written += data.count
            }
            guard crc == item.checksum, UInt64(written) == item.uncompressedSize else {
                throw ImportFailure("ZIP 文件校验失败")
            }
            if ["htm", "html"].contains(url.pathExtension.lowercased()) { pages.append(path) }
        }
        return pages.sorted { (rank($0), $0) < (rank($1), $1) }
    }
}
