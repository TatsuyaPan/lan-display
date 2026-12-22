const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const path = require("node:path");
const { createDesktopService } = require("../server/desktop-service.cjs");

test("presentation controls require a code and only dispatch known commands", async (t) => {
  const actions = [];
  const service = createDesktopService({
    host: "127.0.0.1",
    remote: {
      code: () => "12345678",
      roomId: () => room.id,
      run: async (action) => {
        actions.push(action);
        return "已执行";
      },
    },
  });
  t.after(() => service.close());
  await service.ready;
  const room = service.createRoom("配对测试");
  service.runtime.setRoomCode(room.id,"12345678");
  const base = "http://127.0.0.1:" + service.getStatus().port;
  assert.equal((await fetch(base + "/remote")).status, 200);
  const post = (action, code = "12345678") =>
    fetch(base + "/remote/" + action, {
      method: "POST",
      headers: { "X-Display-Code": code },
    });
  assert.equal((await post("play", "00000000")).status, 403);
  assert.equal((await post("script")).status, 404);
  assert.equal((await fetch(base + "/remote/play")).status, 404);
  assert.deepEqual(actions, []);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
  await page.goto(base + "/remote");
  await page.fill("#code", "12345678");
  await page.click("#pair");
  await page.waitForSelector("#video",{state:"attached"});
  assert.equal(await page.locator("#paging").count(), 0);
  await page.click("#manager-toggle");
  const menu = page.locator("#manager-menu");
  assert.ok(await menu.evaluate(node => node.scrollWidth <= node.clientWidth));
  for (const id of ["fullscreen", "host-fullscreen", "host-exit", "return-home"]) {
    const rect = await page.locator("#" + id).boundingBox();
    assert.ok(rect && rect.height >= 44, id);
    assert.ok(await page.isVisible("#" + id + " svg"), id);
  }
  assert.ok(await page.isDisabled("#sound"));
  assert.equal(await page.innerText("#manager-toggle"), "收起菜单");
  assert.equal(await menu.evaluate(node => getComputedStyle(node).userSelect), "none");
  await page.click("#info-toggle");
  assert.ok(await page.isVisible("#connection-info"));
  assert.equal(await page.innerText("#manager-toggle"), "菜单");
  await page.click("#manager-toggle");
  assert.equal(await page.innerText("#info-toggle"), "隐藏连接信息");
  await page.click("#info-toggle");
  assert.ok(!await page.isVisible("#connection-info"));
  await page.evaluate(() => {
    const video = document.getElementById("video");
    video.srcObject = new AudioContext().createMediaStreamDestination().stream;
    video.dispatchEvent(new Event("volumechange"));
  });
  assert.equal(await page.innerText("#sound"), "开启声音");
  await page.click("#sound");
  assert.equal(await page.innerText("#sound"), "静音");
  await page.click("#sound");
  assert.equal(await page.innerText("#sound"), "开启声音");
  await page.click("#host-fullscreen");
  await page.waitForSelector("#manager-menu",{state:"hidden"});
  assert.deepEqual(actions,["fullscreen"]);
  await page.click("#manager-toggle");
  await page.click("#host-exit");
  await page.waitForSelector("#manager-menu",{state:"hidden"});
  for (const action of ["play","pause","next","previous"])
    assert.equal((await post(action)).status,200);
  assert.deepEqual(actions,["fullscreen","exit","play","pause","next","previous"]);
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= 360),
  );
});

test("page actions pause media, switch halves and page within an open presentation", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(
    '<video></video><select id="view-mode" onchange="document.title=this.value"><option value="full">all</option><option value="right">right</option></select><button rel="next" onclick="document.title=2"></button>',
  );
  await page.evaluate(() => {
    document.querySelector("video").pause = () => (document.title = "paused");
  });
  const source = require("node:fs").readFileSync(
    path.resolve(__dirname, "../electron/remote/action.js"),
    "utf8",
  );
  const run = (action) => page.evaluate("(" + source + ")('" + action + "')");
  await run("pause");
  assert.equal(await page.title(), "paused");
  await run("right");
  assert.equal(await page.title(), "right");
  await run("next");
  assert.equal(await page.title(), "2");
  await page.setContent(
    '<iframe srcdoc="<button data-display-action=play onclick=parent.document.title=3>Play</button>"></iframe>',
  );
  await run("play");
  assert.equal(await page.title(), "3");
});

