const {test} = require("node:test");
const assert = require("node:assert/strict");
const {chromium, _electron} = require("playwright");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {createDesktopService} = require("../server/desktop-service.cjs");

function traceConnections() {
  window.sockets = [];
  window.connections = [];
  window.WebSocket = class extends WebSocket {
    constructor(...args) { super(...args); sockets.push(this); }
  };
  window.RTCPeerConnection = class extends RTCPeerConnection {
    constructor(...args) {
      super(...args);
      connections.push(this);
      this.ondatachannel = null;
      this.addEventListener("datachannel", e => { this.input = e.channel; });
    }
  };
}

test("lobby restores room updates after the socket is lost", async t => {
  const service = createDesktopService({host:"127.0.0.1"});
  await service.ready;
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); await service.close(); });
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto("http://127.0.0.1:" + service.getStatus().port);
  await page.getByText("等待主屏准备展示").waitFor();
  for (const client of service.runtime.wss.clients) client.terminate();
  service.createRoom("恢复后的房间");
  await page.getByText("恢复后的房间").waitFor();
  assert.equal(service.runtime.wss.clients.size,1);
});

test("viewer and broadcaster recover independently, keeping playback and control", {timeout:75000}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"room-recovery-"));
  const show = path.join(dir,"page");
  fs.mkdirSync(show);
  fs.writeFileSync(path.join(show,"index.html"),
    '<body style="margin:0;height:100vh;background:#1a4" onclick="document.title=String(++clicks)"><script>let clicks=0</script>');
  fs.writeFileSync(path.join(dir,"runtime-config.json"),JSON.stringify({directory:show,entry:"index.html"}));
  const reservation = require("node:net").createServer();
  await new Promise(resolve => reservation.listen(0, "127.0.0.1", resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const app = await _electron.launch({
    args:[path.resolve(__dirname,"..")],
    env:{...process.env,ELECTRON_USER_DATA_DIR:dir,PORT:String(port)},
  });
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    await app.close();
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const findWindow = async pattern => {
    for (let i = 0; i < 100; ++i) {
      const page = app.windows().find(w => pattern.test(w.url()));
      if (page) return page;
      await new Promise(r => setTimeout(r,80));
    }
    throw Error("Missing window " + pattern);
  };
  const manager = await findWindow(/manager\.html/);
  manager.setDefaultTimeout(6000);
  const sender = await findWindow(/broadcaster\.html/);
  sender.setDefaultTimeout(6000);
  await sender.addInitScript(traceConnections);
  await sender.reload();
  await sender.waitForFunction(() => window.sockets?.length && sockets[0].readyState === 1);
  await manager.check("#require-code");
  await manager.click("#allow-control");
  await manager.waitForSelector("#control-code");
  const pin = (await manager.textContent("#control-code")).slice(-8);
  const target = await findWindow(/\/index\.html/);
  const base = new URL(sender.url()).origin;
  const viewer = await browser.newPage();
  const errors = [];
  viewer.on("pageerror", e => errors.push(e.message));
  sender.on("pageerror", e => errors.push(e.message));
  viewer.setDefaultTimeout(9500);
  await viewer.addInitScript(traceConnections);
  await viewer.goto(base + "/remote#code=" + pin);
  const check = async index => {
    await viewer.waitForFunction(n => {
      const video = document.querySelector("video");
      return connections.length >= n && connections.at(-1).input?.readyState === "open" &&
        video?.srcObject?.active && video.videoWidth && video.currentTime > 0 &&
        document.querySelector("#stream-feedback").hidden;
    },index);
    assert.equal(viewer.url(),base + "/remote");
    await viewer.mouse.click(640,360);
    await target.waitForFunction(n => document.title === String(n),index,{timeout:3000});
    assert.equal(await viewer.evaluate(() => connections.filter(pc => pc.connectionState === "connected").length),1);
  };
  await check(1);
  await viewer.evaluate(() => sockets.at(-1).close());
  await check(2);
  await viewer.evaluate(() => connections.at(-1).input.close());
  await check(3);
  await sender.evaluate(() => sockets.at(-1).close());
  await check(4);
  await sender.evaluate(() => {
    const track = document.querySelector("#source").srcObject.getVideoTracks()[0];
    window.oldTrack = track;
    track.stop();
    track.dispatchEvent(new Event("ended"));
  });
  await sender.waitForFunction(() => {
    const track = document.querySelector("#source").srcObject?.getVideoTracks()[0];
    return track && track !== oldTrack && track.readyState === "live";
  });
  await viewer.mouse.click(640,360);
  await target.waitForFunction(() => document.title === "5",null,{timeout:3000});
  await manager.click("#allow-control");
  await viewer.waitForFunction(() => !document.querySelector("video").srcObject);
  await viewer.evaluate(() => window.dispatchEvent(new Event("online")));
  await viewer.waitForTimeout(1300);
  assert.equal(await viewer.evaluate(() => connections.length),4);
  assert.deepEqual(errors,[]);
});

test("mobile negotiation retries transient errors but never pairs again after revocation", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8500);
  let pairs = 0, offers = 0;
  await page.route("http://mobile.test/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/remote") return route.fulfill({path:path.resolve("electron/remote/control.html")});
    if (url.pathname.startsWith("/app/")) return route.fulfill({path:path.resolve("webrtc",path.basename(url.pathname))});
    if (url.pathname === "/remote/pair") {
      pairs++;
      return route.fulfill({headers:{"X-Display-Session":"active-session"},body:"content"});
    }
    if (url.pathname === "/remote/offer") {
      assert.equal(request.headers()["x-display-code"],"active-session");
      return route.fulfill({status: ++offers === 1 ? 503 : 403});
    }
    return route.fulfill({status:404});
  });
  await page.goto("http://mobile.test/remote");
  await page.locator("#stream-feedback").getByText(/房间已关闭或验证方式已更改/).waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForTimeout(1600);
  assert.equal(offers,2);
  assert.equal(pairs,1);
});

test("a silent signal path times out without a close event and reconnects only once", async t => {
  const service = createDesktopService({host:"127.0.0.1"});
  await service.ready;
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); await service.close(); });
  const page = await browser.newPage();
  await page.clock.install();
  await page.addInitScript(traceConnections);
  await page.goto("http://127.0.0.1:" + service.getStatus().port);
  await page.getByText("等待主屏准备展示").waitFor();
  const [silent] = service.runtime.wss.clients;
  silent.removeAllListeners("message");
  await page.clock.fastForward(21000);
  await page.waitForFunction(() => sockets.length === 2 && sockets[1].readyState === 1, null,{timeout:5000});
  service.createRoom("心跳恢复");
  await page.getByText("心跳恢复").waitFor({timeout:5000});
  assert.equal(service.runtime.wss.clients.size,1);
  assert.equal(await page.evaluate(() => sockets.length),2);
});
