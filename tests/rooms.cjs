const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");

test("a desktop room can open a single page or nested ZIP without exposing adjacent files", async t => {
  const { importShow } = require("../electron/import-show.cjs");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "show-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const base = path.join(tmp, "shows");
  fs.writeFileSync(path.join(tmp, "single.htm"), "single");
  const single = await importShow(path.join(tmp, "single.htm"), base);
  assert.equal(single.entry, "single.htm");
  assert.deepEqual(fs.readdirSync(single.directory), ["single.htm"]);
  function archive(names) {
    execFileSync("python3", ["-c", `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'w', compression=zipfile.ZIP_DEFLATED) as archive:
    for name in sys.argv[2:]: archive.writestr(name, "abc")
`, path.join(tmp, "show.zip"), ...names]);
    return importShow(path.join(tmp, "show.zip"), base);
  }
  const show = await archive(["__MACOSX/._index.html", "展厅/second.html", "展厅/index.html", "展厅/素材/a.js"]);
  assert.equal(show.entry, "展厅/index.html");
  assert.equal(fs.readFileSync(path.join(show.directory, "展厅/素材/a.js"), "utf8"), "abc");
  for (const file of ["../escape", "/absolute", "ab/../bad", "C:\\bad"]) {
    await assert.rejects(archive(["index.html", file]));
  }
  await assert.rejects(archive(["only.js"]));
  assert.equal(fs.readdirSync(base).length, 2);
});

test("the manager offers both room actions and a browser can only join", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(() => {
    window.runtime = {
      status: async () => ({online:true}), onStatus() {},
      devices: async () => ({devices:[],targets:[],available:true}),
    };
  });
  const open = file => page.goto(require("node:url").pathToFileURL(path.resolve(__dirname, "../electron", file)).href);
  await open("manager.html");
  for (const text of ["创建被控房间", "搜索可控房间"]) {
    assert.equal(await page.getByRole("button", {name:text,exact:true}).count(), 1);
  }
  assert.ok(await page.isEnabled("#allow-control"));
  assert.equal(await page.isChecked("#require-code"),false);
  for (const selector of ["#entry","#open","#fullscreen","#addresses","#manual","#nearby","#room-info","#state"]) {
    assert.equal(await page.isVisible(selector), false, selector);
  }
  await page.click("#scan");
  assert.ok(await page.isVisible("#discovery-status"));
  await page.click("#manual-toggle");
  assert.ok(await page.isVisible("#remote-url"));
  await page.click("#network summary");
  assert.ok(await page.isVisible("#port"));
  await page.evaluate(() => render({online:true, config:{entry:"one.html"}, content:{entry:"one.html"}}));
  assert.ok(await page.isVisible("#open"));
  assert.ok(!await page.isVisible("#entry"));
  await page.evaluate(() => render({online:true, content:{entry:"one.html"}, entries:["one.html","two.html"],contentOpen:true}));
  assert.ok(await page.isVisible("#fullscreen"));
  assert.ok(await page.isVisible("#entry"));
  await page.evaluate(() => render({online:true, content:{entry:"one.html"},contentOpen:true,contentFullscreen:true}));
  assert.equal(await page.innerText("#fullscreen"),"退出内容全屏");
  await page.evaluate(async () => {
    window.runtime.devices = async () => ({
      targets:[{name:"展示", id:1}], controlledId:1, devices:[], name:"展示"
    });
    await updateDevices();
  });
  assert.ok(await page.isVisible("#allow-control .close-icon"));
  assert.ok(!await page.isVisible("#allow-control .create-icon"));
  for (const file of ["lobby.html", "remote/control.html"]) {
    await open(file);
    assert.doesNotMatch(await page.innerText("body"), /创建被控房间|搜索可控房间/);
  }
});

