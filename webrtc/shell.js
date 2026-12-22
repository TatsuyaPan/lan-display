import { recovery, signalSocket } from "./recovery.js";
import { qualitySetting, sampleVideo } from "./quality.js";

const app = document.getElementById("app");
let roomId = new URLSearchParams(location.search).get("room");
let isViewer = location.pathname === "/view";
let accessCode = "";
let mobileSender = false;
let directJoin = false;
function leaveRoom() {
  link.stop();
  if (directJoin) {
    history.replaceState(null, "", "/remote#left");
    location.reload();
  } else location.replace(accessCode ? "/remote" : "/");
}

export function startRemote(id, pin, direct = false) {
  directJoin = direct;
  accessCode = pin;
  isViewer = true;
  mobileSender = !id;
  roomId = id || "mobile";
  document.title = "实时远控";
  showViewer();
}
const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const peers = new Map();
const forwardedKeys = new Map();
let socket;
let hostId;
let video;
let stage;
let pendingPointerMove = null;
let pointerMoveFrame = 0;
const link = recovery({
  start(signal) {
    if (mobileSender) return connectMobile(signal);
    const join = isViewer ? {type:"join", room:roomId, protocolVersion:1, code:accessCode || undefined} : null;
    socket = signalSocket(signal, link, {join, receive:onSignal});
  },
  reset() {
    socket = null;
    clearPeers();
  },
  notify: message,
});

function clearPeers() {
  hostId = null;
  pendingPointerMove = null;
  if (pointerMoveFrame) cancelAnimationFrame(pointerMoveFrame);
  pointerMoveFrame = 0;
  forwardedKeys.clear();
  for (const peer of peers.values()) {
    peers.delete(peer.id);
    clearTimeout(peer.grace);
    clearTimeout(peer.lost);
    clearTimeout(peer.muted);
    peer.pc.close();
  }
  if (video) {
    video.srcObject = null;
    syncSound();
  }
}

// A connected ICE transport alone does not imply usable video or input.
function checkReady(peer) {
  if (!peer || peers.get(peer.id) !== peer || peer.pc.connectionState !== "connected" ||
      peer.channel?.readyState !== "open" || !peer.playing) return;
  clearTimeout(peer.grace);
  link.ready();
  message("画面已连接");
}
let viewMode = localStorage.getItem("webrtc-view");
if (!["left","right"].includes(viewMode)) viewMode = "full";
let viewerQuality = qualitySetting({
  resolution: localStorage.getItem("webrtc-resolution") || "720",
  quality: localStorage.getItem("webrtc-quality") || "medium",
}) || { resolution: "720", quality: "medium" };
viewerQuality.codec = localStorage.getItem("webrtc-codec") || "auto";

function menuNotice(text) {
  const notice = document.getElementById("menu-notice");
  notice.textContent = text;
  notice.hidden = false;
}

function message(text, canRejoin = false) {
  const element = document.getElementById("status");
  if (element) element.textContent = text;
  const feedback = document.getElementById("stream-feedback");
  if (feedback && text === "画面已连接") feedback.hidden = true;
  else if (feedback) {
    feedback.hidden = false;
    feedback.querySelector("span").textContent = text;
    feedback.querySelector("button").hidden = !canRejoin;
  }
}

function send(payload) {
  if (socket?.readyState === WebSocket.OPEN)
    socket.send(JSON.stringify(payload));
}

