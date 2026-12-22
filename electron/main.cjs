const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  net,
  shell,
  powerSaveBlocker,
  session,
  Menu,
} = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { createDesktopService } = require("../server/desktop-service.cjs");
const { keepNavigationInFrame } = require("../server/navigation-policy.cjs");
const { checkRelease, releasesPage } = require("./releases.cjs");
const { appendInput } = require("./input-queue.cjs");

// Use an unpacked ICO for the Windows shell, including small taskbar sizes.
const playerIcon = process.platform === "win32"
  ? path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, "../build"), "player.ico")
  : path.join(__dirname, "player.png");

function createWindow(options) {
  return new BrowserWindow({ icon: playerIcon, ...options });
}

const { createDiscovery } = require("../server/discovery.cjs");
const { randomInt, randomUUID } = require("node:crypto");
const presentationScript = fs.readFileSync(path.join(__dirname, "remote/action.js"), "utf8");
const viewers = new Set();
let roomWakeLock;
let pairedRoom;
let relay;
const relayInputs = new Map();
let controlled = null;
let controlCode = "";
let requiresCode = false;
function controlTargets() {
  return [contentWindow, ...viewers].filter(target => target && !target.isDestroyed() &&
    (target === contentWindow || !/\/remote(?:[?#]|$)/.test(target.webContents.getURL())));
}
function stopControl(target) {
  if (controlled !== target) return;
  if (onlineHost && target === contentWindow) {
    publishBroadcastStats(null);
    captureError = "";
  }
  if (pairedRoom) service.runtime.setRoomCode(pairedRoom.id, "");
  pairedRoom = null;
  for (const id of relayInputs.keys()) inputRelease(id);
  if (relay && !relay.isDestroyed()) relay.destroy();
  relay = null;
  controlled = null;
  controlCode = "";
  discovery?.setRoom(false);
  if (roomWakeLock != null) powerSaveBlocker.stop(roomWakeLock);
  roomWakeLock = undefined;
}
async function setWindowFullscreen(win, enter) {
  if (!enter && await win.webContents.executeJavaScript("!!document.fullscreenElement")) {
    await win.webContents.executeJavaScript("document.exitFullscreen()");
  } else if (!win.isDestroyed()) win.setFullScreen(enter);
}
const remote = {
  roomId: () => pairedRoom?.id,
  open: () => !!pairedRoom && !requiresCode,
  code: () => controlled && !controlled.isDestroyed() ? controlCode : "",
  kind: () => controlled === contentWindow ? "content" : "viewer",
  async run(action) {
    const target = controlled;
    if (!target || target.isDestroyed()) throw Error("房间已关闭");
    if (action === "fullscreen" || action === "exit") {
      await setWindowFullscreen(target, action === "fullscreen");
      return action === "exit" ? "已请求退出全屏" : "已请求进入全屏";
    }
    const history = target.webContents.navigationHistory;
    if (action === "previous" && history.canGoBack()) {
      history.goBack();
      return "已返回上一页";
    }
    if (action === "next" && history.canGoForward()) {
      history.goForward();
      return "已进入下一页";
    }
    const result = await target.webContents.executeJavaScript(
      "(" + presentationScript + ")(" + JSON.stringify(action) + ")", true,
    );
    return typeof result === "string" ? result : "已执行";
  },
};

let discovery;
let service;
let manager;
let trustedManagerContents;
let contentWindow;
let onlineHost = "";
let siteError = "";
let broadcaster;
let trustedBroadcasterContents;
let connectionOverlay;
let connectionOverlayEnabled = false;
const OVERLAY_SIZE = { width: 560, height: 245 };
let broadcastStats = null;
let room;
let configFile;
const DEFAULT_PORT = 12316;
const ENTER_CONTENT_FULLSCREEN_ACCELERATOR =
  process.platform === "darwin" ? "Control+Command+F" : "F11";
const EXIT_CONTENT_FULLSCREEN_ACCELERATOR = "Esc";
let preferredPort = DEFAULT_PORT;
let portError = "";
let lastCursor = null;
let captureError = "";
let restoreError = "";
let appIsQuitting = false;
let contentGeneration = 0;
let contentReload = null;
const pressed = new Map();
const heldButtons = new Map();
const keyOwners = new Map();
const buttonOwners = new Map();
const peerPositions = new Map();
const inputQueue = [];
let inputQueueDrain = null;
const keyDetails = new Map();
let pointerOwner = null;
function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(configFile, "utf8"));
  } catch {
    return {};
  }
}
function runtimeStatus(extra = {}) {
  const status = service.getStatus();
  const contentOpen = !!contentWindow && !contentWindow.isDestroyed();
  const sharingSite = !!onlineHost && controlled === contentWindow;
  return {
    ...status,
    appVersion: app.getVersion(),
    content: onlineHost ? {site: onlineHost} : status.content,
    ...(onlineHost ? {entries: []} : {}),
    sharingSite,
    siteError,
    rendering: onlineHost
      ? sharingSite && !!service.runtime.rooms.get(pairedRoom?.id)?.ready
      : contentOpen && status.rendering,
    contentOpen,
    contentFullscreen: contentOpen && contentWindow.isFullScreen(),
    captureError,
    restoreError: onlineHost ? "" : restoreError,
    portError,
    config: { ...loadConfig(), port: preferredPort },
    ...extra,
  };
}
function saveConfig(patch) {
  const current = loadConfig();
  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  fs.writeFileSync(
    configFile,
    JSON.stringify({ ...current, ...patch }, null, 2),
  );
}
function sendBroadcaster(channel) {
  const target = trustedBroadcasterContents;
  if (!appIsQuitting && target && !target.isDestroyed()) target.send(channel);
}
function broadcasterPageUrl(source = room) {
  const port = service.getStatus().port;
  return `http://127.0.0.1:${port}/electron/broadcaster.html?room=${encodeURIComponent(source.id)}&token=${encodeURIComponent(source.token)}`;
}
function reloadBroadcasterForCurrentPort() {
  const target = trustedBroadcasterContents;
  if (!target || target.isDestroyed()) return;
  target.loadURL(broadcasterPageUrl()).catch((error) => {
    if (!appIsQuitting) {
      portError = `主屏连接重建失败：${error.message}`;
      publishStatus();
    }
  });
}
function showManager() {
  if (!manager || manager.isDestroyed()) createManager();
  manager.show();
  manager.focus();
}
function reportMenuError(error) {
  const message = error?.message || String(error);
  portError = message;
  showManager();
  publishStatus();
}
function runMenuAction(action) {
  try {
    const result = action();
    if (result?.catch) result.catch(reportMenuError);
  } catch (error) {
    reportMenuError(error);
  }
}
function finiteNumber(value, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) {
  return Number.isFinite(value)
    ? Math.min(maximum, Math.max(minimum, value))
    : null;
}
function sanitizeBroadcastStats(value) {
  const viewers = (value?.peers || []).slice(0, 64).map((peer) => {
    const viewer = peer?.viewer || {};
    return {
      state: String(peer?.state || "new").slice(0, 24),
      iceState: String(peer?.iceState || "new").slice(0, 24),
      mbps: finiteNumber(peer?.mbps, 0, 100000),
      width: finiteNumber(peer?.width, 0, 16384),
      height: finiteNumber(peer?.height, 0, 16384),
      fps: finiteNumber(peer?.fps, 0, 1000),
      codec: String(peer?.codec || "").slice(0, 64),
      framesDropped: finiteNumber(peer?.framesDropped, 0, 1000000000),
      rtt: finiteNumber(peer?.rtt, 0, 600000),
      limitation: String(peer?.limitation || "").slice(0, 32),
      maxBitrate: finiteNumber(peer?.maxBitrate, 0, 1000000000),
      viewer: {
        mbps: finiteNumber(viewer.mbps, 0, 100000),
        width: finiteNumber(viewer.width, 0, 16384),
        height: finiteNumber(viewer.height, 0, 16384),
        fps: finiteNumber(viewer.fps, 0, 1000),
        codec: String(viewer.codec || "").slice(0, 64),
        framesDropped: finiteNumber(viewer.framesDropped, 0, 1000000000),
        packetsLost: finiteNumber(viewer.packetsLost, 0, 1000000000),
        jitter: finiteNumber(viewer.jitter, 0, 600000),
        rtt: finiteNumber(viewer.rtt, 0, 600000),
        limitation: String(viewer.limitation || "").slice(0, 32),
      },
    };
  });
  return {
    capture: {
      active: !!value?.capture?.active,
      width: finiteNumber(value?.capture?.width, 0, 16384),
      height: finiteNumber(value?.capture?.height, 0, 16384),
      source: {
        width: finiteNumber(value?.capture?.source?.width, 0, 16384),
        height: finiteNumber(value?.capture?.source?.height, 0, 16384),
        dpr: finiteNumber(value?.capture?.source?.dpr, 0.1, 10),
      },
      fps: finiteNumber(value?.capture?.fps, 0, 1000),
      frameRate: finiteNumber(value?.capture?.frameRate, 0, 1000),
      targetFps: finiteNumber(value?.capture?.targetFps, 0, 1000),
    },
    peers: viewers,
  };
}
function publishBroadcastStats(value) {
  broadcastStats = sanitizeBroadcastStats(value);
  if (
    connectionOverlay &&
    !connectionOverlay.isDestroyed() &&
    !connectionOverlay.webContents.isLoading()
  )
    connectionOverlay.webContents.send("connection:stats", broadcastStats);
}
function syncConnectionOverlay() {
  const overlay = connectionOverlay;
  if (!overlay || overlay.isDestroyed()) return;
  const owner = overlay.getParentWindow();
  if (
    !connectionOverlayEnabled ||
    !owner ||
    owner.isDestroyed() ||
    !owner.isVisible() ||
    owner.isMinimized()
  ) {
    overlay.hide();
    return;
  }
  const bounds = owner.getContentBounds();
  const width = Math.min(OVERLAY_SIZE.width, bounds.width);
  overlay.setBounds({
    x: bounds.x + Math.max(0, bounds.width - width - 24),
    y: bounds.y,
    width,
    height: Math.min(OVERLAY_SIZE.height, bounds.height),
  });
  if (!overlay.isVisible()) overlay.showInactive();
}
function ensureConnectionOverlay() {
  if (connectionOverlay && !connectionOverlay.isDestroyed())
    return connectionOverlay;
  if (!contentWindow || contentWindow.isDestroyed()) return null;
  const overlay = createWindow({
    parent: contentWindow,
    ...OVERLAY_SIZE,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, "connection-overlay-preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  connectionOverlay = overlay;
  overlay.setIgnoreMouseEvents(true);
  overlay.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  overlay.webContents.on("will-navigate", (event) => {
    event.preventDefault();
  });
  overlay.on("closed", () => {
    if (connectionOverlay === overlay) connectionOverlay = null;
  });
  return overlay;
}
async function loadConnectionOverlay() {
  const overlay = ensureConnectionOverlay();
  if (!overlay) return;
  const status = service.getStatus();
  try {
    await overlay.loadFile(path.join(__dirname, "connection-overlay.html"), {
      query: {
        port: String(status.port || ""),
        addresses: JSON.stringify(status.addresses || []),
      },
    });
  } catch (error) {
    if (overlay.isDestroyed() || overlay !== connectionOverlay) return;
    throw error;
  }
  if (overlay.isDestroyed() || overlay !== connectionOverlay) return;
  if (broadcastStats)
    overlay.webContents.send("connection:stats", broadcastStats);
  syncConnectionOverlay();
}
function setConnectionOverlayVisible(visible) {
  connectionOverlayEnabled = !!visible;
  if (connectionOverlayEnabled) {
    if (!contentWindow || contentWindow.isDestroyed()) {
      connectionOverlayEnabled = false;
      showManager();
    } else {
      loadConnectionOverlay().catch(reportMenuError);
    }
  } else syncConnectionOverlay();
  updateApplicationMenuState();
}
function refreshConnectionOverlay() {
  if (connectionOverlayEnabled) loadConnectionOverlay().catch(reportMenuError);
}
function openContentAction() {
  if (!service.getStatus().online)
    throw Error("局域网服务未启动，请先在管理窗口更换端口");
  createContent();
}
function stopContentAction() {
  if (contentWindow && !contentWindow.isDestroyed()) {
    releaseAllInputs();
    contentWindow.destroy();
  }
}
async function reloadContentAction() {
  if (!contentWindow || contentWindow.isDestroyed())
    throw Error("内容窗口尚未打开");
  if (contentReload && contentReload.phase !== "failed") return;
  const reload = { target: contentWindow.webContents, phase: "releasing-input" };
  contentReload = reload;
  contentGeneration++;
  releaseAllInputs();
  await inputQueueDrain;
  if (contentReload !== reload || reload.target.isDestroyed()) return;
  reload.phase = "loading";
  reload.target.reloadIgnoringCache();
}
function toggleContentFullscreen() {
  if (!contentWindow || contentWindow.isDestroyed())
    throw Error("内容窗口尚未打开");
  contentWindow.setFullScreen(!contentWindow.isFullScreen());
}
function enterContentFullscreen() {
  if (!contentWindow || contentWindow.isDestroyed())
    throw Error("内容窗口尚未打开");
  contentWindow.setFullScreen(true);
}
function exitContentFullscreen() {
  if (!contentWindow || contentWindow.isDestroyed())
    throw Error("内容窗口尚未打开");
  contentWindow.setFullScreen(false);
}
function updateApplicationMenuState() {
  const menu = Menu.getApplicationMenu();
  if (!menu || !service) return;
  const status = runtimeStatus();
  const contentOpen = !!contentWindow && !contentWindow.isDestroyed();
  const setEnabled = (id, enabled) => {
    const item = menu.getMenuItemById(id);
    if (item) item.enabled = enabled;
  };
  setEnabled("open-content", status.online && !!status.content);
  setEnabled("stop-content", contentOpen);
  setEnabled("reload-content", contentOpen);
  const fullscreen = contentOpen && contentWindow.isFullScreen();
  setEnabled("fullscreen-content", contentOpen && !fullscreen);
  setEnabled("exit-fullscreen-content", fullscreen);
  setEnabled("connection-info", contentOpen && status.online);
  const connection = menu.getMenuItemById("connection-info");
  if (connection) connection.checked = connectionOverlayEnabled && contentOpen;
}
function installApplicationMenu() {
  const template = [];
  if (process.platform === "darwin")
    template.push({
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        {
          label: "显示管理窗口",
          accelerator: "Cmd+,",
          click: () => showManager(),
        },
        { type: "separator" },
        { role: "quit" },
      ],
    });
  template.push(
    {
      label: "主控",
      submenu: [
        {
          id: "show-manager",
          label: "返回配置页",
          accelerator: "CmdOrCtrl+,",
          click: () => runMenuAction(showManager),
        },
        { type: "separator" },
        {
          id: "open-content",
          label: "打开内容",
          accelerator: "CmdOrCtrl+O",
          click: () => runMenuAction(openContentAction),
        },
        {
          id: "reload-content",
          label: "重新加载内容",
          accelerator: "CmdOrCtrl+R",
          click: () => runMenuAction(reloadContentAction),
        },
        {
          id: "stop-content",
          label: "停止内容",
          accelerator: "CmdOrCtrl+Shift+W",
          click: () => runMenuAction(stopContentAction),
        },
        {
          id: "fullscreen-content",
          label: "内容全屏",
          accelerator: ENTER_CONTENT_FULLSCREEN_ACCELERATOR,
          click: () => runMenuAction(enterContentFullscreen),
        },
        {
          id: "exit-fullscreen-content",
          label: "退出内容全屏",
          accelerator: EXIT_CONTENT_FULLSCREEN_ACCELERATOR,
          click: () => runMenuAction(exitContentFullscreen),
        },
        { type: "separator" },
        {
          id: "connection-info",
          label: "连接信息",
          type: "checkbox",
          accelerator: "CmdOrCtrl+Shift+I",
          click: () =>
            runMenuAction(() =>
              setConnectionOverlayVisible(!connectionOverlayEnabled),
            ),
        },
        { type: "separator" },
        {
          label: "退出应用",
          accelerator: process.platform === "darwin" ? "Cmd+Q" : "Alt+F4",
          click: () => app.quit(),
        },
      ],
    },
    { role: "editMenu" },
    { role: "windowMenu" },
  );
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  updateApplicationMenuState();
}
function publishStatus() {
  if (!appIsQuitting && manager && !manager.isDestroyed())
    manager.webContents.send("runtime:status", runtimeStatus());
  updateApplicationMenuState();
}
function inputRelease(id) {
  const owner = relayInputs.get(id) || contentWindow;
  relayInputs.delete(id);
  const target =
    owner && !owner.isDestroyed()
      ? owner.webContents
      : null;
  if (!owner || owner.isDestroyed()) {
    pressed.delete(id);
    heldButtons.delete(id);
    for (const [key, owner] of keyOwners)
      if (owner === id) keyOwners.delete(key);
    for (const [button, owner] of buttonOwners)
      if (owner === id) buttonOwners.delete(button);
    if (pointerOwner === id) pointerOwner = null;
    peerPositions.delete(id);
    return;
  }
  const keys = pressed.get(id) || new Set();
  const keyUps = [];
  for (const keyCode of keys) {
    if (keyOwners.get(keyCode) === id) {
      keyUps.push(keyDetails.get(keyCode) || { key: keyCode, code: keyCode });
      keyOwners.delete(keyCode);
      keyDetails.delete(keyCode);
    }
  }
  const position = peerPositions.get(id) || lastCursor || { x: 0, y: 0 };
  const buttonUps = [];
  for (const button of heldButtons.get(id) || []) {
    if (buttonOwners.get(button) === id) {
      buttonUps.push(button);
      buttonOwners.delete(button);
    }
  }
  pressed.delete(id);
  heldButtons.delete(id);
  peerPositions.delete(id);
  if (pointerOwner === id) pointerOwner = null;
  for (const detail of keyUps)
    enqueueNativeInput(
      target,
      contentGeneration,
      "Input.dispatchKeyEvent",
      { type: "keyUp", key: detail.key, code: detail.code, modifiers: 0 },
      { allowStale: true },
    );
  for (const button of buttonUps)
    enqueueNativeInput(
      target,
      contentGeneration,
      "Input.dispatchMouseEvent",
      { type: "mouseReleased", ...position, button, clickCount: 1, buttons: 0 },
      { allowStale: true },
    );
}
function releaseAllInputs() {
  for (const id of new Set([...pressed.keys(), ...heldButtons.keys()]))
    inputRelease(id);
}
function drainInputQueue() {
  if (inputQueueDrain) return;
  inputQueueDrain = (async () => {
    while (inputQueue.length) {
      const item = inputQueue.shift();
      if (
        !item.target ||
        item.target.isDestroyed() ||
        (!item.allowStale && item.generation !== contentGeneration) ||
        !item.target.debugger.isAttached()
      )
        continue;
      try {
        await item.target.debugger.sendCommand(item.command, item.parameters);
      } catch (error) {
        console.warn("远程输入失败", error.message);
      }
    }
  })().finally(() => {
    inputQueueDrain = null;
    if (inputQueue.length) drainInputQueue();
  });
}
function enqueueNativeInput(
  target,
  generation,
  command,
  parameters,
  { coalesceKey, allowStale = false } = {},
) {
  const item = {
    target,
    generation,
    command,
    parameters,
    coalesceKey,
    allowStale,
  };
  appendInput(inputQueue, item);
  drainInputQueue();
}
function remoteInput(input, peer = "default", target = contentWindow) {
  if (
    !target ||
    target.isDestroyed() ||
    !input ||
    typeof input !== "object"
  )
    return;
  if (input.kind === "release") {
    inputRelease(peer);
    return;
  }
  if (target === contentWindow && contentReload) return;
  if (target !== contentWindow) relayInputs.set(peer, target);
  const web = target.webContents;
  const generation = contentGeneration;
  const size = web.getOwnerBrowserWindow().getContentSize();
  if (input.kind === "pointer" && input.event === "pointercancel") {
    inputRelease(peer);
    return;
  }
  if (
    ["pointer", "wheel"].includes(input.kind) &&
    ![input.x, input.y].every(
      (value) => Number.isFinite(value) && value >= 0 && value <= 1,
    )
  ) {
    if (
      input.kind === "pointer" &&
      ["pointerup", "pointercancel"].includes(input.event)
    )
      inputRelease(peer);
    return;
  }
  const x = Math.max(0, Math.min(size[0] - 1, Math.round(input.x * size[0])));
  const y = Math.max(0, Math.min(size[1] - 1, Math.round(input.y * size[1])));
  if (
    input.kind === "pointer" &&
    ["pointerdown", "pointermove", "pointerup", "pointercancel"].includes(
      input.event,
    )
  ) {
    const button = ["left", "middle", "right"][input.button] || "left";
    const position = { x, y };
    lastCursor = position;
    peerPositions.set(peer, position);
    if (input.event === "pointerdown") {
      const owner = buttonOwners.get(button);
      if ((owner && owner !== peer) || (pointerOwner && pointerOwner !== peer))
        return;
      enqueueNativeInput(web, generation, "Input.dispatchMouseEvent", {
        type: "mousePressed",
        x,
        y,
        button,
        clickCount: 1,
        buttons: button === "left" ? 1 : button === "right" ? 2 : 4,
      });
      buttonOwners.set(button, peer);
      pointerOwner = peer;
      const set = heldButtons.get(peer) || new Set();
      set.add(button);
      heldButtons.set(peer, set);
    } else if (input.event === "pointerup" || input.event === "pointercancel") {
      if (buttonOwners.get(button) === peer) {
        enqueueNativeInput(web, generation, "Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x,
          y,
          button,
          clickCount: 1,
          buttons: 0,
        });
        buttonOwners.delete(button);
      }
      heldButtons.get(peer)?.delete(button);
      if (!heldButtons.get(peer)?.size && pointerOwner === peer)
        pointerOwner = null;
    } else {
      if (pointerOwner && pointerOwner !== peer) return;
      const activeButton = [...(heldButtons.get(peer) || [])][0];
      enqueueNativeInput(
        web,
        generation,
        "Input.dispatchMouseEvent",
        {
          type: "mouseMoved",
          x,
          y,
          button: activeButton || "none",
          buttons:
            activeButton === "left"
              ? 1
              : activeButton === "right"
                ? 2
                : activeButton === "middle"
                  ? 4
                  : 0,
        },
        { coalesceKey: `pointer-move:${peer}` },
      );
    }
  } else if (input.kind === "wheel") {
    if (pointerOwner && pointerOwner !== peer) return;
    enqueueNativeInput(web, generation, "Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x,
      y,
      deltaY: Math.max(-500, Math.min(500, Number(input.deltaY) || 0)),
      deltaX: 0,
    });
  } else if (
    input.kind === "key" &&
    ["keydown", "keyup"].includes(input.event)
  ) {
    const codeMap = {
      Enter: "ENTER",
      Escape: "ESC",
      Backspace: "BACKSPACE",
      Tab: "TAB",
      Space: "SPACE",
      ArrowUp: "UP",
      ArrowDown: "DOWN",
      ArrowLeft: "LEFT",
      ArrowRight: "RIGHT",
      Delete: "DELETE",
      ShiftLeft: "SHIFT",
      ShiftRight: "SHIFT",
      ControlLeft: "CTRL",
      ControlRight: "CTRL",
      AltLeft: "ALT",
      AltRight: "ALT",
      MetaLeft: "META",
      MetaRight: "META",
    };
    const rawCode = String(input.code || input.key || "").slice(0, 32);
    const keyCode =
      codeMap[rawCode] ||
      (rawCode.startsWith("Key")
        ? rawCode.slice(3)
        : rawCode.startsWith("Digit")
          ? rawCode.slice(5)
          : rawCode);
    const keyIdentity = rawCode || keyCode;
    const owner = keyOwners.get(keyIdentity);
    if (
      (input.event === "keydown" && owner && owner !== peer) ||
      (input.event === "keyup" && owner !== peer)
    )
      return;
    const modifiers =
      (input.altKey ? 1 : 0) |
      (input.ctrlKey ? 2 : 0) |
      (input.metaKey ? 4 : 0) |
      (input.shiftKey ? 8 : 0);
    const key = String(input.key || keyCode);
    const detail = {
      key,
      code: rawCode || keyCode,
      windowsVirtualKeyCode:
        {
          Backspace: 8,
          Tab: 9,
          Enter: 13,
          Shift: 16,
          Control: 17,
          Alt: 18,
          Escape: 27,
          ArrowLeft: 37,
          ArrowUp: 38,
          ArrowRight: 39,
          ArrowDown: 40,
          Delete: 46,
        }[key] ||
        (/^[A-Za-z]$/.test(key)
          ? key.toUpperCase().charCodeAt(0)
          : /^[0-9]$/.test(key)
            ? Number(key) + 48
            : 0),
    };
    const set = pressed.get(peer) || new Set();
    if (input.event === "keydown") {
      set.add(keyIdentity);
      keyOwners.set(keyIdentity, peer);
      keyDetails.set(keyIdentity, detail);
    } else {
      set.delete(keyIdentity);
      if (keyOwners.get(keyIdentity) === peer) {
        keyOwners.delete(keyIdentity);
        keyDetails.delete(keyIdentity);
      }
    }
    pressed.set(peer, set);
    if (input.event === "keydown") {
      const printable =
        [...detail.key].length === 1 &&
        !input.ctrlKey &&
        !input.metaKey &&
        !input.altKey;
      const unmodifiedText =
        printable && input.shiftKey
          ? detail.key.toLowerCase()
          : printable
            ? detail.key
            : "";
      enqueueNativeInput(web, generation, "Input.dispatchKeyEvent", {
        type: "keyDown",
        ...detail,
        modifiers,
        text: printable ? detail.key : "",
        unmodifiedText,
      });
    } else
      enqueueNativeInput(web, generation, "Input.dispatchKeyEvent", {
        type: "keyUp",
        ...detail,
        modifiers,
      });
  } else if (
    input.kind === "text" &&
    typeof input.text === "string" &&
    input.text.length <= 1000
  )
    enqueueNativeInput(web, generation, "Input.insertText", {
      text: input.text,
    });
}
function connectDisplay(address) {
  let url;
  try {
    url = new URL(String(address).trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
      throw Error();
  } catch {
    throw Error("请输入有效的 HTTP 或 HTTPS 地址");
  }
  // A remote display runs in a separate browsing session without the manager preload.
  const viewer = createWindow({
    width: 1160, height: 760, title: "远程控制",
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      partition: "lan-controller",
    },
  });
  viewers.add(viewer);
  viewer.on("closed", () => {
    viewers.delete(viewer);
    stopControl(viewer);
  });
  const web = viewer.webContents;
  web.session.setPermissionRequestHandler((_web, permission, callback, details) =>
    callback(permission === "fullscreen" && details.isMainFrame !== false),
  );
  web.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.isAutoRepeat) return;
    const toggle = process.platform === "darwin"
      ? input.control && input.meta && input.key.toLowerCase() === "f"
      : input.key === "F11";
    if (!toggle && !(input.key === "Escape" && viewer.isFullScreen())) return;
    event.preventDefault();
    setWindowFullscreen(viewer, !viewer.isFullScreen()).catch(() => {});
  });
  viewer.setAutoHideMenuBar(true);
  viewer.setMenuBarVisibility(false);
  web.setWindowOpenHandler(() => ({action: "deny"}));
  for (const eventName of ["will-navigate", "will-redirect"]) {
    web.on(eventName, (event, target) => {
      if (new URL(target).origin !== url.origin) event.preventDefault();
    });
  }
  const options = url.pathname === "/" ? {extraHeaders: "X-Display-Client: app\n"} : {};
  return viewer.loadURL(url.href, options).catch(() => {
    if (!viewer.isDestroyed()) {
      viewer.destroy();
      throw Error("无法连接展示台，请检查地址和网络");
    }
  });
}

