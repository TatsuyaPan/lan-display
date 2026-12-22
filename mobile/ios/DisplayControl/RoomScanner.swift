import AVFoundation
import PhotosUI
import SwiftUI
import CoreImage
import ImageIO

struct RoomScanner: View {
    let join: (URL) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var access = AVCaptureDevice.authorizationStatus(for: .video)
    @State private var unavailable = AVCaptureDevice.default(for: .video) == nil
    @State private var picking = false
    @State private var photo: PhotosPickerItem?
    @State private var message: String?
    @State private var joined = false

    private var guidance: String {
        if photo != nil { return "正在识别图片…" }
        if let message { return message }
        if unavailable { return "相机不可用，请从图片识别或返回手动输入地址。" }
        if access == .denied { return "未授权相机。可在设置中开启，也可以从图片识别房间二维码。" }
        if access == .restricted { return "相机访问受限，请从图片识别房间二维码。" }
        return "将播放设备上的房间二维码对准画面中央"
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 12) {
                ZStack {
                    Color(red: 0.06, green: 0.11, blue: 0.19)
                    if access == .authorized && !unavailable && phase == .active &&
                        !picking && photo == nil && !joined {
                        CameraPreview(receive: { text in
                            guard !picking, photo == nil, phase == .active else { return }
                            receive(roomInvitation(text))
                        }, failed: { unavailable = true })
                    } else {
                        Image(systemName: "qrcode.viewfinder").font(.system(size: 62)).foregroundStyle(.white)
                    }
                }
                .clipped()
                Text(guidance).multilineTextAlignment(.center).font(.subheadline).padding(.horizontal)
                if access == .denied, let url = URL(string: UIApplication.openSettingsURLString) {
                    Link("前往设置", destination: url)
                }
                ActionButton("从图片识别", "photo", .utility) { message = nil; picking = true }
                    .disabled(photo != nil)
                    .padding([.horizontal, .bottom])
                    .photosPicker(isPresented: $picking, selection: $photo, matching: .images)
            }
            .navigationTitle("扫码加入房间")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } } }
        }
        .task(id: phase) {
            guard phase == .active, !unavailable else { return }
            if AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined {
                _ = await AVCaptureDevice.requestAccess(for: .video)
            }
            access = AVCaptureDevice.authorizationStatus(for: .video)
        }
        .task(id: photo) {
            guard let photo else { return }
            let data = try? await photo.loadTransferable(type: Data.self)
            guard !Task.isCancelled else { return }
            let url = await Task.detached(priority: .userInitiated) { Self.decode(data) }.value
            guard !Task.isCancelled else { return }
            receive(url)
            self.photo = nil
        }
    }

    private func receive(_ url: URL?) {
        guard !joined else { return }
        guard let url else {
            if message != nil { return }
            message = "未识别到房间二维码，请对准房间信息中的二维码或重新选择图片。"
            return
        }
        joined = true
        join(url)
    }

    private nonisolated static func decode(_ data: Data?) -> URL? {
        let options = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                       kCGImageSourceCreateThumbnailWithTransform: true,
                       kCGImageSourceThumbnailMaxPixelSize: 2048] as CFDictionary
        guard let data, let source = CGImageSourceCreateWithData(data as CFData, nil),
              let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, options),
              let detector = CIDetector(ofType: CIDetectorTypeQRCode, context: nil,
                                        options: [CIDetectorAccuracy: CIDetectorAccuracyHigh]) else { return nil }
        for case let feature as CIQRCodeFeature in detector.features(in: CIImage(cgImage: thumbnail)) {
            if let text = feature.messageString, let room = roomInvitation(text) { return room }
        }
        return nil
    }
}

private struct CameraPreview: UIViewRepresentable {
    let receive: (String) -> Void
    let failed: () -> Void

    func makeUIView(context: Context) -> CameraView {
        let view = CameraView()
        view.start(receive: receive, failed: failed)
        return view
    }
    func updateUIView(_ view: CameraView, context: Context) {}
    static func dismantleUIView(_ view: CameraView, coordinator: ()) { view.stop() }
}

private final class CameraView: UIView, AVCaptureMetadataOutputObjectsDelegate {
    override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
    private var preview: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
    private let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "io.github.tatsuyapan.landisplay.room-camera")
    private var receive: ((String) -> Void)?

    func start(receive: @escaping (String) -> Void, failed: @escaping () -> Void) {
        self.receive = receive
        preview.videoGravity = .resizeAspectFill
        preview.session = session
        queue.async { [weak self, session] in
            guard let self else { return }
            let output = AVCaptureMetadataOutput()
            guard let device = AVCaptureDevice.default(for: .video),
                  let input = try? AVCaptureDeviceInput(device: device),
                  session.canAddInput(input), session.canAddOutput(output) else {
                DispatchQueue.main.async { failed() }
                return
            }
            session.addInput(input)
            session.addOutput(output)
            guard output.availableMetadataObjectTypes.contains(.qr) else {
                DispatchQueue.main.async { failed() }
                return
            }
            output.setMetadataObjectsDelegate(self, queue: .main)
            output.metadataObjectTypes = [.qr]
            session.startRunning()
            DispatchQueue.main.async {
                self.setNeedsLayout()
                if !session.isRunning && self.receive != nil { failed() }
            }
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if let orientation = window?.windowScene?.interfaceOrientation,
           let direction = AVCaptureVideoOrientation(rawValue: orientation.rawValue),
           let connection = preview.connection, connection.isVideoOrientationSupported {
            connection.videoOrientation = direction
        }
    }

    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject],
                        from connection: AVCaptureConnection) {
        // Prefer the code closest to the center of the visible preview.
        let codes = objects.compactMap { preview.transformedMetadataObject(for: $0) as? AVMetadataMachineReadableCodeObject }
        let visible = codes.filter { bounds.contains(CGPoint(x: $0.bounds.midX, y: $0.bounds.midY)) }
        func distance(_ code: AVMetadataObject) -> CGFloat {
            hypot(code.bounds.midX - bounds.midX, code.bounds.midY - bounds.midY)
        }
        if let text = visible.min(by: { distance($0) < distance($1) })?.stringValue {
            receive?(text)
        }
    }

    func stop() {
        receive = nil
        queue.async { [session] in session.stopRunning() }
    }
}
