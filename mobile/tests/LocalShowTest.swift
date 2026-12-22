import Foundation

@main struct LocalShowTest {
    static func main() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let page = folder.appendingPathComponent("单个页面.htm")
        try Data("<html></html>".utf8).write(to: page)
        let single = try LocalShow.read(page)
        defer { try? FileManager.default.removeItem(at: single.root) }
        precondition(single.pages == ["单个页面.htm"])
        let zip = try LocalShow.read(URL(fileURLWithPath: CommandLine.arguments[1]))
        defer { try? FileManager.default.removeItem(at: zip.root) }
        precondition(zip.pages.first == "展厅/index.html")
        precondition(zip.pages.count == 2)
        if let path = ProcessInfo.processInfo.environment["SHOW_FIXTURE"] {
            let show = try LocalShow.read(URL(fileURLWithPath: path))
            defer { try? FileManager.default.removeItem(at: show.root) }
            precondition(show.pages.first == "展示/index.html")
            precondition(FileManager.default.fileExists(atPath: show.root.appendingPathComponent("展示/控制.js").path))
            print("local-show.zip OK")
        }
        for bad in CommandLine.arguments.dropFirst(2) {
            do {
                _ = try LocalShow.read(URL(fileURLWithPath: bad))
                fatalError("Invalid archive accepted")
            } catch {}
        }
    }
}