function createPeer(id) {
  if (peers.has(id)) peers.get(id).pc.close();
  const pc = new RTCPeerConnection({ iceServers: [] });
  const peer = { pc, id, candidates: [], channel: null, lastStats: null };
  peers.set(id, peer);
  // Closing a peer does not cancel callbacks already queued by the browser.
  const isCurrent = () => peers.get(id) === peer;
  // The data channel may close just before the separate host-offline or
  // access-revoked signal. Keep the socket until it can tell us which.
  function lost() {
    if (!isCurrent() || peer.lost) return;
    peer.lost = setTimeout(() => { if (isCurrent()) link.retry(); }, 500);
  }
  pc.onicecandidate = (event) => {
    if (!isCurrent()) return;
    if (event.candidate)
      send({ type: "candidate", to: id, candidate: event.candidate });
  };
  pc.onconnectionstatechange = () => {
    if (!isCurrent()) return;
    if (["failed","closed"].includes(pc.connectionState)) return lost();
    if (pc.connectionState === "disconnected") {
      message("网络不稳定，正在恢复…");
      clearTimeout(peer.grace);
      peer.grace = setTimeout(() => {
        if (isCurrent() && pc.connectionState !== "connected") link.retry();
      }, 3500);
    }
    if (pc.connectionState === "connected") checkReady(peer);
  };
  pc.ontrack = (event) => {
    if (!isCurrent()) return;
    event.track.onended = () => {
      if (event.track.kind === "video") lost();
      else syncSound();
    };
    if (mobileSender && event.track.kind === "video") {
      event.track.onmute = () => {
        if (!isCurrent()) return;
        clearTimeout(peer.muted);
        peer.muted = setTimeout(() => {
          if (isCurrent() && event.track.muted && !document.hidden) link.retry();
        }, 12000);
      };
      event.track.onunmute = () => clearTimeout(peer.muted);
    }
    const stream = event.streams[0] || new MediaStream([event.track]);
    if (video.srcObject !== stream) {
      peer.playing = false;
      video.srcObject = stream;
    }
    syncSound();
    video.play().catch(() => {
      if (isCurrent()) message("点击画面以开始播放");
    });
    video.addEventListener("loadedmetadata", layout, { once: true });
  };
  pc.ondatachannel = (event) => {
    if (!isCurrent()) return;
    peer.channel = event.channel;
    peer.channel.onclose = lost;
    peer.channel.onopen = () => {
      if (!isCurrent()) return;
      checkReady(peer);
      document.getElementById("applied").textContent = "发送参数：等待主屏确认";
      sendInput({ kind: "quality", ...viewerQuality });
    };
    peer.channel.onmessage = (event) => {
      if (!isCurrent()) return;
      const data = JSON.parse(event.data);
      if (data.kind === "quality-error") {
        document.getElementById("applied").textContent = "发送参数：应用失败";
        menuNotice(`画质设置失败：${data.message}`);
      } else if (
        data.kind === "quality-applied" &&
        data.resolution === viewerQuality.resolution &&
        data.quality === viewerQuality.quality &&
        data.codec === viewerQuality.codec
      ) {
        const resolution =
          data.resolution === "source" ? "原始" : `${data.resolution}p`;
        const qualityName = { low: "流畅", medium: "均衡", high: "高清" }[
          data.quality
        ];
        const bitrate = Number.isFinite(data.maxBitrate)
          ? `${(data.maxBitrate / 1000000).toFixed(1)} Mbps`
          : "未报告";
        const frameRate = Number.isFinite(data.maxFramerate)
          ? `${data.maxFramerate} fps`
          : "未报告";
        const codecName =
          data.codec === "auto" ? "自动编码" : data.codec.replace("video/", "");
        document.getElementById("applied").textContent =
          `已应用：${resolution} / ${qualityName} / ${codecName} · 上限 ${bitrate} · 帧率上限 ${frameRate}`;
      }
    };
  };
  return peer;
}

async function onSignal(data) {
  if (data.type === "rooms" && !isViewer) {
    link.ready();
    message("");
    return renderRooms(data.rooms);
  }
  if (data.type === "locked") {
    if (accessCode) return link.stop("房间已关闭或验证方式已更改，请重新加入");
    link.stop();
    return location.replace("/remote");
  }
  if (data.type === "error") {
    if (["房间不存在","不支持的远控协议版本"].includes(data.message))
      return link.stop(data.message + "，请重新选择房间");
    return link.retry();
  }
  if (data.type === "joined" && isViewer) {
    if (data.ready) link.watch();
    else link.ready();
    message(data.ready ? "正在连接主屏…" : "等待主屏开始共享画面");
  } else if (data.type === "host-offline") {
    clearPeers();
    link.ready();
    message("主屏暂停共享，等待恢复");
  } else if (data.type === "offer" && isViewer) {
    hostId = data.from;
    const peer = peers.get(hostId) || createPeer(hostId);
    if (!peer.playing) link.watch();
    await peer.pc.setRemoteDescription(data.sdp);
    for (const candidate of peer.candidates.splice(0))
      await peer.pc.addIceCandidate(candidate);
    const answer = await peer.pc.createAnswer();
    await peer.pc.setLocalDescription(answer);
    if (peers.get(peer.id) === peer)
      send({ type: "answer", to: peer.id, sdp: peer.pc.localDescription });
  } else if (data.type === "candidate" && isViewer) {
    let peer = peers.get(data.from);
    if (!peer) peer = createPeer(data.from);
    if (peer.pc.remoteDescription)
      await peer.pc.addIceCandidate(data.candidate);
    else peer.candidates.push(data.candidate);
  }
}

