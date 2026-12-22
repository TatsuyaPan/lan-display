const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const http = require("node:http");
const { createServer } = require("./signaling.cjs");

function lanAddresses() {
  const result = [];
  for (const entries of Object.values(os.networkInterfaces()))
    for (const item of entries || []) {
      if (
        item.family === "IPv4" &&
        !item.internal &&
        /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(item.address) &&
        !result.includes(item.address)
      )
        result.push(item.address);
    }
  return result;
}

function resolveEntry(directory, entry) {
  if (!directory) throw Error("请先导入网页文件夹");
  const root = fs.realpathSync(directory);
  const requested = path.resolve(root, entry || "index.html");
  if (!requested.startsWith(root + path.sep))
    throw Error("入口文件必须位于导入文件夹内");
  const real = fs.realpathSync(requested);
  if (!real.startsWith(root + path.sep) || !fs.statSync(real).isFile())
    throw Error("入口文件无效或超出导入文件夹");
  if (!/\.html?$/i.test(real)) throw Error("入口必须是 HTML 文件");
  return path.relative(root, real).split(path.sep).join("/");
}

function createDesktopService({ port = 0, host = "0.0.0.0", remote } = {}) {
  let content = null;
  let room = null;
  let contentSelection = Promise.resolve();
  function makeContentServer(selectedContent) {
    return http.createServer((request, response) => {
      if (!selectedContent || !["GET", "HEAD"].includes(request.method)) {
        response.writeHead(404).end();
        return;
      }
      let relative;
      try {
        relative =
          decodeURIComponent(
            new URL(request.url, "http://localhost").pathname,
          ).replace(/^\/+/, "") || "index.html";
      } catch {
        response.writeHead(400).end();
        return;
      }
      const candidate = path.resolve(selectedContent.directory, relative);
      if (!candidate.startsWith(selectedContent.directory + path.sep)) {
        response.writeHead(404).end();
        return;
      }
      fs.realpath(candidate, (error, real) => {
        if (error || !real.startsWith(selectedContent.directory + path.sep)) {
          response.writeHead(404).end();
          return;
        }
        fs.stat(real, (statError, stat) => {
          if (statError || !stat.isFile()) {
            response.writeHead(404).end();
            return;
          }
          const types = {
            ".html": "text/html; charset=utf-8",
            ".htm": "text/html; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".mjs": "text/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".json": "application/json",
            ".wasm": "application/wasm",
            ".png": "image/png",
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".svg": "image/svg+xml",
            ".webp": "image/webp",
            ".avif": "image/avif",
            ".mp4": "video/mp4",
            ".webm": "video/webm",
            ".mp3": "audio/mpeg",
            ".ogg": "audio/ogg",
            ".wav": "audio/wav",
            ".woff": "font/woff",
            ".woff2": "font/woff2",
            ".ttf": "font/ttf",
            ".gltf": "model/gltf+json",
            ".glb": "model/gltf-binary",
          };
          let start = 0,
            end = stat.size - 1,
            code = 200;
          const headers = {
            "Content-Type":
              types[path.extname(real).toLowerCase()] ||
              "application/octet-stream",
            "Cache-Control": "no-cache",
            "Accept-Ranges": "bytes",
          };
          if (request.headers.range) {
            const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range);
            if (!match || (!match[1] && !match[2])) {
              response.writeHead(416).end();
              return;
            }
            start = match[1]
              ? Number(match[1])
              : Math.max(0, stat.size - Number(match[2]));
            end = match[2] && match[1] ? Math.min(Number(match[2]), end) : end;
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
          if (request.method === "HEAD" || !stat.size) response.end();
          else
            fs.createReadStream(real, { start, end })
              .on("error", () => response.destroy())
              .pipe(response);
        });
      });
    });
  }
  let contentServer = makeContentServer(null);
  const contentReady = new Promise((resolve) =>
    contentServer.listen(0, "127.0.0.1", resolve),
  );
  const runtime = createServer({ remote });
  runtime.wss.on("error", () => {});
  const { server } = runtime;
  const ready = (async () => {
    if (port !== 0) await reservePort(port);
    await listen(server, port);
  })();
  function addresses() {
    const actualPort = server.address()?.port;
    if (!actualPort) return [];
    return [
      ...lanAddresses().map((ip) => `http://${ip}:${actualPort}`),
      `http://localhost:${actualPort}`,
    ];
  }
  async function probeAddress(requestedPort, address) {
    const probe = http.createServer();
    await listen(probe, requestedPort, address);
    const actualPort = probe.address().port;
    await new Promise((resolve) => probe.close(resolve));
    return actualPort;
  }
  async function reservePort(requestedPort) {
    if (requestedPort !== 0 && host === "0.0.0.0") {
      // macOS can bind 0.0.0.0 beside an address-specific listener. Probe
      // every local address so a fixed port cannot point at another service.
      for (const address of ["127.0.0.1", ...lanAddresses()])
        await probeAddress(requestedPort, address);
    }
    return probeAddress(requestedPort, host);
  }
  async function listen(serverToStart, requestedPort, address = host) {
    await new Promise((resolve, reject) => {
      const failed = (error) => {
        serverToStart.off("listening", listening);
        reject(error);
      };
      const listening = () => {
        serverToStart.off("error", failed);
        resolve();
      };
      serverToStart.once("error", failed);
      serverToStart.once("listening", listening);
      serverToStart.listen(requestedPort, address);
    });
  }
  let portChange = Promise.resolve();
  function rebindPort(requestedPort) {
    const operation = portChange.then(async () => {
      if (
        !Number.isInteger(requestedPort) ||
        requestedPort < 1 ||
        requestedPort > 65535
      ) {
        throw Error("端口必须为 1–65535 的整数");
      }
      const wasListening = server.listening;
      const previousPort = server.address()?.port;
      if (wasListening && requestedPort === previousPort) return getStatus();

      const nextPort = await reservePort(requestedPort);
      if (!wasListening) {
        await listen(server, nextPort);
        return getStatus();
      }

      runtime.notifyServerMoved(nextPort);
      await runtime.disconnectClients();
      server.closeAllConnections?.();
      await new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );

      try {
        await listen(server, nextPort);
      } catch (error) {
        await listen(server, previousPort);
        throw error;
      }
      return getStatus();
    });
    portChange = operation.catch(() => {});
    return operation;
  }
  function setContent(directory, entry) {
    const operation = contentSelection.then(async () => {
      const selected = resolveEntry(directory, entry);
      const root = fs.realpathSync(directory);
      const nextContent = { directory: root, entry: selected };
      const nextServer = makeContentServer(nextContent);
      await new Promise((resolve, reject) => {
        const failed = (error) => {
          nextServer.off("listening", listening);
          reject(error);
        };
        const listening = () => {
          nextServer.off("error", failed);
          resolve();
        };
        nextServer.once("error", failed);
        nextServer.once("listening", listening);
        nextServer.listen(0, "127.0.0.1");
      });
      const previous = contentServer;
      content = nextContent;
      contentServer = nextServer;
      if (previous.listening) {
        previous.closeAllConnections?.();
        previous.close(() => {});
        previous.unref();
      }
      return getStatus();
    });
    contentSelection = operation.catch(() => {});
    return operation;
  }
  function getStatus() {
    const actualRoom = room && runtime.rooms.get(room.id);
    return {
      online: !!server.listening,
      port: server.address()?.port || null,
      addresses: addresses(),
      content: content && {
        directory: content.directory,
        entry: content.entry,
      },
      rendering: !!actualRoom?.host && actualRoom.ready,
    };
  }
  async function close() {
    await contentSelection;
    for (const client of runtime.wss.clients) client.terminate();
    if (server.listening) {
      server.closeAllConnections?.();
      await new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
    await new Promise((resolve) => runtime.wss.close(resolve));
    if (contentServer.listening) {
      contentServer.closeAllConnections?.();
      await new Promise((resolve) => contentServer.close(resolve));
    }
  }
  return {
    server,
    runtime,
    ready: Promise.all([ready, contentReady]),
    addresses,
    setContent,
    getStatus,
    rebindPort,
    contentUrl() {
      return content
        ? `http://127.0.0.1:${contentServer.address().port}/${content.entry.split("/").map(encodeURIComponent).join("/")}`
        : null;
    },
    createRoom(name) {
      room = runtime.createRoom(name);
      return room;
    },
    close,
  };
}

module.exports = { createDesktopService, resolveEntry, lanAddresses };
