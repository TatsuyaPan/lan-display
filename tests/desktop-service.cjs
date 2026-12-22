const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { WebSocket } = require("ws");
const {
  createDesktopService,
  resolveEntry,
} = require("../server/desktop-service.cjs");

test("desktop listener and local content selection are independent of rendering", async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-shell-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const first = path.join(base, "first");
  const second = path.join(base, "second");
  fs.mkdirSync(first);
  fs.mkdirSync(second);
  fs.writeFileSync(path.join(first, "index.html"), "<h1>first</h1>");
  fs.writeFileSync(path.join(first, "asset.bin"), "abcdefgh");
  fs.writeFileSync(path.join(second, "start.htm"), "<h1>second</h1>");
  fs.writeFileSync(path.join(second, "展示 #1.htm"), "<h1>escaped path</h1>");
  fs.writeFileSync(path.join(second, "root-style.css"), "body{color:red}");
  fs.mkdirSync(path.join(second, "assets"));
  fs.writeFileSync(path.join(second, "assets", "app.mjs"), "export default 7");
  fs.writeFileSync(path.join(second, "media.mp4"), "0123456789");
  const outside = path.join(base, "secret.html");
  fs.writeFileSync(outside, "secret");
  fs.symlinkSync(outside, path.join(second, "escape.html"));
  const service = createDesktopService({ host: "127.0.0.1", port: 0 });
  t.after(() => service.close());
  await service.ready;
  const url = service.addresses().find((value) => value.includes("localhost"));
  assert.equal(service.getStatus().rendering, false);
  assert.match(await fetch(url).then((r) => r.text()), /局域网展示台/);
  assert.equal((await fetch(`${url}/electron/broadcaster.html`)).status, 200);
  assert.equal((await fetch(`${url}/electron/main.cjs`)).status, 404);
  assert.equal((await fetch(`${url}/package/index.html`)).status, 404);
  assert.equal((await fetch(`${url}/content/index.html`)).status, 404);
  assert.throws(() => resolveEntry(base, "../outside.html"));
  assert.equal(
    (await service.setContent(first, "index.html")).content.entry,
    "index.html",
  );
  let contentUrl = service.contentUrl();
  assert.equal(await fetch(contentUrl).then((r) => r.text()), "<h1>first</h1>");
  const range = await fetch(new URL("/asset.bin", contentUrl), {
    headers: { Range: "bytes=2-4" },
  });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), "cde");
  assert.equal(service.getStatus().rendering, false);
  const firstOrigin = new URL(contentUrl).origin;
  await service.setContent(second, "start.htm");
  contentUrl = service.contentUrl();
  assert.notEqual(
    new URL(contentUrl).origin,
    firstOrigin,
    "each selected package gets a fresh origin to isolate service workers and cache",
  );
  const selectedPage = await fetch(contentUrl);
  assert.equal(await selectedPage.text(), "<h1>second</h1>");
  assert.match(selectedPage.headers.get("content-type"), /text\/html/);
  assert.equal(
    await fetch(new URL("/root-style.css", contentUrl)).then((r) => r.text()),
    "body{color:red}",
  );
  const module = await fetch(new URL("/assets/app.mjs", contentUrl));
  assert.match(module.headers.get("content-type"), /javascript/);
  assert.equal(await module.text(), "export default 7");
  const mediaHead = await fetch(new URL("/media.mp4", contentUrl), {
    method: "HEAD",
  });
  assert.match(mediaHead.headers.get("content-type"), /video\/mp4/);
  assert.equal(mediaHead.headers.get("content-length"), "10");
  const mediaRange = await fetch(new URL("/media.mp4", contentUrl), {
    headers: { Range: "bytes=1-3" },
  });
  assert.equal(mediaRange.status, 206);
  assert.equal(await mediaRange.text(), "123");
  assert.equal((await fetch(new URL("/escape.html", contentUrl))).status, 404);
  assert.ok(service.addresses().includes(url));
  assert.equal(
    (await fetch(new URL("/%2e%2e/secret.html", contentUrl))).status,
    404,
  );
  await service.setContent(second, "展示 #1.htm");
  assert.match(service.contentUrl(), /%E5%B1%95%E7%A4%BA%20%231\.htm$/);
  assert.equal(
    await fetch(service.contentUrl()).then((response) => response.text()),
    "<h1>escaped path</h1>",
  );
  assert.equal(service.getStatus().rendering, false);
});

test("configured port conflict is reported instead of silently changing ports", async (t) => {
  const net = require("node:net");
  const occupied = net.createServer();
  occupied.listen(0, "127.0.0.1");
  await new Promise((resolve) => occupied.once("listening", resolve));
  const taken = occupied.address().port;
  const service = createDesktopService({ host: "0.0.0.0", port: taken });
  t.after(() => service.close());
  t.after(() => new Promise((resolve) => occupied.close(resolve)));
  await assert.rejects(service.ready, { code: "EADDRINUSE" });
  assert.equal(service.getStatus().online, false);
});