test("mobile pairing negotiates a WebRTC track and sends page input over its data channel", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const host = await browser.newPage();
  const page = await browser.newPage({viewport:{width:600,height:400}});
  await host.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 640; canvas.height = 360;
    const ctx = canvas.getContext("2d");
    setInterval(() => ctx.fillRect(0,0,640,360),100);
    window.messages = [];
    window.track = canvas.captureStream(10).getVideoTracks()[0];
    window.channels = [];
  });
  await page.route("http://room.test/**", async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === "/remote") return route.fulfill({path:path.resolve("electron/remote/control.html")});
    if (url.pathname.startsWith("/app/")) return route.fulfill({path:path.resolve("webrtc",path.basename(url.pathname))});
    if (req.headers()["x-display-code"] !== "12345678") return route.fulfill({status:403});
    if (url.pathname === "/remote/pair") return route.fulfill({body:"content"});
    if (url.pathname !== "/remote/offer") return route.fulfill({status:404});
    const body = await host.evaluate(async sdp => {
      window.pc?.close();
      const pc = window.pc = new RTCPeerConnection();
      pc.addTrack(track);
      pc.ondatachannel = e => {
        channels.push(e.channel);
        e.channel.onmessage = m => messages.push(JSON.parse(m.data));
      };
      await pc.setRemoteDescription({type:"offer",sdp});
      await pc.setLocalDescription(await pc.createAnswer());
      if (pc.iceGatheringState !== "complete") await new Promise(resolve => {
        pc.onicecandidate = e => { if (!e.candidate) resolve(); };
      });
      return pc.localDescription.sdp;
    },req.postData());
    await route.fulfill({body});
  });
  await page.goto("http://room.test/remote");
  await page.fill("#code","1234 5678");
  await page.click("#pair");
  await page.waitForFunction(() => document.querySelector("#video")?.videoWidth === 640,null,{timeout:10000});
  assert.equal(await page.locator("#controls").count(),0);
  await page.click("#manager-toggle");
  await page.mouse.click(599,399);
  assert.equal(await page.isVisible("#manager-menu"),false);
  await page.mouse.move(300,200);
  await page.mouse.down();
  await page.mouse.move(390,200);
  await page.mouse.up();
  await page.mouse.wheel(0,90);
  await page.keyboard.press("ArrowRight");
  await host.waitForFunction(() => messages.some(m => m.event === "keyup"));
  const inputs = await host.evaluate(() => messages);
  const press = inputs.find(m => m.event === "pointerdown");
  assert.ok(Math.abs(press.x-.5)<.01 && Math.abs(press.y-.5)<.01);
  assert.ok(inputs.some(m => m.event === "pointerup" && m.x > .6));
  assert.ok(inputs.some(m => m.kind === "wheel" && m.deltaY === 90));
  assert.ok(inputs.some(m => m.key === "ArrowRight"));
  await host.evaluate(() => channels[0].close());
  await host.waitForFunction(() => channels[1]?.readyState === "open", null, {timeout:8000});
  await page.waitForFunction(() => document.querySelector("#video").videoWidth === 640 &&
    document.querySelector("#stream-feedback").hidden, null, {timeout:5000});
  await page.mouse.click(300,200);
  await host.waitForFunction(() => messages.filter(m => m.event === "pointerup").length === 2);
  await host.evaluate(() => channels[1].send(JSON.stringify({kind:"room-ended"})));
  await page.locator("#stream-feedback").getByText(/房间已关闭/).waitFor({timeout:3000});
  assert.equal(await page.evaluate(() => document.querySelector("#video").srcObject),null);
});

test("QR invitations default to auto-join, remember opt-out, and never change the copied URL", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(2500);
  await page.addInitScript(() => {
    window.pin = "12345678";
    window.runtime = {
      status: async () => ({online:true, addresses:["http://192.168.1.5:8000","http://10.0.0.1:8000"]}),
      onStatus() {},
      devices: async () => ({devices:[],targets:[],available:true,controlledId:window.pin ? 1 : null,controlCode:window.pin}),
      copy: async text => { window.copied = text; },
    };
  });
  await page.goto(require("node:url").pathToFileURL(path.resolve("electron/manager.html")).href);
  const toggle = page.getByRole("checkbox", {name:"二维码包含控制码"});
  const expectQR = async text => {
    const correct = await page.evaluate(value => {
      const qr = qrcode(0,"M");
      qr.addData(value);
      qr.make();
      return document.querySelector("#qr").src === qr.createDataURL(5);
    },text);
    assert.ok(correct);
  };
  const first = "http://192.168.1.5:8000/remote";
  const second = "http://10.0.0.1:8000/remote";
  assert.ok(await toggle.isChecked());
  await expectQR(first + "#code=12345678");
  await page.selectOption("#room-address", second);
  await expectQR(second + "#code=12345678");
  await page.click("#copy-room");
  assert.equal(await page.evaluate(() => window.copied), second);
  await toggle.uncheck();
  await expectQR(second);
  await page.reload();
  assert.ok(!(await toggle.isChecked()));
  await expectQR(first);
  await toggle.check();
  await page.evaluate(() => { window.pin = "87654321"; return updateDevices(); });
  await expectQR(first + "#code=87654321");
  await page.evaluate(() => { window.pin = ""; return updateDevices(); });
  assert.equal(await page.getAttribute("#qr","src"),null);
});

