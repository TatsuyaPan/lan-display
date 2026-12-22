import { recovery, signalSocket } from "/app/recovery.js";
import {
  applyQuality,
  preferCodec,
  qualitySetting,
  sampleVideo,
} from "/app/quality.js";

const params = new URLSearchParams(location.search);
const room = params.get("room");
const token = params.get("token");
const status = document.getElementById("status");
const video = document.getElementById("source");
const peers = new Map();
let socket;
let joined = false;
let stream;
let capturePending = false;
let captureGeneration = 0;
let captureWanted = false;
let statsPending = false;
let captureRetry, captureFailures = 0;
const link = recovery({
  start(signal) {
    socket = signalSocket(signal, link, {
      join: {type:"join", room, token, protocolVersion:1},
      receive: onSignal,
    });
  },
  reset() {
    socket = null;
    joined = false;
    for (const id of peers.keys()) removePeer(id);
  },
  notify(text) {
    status.textContent = text;
    window.broadcaster.status(text);
  },
});

function removePeer(id) {
  const peer = peers.get(id);
  if (!peer) return;
  peers.delete(id);
  window.broadcaster.input({ kind: "release" }, id);
  peer.pc.close();
}

function send(data) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data));
}

function number(value, maximum = Number.MAX_SAFE_INTEGER) {
  return Number.isFinite(value)
    ? Math.min(maximum, Math.max(0, value))
    : null;
}

function viewerStats(value) {
  return {
    mbps: number(value?.mbps, 100000),
    width: number(value?.width, 16384),
    height: number(value?.height, 16384),
    fps: number(value?.fps, 1000),
    codec: String(value?.codec || "").slice(0, 64),
    framesDropped: number(value?.framesDropped, 1000000000),
    packetsLost: number(value?.packetsLost, 1000000000),
    jitter: number(value?.jitter, 600000),
    rtt: number(value?.rtt, 600000),
    limitation: String(value?.limitation || "").slice(0, 32),
  };
}

function pauseCapture() {
  clearTimeout(captureRetry);
  captureFailures = 0;
  captureWanted = false;
  captureGeneration += 1;
  for (const track of stream?.getTracks() || []) {
    track.onended = null;
    track.stop();
  }
  stream = null;
  video.srcObject = null;
}

function stop() {
  pauseCapture();
  send({ type: "host-stop" });
  for (const id of peers.keys()) removePeer(id);
  window.broadcaster.status("");
  status.textContent = "等待内容窗口";
}

function reportCaptureError(message) {
  status.textContent = `页面共享失败：${message}`;
  window.broadcaster.status(message);
}

function replacePeerTracks(id, peer, videoTrack, audioTrack, generation) {
  const replace = peer.quality.catch(() => {}).then(async () => {
    if (generation !== captureGeneration || peers.get(id) !== peer) return;
    await peer.sender.replaceTrack(videoTrack);
    await peer.audioSender.replaceTrack(audioTrack);
  });
  peer.quality = replace.catch(() => {});
  return replace.catch((error) => peers.get(id) === peer ? error : null);
}

function retryCapture(reason) {
  if (!captureWanted) return;
  reportCaptureError(reason + "，正在恢复共享");
  clearTimeout(captureRetry);
  captureRetry = setTimeout(capture, Math.min(10000, 800 * 2 ** Math.min(4, captureFailures++)));
}

async function capture() {
  if (!captureWanted || !joined || capturePending || stream) return;
  const generation = captureGeneration;
  capturePending = true;
  let capturedStream;
  try {
    capturedStream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 60 } },
      audio: true,
    });
    if (generation !== captureGeneration) return;
    const [videoTrack] = capturedStream.getVideoTracks();
    const [audioTrack = null] = capturedStream.getAudioTracks();
    const replacements = await Promise.all(
      Array.from(peers, ([id, peer]) =>
        replacePeerTracks(id, peer, videoTrack, audioTrack, generation),
      ),
    );
    if (generation !== captureGeneration) return;
    if (videoTrack.readyState !== "live")
      throw Error("视频采集已结束，请重新加载");
    captureFailures = 0;
    stream = capturedStream;
    video.srcObject = stream;
    videoTrack.onended = () => {
      if (stream !== capturedStream) return;
      pauseCapture();
      captureWanted = true;
      retryCapture("视频采集已结束");
    };
    send({ type: "host-ready" });
    const failure = replacements.find(Boolean);
    if (failure) {
      reportCaptureError(`部分观看端恢复失败：${failure.message}`);
    } else {
      status.textContent = "页面共享中";
      window.broadcaster.status("");
    }
  } catch (error) {
    if (generation === captureGeneration) retryCapture(error.message);
  } finally {
    if (capturedStream && capturedStream !== stream)
      capturedStream.getTracks().forEach((track) => track.stop());
    capturePending = false;
    if (captureWanted && generation !== captureGeneration) capture();
  }
}