test("pausing a WebRTC viewer freezes only the displayed frame and leaves decoding active", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(
    '<div class="viewer"><div id="stage"><div id="crop"><video id="video" autoplay muted></video></div></div></div>',
  );
  await page.addStyleTag({ path: path.resolve(__dirname, "../webrtc/shell.css") });
  await page.evaluate(async () => {
    const source = document.createElement("canvas");
    source.getContext("2d").fillRect(0, 0, 10, 10);
    const video = document.querySelector("video");
    video.srcObject = source.captureStream(5);
    await video.play();
  });
  const source = require("node:fs").readFileSync(
    path.resolve(__dirname, "../electron/remote/action.js"),
    "utf8",
  );
  const run = (action) => page.evaluate("(" + source + ")('" + action + "')");
  await run("pause");
  await run("pause");
  assert.equal(await page.locator("#crop canvas").count(), 1);
  assert.equal(
    await page.evaluate(() => document.querySelector("video").paused),
    false,
  );
  await run("play");
  assert.equal(await page.locator("#crop canvas").count(), 0);
  await run("pause");
  const resume = page.getByRole("button", { name: "继续播放" });
  assert.ok((await resume.boundingBox()).height >= 44);
  await resume.click({ timeout: 2000 });
  assert.equal(await page.locator("#crop canvas").count(), 0);
});

test("direct join uses a room session, exits without auto-rejoining and fails closed after rotation", async t => {
  let open = true, session = "temporary-session";
  const actions = [];
  const service = createDesktopService({host:"127.0.0.1", remote:{
    code: () => session, open: () => open, roomId: () => room.id,
    run: async action => { actions.push(action); return "ok"; },
  }});
  t.after(() => service.close());
  await service.ready;
  const room = service.createRoom("免码测试");
  service.runtime.setRoomCode(room.id, session);
  const base = "http://127.0.0.1:" + service.getStatus().port + "/remote";
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3000);
  await page.goto(base);
  await page.waitForSelector("#stage");
  assert.equal(page.url(), base);
  assert.equal(await page.locator("#code").count(), 0);
  await page.click("#manager-toggle");
  await page.click("#host-fullscreen");
  await page.waitForSelector("#manager-menu",{state:"hidden"});
  assert.deepEqual(actions, ["fullscreen"]);
  await page.click("#manager-toggle");
  await page.click("#return-home");
  await page.getByRole("button",{name:"重新加入"}).waitFor();
  assert.equal(await page.locator("#stage").count(), 0);
  await page.getByRole("button",{name:"重新加入"}).click();
  await page.waitForSelector("#stage");
  const old = session;
  open = false;
  session = "12345678";
  service.runtime.setRoomCode(room.id,session);
  const post = (action, headers) => fetch(base + "/" + action,{method:"POST",headers});
  assert.equal((await post("fullscreen",{"X-Display-Code":old})).status,403);
  assert.equal((await post("pair",{"X-Display-Join":"direct"})).status,403);
  await page.reload();
  await page.waitForSelector("#code");
  session = "";
  assert.equal((await post("pair",{"X-Display-Join":"direct"})).status,403);
});

test("app entry skips the lobby, waits for content and respects pairing, browser entry keeps the lobby", async t => {
  let code = "";
  const service = createDesktopService({host:"127.0.0.1",remote:{
    code: () => code, open: () => code === "session", roomId: () => code && room.id,
  }});
  await service.ready;
  const room = service.createRoom("直播");
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); await service.close(); });
  const base = "http://127.0.0.1:" + service.getStatus().port;
  const native = await browser.newPage({extraHTTPHeaders:{"X-Display-Client":"app"}});
  native.setDefaultTimeout(2500);
  await native.goto(base);
  await native.waitForSelector("#stage");
  assert.equal(await native.locator("#rooms").count(),0);
  await native.locator("#stage").focus();
  assert.equal(await native.locator("#stage").evaluate(el => getComputedStyle(el).outlineStyle),"none");
  assert.equal(new URL(native.url()).searchParams.get("room"),room.id);
  await native.locator("#stream-feedback").getByText("等待主屏开始共享画面").waitFor();
  const web = await browser.newPage();
  await web.goto(base);
  await web.waitForSelector("#rooms .room");
  assert.equal(await web.locator("#stage").count(),0);

  code = "12345678";
  service.runtime.setRoomCode(room.id,code);
  await native.goto(base);
  await native.waitForSelector("#code");
  assert.equal(await native.locator("#stage").count(),0);
  await native.fill("#code",code);
  await native.click("#pair");
  await native.waitForSelector("#stage");
  code = "session";
  service.runtime.setRoomCode(room.id,code);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await native.route("**/remote/pair", async route => { await gate; await route.continue(); });
  await native.goto(base);
  assert.equal(await native.isVisible("#login"),false);
  release();
  await native.waitForSelector("#stage");
  assert.equal(await native.locator("#rooms").count(),0);
});

