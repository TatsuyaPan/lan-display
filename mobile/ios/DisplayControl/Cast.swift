import Foundation
import WebKit
import WebRTC

/// Shares only the presentation's WKWebView, never the host device screen.
final class Cast {
    private static let factory: RTCPeerConnectionFactory = {
        RTCInitializeSSL()
        return RTCPeerConnectionFactory(encoderFactory: RTCDefaultVideoEncoderFactory(),
                                        decoderFactory: RTCDefaultVideoDecoderFactory())
    }()
    private weak var web: WKWebView?
    private let source = factory.videoSource(forScreenCast: true)
    private lazy var capturer = RTCVideoCapturer(delegate: source)
    private lazy var track = Cast.factory.videoTrack(with: source, trackId: "presentation")
    private var peers: [ObjectIdentifier: Viewer] = [:]
    private var capturing = false
    private let inputScript = Bundle.main.url(forResource: "touch", withExtension: "js")
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) }

    init(_ web: WKWebView) { self.web = web }

    func offer(_ sdp: String, reply: @escaping (String?) -> Void) {
        guard peers.count < 6 else { reply(nil); return }
        let peer = Viewer()
        let id = ObjectIdentifier(peer)
        peers[id] = peer
        peer.onClose = { [weak self] in self?.peers.removeValue(forKey: id) }
        peer.onReady = { [weak self] in
            if let self, !self.capturing { self.capture() }
        }
        peer.onInput = { [weak self] data in
            guard let self, let web = self.web, let script = self.inputScript,
                  let input = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  input["kind"] is String else { return }
            // Pass input as data; no network value is inserted into JavaScript source.
            web.callAsyncJavaScript("return (" + script + ")(input)",
                                    arguments: ["input":input], in:nil, in:.page, completionHandler:nil)
        }
        peer.start(factory: Cast.factory, track: track, sdp: sdp, reply: reply)
    }

    func stop() {
        for peer in Array(peers.values) { peer.endRoom() }
        peers.removeAll()
    }

    private func capture() {
        guard let web, !peers.isEmpty, web.window != nil else { capturing = false; return }
        capturing = true
        let config = WKSnapshotConfiguration()
        let bounds = web.bounds
        let maxSize = max(1,max(bounds.width,bounds.height))
        let scale = min(UIScreen.main.scale,1280 / maxSize)
        config.snapshotWidth = NSNumber(value: Double(max(1, bounds.width * scale / UIScreen.main.scale)))
        config.afterScreenUpdates = false
        web.takeSnapshot(with: config) { [weak self] image, _ in
            guard let self else { return }
            if let frame = image?.cgImage, !self.peers.isEmpty { self.send(frame) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.046) { [weak self] in self?.capture() }
        }
    }

    private func send(_ image: CGImage) {
        let w = image.width & ~1, h = image.height & ~1
        var pixel: CVPixelBuffer?
        guard w > 0, h > 0,
              CVPixelBufferCreate(nil,w,h,kCVPixelFormatType_32BGRA,nil,&pixel) == kCVReturnSuccess,
              let pixel else { return }
        CVPixelBufferLockBaseAddress(pixel, [])
        let context = CGContext(data: CVPixelBufferGetBaseAddress(pixel),width:w,height:h,
            bitsPerComponent:8,bytesPerRow:CVPixelBufferGetBytesPerRow(pixel),
            space:CGColorSpaceCreateDeviceRGB(),
            bitmapInfo:CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue)
        context?.draw(image, in:CGRect(x:0,y:0,width:w,height:h))
        CVPixelBufferUnlockBaseAddress(pixel, [])
        guard context != nil else { return }
        let frame = RTCVideoFrame(buffer: RTCCVPixelBuffer(pixelBuffer: pixel),rotation: ._0,
                                  timeStampNs: Int64(DispatchTime.now().uptimeNanoseconds))
        source.capturer(capturer, didCapture: frame)
    }
}

private final class Viewer: NSObject, RTCPeerConnectionDelegate, RTCDataChannelDelegate {
    var onReady: (() -> Void)?
    var onClose: (() -> Void)?
    var onInput: ((Data) -> Void)?
    private var pending: ((String?) -> Void)?
    private var connection: RTCPeerConnection?
    private var channel: RTCDataChannel?
    private var expiry: DispatchWorkItem?

