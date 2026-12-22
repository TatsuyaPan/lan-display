const os = require("node:os");
const { randomBytes } = require("node:crypto");
const { isIPv4 } = require("node:net");
const multicastDNS = require("multicast-dns");
const { lanAddresses } = require("./desktop-service.cjs");

const TYPE = "_unidt-display._tcp.local";
const TTL = 30;
const localIPv4 = (ip) =>
  isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);

// Include all records in each reply so a client can use the sender's address
// without trusting a URL in TXT or resolving an unrelated name.
function createDiscovery({
  addresses = lanAddresses,
  hostname = os.hostname(),
  id = randomBytes(4).toString("hex"),
  createSocket = multicastDNS,
  now = Date.now,
} = {}) {
  const label = hostname.split(".")[0].replace(/[^\p{L}\p{N}_-]/gu, "-");
  const name =
    (Array.from(label).slice(0, 12).join("") || "Display") + "-" + id;
  // Change the instance name on a port switch. Mobile DNS-SD browsers
  // report add/remove events, but might cache a changed SRV for the same name.
  let room = false;
  const titleFor = active => name + (active ? "-room-" : "-") + port;
  const instance = () => titleFor(room) + "." + TYPE;
  const devices = new Map();
  const sockets = new Map();
  let port = null;
  let closed = false;

  function records(ip, ttl = TTL) {
    const target = "display-" + id + "-" + ip.replaceAll(".", "-") + ".local";
    return [
      { name: TYPE, type: "PTR", ttl, data: instance() },
      {
        name: instance(),
        type: "SRV",
        ttl,
        flush: true,
        data: { target, port, weight: 0, priority: 0 },
      },
      {
        name: instance(),
        type: "TXT",
        ttl,
        flush: true,
        data: room ? [Buffer.from("v=1"), Buffer.from("room=1")] : [Buffer.from("v=1")],
      },
      { name: target, type: "A", ttl, flush: true, data: ip },
    ];
  }
  function receive(packet, { address }) {
    if (!localIPv4(address)) return;
    const all = [...packet.answers, ...(packet.additionals || [])];
    for (const ptr of packet.answers) {
      if (
        ptr.type !== "PTR" ||
        ptr.name !== TYPE ||
        typeof ptr.data !== "string" ||
        !ptr.data.endsWith("." + TYPE) ||
        ptr.data === instance() ||
        ptr.data === titleFor(!room) + "." + TYPE
      )
        continue;
      const title = ptr.data.slice(0, -TYPE.length - 1);
      if (!/^[\p{L}\p{N}_-]{1,63}$/u.test(title)) continue;
      // Bonjour may withdraw a service with only a PTR, without SRV/TXT/A.
      if (ptr.ttl === 0) {
        if (devices.get(title)?.address === address) devices.delete(title);
        continue;
      }
      const srv = all.find(
        (r) => r.type === "SRV" && r.name === ptr.data,
      )?.data;
      const txt = all.find(
        (r) => r.type === "TXT" && r.name === ptr.data,
      )?.data;
      if (
        !Number.isInteger(srv?.port) ||
        srv.port < 1 ||
        srv.port > 65535 ||
        !Array.isArray(txt) ||
        !txt.some((v) => String(v) === "v=1") ||
        !all.some(
          (r) => r.type === "A" && r.name === srv.target && r.data === address,
        )
      )
        continue;
      const isRoom = txt.some(value => String(value) === "room=1");
      const url = "http://" + address + ":" + srv.port + (isRoom ? "/remote" : "/");
      if (ptr.ttl > 0 && (devices.has(title) || devices.size < 256)) {
        devices.set(title, { name: title, url, address, expires: now() + TTL * 1000 });
      }
    }
  }
  function list() {
    for (const [key, peer] of devices)
      if (peer.expires <= now()) devices.delete(key);
    return [...devices.values()]
      .map(({ name, url }) => ({ name, url }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  function refresh() {
    if (closed) return;
    const current = addresses().filter(localIPv4);
    for (const [ip, socket] of sockets) {
      if (!current.includes(ip)) {
        sockets.delete(ip);
        socket.destroy();
      }
    }
    for (const ip of current) {
      if (!sockets.has(ip)) {
        let socket;
        try {
          socket = createSocket({ interface: ip, bind: "0.0.0.0" });
        } catch {
          // A blocked discovery socket must not prevent the HTTP listener starting.
          continue;
        }
        sockets.set(ip, socket);
        socket.on("error", (error) => {
          console.warn("局域网发现不可用", error.message);
          if (sockets.get(ip) !== socket) return;
          sockets.delete(ip);
          socket.destroy();
        });
        socket.on("response", receive);
        socket.on("query", ({ questions }) => {
          if (!port || closed) return;
          const reply = records(ip);
          if (
            questions.some((q) =>
              reply.some(
                (r) =>
                  r.name.toLowerCase() === q.name.toLowerCase() &&
                  (q.type === "ANY" || q.type === r.type),
              ),
            )
          )
            socket.respond(reply);
        });
        if (port) socket.respond(records(ip));
      }
      sockets.get(ip).query(TYPE, "PTR");
    }
    list();
  }
  function setPort(next, active = room) {
    if (closed || (next === port && active === room)) return;
    if (port)
      for (const [ip, socket] of sockets) socket.respond(records(ip, 0));
    room = active;
    port = next;
    if (port) for (const [ip, socket] of sockets) socket.respond(records(ip));
  }
  refresh();
  const timer = setInterval(refresh, 10000);
  timer.unref();
  async function close() {
    closed = true;
    clearInterval(timer);
    await Promise.all(
      [...sockets].map(async ([ip, socket]) => {
        if (port)
          await new Promise((resolve) =>
            socket.respond(records(ip, 0), resolve),
          );
        socket.destroy();
      }),
    );
    sockets.clear();
  }
  return {
    get name() {
      return port ? titleFor(room) : name;
    },
    list,
    setPort,
    setRoom: active => setPort(port, active),
    refresh,
    close,
    available: () => sockets.size > 0,
  };
}
module.exports = { createDiscovery };