function waitForStable(peer) {
  if (peer.pc.signalingState === "stable") return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => finish(Error("WebRTC 协商等待超时")),
      20000,
    );
    function finish(error) {
      clearTimeout(timeout);
      peer.pc.removeEventListener("signalingstatechange", check);
      if (error) reject(error);
      else resolve();
    }
    function check() {
      if (peer.pc.signalingState === "stable") finish();
      else if (peer.pc.signalingState === "closed")
        finish(Error("观看连接已关闭"));
    }
    peer.pc.addEventListener("signalingstatechange", check);
    check();
  });
}

async function negotiate(peer, id) {
  await waitForStable(peer);
  const description = await peer.pc.createOffer();
  await peer.pc.setLocalDescription(description);
  if (peers.get(id) !== peer) return;
  send({ type: "offer", to: id, sdp: peer.pc.localDescription });
  await waitForStable(peer);
}

async function updateQuality(peer, id, input) {
  const value = qualitySetting(input);
  if (!value) return;
  peer.quality = peer.quality
    .then(async () => {
      await applyQuality(peer.sender, value);
      const codecs = [
        "auto",
        "video/VP8",
        "video/VP9",
        "video/AV1",
        "video/H264",
      ];
      if (input.codec && !codecs.includes(input.codec)) {
        throw Error("不支持的编码选项");
      }
      const codec = input.codec || "auto";
      if (codec !== peer.codec) {
        if (!preferCodec(peer.transceiver, codec)) {
          throw Error(
            `当前设备不支持 ${codec === "auto" ? "自动编码" : codec}`,
          );
        }
        try {
          await negotiate(peer, id);
        } catch (error) {
          preferCodec(peer.transceiver, peer.codec);
          throw error;
        }
        peer.codec = codec;
      }
      if (peer.channel.readyState !== "open") return;
      const encoding = peer.sender.getParameters().encodings?.[0];
      peer.channel.send(
        JSON.stringify({
          kind: "quality-applied",
          ...value,
          codec: peer.codec,
          maxBitrate: encoding?.maxBitrate,
          maxFramerate: encoding?.maxFramerate,
          scale: encoding?.scaleResolutionDownBy,
        }),
      );
    })
    .catch((error) => {
      if (peer.channel.readyState === "open") {
        peer.channel.send(
          JSON.stringify({ kind: "quality-error", message: error.message }),
        );
      }
    });
  await peer.quality;
}

function handleViewerInput(peer, id, input) {
  if (input.kind === "stats") peer.viewerStats = viewerStats(input);
  else if (input.kind === "quality") updateQuality(peer, id, input);
  else window.broadcaster.input(input, id);
}

async function offer(id) {
  // host-ready also announces viewers whose existing tracks were just replaced.
  if (!stream || peers.has(id)) return;

  const pc = new RTCPeerConnection({ iceServers: [] });
  const peer = {
    pc,
    id,
    channel: null,
    candidates: [],
    quality: Promise.resolve(),
    codec: "auto",
    lastStats: null,
    viewerStats: null,
  };
  peers.set(id, peer);

  for (const track of stream.getTracks()) {
    const sender = pc.addTrack(track, stream);
    if (track.kind === "video") {
      peer.sender = sender;
      peer.transceiver = pc
        .getTransceivers()
        .find((item) => item.sender === sender);
    } else if (track.kind === "audio") {
      peer.audioSender = sender;
    }
  }
  peer.audioSender ??= pc.addTransceiver("audio", {
    direction: "sendonly",
    streams: [stream],
  }).sender;
  peer.quality = applyQuality(peer.sender, {
    resolution: "720",
    quality: "medium",
  })
    .catch(() => {})
    .then(() => negotiate(peer, id));
  peer.channel = pc.createDataChannel("input");
  peer.channel.onmessage = (event) => {
    if (peers.get(id) !== peer) return;
    try {
      handleViewerInput(peer, id, JSON.parse(event.data));
    } catch {}
  };
  pc.onicecandidate = (event) => {
    if (event.candidate && peers.get(id) === peer)
      send({ type: "candidate", to: id, candidate: event.candidate });
  };
  pc.onconnectionstatechange = () => {
    if (peers.get(id) !== peer) return;
    if (["failed", "disconnected", "closed"].includes(pc.connectionState)) {
      window.broadcaster.input({ kind: "release" }, id);
    }
  };

  await peer.quality;
  await peer.quality;
}

