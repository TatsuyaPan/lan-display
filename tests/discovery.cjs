const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createDiscovery } = require("../server/discovery.cjs");

function network(ip, id) {
  const sent = [];
  const wire = Object.assign(new EventEmitter(), {
    respond(records, done) {
      sent.push(records);
      done?.();
    },
    query(name, type) {
      wire.question = { name, type };
    },
    destroy() {
      wire.closed = true;
    },
  });
  let now = 0;
  const discovery = createDiscovery({
    addresses: () => [ip],
    id,
    hostname: "Hall.local",
    createSocket: () => wire,
    now: () => now,
  });
  return { wire, sent, discovery, advance: (ms) => (now += ms) };
}

test("two clients discover a host, deduplicate, change port and remove on goodbye", async (t) => {
  assert.equal(typeof createDiscovery, "function");
  const host = network("192.168.0.2", "12345678");
  const clients = [
    network("192.168.0.3", "22345678"),
    network("192.168.0.4", "32345678"),
  ];
  t.after(() => Promise.all(clients.map((c) => c.discovery.close())));
  const deliver = () => {
    for (const records of host.sent.splice(0)) {
      for (const { wire } of [host, ...clients])
        wire.emit("response", { answers: records }, { address: "192.168.0.2" });
    }
  };
  host.discovery.setPort(12316);
  assert.deepEqual(clients[0].wire.question, {
    name: "_unidt-display._tcp.local",
    type: "PTR",
  });
  host.wire.emit("query", { questions: [clients[0].wire.question] });
  assert.ok(host.sent.length >= 2);
  deliver();
  assert.equal(host.discovery.list().length, 0);
  for (const { discovery } of clients) {
    assert.equal(discovery.list().length, 1);
    assert.match(discovery.list()[0].name, /Hall/);
    assert.equal(discovery.list()[0].url, "http://192.168.0.2:12316/");
  }
  host.discovery.setPort(13200);
  deliver();
  assert.deepEqual(
    clients[0].discovery.list().map((d) => d.url),
    ["http://192.168.0.2:13200/"],
  );
  await host.discovery.close();
  deliver();
  assert.ok(host.wire.closed);
  assert.equal(clients[1].discovery.list().length, 0);
});

test("unrelated, malformed and mismatched advertisements stay out, stale entries expire", async (t) => {
  const host = network("10.1.2.5", "aaaaaaaa");
  const client = network("10.1.2.6", "bbbbbbbb");
  t.after(() =>
    Promise.all([host.discovery.close(), client.discovery.close()]),
  );
  host.discovery.setPort(3000);
  const answers = host.sent[0];
  const send = (records, address = "10.1.2.5") =>
    client.wire.emit("response", { answers: records }, { address });
  send(answers.filter((r) => r.type !== "PTR"));
  send(answers.filter((r) => r.type !== "TXT"));
  send(answers, "10.1.2.8");
  send([{ type: "PTR", name: "_unidt-display._tcp.local", data: null }]);
  assert.deepEqual(client.discovery.list(), []);
  send(answers);
  assert.equal(client.discovery.list().length, 1);
  client.advance(31000);
  assert.deepEqual(client.discovery.list(), []);
});

test("no multicast permission still leaves the controller usable", async () => {
  const discovery = createDiscovery({
    addresses: () => ["192.168.1.1"],
    createSocket() {
      throw new Error("no multicast");
    },
  });
  discovery.setPort(12316);
  assert.deepEqual(discovery.list(), []);
  assert.equal(discovery.available(), false);
  await discovery.close();
});

test("a mobile PTR-only goodbye removes only the advertising peer", async (t) => {
  const host = network("10.1.2.5", "abcdef01");
  const client = network("10.1.2.6", "abcdef02");
  t.after(() =>
    Promise.all([host.discovery.close(), client.discovery.close()]),
  );
  host.discovery.setPort(3000);
  const answers = host.sent[0];
  client.wire.emit("response", { answers }, { address: "10.1.2.5" });
  const goodbye = { answers: [{ ...answers[0], ttl: 0 }] };
  client.wire.emit("response", goodbye, { address: "10.1.2.9" });
  assert.equal(client.discovery.list().length, 1);
  client.wire.emit("response", goodbye, { address: "10.1.2.5" });
  assert.equal(client.discovery.list().length, 0);
});

test("creating a room advertises direct control and closing it restores the lobby", async t => {
  const host = network("10.0.0.2", "abcd1111");
  const peer = network("10.0.0.3", "abcd2222");
  t.after(() => Promise.all([host.discovery.close(), peer.discovery.close()]));
  function receive() {
    for (const answers of host.sent.splice(0)) {
      for (const receiver of [host, peer])
        receiver.wire.emit("response", {answers}, {address: "10.0.0.2"});
    }
    assert.equal(host.discovery.list().length, 0);
    assert.equal(peer.discovery.list().length, 1);
    return peer.discovery.list()[0];
  }
  host.discovery.setPort(12316);
  const lobby = receive();
  host.discovery.setRoom(true);
  const room = receive();
  assert.notEqual(room.name, lobby.name);
  assert.equal(room.url, "http://10.0.0.2:12316/remote");
  assert.equal(room.name, host.discovery.name);
  host.discovery.setRoom(false);
  assert.deepEqual(receive(), lobby);
});