function createManager() {
  manager = createWindow({
    width: 960,
    height: 760,
    minWidth: 700,
    minHeight: 560,
    title: "局域网展示台",
    webPreferences: {
      preload: path.join(__dirname, "manager-preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  trustedManagerContents = manager.webContents;
  manager.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  manager.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith("file://") || !url.endsWith("/manager.html"))
      event.preventDefault();
  });
  manager.loadFile(path.join(__dirname, "manager.html"));
  manager.on("closed", () => {
    manager = null;
    if (app.isQuitting || process.platform !== "darwin") app.quit();
  });
  manager.webContents.on("did-finish-load", publishStatus);
}
function website(value) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value.trim()) || value.includes("\\")) return null;
  const url = URL.parse(value.trim());
  return url && url.hostname && !url.username && !url.password && url.port !== "0" ? url : null;
}
function installNavigationPolicy(webContents, online) {
  webContents.setWindowOpenHandler(({url, postBody}) => {
    // Keep ordinary new-tab links on the captured surface.
    if (online && !postBody && website(url)) webContents.loadURL(url).catch(() => {});
    return { action: "deny" };
  });
  if (online) {
    for (const event of ["will-navigate", "will-redirect"]) {
      webContents.on(event, (e, url) => { if (!website(url)) e.preventDefault(); });
    }
  }
  webContents.on("will-frame-navigate", (event) => {
    if (
      event.isMainFrame &&
      event.initiator &&
      event.initiator !== webContents.mainFrame
    )
      event.preventDefault();
  });
  webContents.on("will-navigate", () => {
    for (const key of [...pressed.keys(), ...heldButtons.keys()])
      inputRelease(key);
  });
  webContents.debugger.on("message", (_event, method, params) => {
    if (method !== "Target.attachedToTarget") return;
    const { sessionId, targetInfo } = params;
    const commands = [];
    if (["iframe", "page"].includes(targetInfo.type)) {
      commands.push(
        webContents.debugger.sendCommand("Page.enable", {}, sessionId),
      );
      commands.push(
        webContents.debugger.sendCommand(
          "Page.addScriptToEvaluateOnNewDocument",
          { source: `(${keepNavigationInFrame.toString()})();` },
          sessionId,
        ),
      );
      commands.push(
        webContents.debugger.sendCommand(
          "Target.setAutoAttach",
          { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
          sessionId,
        ),
      );
    }
    Promise.all(commands)
      .catch(() => {})
      .finally(() =>
        webContents.debugger
          .sendCommand("Runtime.runIfWaitingForDebugger", {}, sessionId)
          .catch(() => {}),
      );
  });
  try {
    webContents.debugger.attach("1.3");
    webContents.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", {
      source: `(${keepNavigationInFrame.toString()})();`,
    });
    webContents.debugger.sendCommand("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
    });
  } catch (error) {
    console.warn("iframe 导航策略注入失败", error.message);
  }
}
function createContent(site = null) {
  if (!service.getStatus().online)
    throw Error("局域网服务未启动，请先在管理窗口更换端口");
  if (!site && !service.getStatus().content) throw Error("请先导入有效的网页文件夹");
  if (contentWindow && !contentWindow.isDestroyed()) {
    contentWindow.show();
    contentWindow.focus();
    return;
  }
  contentWindow = createWindow({
    width: 1280,
    height: 800,
    show: true,
    title: "展示内容",
    webPreferences: {
      ...(site ? { partition: "site-" + randomUUID(), disableDialogs: true } : {}),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  const currentWindow = contentWindow;
  const currentContents = currentWindow.webContents;
  // macOS can coalesce hide/show into a focus change when quickly reopened.
  for (const event of ["hide", "show", "minimize", "restore", "focus", "move", "resize"])
    currentWindow.on(event, syncConnectionOverlay);
  for (const event of ["enter-full-screen", "leave-full-screen"]) {
    currentWindow.on(event, () => {
      syncConnectionOverlay();
      publishStatus();
    });
  }
  onlineHost = site?.host || "";
  siteError = captureError = "";
  if (site) {
    const isolated = currentContents.session;
    isolated.setPermissionCheckHandler((_web, permission) => permission === "fullscreen");
    isolated.setPermissionRequestHandler((_web, permission, reply, details) =>
      reply(permission === "fullscreen" && details.isMainFrame !== false));
    isolated.on("will-download", event => event.preventDefault());
  }
  installNavigationPolicy(currentContents, !!site);
  // Online pages only ever use the paired relay, never the public broadcaster.
  const capture = channel => {
    if (!site) sendBroadcaster(channel);
    else if (controlled === currentWindow && relay && !relay.isDestroyed())
      relay.webContents.send(channel);
  };
  currentContents.on(
    "did-start-navigation",
    (_event, _url, inPlace, isMainFrame) => {
      if (isMainFrame && !inPlace) {
        contentGeneration++;
        releaseAllInputs();
        const reloading =
          contentReload?.target === currentContents &&
          contentReload.phase === "loading";
        if (site) siteError = "";
        if (contentReload?.phase === "failed") contentReload = null;
        capture(reloading || site ? "capture:pause" : "capture:stop");
      }
    },
  );
  currentWindow.on("close", releaseAllInputs);
  currentWindow.on("closed", () => {
    stopControl(currentWindow);
    if (contentReload?.target === currentContents) contentReload = null;
    if (contentWindow !== currentWindow) return;
    contentWindow = null;
    onlineHost = siteError = "";
    connectionOverlayEnabled = false;
    if (connectionOverlay && !connectionOverlay.isDestroyed())
      connectionOverlay.destroy();
    if (!site) sendBroadcaster("capture:stop");
    publishStatus();
  });
  setConnectionOverlayVisible(true);
  currentContents.on("will-prevent-unload", (event) => {
    // An explicit reload applies even when the display page tries to stay open.
    if (
      contentReload?.target === currentContents &&
      contentReload.phase === "loading"
    )
      event.preventDefault();
  });
  const reportReloadFailure = (_event, _code, description, _url, isMainFrame) => {
    if (site && isMainFrame && currentWindow === contentWindow && _code !== -3) {
      siteError = "网页加载失败，请检查网址或网络后重新加载。";
      publishStatus();
    }
    if (
      !isMainFrame ||
      contentReload?.target !== currentContents ||
      contentReload.phase !== "loading"
    )
      return;
    contentReload.phase = "failed";
    captureError = `内容重载失败：${description}`;
    publishStatus();
  };
  currentContents.on("did-fail-load", reportReloadFailure);
  currentContents.on("did-fail-provisional-load", reportReloadFailure);
  currentContents.on(site ? "dom-ready" : "did-finish-load", () => {
    if (
      appIsQuitting ||
      currentWindow.isDestroyed() ||
      contentWindow !== currentWindow
    )
      return;
    if (contentReload?.target === currentContents) {
      if (contentReload.phase !== "loading") return;
      contentReload = null;
    }
    captureError = "";
    capture("capture:start");
    publishStatus();
  });
  if (site) currentWindow.loadURL(site.href).catch(() => { /* did-fail-load reports the failure */ });
  else currentWindow.loadURL(service.contentUrl());
  updateApplicationMenuState();
  publishStatus();
}
// A paired viewer may itself be displayed remotely. Keep it separate from
// the public content broadcaster and never publish this private room.
function startRelay(target) {
  if (!target.webContents.debugger.isAttached()) target.webContents.debugger.attach("1.3");
  const sender = createWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "broadcaster-preload.cjs"),
      contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false,
    },
  });
  relay = sender;
  sender.webContents.on("did-finish-load", () => {
    if (relay === sender) sender.webContents.send("capture:start");
  });
  sender.loadURL(broadcasterPageUrl(pairedRoom)).catch(() => {
    if (relay === sender) stopControl(target);
  });
}
function createBroadcaster() {
  if (broadcaster && !broadcaster.isDestroyed()) return;
  broadcaster = createWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "broadcaster-preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  trustedBroadcasterContents = broadcaster.webContents;
  broadcaster.on("closed", () => {
    broadcaster = null;
    trustedBroadcasterContents = null;
    publishBroadcastStats(null);
  });
  broadcaster.loadURL(broadcasterPageUrl());
  trustedBroadcasterContents.on("did-finish-load", () => {
    if (!onlineHost && contentWindow && !contentWindow.isDestroyed())
      sendBroadcaster("capture:start");
  });
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    if (relay && !relay.isDestroyed() && request.frame === relay.webContents.mainFrame &&
        controlled && !controlled.isDestroyed()) {
      const frame = controlled.webContents.mainFrame;
      return callback({video:frame, audio:frame, enableLocalEcho:true});
    }
    const hostContents = trustedBroadcasterContents;
    if (
      appIsQuitting ||
      onlineHost ||
      !hostContents ||
      hostContents.isDestroyed() ||
      !contentWindow ||
      contentWindow.isDestroyed() ||
      request.frame?.url !== hostContents.getURL()
    )
      return callback({});
    callback({
      video: contentWindow.webContents.mainFrame,
      audio: contentWindow.webContents.mainFrame,
      enableLocalEcho: true,
    });
  });
  ipcMain.on("runtime:input", (event, input, peer) => {
    const fromRelay = relay && !relay.isDestroyed() && event.sender === relay.webContents;
    if (!appIsQuitting && (fromRelay || (!onlineHost && event.sender === trustedBroadcasterContents))) {
      try {
        remoteInput(input, peer, fromRelay ? controlled : contentWindow);
      } catch (error) {
        console.warn("远程输入失败", error.message);
      }
    }
  });
  ipcMain.on("capture:status", (event, value) => {
    if (!appIsQuitting && event.sender === (onlineHost ? relay?.webContents : trustedBroadcasterContents)) {
      captureError = typeof value === "string" ? value.slice(0, 300) : "";
      publishStatus();
      setTimeout(() => {
        if (!appIsQuitting) publishStatus();
      }, 250);
    }
  });
  ipcMain.on("broadcast:stats", (event, value) => {
    if (appIsQuitting || event.sender !== (onlineHost ? relay?.webContents : trustedBroadcasterContents)) return;
    const target = contentWindow;
    if (!target || target.isDestroyed() || target.webContents.isLoading()) {
      publishBroadcastStats(value);
      return;
    }
    target.webContents
      .executeJavaScript(
        "({ width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio || 1 })",
      )
      .then((source) => {
        if (target !== contentWindow || target.isDestroyed()) return;
        publishBroadcastStats({
          ...value,
          capture: { ...value?.capture, source },
        });
      })
      .catch(() => publishBroadcastStats(value));
  });
}