async function refreshBroadcastStats() {
  if (statsPending) return;
  statsPending = true;
  try {
    const track = stream?.getVideoTracks()[0];
    const settings = track?.getSettings() || {};
    const peersSnapshot = [];
    let actualFps = null;
    for (const peer of peers.values()) {
      let captured = null;
      if (peer.pc.connectionState === "connected") {
        captured = await sampleVideo(
          peer.pc,
          "out",
          peer.lastStats,
        ).catch(() => null);
        if (captured) {
          peer.lastStats = captured;
          if (Number.isFinite(captured.sourceFps) && captured.sourceFps > 0)
            actualFps = Math.max(actualFps || 0, captured.sourceFps);
          else if (
            (!Number.isFinite(actualFps) || actualFps <= 0) &&
            Number.isFinite(captured.fps) &&
            captured.fps > 0
          )
            actualFps = captured.fps;
        }
      }
      const stats = captured || peer.lastStats;
      const encoding = peer.sender?.getParameters().encodings?.[0];
      peersSnapshot.push({
        state: peer.pc.connectionState,
        iceState: peer.pc.iceConnectionState,
        mbps: stats?.mbps ?? null,
        width: stats?.width || null,
        height: stats?.height || null,
        fps: stats?.fps || null,
        codec: stats?.codec || "",
        framesDropped: stats?.framesDropped ?? null,
        rtt: stats?.rtt ?? null,
        limitation: stats?.limitation || "",
        maxBitrate: encoding?.maxBitrate ?? null,
        viewer: peer.viewerStats,
      });
    }
    window.broadcaster.stats({
      capture: {
        active: !!stream,
        width: settings.width || video.videoWidth || null,
        height: settings.height || video.videoHeight || null,
        fps: actualFps || null,
        frameRate: settings.frameRate ?? null,
        targetFps: 60,
      },
      peers: peersSnapshot,
    });
  } finally {
    statsPending = false;
  }
}

async function onSignal(data) {
  if (data.type === "joined") {
    joined = true;
    link.ready();
    window.broadcaster.status("");
    status.textContent = stream ? "页面共享中" : "主机连接成功，等待内容";
    // A healthy capture survives a signaling outage; re-advertise it.
    if (stream) send({type:"host-ready"});
    else capture();
  } else if (data.type === "viewer-joined") {
    offer(data.viewer).catch((error) => {
      status.textContent = `连接观看端失败：${error.message}`;
    });
  } else if (data.type === "control") {
    const peer = peers.get(data.from);
    if (stream && peer?.channel?.readyState === "open")
      handleViewerInput(peer, data.from, data.input);
  } else if (data.type === "answer" || data.type === "candidate") {
    const peer = peers.get(data.from);
    if (!peer) return;
    try {
      if (data.type === "answer") {
        await peer.pc.setRemoteDescription(data.sdp);
        for (const candidate of peer.candidates.splice(0))
          await peer.pc.addIceCandidate(candidate);
      } else if (peer.pc.remoteDescription) {
        await peer.pc.addIceCandidate(data.candidate);
      } else peer.candidates.push(data.candidate);
    } catch {
      // Never interrupt other viewers because one negotiation failed.
      if (peers.get(data.from) === peer) removePeer(data.from);
    }
  } else if (data.type === "error") {
    if (!joined) {
      if (data.message === "主屏已经连接") link.retry();
      else link.stop(data.message);
    } else status.textContent = data.message;
  } else if (data.type === "viewer-left") {
    removePeer(data.viewer);
  }
}

window.broadcaster.on("capture:start", () => {
  captureWanted = true;
  captureGeneration += 1;
  capture();
});
window.broadcaster.on("capture:stop", stop);
window.broadcaster.on("capture:pause", pauseCapture);
setInterval(refreshBroadcastStats, 1000);
link.run();
