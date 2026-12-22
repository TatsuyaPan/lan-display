const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { WebSocket } = require("ws");
const { createServer } = require("../server/signaling.cjs");

test("room membership, signaling, authority and late join", async () => {
  const { server, wss, createRoom } = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}`;
  const clients = [];
  async function connect() {
    const socket = new WebSocket(`${url.replace("http", "ws")}/signal`);
    const messages = [];
    socket.on("message", (raw) => messages.push(JSON.parse(raw)));
    await once(socket, "open");
    clients.push(socket);
    return {
      socket,
      send(payload) {
        socket.send(JSON.stringify(payload));
      },
      async next(type) {
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
          const index = messages.findIndex((message) => message.type === type);
          if (index !== -1) return messages.splice(index, 1)[0];
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw Error(`未收到 ${type}: ${JSON.stringify(messages)}`);
      },
    };
  }
  try {
    const room = createRoom("测试房间");
    const host = await connect();
    const greeting = await host.next("rooms");
    assert.equal(greeting.protocolVersion, 1);
    host.send({
      type: "join",
      room: room.id,
      token: room.token,
      protocolVersion: 1,
    });
    const hostInfo = await host.next("joined");
    assert.equal(hostInfo.role, "host");
    const viewer = await connect();
    viewer.send({ type: "join", room: room.id, protocolVersion: 99 });
    assert.equal((await viewer.next("error")).message, "不支持的远控协议版本");
    viewer.send({ type: "join", room: room.id, protocolVersion: 1 });
    const viewerInfo = await viewer.next("joined");
    assert.equal(viewerInfo.role, "viewer");
    viewer.send({ type: "host-ready" });
    assert.equal((await viewer.next("error")).message, "仅主屏可以更新画面");
    host.send({ type: "host-ready" });
    const joined = await host.next("viewer-joined");
    host.send({
      type: "offer",
      to: joined.viewer,
      sdp: { type: "offer", sdp: "offer" },
    });
    assert.equal((await viewer.next("offer")).sdp.sdp, "offer");
    viewer.send({
      type: "answer",
      to: hostInfo.id,
      sdp: { type: "answer", sdp: "answer" },
    });
    assert.equal((await host.next("answer")).sdp.sdp, "answer");
    const late = await connect();
    late.send({ type: "join", room: room.id, protocolVersion: 1 });
    const lateInfo = await late.next("joined");
    assert.equal(lateInfo.ready, true);
    assert.equal((await host.next("viewer-joined")).viewer, lateInfo.id);
    const input = {kind: "pointer", event: "pointerdown", x: 0.5, y: 0.5, button: 0};
    viewer.send({ type: "control", input, to: lateInfo.id });
    assert.equal((await viewer.next("error")).message, "远控目标无效");
    host.send({ type: "control", input, to: lateInfo.id });
    assert.equal((await host.next("error")).message, "远控目标无效");
    viewer.send({ type: "control", input, from: lateInfo.id, to: hostInfo.id });
    assert.deepEqual(await host.next("control"), {type:"control", input, from: viewerInfo.id});
    host.send({type:"host-stop"});
    await viewer.next("host-offline");
    viewer.send({type:"control", input, to: hostInfo.id});
    assert.equal((await viewer.next("error")).message, "远控目标无效");
    host.send({ type: "close-room" });
    assert.equal((await viewer.next("room-closed")).type, "room-closed");
    assert.deepEqual(
      await fetch(`${url}/api/rooms`).then((result) => result.json()),
      [],
    );
  } finally {
    clients.forEach((socket) => socket.terminate());
    for (const socket of wss.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("host disconnect leaves a waiting room for a host reconnect", async () => {
  const { server, wss, createRoom } = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const sockets = [];
  try {
    const room = createRoom("断线测试");
    async function join(token) {
      const socket = new WebSocket(`${base.replace("http", "ws")}/signal`);
      sockets.push(socket);
      await once(socket, "open");
      socket.send(JSON.stringify({ type: "join", room: room.id, token }));
      await new Promise((resolve, reject) => {
        socket.on("message", (raw) => {
          const message = JSON.parse(raw);
          if (message.type === "joined") resolve();
          if (message.type === "error") reject(Error(message.message));
        });
      });
      return socket;
    }
    const host = await join(room.token);
    const viewer = await join();
    const offline = new Promise((resolve) =>
      viewer.on("message", (raw) => {
        if (JSON.parse(raw).type === "host-offline") resolve();
      }),
    );
    host.close();
    let timeout;
    try {
      await Promise.race([
        offline,
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(Error("未收到主机断开通知")), 3000);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
    const waitingRooms = await fetch(`${base}/api/rooms`).then((response) =>
      response.json(),
    );
    assert.equal(waitingRooms.length, 1);
    assert.equal(waitingRooms[0].id, room.id);
    assert.equal(waitingRooms[0].ready, false);
  } finally {
    sockets.forEach((socket) => socket.terminate());
    for (const socket of wss.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("protected WebRTC rooms reject direct joins and revoke peers on close", async t => {
  const runtime = createServer();
  const room = runtime.createRoom("配对窗口",true);
  runtime.setRoomCode(room.id,"12345678");
  runtime.server.listen(0,"127.0.0.1");
  await once(runtime.server,"listening");
  const ws = new WebSocket("ws://127.0.0.1:" + runtime.server.address().port + "/signal");
  t.after(() => { ws.terminate(); runtime.wss.close(); runtime.server.close(); });
  const greeting = JSON.parse((await once(ws, "message"))[0]);
  assert.deepEqual(greeting.rooms,[]);
  async function join(code) {
    const result = once(ws,"message");
    ws.send(JSON.stringify({type:"join",room:room.id,code}));
    return JSON.parse((await result)[0]).type;
  }
  assert.equal(await join(),"locked");
  assert.equal(await join("99999999"),"locked");
  assert.equal(await join("12345678"),"joined");
  const closed = once(ws,"close");
  runtime.setRoomCode(room.id,"");
  await closed;
  assert.equal(runtime.rooms.has(room.id),false);
});