function renderRooms(rooms) {
  const list = document.getElementById("rooms");
  if (!list) return;
  list.replaceChildren();
  if (!rooms.length) {
    list.textContent = "暂无可观看的展示";
    return;
  }
  for (const room of rooms) {
    const row = document.createElement("div");
    row.className = "room";
    const label = document.createElement("div");
    label.textContent = room.name;
    const note = document.createElement("small");
    note.textContent = `${room.viewers} 个观看端 · ${room.ready ? "可以加入" : "等待内容打开"}`;
    label.append(note);
    const button = document.createElement("button");
    button.textContent = room.ready ? "观看" : "等待";
    button.disabled = !room.ready;
    button.onclick = () =>
      location.assign(`/view?room=${encodeURIComponent(room.id)}`);
    row.append(label, button);
    list.append(row);
  }
}

function showLobby() {
  app.innerHTML = `<section class="lobby"><div class="card">
    <h1>局域网展示台</h1><p>服务在线。内容准备好后会出现在下方。</p>
    <h2>可观看内容</h2><div id="rooms"></div><p id="status" class="notice"></p>
  </div></section>`;
  link.run();
}

const icons = {
  menu: "M4 6h16M4 12h16M4 18h16",
  close: "M6 6l12 12M18 6 6 18",
  expand: "M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5",
  shrink: "M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5",
  volume: "M3 9h4l5-4v14l-5-4H3zM16 9q3 3 0 6m3-9q6 6 0 12",
  mute: "M3 9h4l5-4v14l-5-4H3zM16 10l5 5m0-5-5 5",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5m0-9v.3",
  back: "M20 12H4m7-7-7 7 7 7",
  leave: "M10 4H4v16h6m0-8h11m-5-5 5 5-5 5",
  retry: "M20 10a8 8 0 1 0-.5 5M20 4v6h-6",
};

function labelButton(button, icon, text) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS(svg.namespaceURI, "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", icons[icon]);
  svg.append(path);
  button.replaceChildren(svg, text);
}

function syncSound() {
  const button = document.getElementById("sound");
  if (!button || button.hidden) return;
  const available = video.srcObject?.getAudioTracks().some(track => track.readyState === "live");
  button.disabled = !available;
  if (!available) labelButton(button, "mute", "暂无音频");
  else if (video.muted) labelButton(button, "volume", "开启声音");
  else labelButton(button, "mute", "静音");
}