test("lobby tracks live rooms and a closed invitation never asks for a code", async t => {
  let pin = "";
  const service = createDesktopService({host:"127.0.0.1", remote:{
    code: () => pin, roomId: () => pin && room.id,
  }});
  await service.ready;
  const room = service.createRoom("展示");
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); await service.close(); });
  const page = await browser.newPage({viewport:{width:320,height:480}});
  page.setDefaultTimeout(2500);
  const base = "http://127.0.0.1:" + service.getStatus().port;
  await page.goto(base);
  const join = page.locator('a[href="/remote"]');
  await page.waitForSelector(".room");
  assert.equal(await join.isVisible(),false);
  const hidden = service.runtime.createRoom("私有窗口",true);
  service.runtime.setRoomCode(hidden.id,pin = "87654321");
  await join.waitFor();
  assert.equal(await page.locator("body").innerText().then(s=>s.includes(pin)),false);
  service.runtime.setRoomCode(hidden.id,pin = "");
  await join.waitFor({state:"hidden"});
  await page.goto(base+"/remote");
  await page.getByText(/尚未开房/).waitFor();
  assert.equal(await page.isVisible("#code"),false);
  service.runtime.setRoomCode(room.id,pin = "12345678");
  await page.click("#pair");
  await page.waitForSelector("#code");
  assert.equal(await page.locator("#join").evaluate(el=>el.scrollWidth <= el.clientWidth),true);
  await page.setViewportSize({width:320,height:250});
  await page.addStyleTag({content:"body{font-size:23px} #login h1{font-size:27px}"});
  await page.fill("#code","12345678");
  assert.ok(await page.locator("#pair").evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
  // WebView can enlarge the type while keeping the viewport at the same width.
  await page.locator("#code").evaluate(el=>el.style.fontSize="32px");
  assert.ok(await page.locator("#code").evaluate(el=>el.scrollWidth<=el.clientWidth));
});

test("browser viewers can see waiting status and dismiss controls without forwarding a tap", async t => {
  const service = createDesktopService({host:"127.0.0.1"});
  await service.ready;
  const room = service.createRoom("等待");
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); await service.close(); });
  const page = await browser.newPage({viewport:{width:568,height:242},hasTouch:true});
  page.setDefaultTimeout(2500);
  await page.goto("http://127.0.0.1:"+service.getStatus().port+"/view?room="+room.id);
  await page.locator("#status").filter({hasText:/等待主屏/}).waitFor({state:"attached"});
  assert.equal(await page.isVisible("#stream-feedback"),true);
  await page.tap("#manager-toggle");
  const targets = page.locator("#manager-toggle, #manager-menu button:visible, #manager-menu select:visible");
  assert.ok(await targets.evaluateAll(nodes => nodes.every(node => node.getBoundingClientRect().height >= 44)));
  assert.ok(await page.locator("#manager-menu").evaluate(menu => menu.scrollWidth <= menu.clientWidth));
  await page.touchscreen.tap(566,230);
  assert.equal(await page.isVisible("#manager-menu"),false);
  await page.tap("#manager-toggle");
  await page.tap("#info-toggle");
  assert.equal(await page.isVisible("#connection-info"),true);
  assert.equal(await page.isVisible("#manager-menu"),false);
  await page.tap("#manager-toggle");
  await page.keyboard.press("Escape");
  assert.equal(await page.isVisible("#manager-menu"),false);
});