test("a configured static port stays fixed until changed", async (t) => {
  const net = require("node:net");
  const reservation = net.createServer();
  reservation.listen(0, "127.0.0.1");
  await new Promise((resolve) => reservation.once("listening", resolve));
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));

  const service = createDesktopService({ host: "127.0.0.1", port });
  t.after(() => service.close());
  await service.ready;
  assert.equal(service.getStatus().port, port);
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200);
});

test("port changes preserve the room and failed changes preserve the listener", async (t) => {
  const net = require("node:net");
  const service = createDesktopService({ host: "127.0.0.1", port: 0 });
  t.after(() => service.close());
  await service.ready;
  const room = service.createRoom("端口测试");
  const firstPort = service.getStatus().port;
  const viewer = new WebSocket(`ws://127.0.0.1:${firstPort}/signal`);
  t.after(() => viewer.terminate());
  await once(viewer, "open");
  const viewerMessages = [];
  viewer.on("message", (raw) => viewerMessages.push(JSON.parse(raw)));
  viewer.send(JSON.stringify({ type: "join", room: room.id }));
  await waitForMessage(viewerMessages, "joined");

  const reservation = net.createServer();
  reservation.listen(0, "127.0.0.1");
  await new Promise((resolve) => reservation.once("listening", resolve));
  const occupiedPort = reservation.address().port;
  t.after(() =>
    reservation.listening
      ? new Promise((resolve) => reservation.close(resolve))
      : Promise.resolve(),
  );
  await assert.rejects(service.rebindPort(occupiedPort), {
    code: "EADDRINUSE",
  });
  assert.equal(service.getStatus().port, firstPort);
  assert.equal((await fetch(`http://127.0.0.1:${firstPort}/`)).status, 200);
  await new Promise((resolve) => reservation.close(resolve));

  const secondReservation = net.createServer();
  secondReservation.listen(0, "127.0.0.1");
  await new Promise((resolve) => secondReservation.once("listening", resolve));
  t.after(() =>
    secondReservation.listening
      ? new Promise((resolve) => secondReservation.close(resolve))
      : Promise.resolve(),
  );
  const secondPort = secondReservation.address().port;
  await new Promise((resolve) => secondReservation.close(resolve));

  const moved = waitForMessage(viewerMessages, "server-moved");
  const viewerClosed = once(viewer, "close");
  await service.rebindPort(secondPort);
  assert.equal((await moved).port, secondPort);
  await viewerClosed;
  assert.equal(service.getStatus().port, secondPort);
  assert.equal(
    (
      await fetch(`http://127.0.0.1:${secondPort}/api/rooms`).then((r) =>
        r.json(),
      )
    )[0].id,
    room.id,
  );
  const host = new WebSocket(`ws://127.0.0.1:${secondPort}/signal`);
  t.after(() => host.terminate());
  await once(host, "open");
  const hostMessages = [];
  host.on("message", (raw) => hostMessages.push(JSON.parse(raw)));
  host.send(
    JSON.stringify({
      type: "join",
      room: room.id,
      token: room.token,
      protocolVersion: 1,
    }),
  );
  assert.equal((await waitForMessage(hostMessages, "joined")).role, "host");
  host.send(JSON.stringify({ type: "host-ready" }));
  await waitForRoomsReady(secondPort, room.id);
  await assert.rejects(fetch(`http://127.0.0.1:${firstPort}/`));
});

function waitForMessage(messages, type) {
  const deadline = Date.now() + 3000;
  return new Promise((resolve, reject) => {
    function check() {
      const index = messages.findIndex((message) => message.type === type);
      if (index >= 0) return resolve(messages.splice(index, 1)[0]);
      if (Date.now() > deadline) return reject(Error(`未收到 ${type}`));
      setTimeout(check, 10);
    }
    check();
  });
}

async function waitForRoomsReady(port, roomId) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const rooms = await fetch(`http://127.0.0.1:${port}/api/rooms`).then(
      (response) => response.json(),
    );
    if (rooms.some((room) => room.id === roomId && room.ready)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error("重绑后的主机没有恢复房间共享状态");
}

test("overlapping selections commit in order and close their prior content listener", async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-selection-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const directories = ["one", "two"].map((name) => path.join(base, name));
  for (const [index, directory] of directories.entries()) {
    fs.mkdirSync(directory);
    fs.writeFileSync(
      path.join(directory, "index.html"),
      `selection ${index + 1}`,
    );
  }
  const service = createDesktopService({ host: "127.0.0.1", port: 0 });
  t.after(() => service.close());
  await service.ready;
  const [first, second] = await Promise.all(
    directories.map((directory) => service.setContent(directory, "index.html")),
  );
  assert.equal(first.content.directory, fs.realpathSync(directories[0]));
  assert.equal(second.content.directory, fs.realpathSync(directories[1]));
  const current = service.contentUrl();
  assert.equal(
    service.getStatus().content.directory,
    fs.realpathSync(directories[1]),
  );
  assert.equal(
    await fetch(current).then((response) => response.text()),
    "selection 2",
  );
  await service.close();
  await assert.rejects(fetch(current));
});