function setupMenu() {
  const toggle = document.getElementById("manager-toggle");
  const menu = document.getElementById("manager-menu");
  const info = document.getElementById("connection-info");
  const infoToggle = document.getElementById("info-toggle");
  const closeMenu = () => {
    menu.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    labelButton(toggle, "menu", "菜单");
  };
  closeMenu();
  labelButton(infoToggle, "info", "显示连接信息");
  labelButton(document.getElementById("return-home"), accessCode ? "leave" : "back",
    accessCode ? "退出房间" : "返回主页");
  // Consume the whole gesture used to dismiss the menu, including its release.
  const dismissed = new Set();
  for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "wheel"]) {
    stage.addEventListener(type, event => {
      if (menu.hidden && !dismissed.has(event.pointerId)) return;
      if (type === "pointerdown") {
        dismissed.add(event.pointerId);
        stage.setPointerCapture(event.pointerId);
        closeMenu();
      }
      if (type === "pointerup" || type === "pointercancel") dismissed.delete(event.pointerId);
      event.stopImmediatePropagation();
      event.preventDefault();
    }, {capture:true, passive:false});
  }
  stage.addEventListener("lostpointercapture", event => dismissed.delete(event.pointerId));
  // Keep the floating menu accessible without permanently covering a control.
  let drag = null;
  let moved = false;
  toggle.style.touchAction = "none";
  toggle.onpointerdown = event => {
    moved = false;
    const rect = toggle.getBoundingClientRect();
    drag = {x:event.clientX, y:event.clientY, left:rect.left, top:rect.top};
    toggle.setPointerCapture(event.pointerId);
  };
  toggle.onpointermove = event => {
    if (!drag) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!moved && Math.hypot(dx,dy) < 6) return;
    moved = true;
    closeMenu();
    toggle.parentElement.style.left = Math.max(0,Math.min(innerWidth-toggle.offsetWidth,drag.left+dx)) + "px";
    toggle.parentElement.style.top = Math.max(0,Math.min(innerHeight-toggle.offsetHeight,drag.top+dy)) + "px";
  };
  toggle.onlostpointercapture = () => { drag = null; };
  window.addEventListener("resize", () => {
    toggle.parentElement.style.left = toggle.parentElement.style.top = "";
  });
  toggle.onclick = event => {
    if (moved && event.detail) { moved = false; return; }
    menu.hidden = !menu.hidden;
    document.getElementById("menu-notice").hidden = true;
    if (!menu.hidden) toggle.parentElement.style.left = toggle.parentElement.style.top = "";
    toggle.setAttribute("aria-expanded", String(!menu.hidden));
    labelButton(toggle, menu.hidden ? "menu" : "close", menu.hidden ? "菜单" : "收起菜单");
  };
  infoToggle.onclick = () => {
    info.hidden = !info.hidden;
    infoToggle.setAttribute("aria-pressed", String(!info.hidden));
    labelButton(infoToggle, info.hidden ? "info" : "close", info.hidden ? "显示连接信息" : "隐藏连接信息");
    if (!info.hidden) closeMenu();
  };
  document.getElementById("return-home").onclick = leaveRoom;
  const fullscreenButton = document.getElementById("fullscreen");
  function syncFullscreen() {
    const full = !!document.fullscreenElement || document.documentElement.hasAttribute("data-display-fullscreen");
    labelButton(fullscreenButton, full ? "shrink" : "expand", full ? "退出全屏" : "全屏");
  }
  syncFullscreen();
  window.addEventListener("display-fullscreen-change", syncFullscreen);
  fullscreenButton.onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch (error) {
      menuNotice("当前浏览器无法切换全屏，请使用应用内的全屏按钮。");
    }
  };
  document.addEventListener("fullscreenchange", () => {
    syncFullscreen();
    if (document.fullscreenElement) closeMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !menu.hidden) {
      event.stopPropagation();
      closeMenu();
      toggle.focus();
    }
  });
}