test("a scanned code is removed from the URL before pairing, with manual fallback on expiry", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(2500);
  const pairs = [];
  await page.route("http://room.test/**", route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/remote") return route.fulfill({path:path.resolve("electron/remote/control.html")});
    if (url.pathname.startsWith("/app/")) return route.fulfill({path:path.resolve("webrtc",path.basename(url.pathname))});
    if (url.pathname === "/remote/pair") {
      const code = route.request().headers()["x-display-code"];
      if (code) pairs.push([code, page.url()]);
      return route.fulfill({status:code === "12345678" ? 200 : 403,body:"content"});
    }
    return route.fulfill({status:404});
  });
  const base = "http://room.test/remote";
  await page.goto(base + "#code=12345678");
  await page.waitForSelector("#stage");
  assert.deepEqual(pairs,[["12345678",base]]);
  await page.click("#manager-toggle");
  await page.click("#return-home");
  await page.waitForSelector("#login");
  await page.reload();
  await page.waitForSelector("#login");
  assert.equal(await page.inputValue("#code"), "");
  await page.goto(base + "#code=bad");
  await page.waitForURL(base);
  assert.equal(pairs.length,1);
  await page.goto(base + "#code=87654321");
  await page.getByText("控制码无效或房间已关闭").waitFor();
  assert.equal(await page.inputValue("#code"), "");
  assert.deepEqual(pairs.at(-1),["87654321",base]);
  await page.fill("#code","12345678");
  await page.click("#pair");
  await page.waitForSelector("#stage");
});

test("desktop connection panel keeps addresses visible with multiple viewers and clears old stats", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:560,height:245}});
  await page.addInitScript(() => { window.connectionInfo = {onStats(fn){window.deliver = fn;}}; });
  const url = require("node:url").pathToFileURL(path.resolve("electron/connection-overlay.html"));
  url.searchParams.set("addresses",JSON.stringify(["http://192.168.1.1:12316"]));
  await page.goto(url.href);
  await page.evaluate(()=>deliver({capture:{active:true,width:1920,height:1080,source:{width:1920,height:1080,dpr:1}},
    peers:Array.from({length:6},()=>({state:"connected",width:1920,height:1080,codec:"video/VP8",mbps:6,viewer:{jitter:20,rtt:50}}))}));
  assert.ok(await page.locator("footer").evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
  await page.evaluate(()=>deliver(null));
  assert.equal(await page.locator("#peer-details").textContent(),"");
});

test("narrow desktop keeps the refresh action on one line and resets stale search errors", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:701,height:560}});
  await page.addInitScript(() => {
    window.runtime = {status:async()=>({online:true,port:12316,addresses:["http://192.168.100.128:12316"]}),
      devices:async()=>({devices:[],targets:[],available:true,name:"Display"}),onStatus(){},
      connect:async()=>{throw Error("地址错误");}};
  });
  await page.goto(require("node:url").pathToFileURL(path.resolve("electron/manager.html")).href);
  await page.click("#network summary");
  assert.ok(await page.locator("#refresh").evaluate(el=>el.offsetHeight<50));
  await page.click("#scan");
  await page.click("#manual-toggle");
  await page.fill("#remote-url","bad");
  await page.click("#connect");
  await page.locator("#discovery-message").filter({hasText:"地址错误"}).waitFor();
  await page.fill("#remote-url","http://192.168.1.1");
  assert.equal(await page.textContent("#discovery-message"),"");
});