// Match the AppUserModelID used by the installer and its shortcuts.
if (process.platform === "win32") app.setAppUserModelId("io.github.tatsuyapan.lan-display");
if (process.env.ELECTRON_USER_DATA_DIR)
  app.setPath("userData", process.env.ELECTRON_USER_DATA_DIR);
if (process.env.ELECTRON_TEST_UNCAUGHT_LOG) {
  const report = (error) => {
    fs.mkdirSync(path.dirname(process.env.ELECTRON_TEST_UNCAUGHT_LOG), {
      recursive: true,
    });
    fs.appendFileSync(
      process.env.ELECTRON_TEST_UNCAUGHT_LOG,
      `${error?.stack || error}\n`,
    );
    try {
      dialog.showErrorBox = () => {};
    } catch {}
    app.exit(1);
  };
  process.on("uncaughtException", report);
  process.on("unhandledRejection", report);
}
app.whenReady().then(async () => {
  app.dock?.setIcon(playerIcon);
  configFile = path.join(app.getPath("userData"), "runtime-config.json");
  const previous = loadConfig();
  const environmentPort =
    process.env.PORT === undefined ? null : Number(process.env.PORT);
  const savedPort = Number(previous.port);
  preferredPort =
    Number.isInteger(environmentPort) &&
    environmentPort >= 1 &&
    environmentPort <= 65535
      ? environmentPort
      : Number.isInteger(savedPort) && savedPort >= 1 && savedPort <= 65535
        ? savedPort
        : DEFAULT_PORT;
  service = createDesktopService({ port: preferredPort, remote });
  try {
    await service.ready;
  } catch (error) {
    portError =
      error.code === "EADDRINUSE"
        ? `端口 ${preferredPort} 已被占用，请更换端口后应用。`
        : `服务启动失败：${error.message}。请更换端口后重试。`;
  }
  discovery = createDiscovery();
  discovery.setPort(service.getStatus().port);
  service.server.on("listening", () => discovery.setPort(service.getStatus().port));
  service.server.on("close", () => discovery.setPort(null));
  room = service.createRoom("展厅");
  try {
    if (previous.directory && previous.entry)
      await service.setContent(previous.directory, previous.entry);
  } catch {
    restoreError = "路径已失效，请重新导入";
  }
  createManager();
  if (service.getStatus().online) createBroadcaster();
  installApplicationMenu();
  const handle = (channel, callback) =>
    ipcMain.handle(channel, (event, ...args) => {
      if (
        appIsQuitting ||
        !manager ||
        manager.isDestroyed() ||
        event.sender !== trustedManagerContents ||
        !event.senderFrame?.url.startsWith("file://")
      )
        throw Error("未授权的管理窗口调用");
      return callback(...args);
    });
  let packageMutation = Promise.resolve();
  const serializePackageMutation = (operation) => {
    const pending = packageMutation.then(operation);
    packageMutation = pending.catch(() => {});
    return pending;
  };
  handle("runtime:status", () => ({
    ...runtimeStatus(),
  }));
  function allowControl(id, requireCode = false) {
    if (!id) stopControl(controlled);
    else {
      const target = controlTargets().find(win => win.id === id);
      if (!target || !service.getStatus().online) throw Error("请先打开内容或观看窗口");
      requiresCode = requireCode === true;
      const credential = requiresCode ? String(randomInt(10000000, 100000000)) : randomUUID();
      if (controlled === target) {
        controlCode = credential;
        service.runtime.setRoomCode(pairedRoom.id, controlCode);
        return;
      }
      if (controlled) stopControl(controlled);
      controlled = target;
      controlCode = credential;
      const useRelay = target !== contentWindow || !!onlineHost;
      pairedRoom = useRelay ? service.runtime.createRoom("远控窗口", true) : room;
      service.runtime.setRoomCode(pairedRoom.id, controlCode);
      if (useRelay) {
        try { startRelay(target); }
        catch (error) { stopControl(target); throw error; }
      }
      roomWakeLock ??= powerSaveBlocker.start("prevent-display-sleep");
      discovery.setRoom(true);
      showManager();
    }
    publishStatus();
  }
  handle("runtime:allow-control", allowControl);
  handle("runtime:open-site", (value, share, requireCode) =>
    serializePackageMutation(() => {
      const site = website(value);
      if (!site) throw Error("请输入有效的 HTTP 或 HTTPS 网页地址");
      if (!service.getStatus().online) throw Error("请先启动局域网服务");
      stopContentAction();
      createContent(site);
      if (share === true) allowControl(contentWindow.id, requireCode);
      return runtimeStatus();
    }),
  );
  handle("runtime:devices", (refresh) => {
    if (refresh) discovery.refresh();
    return {
      name: discovery.name, devices: discovery.list(), available: discovery.available(),
      targets: controlTargets().map(win => ({
        id: win.id, content: win === contentWindow, name: win === contentWindow ? "本机展示内容" : "观看窗口 · " + win.webContents.getURL().split("/")[2],
      })),
      controlCode: requiresCode ? remote.code() : "", controlledId: controlled?.id,
    };
  });
  handle("runtime:connect", connectDisplay);
  handle("runtime:set-port", (port) =>
    serializePackageMutation(async () => {
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        portError = "端口必须为 1–65535 的整数。";
        return runtimeStatus();
      }
      const currentStatus = service.getStatus();
      if (currentStatus.online && currentStatus.port !== port) {
        const confirmation = await dialog.showMessageBox(manager, {
          type: "warning",
          title: "切换局域网服务端口",
          message: `将服务端口从 ${currentStatus.port} 切换到 ${port}。`,
          detail:
            "确认后会关闭原端口服务和现有观看连接，并立即在新端口重新启动服务。请使用更新后的地址重新连接。",
          buttons: ["取消", "确认切换"],
          defaultId: 1,
          cancelId: 0,
          noLink: true,
        });
        if (confirmation.response !== 1) return runtimeStatus();
      }
      try {
        await service.rebindPort(port);
      } catch (error) {
        portError =
          error.code === "EADDRINUSE"
            ? `端口 ${port} 已被占用，请更换端口后应用。`
            : `端口切换失败：${error.message}`;
        publishStatus();
        return runtimeStatus();
      }
      if (controlled && port !== currentStatus.port) stopControl(controlled);
      preferredPort = port;
      portError = "";
      saveConfig({ port });
      publishBroadcastStats(null);
      if (broadcaster && !broadcaster.isDestroyed())
        reloadBroadcasterForCurrentPort();
      else createBroadcaster();
      refreshConnectionOverlay();
      publishStatus();
      return runtimeStatus();
    }),
  );
  const showBase = path.join(app.getPath("userData"), "imports");
  handle("runtime:import", (file = false) =>
    serializePackageMutation(async () => {
      if (appIsQuitting) return { canceled: true };
      const picked = await dialog.showOpenDialog(manager, file ? {
        title: "打开 ZIP 或 HTML",
        properties: ["openFile"],
        filters: [{ name: "网页展示包", extensions: ["zip", "html", "htm"] }],
      } : {
        title: "选择网页文件夹",
        properties: ["openDirectory"],
      });
      if (appIsQuitting || picked.canceled || !picked.filePaths[0])
        return { canceled: true };
      const previous = loadConfig();
      const imported = file
        ? await require("./import-show.cjs").importShow(picked.filePaths[0], showBase)
        : null;
      const directory = imported?.directory || fs.realpathSync(picked.filePaths[0]);
      const candidates = imported?.entries || fs
        .readdirSync(directory)
        .filter((name) => /\.html?$/i.test(name));
      if (!candidates.length) throw Error("该文件夹中没有 HTML 入口文件");
      let entry = imported?.entry ||
        candidates.find((name) => /^index\.html?$/i.test(name)) ||
        candidates[0];
      if (!imported && candidates.length > 1 && !/^index\.html?$/i.test(entry)) {
        const chosen = await dialog.showMessageBox(manager, {
          type: "question",
          title: "选择网页入口",
          message: "请选择要打开的 HTML 文件",
          buttons: candidates,
          cancelId: -1,
          noLink: true,
        });
        if (appIsQuitting || chosen.response < 0) return { canceled: true };
        entry = candidates[chosen.response];
      }
      await service.setContent(directory, entry);
      if (appIsQuitting) return { canceled: true };
      restoreError = "";
      if (contentWindow && !contentWindow.isDestroyed()) {
        releaseAllInputs();
        contentWindow.destroy();
      }
      saveConfig({ directory, entry, entries: candidates, importedName: imported?.importedName || null });
      if (previous.importedName && path.dirname(previous.directory) === showBase &&
          /^show-[a-zA-Z0-9]{6}$/.test(path.basename(previous.directory)) &&
          directory !== previous.directory && !directory.startsWith(previous.directory + path.sep)) {
        fs.promises.rm(previous.directory, { recursive: true, force: true }).catch(console.warn);
      }
      publishStatus();
      return { ...runtimeStatus(), entries: candidates };
    }),
  );
  handle("runtime:select-entry", (entry) =>
    serializePackageMutation(async () => {
      if (appIsQuitting) return { canceled: true };
      const cfg = loadConfig();
      await service.setContent(cfg.directory, entry);
      if (appIsQuitting) return { canceled: true };
      restoreError = "";
      if (contentWindow && !contentWindow.isDestroyed()) {
        releaseAllInputs();
        contentWindow.destroy();
      }
      saveConfig({ entry });
      publishStatus();
      return { ...runtimeStatus(), entries: cfg.entries || [entry] };
    }),
  );
  handle("runtime:open", () => {
    openContentAction();
    return runtimeStatus();
  });
  handle("runtime:stop", () => {
    stopContentAction();
    return runtimeStatus();
  });
  handle("runtime:reload", async () => {
    await reloadContentAction();
    return true;
  });
  handle("runtime:fullscreen", () => {
    toggleContentFullscreen();
    return !!contentWindow?.isFullScreen();
  });
  handle("runtime:copy", (text) =>
    require("electron").clipboard.writeText(String(text || "")),
  );
  handle("runtime:check-release", () => checkRelease(app.getVersion(), (url, options) => net.fetch(url, options)));
  // Only the manager may open this fixed page. No URL from the renderer or API is used.
  handle("runtime:open-release", () => shell.openExternal(releasesPage));
  handle("runtime:quit", () => app.quit());
  handle("runtime:refresh", () => {
    publishStatus();
    return runtimeStatus();
  });
  app.on("activate", () => {
    showManager();
  });
});
let shutdownStarted = false,
  shutdownComplete = false;
app.on("before-quit", (event) => {
  appIsQuitting = true;
  app.isQuitting = true;
  if (shutdownComplete) return;
  event.preventDefault();
  if (shutdownStarted) return;
  shutdownStarted = true;
  releaseAllInputs();
  if (contentWindow && !contentWindow.isDestroyed()) contentWindow.destroy();
  if (broadcaster && !broadcaster.isDestroyed()) broadcaster.destroy();
  Promise.all([discovery?.close(), service?.close()])
    .catch((error) => console.warn("关闭局域网服务失败", error.message))
    .finally(() => {
      shutdownComplete = true;
      app.quit();
    });
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