function showViewer() {
  if (!roomId) return location.replace("/");
  app.innerHTML = `<section class="viewer"><div id="stage" class="video-stage" tabindex="0" aria-label="远程展厅画面"><div id="crop" class="video-crop"><video id="video" class="remote-video" autoplay muted playsinline></video></div></div>
    <div class="viewer-menu-toggle"><button id="manager-toggle" aria-expanded="false" aria-controls="manager-menu"></button></div>
    <div id="manager-menu" class="manager-menu viewer-manager" hidden>
    <div class="viewer-controls">
    <strong class="controls-title">本机画面</strong>
    <button id="fullscreen"></button><select id="view-mode" aria-label="显示范围"><option value="full">完整画面</option><option value="left">左半屏</option><option value="right">右半屏</option></select>
    <label>清晰度 <select id="resolution"><option value="source">原始</option><option value="1080">1080p</option><option value="720">720p</option><option value="540">540p</option></select></label>
    <label>画质 <select id="quality"><option value="high">高清</option><option value="medium">均衡</option><option value="low">流畅</option></select></label>
    <label>编码 <select id="codec"><option value="auto">自动</option><option value="video/VP8">VP8</option><option value="video/VP9">VP9</option><option value="video/AV1">AV1</option><option value="video/H264">H.264</option></select></label>
    <button id="sound" disabled></button></div>
    <div class="host-controls" hidden>
      <strong class="controls-title">被控端画面</strong>
      <button id="host-fullscreen" aria-label="被控端全屏"></button>
      <button id="host-exit" aria-label="被控端退出全屏"></button>
    </div>
    <span id="menu-notice" role="status" hidden></span>
    <span id="status" class="viewer-status">正在连接房间…</span>
    <div class="viewer-actions"><button id="info-toggle" aria-pressed="false"></button><button id="return-home"></button></div></div>
    <div id="connection-info" class="viewer-info" aria-live="off" hidden><strong>连接信息</strong><div id="transfer">接收：等待画面</div><div id="health"></div><div id="applied">发送参数：等待连接</div></div></section>`;
  stage = document.getElementById("stage");
  video = document.getElementById("video");
  const feedback = document.createElement("div");
  feedback.id = "stream-feedback";
  feedback.setAttribute("role","status");
  feedback.innerHTML = '<span>正在连接实时画面…</span><button hidden>重新加入</button>';
  labelButton(feedback.querySelector("button"), "retry", "重新加入");
  feedback.querySelector("button").onclick = () => location.reload();
  stage.parentElement.append(feedback);
  if (accessCode) {
    const controls = document.querySelector(".host-controls");
    controls.hidden = false;
    const full = document.getElementById("host-fullscreen");
    const exit = document.getElementById("host-exit");
    labelButton(full, "expand", "进入全屏");
    labelButton(exit, "shrink", "退出全屏");
    for (const [button, action] of [[full,"fullscreen"],[exit,"exit"]]) {
      button.onclick = async () => {
        full.disabled = exit.disabled = true;
        const request = new AbortController();
        const timer = setTimeout(() => request.abort(), 6000);
        try {
          const response = await fetch("/remote/" + action, {
            method:"POST", signal:request.signal, headers:{"X-Display-Code":accessCode},
          });
          if (response.status === 403)
            return link.stop("房间已关闭或验证方式已更改，请重新加入");
          if (!response.ok) throw Error();
          if (!document.getElementById("manager-menu").hidden) document.getElementById("manager-toggle").click();
        } catch { menuNotice("被控端未响应，请重试。"); }
        finally { clearTimeout(timer); full.disabled = exit.disabled = false; }
      };
    }
    if (mobileSender) {
      for (const id of ["resolution","quality","codec"]) document.getElementById(id).parentElement.hidden = true;
      document.getElementById("sound").hidden = true;
      document.getElementById("applied").textContent = "移动端实时投送";
    }
  }
  setupMenu();
  video.addEventListener("resize", layout);
  const select = document.getElementById("view-mode");
  select.value = viewMode;
  select.onchange = () => {
    viewMode = select.value;
    localStorage.setItem("webrtc-view", viewMode);
    layout();
  };
  for (const name of ["resolution", "quality", "codec"]) {
    const control = document.getElementById(name);
    control.value = viewerQuality[name];
    control.onchange = () => {
      viewerQuality = { ...viewerQuality, [name]: control.value };
      localStorage.setItem(`webrtc-${name}`, control.value);
      document.getElementById("applied").textContent = "发送参数：正在应用";
      sendInput({ kind: "quality", ...viewerQuality });
    };
  }
  video.addEventListener("volumechange", syncSound);
  syncSound();
  document.getElementById("sound").onclick = () => {
    video.muted = !video.muted;
    syncSound();
    if (!video.muted) video.play().catch(() => {
      video.muted = true;
      menuNotice("无法开启声音，请重试。");
    });
  };
  // The video itself has pointer-events:none. Retry playback on the input surface.
  stage.addEventListener("click", () => {
    if (video.srcObject && video.paused) video.play().catch(() => message("点击画面以开始播放"));
  });
  window.addEventListener("resize", layout);
  for (const eventName of [
    "pointerdown",
    "pointermove",
    "pointerup",
    "pointercancel",
  ]) {
    stage.addEventListener(eventName, (event) => {
      if (eventName === "pointerdown") {
        flushPointerMove();
        stage.focus({ preventScroll: true });
        stage.setPointerCapture(event.pointerId);
      }
      const input = {
        kind: "pointer",
        event: eventName,
        ...coordinates(event),
        button: event.button,
      };
      if (eventName === "pointermove") {
        pendingPointerMove = input;
        if (!pointerMoveFrame)
          pointerMoveFrame = requestAnimationFrame(flushPointerMove);
      } else {
        flushPointerMove();
        sendInput(input);
      }
      event.preventDefault();
    });
  }
  stage.addEventListener(
    "wheel",
    (event) => {
      sendInput({ kind: "wheel", ...coordinates(event), deltaY: event.deltaY });
      event.preventDefault();
    },
    { passive: false },
  );
  window.addEventListener("keydown", forwardKey);
  window.addEventListener("keyup", forwardKey);
  document.addEventListener("focusin", (event) => {
    if (event.target !== stage) releaseForwardedKeys();
  });
  window.addEventListener("blur", () => {
    releaseForwardedKeys();
    sendInput({ kind: "release" });
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      releaseForwardedKeys();
      sendInput({ kind: "release" });
    }
  });
  window.addEventListener("compositionend", (event) => {
    if (event.data) sendInput({ kind: "text", text: event.data });
  });
  setInterval(refreshTransfer, 1000);
  video.addEventListener("playing", () => {
    const peer = peers.get(hostId);
    if (!peer || !video.srcObject?.active) return;
    peer.playing = true;
    checkReady(peer);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || !video.srcObject) return;
    const peer = peers.get(hostId);
    if (mobileSender && video.srcObject.getVideoTracks()[0]?.muted) return link.retry();
    if (peer?.pc.connectionState === "failed" || peer?.channel?.readyState === "closed")
      return link.retry();
    video.play().catch(() => message("点击画面以开始播放"));
  });
  link.run();
}

