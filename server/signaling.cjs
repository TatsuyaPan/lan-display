const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { WebSocketServer, WebSocket } = require("ws");

const PROTOCOL_VERSION = 1;
const root = path.resolve(__dirname, "..");
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".wasm": "application/wasm",
};

function createServer({ remote } = {}) {
  const rooms = new Map();
  const sockets = new Set();
  const publicDir = path.join(root, "webrtc");
  const desktopDir = path.join(root, "electron");
  const send = (socket, message) => {
    if (socket?.readyState === WebSocket.OPEN)
      socket.send(JSON.stringify(message));
  };
  const listing = () =>
    [...rooms.values()].filter(room => !room.private).map((room) => ({
      id: room.id,
      name: room.name,
      ready: room.ready,
      viewers: room.viewers.size,
    }));
  const roomList = () => ({
    type: "rooms",
    protocolVersion: PROTOCOL_VERSION,
    rooms: listing(),
    remoteAvailable: !!remote && [...rooms.values()].some(room => !!room.code),
  });
  const publish = () => {
    const message = roomList();
    sockets.forEach(socket => send(socket, message));
  };

  function serveFile(request, response, directory, name) {
    const file = path.resolve(directory, name);
    if (!file.startsWith(directory + path.sep)) {
      response.writeHead(403).end();
      return;
    }
    fs.realpath(file, (error, realFile) => {
      if (error || !realFile.startsWith(path.resolve(directory) + path.sep)) {
        response.writeHead(404).end();
        return;
      }
      fs.stat(realFile, (error, stat) => {
        if (error || !stat.isFile()) {
          response.writeHead(404).end();
          return;
        }
        let start = 0;
        let end = stat.size - 1;
        const headers = {
          "Content-Type":
            mime[path.extname(file)] || "application/octet-stream",
          "Cache-Control": "no-cache",
          "Accept-Ranges": "bytes",
        };
        let code = 200;
        if (request.headers.range) {
          const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range);
          if (!match || (!match[1] && !match[2])) {
            response.writeHead(416).end();
            return;
          }
          start = match[1]
            ? Number(match[1])
            : Math.max(0, stat.size - Number(match[2]));
          end = match[1] && match[2] ? Math.min(Number(match[2]), end) : end;
          if (start > end || start >= stat.size) {
            response
              .writeHead(416, { "Content-Range": `bytes */${stat.size}` })
              .end();
            return;
          }
          code = 206;
          headers["Content-Range"] = `bytes ${start}-${end}/${stat.size}`;
        }
        headers["Content-Length"] = Math.max(0, end - start + 1);
        response.writeHead(code, headers);
        if (request.method === "HEAD" || stat.size === 0) response.end();
        else
          fs.createReadStream(realFile, { start, end })
            .on("error", () => response.destroy())
            .pipe(response);
      });
    });
  }

  const server = http.createServer((request, response) => {
    let pathname;
    try {
      pathname = decodeURIComponent(
        new URL(request.url, "http://localhost").pathname,
      );
    } catch {
      response.writeHead(400).end();
      return;
    }
    if (pathname === "/player.svg" && request.method === "GET") {
      serveFile(request, response, desktopDir, "remote/player.svg");
      return;
    }
    if (remote && pathname === "/remote" && request.method === "GET") {
      response.setHeader("X-Frame-Options", "DENY");
      serveFile(request, response, desktopDir, "remote/control.html");
      return;
    }
    if (remote && request.method === "POST" && pathname.startsWith("/remote/")) {
      const action = pathname.slice(8);
      const code = remote.code();
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Content-Type", "text/plain; charset=utf-8");
      // A direct join issues a fresh room's credential only while that room is open.
      const direct = action === "pair" && remote.open?.() && request.headers["x-display-join"] === "direct";
      if (!code && action === "pair") response.setHeader("X-Display-Room-State", "closed");
      if (!code || (!direct && request.headers["x-display-code"] !== code)) {
        response.writeHead(403).end();
      } else if (action === "pair") {
        if (direct) response.setHeader("X-Display-Session", code);
        if (remote.roomId?.()) response.setHeader("X-Display-Room", remote.roomId());
        response.end(remote.kind?.() || "viewer");
      } else if (!["play", "pause", "fullscreen", "exit", "previous", "next", "home", "watch", "left", "right", "full"].includes(action)) {
        response.writeHead(404).end();
      } else {
        Promise.resolve(remote.run(action)).then(
          message => response.end(message),
          () => response.writeHead(409).end(),
        );
      }
      return;
    }
    if (pathname === "/api/rooms" && request.method === "GET") {
      response.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      response.end(JSON.stringify(listing()));
      return;
    }
    if (!["GET", "HEAD"].includes(request.method)) {
      response.writeHead(405).end();
      return;
    }
    if (pathname === "/") {
      // Only the initial in-app navigation asks for direct entry. Both routes
      // still perform the usual pairing / signaling authorization.
      response.setHeader("Vary", "X-Display-Client");
      if (request.headers["x-display-client"] === "app") {
        const paired = remote?.roomId?.();
        const rooms = listing();
        if (paired || rooms.length === 1) {
          const location = paired ? "/remote" : "/view?room=" + encodeURIComponent(rooms[0].id) + "&app=1";
          response.writeHead(302, {Location: location, "Cache-Control": "no-store"}).end();
          return;
        }
      }
      serveFile(request, response, desktopDir, "lobby.html");
    } else if (pathname === "/view") {
      serveFile(request, response, publicDir, "index.html");
    } else if (pathname.startsWith("/app/")) {
      serveFile(request, response, publicDir, pathname.slice(5));
    } else if (pathname.startsWith("/electron/")) {
      const name = pathname.slice("/electron/".length);
      if (
        !["broadcaster.html", "broadcaster.js", "lobby.html"].includes(name)
      ) {
        response.writeHead(404).end();
        return;
      }
      serveFile(request, response, desktopDir, name);
    } else response.writeHead(404).end();
  });

  const wss = new WebSocketServer({
    server,
    path: "/signal",
    maxPayload: 1024 * 1024,
  });
  // Native ping also reaps half-open peers whose renderer cannot send a close.
  const heartbeat = setInterval(() => {
    for (const socket of sockets) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      if (socket.awaitingPong) socket.terminate();
      else {
        socket.awaitingPong = true;
        socket.ping();
      }
    }
  }, 10000);
  heartbeat.unref();
  wss.once("close", () => clearInterval(heartbeat));
  wss.on("connection", (socket) => {
    socket.on("pong", () => { socket.awaitingPong = false; });
    sockets.add(socket);
    socket.id = randomUUID();
    send(socket, roomList());
    socket.on("message", (raw) => {
      try {
        const message = JSON.parse(raw);
        if (message.type === "ping") return send(socket, {type:"pong"});
        if (message.type === "join") {
          if (
            message.protocolVersion !== undefined &&
            message.protocolVersion !== PROTOCOL_VERSION
          ) {
            throw Error("不支持的远控协议版本");
          }
          if (socket.room) throw Error("已经加入房间");
          const room = rooms.get(message.room);
          if (!room) throw Error("房间不存在");
          if (message.token === room.token) {
            if (room.host) throw Error("主屏已经连接");
            room.host = socket;
            socket.role = "host";
          } else {
            // Check the code at the actual WebRTC join, not just on the login page.
            if ((room.code || message.code) && room.code !== message.code) {
              send(socket, {type:"locked"});
              return;
            }
            room.viewers.set(socket.id, socket);
            socket.role = "viewer";
            if (room.ready)
              send(room.host, { type: "viewer-joined", viewer: socket.id });
          }
          socket.room = room;
          send(socket, {
            type: "joined",
            id: socket.id,
            role: socket.role,
            ready: room.ready,
          });
          publish();
        } else if (
          message.type === "host-ready" ||
          message.type === "host-stop"
        ) {
          const room = socket.room;
          if (!room || room.host !== socket) throw Error("仅主屏可以更新画面");
          room.ready = message.type === "host-ready";
          if (room.ready)
            for (const viewer of room.viewers.values()) {
              send(socket, { type: "viewer-joined", viewer: viewer.id });
            }
          else
            for (const viewer of room.viewers.values())
              send(viewer, { type: "host-offline" });
          publish();
        } else if (message.type === "control") {
          const room = socket.room;
          if (socket.role !== "viewer" || !room?.ready || !room.host ||
              room.host.id !== message.to || room.viewers.get(socket.id) !== socket ||
              raw.length > 16384 || typeof message.input?.kind !== "string")
            throw Error("远控目标无效");
          send(room.host, { type: "control", from: socket.id, input: message.input });
        } else if (["offer", "answer", "candidate"].includes(message.type)) {
          const room = socket.room;
          if (!room) throw Error("请先加入房间");
          const target =
            socket.role === "host" ? room.viewers.get(message.to) : room.host;
          if (!target || target.id !== message.to) throw Error("信令目标无效");
          if (socket.role === "host" && message.type === "answer")
            throw Error("信令角色无效");
          if (socket.role === "viewer" && message.type === "offer")
            throw Error("信令角色无效");
          send(target, {
            type: message.type,
            from: socket.id,
            sdp: message.sdp,
            candidate: message.candidate,
          });
        } else if (message.type === "close-room") {
          const room = socket.room;
          if (!room || room.host !== socket) throw Error("仅主屏可以关闭房间");
          for (const viewer of room.viewers.values()) {
            send(viewer, { type: "room-closed" });
            viewer.room = null;
          }
          socket.room = null;
          rooms.delete(room.id);
          publish();
          send(socket, { type: "room-closed" });
        }
      } catch (error) {
        send(socket, { type: "error", message: error.message });
      }
    });
    socket.on("close", () => {
      sockets.delete(socket);
      const room = socket.room;
      if (!room) return;
      if (room.host === socket) {
        room.host = null;
        room.ready = false;
        for (const viewer of room.viewers.values()) {
          send(viewer, { type: "host-offline" });
        }
      } else {
        room.viewers.delete(socket.id);
        send(room.host, { type: "viewer-left", viewer: socket.id });
      }
      publish();
    });
    socket.on("error", () => {});
  });
  function setRoomCode(id, code) {
    const room = rooms.get(id);
    if (!room) return;
    for (const viewer of room.viewers.values()) {
      send(room.host, { type: "viewer-left", viewer: viewer.id });
      viewer.room = null;
      viewer.close(1000, "room changed");
    }
    room.viewers.clear();
    room.code = code;
    if (room.private && !code) rooms.delete(id);
    publish();
  }
  function createRoom(name = "展厅演示", hidden = false) {
    const room = {
      id: randomUUID(),
      name: String(name).slice(0, 60),
      token: randomUUID(),
      private: hidden,
      host: null,
      viewers: new Map(),
      ready: false,
    };
    rooms.set(room.id, room);
    publish();
    return { id: room.id, token: room.token };
  }
  function notifyServerMoved(port) {
    sockets.forEach((socket) => send(socket, { type: "server-moved", port }));
  }
  async function disconnectClients() {
    const closing = [...sockets];
    const closed = closing.map(
      (socket) =>
        new Promise((resolve) => {
          socket.once("close", resolve);
          socket.close(1012, "service port changed");
        }),
    );
    let timeout;
    await Promise.race([
      Promise.all(closed),
      new Promise((resolve) => {
        timeout = setTimeout(resolve, 1000);
      }),
    ]);
    clearTimeout(timeout);
    for (const socket of closing)
      if (socket.readyState !== WebSocket.CLOSED) socket.terminate();
  }
  return {
    server,
    rooms,
    wss,
    createRoom,
    setRoomCode,
    notifyServerMoved,
    disconnectClients,
  };
}

module.exports = { createServer };