    func start(factory: RTCPeerConnectionFactory, track: RTCVideoTrack, sdp: String, reply: @escaping (String?) -> Void) {
        let config = RTCConfiguration()
        config.sdpSemantics = .unifiedPlan
        config.iceServers = []
        let constraints = RTCMediaConstraints(mandatoryConstraints:nil, optionalConstraints:nil)
        pending = reply
        connection = factory.peerConnection(with: config, constraints: constraints, delegate: self)
        guard let pc = connection else { close(); return }
        expire(after: 20)
        pc.setRemoteDescription(RTCSessionDescription(type: .offer, sdp: sdp)) { [weak self] error in
            DispatchQueue.main.async {
                guard let self, let pc = self.connection else { return }
                guard error == nil, pc.add(track, streamIds: ["display"]) != nil else { self.close(); return }
                self.answer(constraints)
            }
        }
    }

    private func answer(_ constraints: RTCMediaConstraints) {
        connection?.answer(for: constraints) { [weak self] value, error in
            DispatchQueue.main.async {
                guard let self, let pc = self.connection else { return }
                guard let value, error == nil else { self.close(); return }
                pc.setLocalDescription(value) { [weak self] error in
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) {
                        if error != nil { self?.close() } else { self?.finish() }
                    }
                }
            }
        }
    }

    private func finish() {
        guard let reply = pending, let sdp = connection?.localDescription?.sdp else { return }
        pending = nil
        reply(sdp)
    }

    private func expire(after seconds: Double) {
        expiry?.cancel()
        let job = DispatchWorkItem { [weak self] in self?.close() }
        expiry = job
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: job)
    }

    func endRoom() {
        if let channel, channel.readyState == .open {
            let end = Data(#"{"kind":"room-ended"}"#.utf8)
            _ = channel.sendData(RTCDataBuffer(data: end, isBinary: false))
        }
        close()
    }

    func close() {
        expiry?.cancel()
        connection?.delegate = nil
        channel?.delegate = nil
        connection?.close()
        connection = nil
        channel = nil
        pending?(nil)
        pending = nil
        onInput = nil
        onReady = nil
        onClose?()
        onClose = nil
    }

    func peerConnection(_ pc: RTCPeerConnection, didChange state: RTCIceGatheringState) {
        if state == .complete { DispatchQueue.main.async { [weak self] in self?.finish() } }
    }
    func peerConnection(_ pc: RTCPeerConnection, didChange state: RTCIceConnectionState) {
        DispatchQueue.main.async { [weak self] in
            guard let self, self.connection != nil else { return }
            switch state {
            case .connected, .completed:
                self.expiry?.cancel()
                self.onReady?()
            case .disconnected:
                self.expire(after: 5)
            case .failed, .closed: self.close()
            default: break
            }
        }
    }
    func peerConnection(_ pc: RTCPeerConnection, didOpen channel: RTCDataChannel) {
        guard channel.label == "input" else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self, self.connection != nil, self.channel == nil else { return }
            self.channel = channel
            channel.delegate = self
        }
    }
    func dataChannel(_ channel: RTCDataChannel, didReceiveMessageWith buffer: RTCDataBuffer) {
        guard !buffer.isBinary, buffer.data.count <= 8192 else { return }
        DispatchQueue.main.async { [weak self] in self?.onInput?(buffer.data) }
    }
    func dataChannelDidChangeState(_ channel: RTCDataChannel) {
        guard channel.readyState == .closed else { return }
        DispatchQueue.main.async { [weak self] in self?.close() }
    }
    func peerConnection(_ pc: RTCPeerConnection, didChange state: RTCSignalingState) {}
    func peerConnection(_ pc: RTCPeerConnection, didAdd stream: RTCMediaStream) {}
    func peerConnection(_ pc: RTCPeerConnection, didRemove stream: RTCMediaStream) {}
    func peerConnectionShouldNegotiate(_ pc: RTCPeerConnection) {}
    func peerConnection(_ pc: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {}
    func peerConnection(_ pc: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}
}