// Mobile hosts accept a complete WebRTC offer over their authenticated HTTP
// listener. A single ordered data channel carries input back to the app view.
async function connectMobile(signal) {
  hostId = "mobile";
  const peer = createPeer(hostId);
  const pc = peer.pc;
  pc.onicecandidate = null;
  pc.addTransceiver("video", {direction:"recvonly"});
  peer.channel = pc.createDataChannel("input", {ordered:true});
  peer.channel.onmessage = event => {
    if (signal.aborted) return;
    try {
      if (JSON.parse(event.data).kind === "room-ended")
        link.stop("房间已关闭或验证方式已更改，请重新加入");
    } catch { /* Ignore unrecognized host notifications. */ }
  };
  peer.channel.onopen = () => checkReady(peer);
  peer.channel.onclose = () => { if (!signal.aborted) link.retry(); };
  await pc.setLocalDescription(await pc.createOffer());
  if (pc.iceGatheringState !== "complete") {
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 1400);
      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === "complete") { clearTimeout(timer); resolve(); }
      };
    });
  }
  if (signal.aborted) return;
  const response = await fetch("/remote/offer", {
    signal,
    method:"POST", headers:{"X-Display-Code":accessCode,"Content-Type":"application/sdp"},
    body:pc.localDescription.sdp,
  });
  if (signal.aborted) return;
  if ([401,403,404,410].includes(response.status))
    return link.stop("房间已关闭或验证方式已更改，请重新加入");
  if (!response.ok) return link.retry();
  const sdp = await response.text();
  if (!signal.aborted) await pc.setRemoteDescription({type:"answer",sdp});
}

function flushPointerMove() {
  if (pointerMoveFrame) cancelAnimationFrame(pointerMoveFrame);
  pointerMoveFrame = 0;
  if (pendingPointerMove) sendInput(pendingPointerMove);
  pendingPointerMove = null;
}

function layout() {
  if (!video?.videoWidth || !video?.videoHeight) return;
  const width = video.videoWidth;
  const height = video.videoHeight;
  const cropWidth = viewMode === "full" ? width : width / 2;
  const cropX = viewMode === "right" ? width / 2 : 0;
  const scale = Math.min(innerWidth / cropWidth, innerHeight / height);
  const left = (innerWidth - cropWidth * scale) / 2;
  const top = (innerHeight - height * scale) / 2;
  const crop = document.getElementById("crop");
  crop.style.width = `${cropWidth * scale}px`;
  crop.style.height = `${height * scale}px`;
  crop.style.left = `${left}px`;
  crop.style.top = `${top}px`;
  video.style.width = `${width * scale}px`;
  video.style.height = `${height * scale}px`;
  video.style.left = `${-cropX * scale}px`;
  video.style.top = "0px";
  stage.dataset.scale = scale;
  stage.dataset.left = left - cropX * scale;
  stage.dataset.top = top;
  stage.dataset.cropLeft = left;
  stage.dataset.cropRight = left + cropWidth * scale;
  stage.dataset.cropBottom = top + height * scale;
}

function coordinates(event) {
  const scale = Number(stage.dataset.scale);
  if (!scale || !video.videoWidth) return { x: -1, y: -1 };
  if (
    event.clientX < Number(stage.dataset.cropLeft) ||
    event.clientX > Number(stage.dataset.cropRight) ||
    event.clientY < Number(stage.dataset.top) ||
    event.clientY > Number(stage.dataset.cropBottom)
  )
    return { x: -1, y: -1 };
  return {
    x:
      (event.clientX - Number(stage.dataset.left)) / (video.videoWidth * scale),
    y:
      (event.clientY - Number(stage.dataset.top)) / (video.videoHeight * scale),
  };
}

function sendInput(input) {
  const channel = peers.get(hostId)?.channel;
  if (channel?.readyState !== "open") return;
  // WKWebView can report an open SCTP channel but stall after its first
  // outgoing message. Keep all inputs on a single ordered transport per viewer.
  if (mobileSender && input.kind === "stats") return;
  if (appleMobile && !mobileSender)
    send({ type: "control", to: hostId, input });
  else {
    try { channel.send(JSON.stringify(input)); }
    catch { link.retry(); }
  }
}

function forwardKey(event) {
  const identity = event.code || event.key;
  const activeControl = ["SELECT", "BUTTON"].includes(
    document.activeElement?.tagName,
  );
  if (event.type === "keydown" && (activeControl || !document.getElementById("manager-menu").hidden)) return;
  if (event.type === "keyup" && !forwardedKeys.has(identity)) return;
  const input = {
    kind: "key",
    event: event.type,
    key: event.key,
    code: event.code,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    altKey: event.altKey,
    shiftKey: event.shiftKey,
  };
  sendInput(input);
  if (event.type === "keydown") forwardedKeys.set(identity, input);
  else forwardedKeys.delete(identity);
  if (["Escape", "ArrowLeft", "ArrowRight", "Tab"].includes(event.key))
    event.preventDefault();
}

function releaseForwardedKeys() {
  if (forwardedKeys.size) sendInput({ kind: "release" });
  forwardedKeys.clear();
}

async function refreshTransfer() {
  const active = [...peers.values()].filter(
    (peer) => peer.pc.connectionState === "connected",
  );
  const results = await Promise.all(
    active.map(async (peer) => {
      const stats = await sampleVideo(peer.pc, "in", peer.lastStats).catch(
        () => null,
      );
      if (stats && peers.get(peer.id) === peer) peer.lastStats = stats;
      return stats;
    }),
  );
  const display = document.getElementById("transfer");
  if (!display) return;
  const stats = results[0];
  const health = document.getElementById("health");
  if (!stats) {
    display.textContent = "接收：等待画面";
    health.textContent = "";
    return;
  }
  if (hostId)
    sendInput({
      kind: "stats",
      mbps: stats.mbps,
      width: stats.width,
      height: stats.height,
      fps: stats.fps,
      codec: stats.codec,
      framesDropped: stats.framesDropped,
      packetsLost: stats.packetsLost,
      jitter: stats.jitter,
      rtt: stats.rtt,
      limitation: stats.limitation,
    });
  const width = stats.width || video.videoWidth;
  const height = stats.height || video.videoHeight;
  display.textContent = `接收 ${stats.mbps === null ? "--" : stats.mbps.toFixed(2)} Mbps · ${width}×${height} · ${Math.round(stats.fps)} fps · ${stats.codec || "编码未知"}`;
  health.textContent = `累计丢帧 ${stats.framesDropped} · 累计丢包 ${stats.packetsLost} · 抖动 ${stats.jitter === null ? "--" : stats.jitter.toFixed(0)} ms · RTT ${stats.rtt === null ? "--" : stats.rtt.toFixed(0)} ms`;
}

if (isViewer) showViewer();
else if (location.pathname === "/" && !document.getElementById("join")) showLobby();
