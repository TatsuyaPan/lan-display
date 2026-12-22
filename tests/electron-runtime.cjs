const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { _electron: electron, chromium } = require("playwright");
const root = path.resolve(__dirname, "..");
const { after } = require("node:test");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "lan-display-"));
const dirs = ["one", "two"].map((name) => path.join(temp, name));
for (const [index, directory] of dirs.entries()) {
  fs.mkdirSync(directory, { recursive: true });
  const serviceWorker =
    index === 0
      ? `<script>navigator.serviceWorker.register('./sw.js').then(()=>navigator.serviceWorker.ready).then(()=>document.documentElement.dataset.sw='ready').catch(e=>document.documentElement.dataset.sw='error')</script>`
      : "";
  fs.writeFileSync(
    path.join(directory, index === 0 ? "index.html" : "start.htm"),
    `<!doctype html><meta charset="utf-8"><title>Fixture ${index + 1}</title><h1 id="value">Fixture ${index + 1}</h1><button id="button" onclick="document.querySelector('#value').textContent='clicked'">Click</button>${serviceWorker}`,
  );
  fs.writeFileSync(
    path.join(directory, "other.html"),
    `<h1>other ${index + 1}</h1>`,
  );
  fs.writeFileSync(
    path.join(directory, "marker.txt"),
    `from disk ${index + 1}`,
  );
}
fs.writeFileSync(
  path.join(dirs[0], "sw.js"),
  `self.addEventListener('fetch',event=>{if(new URL(event.request.url).pathname==='/marker.txt')event.respondWith(new Response('from sw'))})`,
);
const userData = path.join(temp, "profile");
after(() => fs.rmSync(temp, { recursive: true, force: true }));
async function launch(
  profile = userData,
  {
    port,
    useDefaultPort = false,
    useSavedPort = false,
    timeout = 60000,
  } = {},
) {
  const errorLog = path.join(profile, "uncaught-main.log");
  fs.mkdirSync(path.dirname(profile), { recursive: true });
  if (useDefaultPort || useSavedPort) port = undefined;
  else if (port === undefined) {
    const reservation = net.createServer();
    reservation.listen(0, "127.0.0.1");
    await new Promise((resolve) => reservation.once("listening", resolve));
    port = reservation.address().port;
    await new Promise((resolve) => reservation.close(resolve));
  }
  const env = {
    ...process.env,
    ELECTRON_USER_DATA_DIR: profile,
    ELECTRON_TEST_UNCAUGHT_LOG: errorLog,
    ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
  };
  if (port === undefined) delete env.PORT;
  else env.PORT = String(port);
  const packagedApp = process.env.DISPLAY_TEST_EXECUTABLE;
  const app = await electron.launch({
    executablePath: packagedApp || require("electron"),
    args: packagedApp ? [] : [root],
    env,
    timeout,
  });
  app.testErrorLog = errorLog;
  app.testPort = port;
  return app;
}
function assertNoMainError(app) {
  assert.equal(
    fs.existsSync(app.testErrorLog)
      ? fs.readFileSync(app.testErrorLog, "utf8")
      : "",
    "",
    `unexpected uncaught main-process error in ${app.testErrorLog}`,
  );
}
async function closeAndAssert(app) {
  await app.close().catch(() => {});
  assertNoMainError(app);
}
async function managerWindow(app) {
  const limit = Date.now() + 15000;
  while (Date.now() < limit) {
    const found = app
      .windows()
      .find((window) => window.url().includes("manager.html"));
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error(
    `管理窗口未创建：${app
      .windows()
      .map((window) => window.url())
      .join(", ")}`,
  );
}
async function contentWindowPage(app, pathname) {
  const limit = Date.now() + 15000;
  while (Date.now() < limit) {
    const found = app.windows().find((window) => {
      try {
        const url = new URL(window.url());
        return (
          url.hostname === "127.0.0.1" &&
          url.pathname === pathname &&
          !url.pathname.startsWith("/electron/")
        );
      } catch {
        return false;
      }
    });
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error(
    `内容窗口未创建：${app
      .windows()
      .map((window) => window.url())
      .join(", ")}`,
  );
}

test(
  "desktop lobby connects and opens a ready room",
  { timeout: 30000 },
  async (t) => {
    const { createDesktopService } = require("../server/desktop-service.cjs");
    const service = createDesktopService({ host: "127.0.0.1" });
    t.after(() => service.close());
    await service.ready;
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const base = service.addresses().find((url) => url.includes("localhost"));
    await page.goto(base);
    assert.deepEqual(
      errors,
      [],
      "lobby script must execute without syntax errors",
    );
    await page.waitForFunction(
      () =>
        document.querySelector("#rooms")?.textContent === "等待主屏准备展示",
    );

    const room = service.createRoom("大厅连接测试");
    await page.locator(".room").waitFor();
    assert.equal(
      await page.locator(".room strong").textContent(),
      "大厅连接测试",
    );
    assert.equal(await page.locator(".room button").isDisabled(), true);
    await page.evaluate(
      (room) =>
        new Promise((resolve, reject) => {
          const host = new WebSocket(`ws://${location.host}/signal`);
          host.onerror = () => reject(Error("host connection failed"));
          host.onopen = () =>
            host.send(
              JSON.stringify({
                type: "join",
                room: room.id,
                token: room.token,
                protocolVersion: 1,
              }),
            );
          host.onmessage = (event) => {
            if (JSON.parse(event.data).type !== "joined") return;
            window.testHost = host;
            host.send(JSON.stringify({ type: "host-ready" }));
            resolve();
          };
        }),
      room,
    );
    await page.waitForFunction(
      () => document.querySelector(".room button")?.disabled === false,
    );
    assert.equal(await page.locator(".room button").textContent(), "观看");
    await page.evaluate(() =>
      window.testHost.send(JSON.stringify({ type: "host-stop" })),
    );
    await page.waitForFunction(
      () => document.querySelector(".room button")?.disabled === true,
    );
    await page.evaluate(() =>
      window.testHost.send(JSON.stringify({ type: "host-ready" })),
    );
    await page.waitForFunction(
      () => document.querySelector(".room button")?.disabled === false,
    );
    await page.locator(".room button").click();
    await page.waitForURL(`${base}/view?room=${room.id}`);
    await page.locator("#stage").waitFor();
    assert.deepEqual(errors, []);
  },
);

test("desktop player icon is available to the native shell and viewer", async (t) => {
  const app = await launch(path.join(temp, "icon-profile"));
  t.after(() => closeAndAssert(app));
  const page = await managerWindow(app);
  const icon = await page.evaluate(() => document.querySelector('link[rel="icon"]')?.href);
  assert.match(icon || "", /\/electron\/remote\/player\.svg$/);
  const size = await app.evaluate(({ app, nativeImage }) =>
    nativeImage.createFromPath(app.getAppPath() + "/electron/player.png").getSize(),
  );
  assert.deepEqual(size, { width: 512, height: 512 });
  const base = "http://127.0.0.1:" + app.testPort;
  for (const route of ["/", "/view", "/remote"]) {
    const response = await fetch(base + route);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /rel="icon" href="\/player\.svg"/);
  }
  const response = await fetch(base + "/player.svg");
  assert.equal(await response.text(), fs.readFileSync(path.join(root, "electron/remote/player.svg"), "utf8"));
});

test(
  "Electron manager keeps stable LAN service through import, reload, stop and restart",
  { timeout: 120000 },
  async (t) => {
    const app = await launch();
    t.after(async () => {
      if (app) await closeAndAssert(app);
    });
    await app.evaluate(
      ({ dialog }, selected) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [selected.shift()],
        });
        dialog.showMessageBox = async (_window, options) => ({
          response: Math.max(0, options.buttons.indexOf("start.htm")),
        });
      },
      [...dirs],
    );
    const page = await managerWindow(app);
    await page.waitForFunction(() =>
      document.querySelector("#online")?.textContent.includes("服务在线"),
    );
    const initial = await page.evaluate(() =>
      [...document.querySelectorAll("#addresses .address code")].map(
        (node) => node.textContent,
      ),
    );
    assert.ok(initial.length >= 1);
    assert.ok(initial.some((value) => value.includes("localhost")));
    const firstAddress = initial[0];
    await page.click("#network summary");
    await page.locator("#addresses .address button").first().click();
    assert.equal(
      await app.evaluate(({ clipboard }) => clipboard.readText()),
      firstAddress,
    );
    assert.match(await page.locator("#state").textContent(), /尚未选择内容/);
    await page.locator("#import").click();
    await page.waitForFunction(() =>
      document.querySelector("#directory")?.textContent.includes("one"),
    );
    assert.equal(await page.locator("#entry option").count(), 2);
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
    });
    await page.locator("#import").click();
    await page.waitForTimeout(50);
    assert.equal(
      await page.locator("#directory").textContent(),
      fs.realpathSync(dirs[0]),
      "canceling the folder picker preserves current selection",
    );
    await app.evaluate(({ dialog }, dir) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [dir],
      });
    }, dirs[1]);
    await page.locator("#open").click();
    const content = await contentWindowPage(app, "/index.html");
    assert.ok(content, "content window opens on a separate loopback origin");
    await content.waitForLoadState("domcontentloaded");
    assert.equal(await content.title(), "Fixture 1");
    await content.waitForFunction(
      () => document.documentElement.dataset.sw === "ready",
    );
    const firstOrigin = new URL(content.url()).origin;
    await content.reload();
    await content.waitForLoadState("domcontentloaded");
    await content.waitForFunction(() => !!navigator.serviceWorker.controller);
    assert.equal(
      await content.evaluate(() => fetch("/marker.txt").then((r) => r.text())),
      "from sw",
    );
    assert.deepEqual(
      await content.evaluate(() => [
        typeof window.runtime,
        typeof window.require,
      ]),
      ["undefined", "undefined"],
    );
    await content.evaluate(() => document.querySelector("#button").dataset.displayAction = "next");
    await page.check("#require-code");
    await page.click("#allow-control");
    await page.waitForFunction(() => document.querySelector("#control-code").textContent.length > 0);
    const pin = (await page.textContent("#control-code")).slice(-8);
    const command = action => fetch(firstAddress + "/remote/" + action, {
      method: "POST", headers: { "X-Display-Code": pin },
    });
    assert.equal(await (await command("pair")).text(), "content");
    const controllerBrowser = await chromium.launch();
    t.after(() => controllerBrowser.close());
    const controller = await controllerBrowser.newPage();
    await controller.goto(firstAddress + "/remote#code=" + pin);
    await controller.waitForFunction(() => document.querySelector("#video")?.videoWidth > 0);
    assert.equal(await controller.locator("#paging").count(), 0);
    const point = await content.evaluate(() => {
      const b = document.querySelector("#button").getBoundingClientRect();
      return [(b.x + b.width/2)/innerWidth, (b.y + b.height/2)/innerHeight];
    });
    const crop = await controller.locator("#video").boundingBox();
    await controller.mouse.click(crop.x + point[0]*crop.width,crop.y + point[1]*crop.height);
    await content.waitForFunction(() => document.querySelector("#value").textContent === "clicked");
    await content.evaluate(() => document.querySelector("#value").textContent = "reset");
    assert.equal((await command("next")).status, 200);
    assert.equal(await content.textContent("#value"), "clicked");
    await content.close();
    await page.waitForFunction(() =>
      document.querySelector("#state")?.textContent.includes("等待打开"),
    );
    assert.equal((await command("next")).status, 403);
    await controller.waitForFunction(() => !document.querySelector("video")?.srcObject);
    assert.deepEqual(
      await page.evaluate(() =>
        [...document.querySelectorAll("#addresses .address code")].map(
          (node) => node.textContent,
        ),
      ),
      initial,
    );
    await page.locator("#open").click();
    const activeContent = await contentWindowPage(app, "/index.html");
    await activeContent.evaluate(() => {
      window.onbeforeunload = (event) => {
        event.preventDefault();
        return "do not close";
      };
    });
    await page.locator("#import").click();
    await page.waitForFunction(() =>
      document.querySelector("#directory")?.textContent.includes("two"),
    );
    await page.waitForFunction(
      () =>
        !document
          .querySelector("#state")
          ?.textContent.includes("内容窗口已打开"),
    );
    assert.equal(
      activeContent.isClosed(),
      true,
      "replacing the selected folder stops the old content window",
    );
    assert.deepEqual(
      await page.evaluate(() =>
        [...document.querySelectorAll("#addresses .address code")].map(
          (node) => node.textContent,
        ),
      ),
      initial,
    );
    await page.locator("#open").click();
    const secondContent = await contentWindowPage(app, "/start.htm");
    await secondContent.waitForLoadState("domcontentloaded");
    assert.equal(await secondContent.title(), "Fixture 2");
    assert.notEqual(new URL(secondContent.url()).origin, firstOrigin);
    assert.equal(
      await secondContent.evaluate(() =>
        fetch("/marker.txt").then((r) => r.text()),
      ),
      "from disk 2",
      "an imported service worker cannot serve files from the previous package",
    );
    await app.close();
    assertNoMainError(app);
    const restarted = await launch(userData, { port: app.testPort });
    t.after(async () => closeAndAssert(restarted));
    const restoredManager = await managerWindow(restarted);
    await restoredManager.waitForFunction(() =>
      document.querySelector("#online")?.textContent.includes("服务在线"),
    );
    assert.equal(
      await restoredManager.locator("#directory").textContent(),
      fs.realpathSync(dirs[1]),
    );
    assert.equal(
      await restoredManager.locator("#entry").inputValue(),
      "start.htm",
    );
    assert.match(
      await restoredManager.locator("#state").textContent(),
      /等待打开内容窗口/,
    );
    assert.equal(
      restarted.windows().some((window) => window.url().endsWith("/start.htm")),
      false,
      "saved content is not auto-rendered after restart",
    );
    await restarted.close();
    assertNoMainError(restarted);
    await assert.rejects(
      fetch(initial.find((value) => value.includes("localhost"))),
      /fetch failed|ECONNREFUSED|Failed to fetch/,
    );
  },
);

test(
  "Electron reports a configured port conflict and lets the user change ports",
  { timeout: 60000 },
  async (t) => {
    const profile = path.join(temp, "occupied-start-profile");
    fs.mkdirSync(profile, { recursive: true });
    const occupied = net.createServer();
    occupied.listen(0, "127.0.0.1");
    await new Promise((resolve) => occupied.once("listening", resolve));
    const configuredPort = occupied.address().port;
    t.after(() =>
      occupied.listening
        ? new Promise((resolve) => occupied.close(resolve))
        : Promise.resolve(),
    );
    fs.writeFileSync(
      path.join(profile, "runtime-config.json"),
      JSON.stringify({ port: configuredPort }),
    );

    const app = await launch(profile, { useDefaultPort: true });
    t.after(async () => closeAndAssert(app));
    const manager = await managerWindow(app);
    await manager.waitForFunction(() =>
      document.querySelector("#online")?.textContent.includes("服务启动失败"),
    );
    await manager.waitForFunction(
      (port) =>
        document
          .querySelector("#state")
          ?.textContent.includes(`端口 ${port} 已被占用`),
      configuredPort,
    );
    assert.equal(
      await manager.locator("#port").inputValue(),
      String(configuredPort),
    );
    assert.equal(await manager.locator("#addresses .address code").count(), 0);
    assert.equal(
      await manager.locator("#apply-port").isDisabled(),
      false,
    );

    await new Promise((resolve) => occupied.close(resolve));
    await manager.locator("#apply-port").click();
    await manager.waitForFunction(
      (port) =>
        document
          .querySelector("#online")
          ?.textContent.includes(`服务在线 · ${port}`),
      configuredPort,
    );
  },
);

test(
  "Electron uses 12316 as its default service port",
  { timeout: 60000 },
  async (t) => {
    const profile = path.join(temp, "default-port-profile");
    const app = await launch(profile, { useDefaultPort: true });
    t.after(async () => closeAndAssert(app));
    const manager = await managerWindow(app);
    await manager.waitForFunction(() =>
      document.querySelector("#port")?.value === "12316",
    );
    assert.equal(await manager.locator("#port").inputValue(), "12316");
  },
);

test(
  "Electron port setting rejects conflicts and restores the selected port",
  { timeout: 90000 },
  async (t) => {
    const profile = path.join(temp, "port-profile");
    let app = await launch(profile);
    t.after(async () => {
      if (app) await closeAndAssert(app);
    });
    let manager = await managerWindow(app);
    await manager.waitForFunction(() =>
      document.querySelector("#online")?.textContent.includes("服务在线"),
    );
    const oldAddresses = await manager
      .locator("#addresses .address code")
      .allTextContents();
    const oldPort = new URL(oldAddresses[0]).port;
    const available = net.createServer();
    available.listen(0, "127.0.0.1");
    await new Promise((resolve) => available.once("listening", resolve));
    const selectedPort = available.address().port;
    await new Promise((resolve) => available.close(resolve));

    await app.evaluate(({ dialog }) => {
      globalThis.__portDialogResponse = 0;
      globalThis.__portDialogOptions = null;
      dialog.showMessageBox = async (...args) => {
        globalThis.__portDialogOptions = args.at(-1);
        return { response: globalThis.__portDialogResponse };
      };
    });
    await manager.click("#network summary");
    await manager.locator("#port").fill(String(selectedPort));
    await manager.locator("#apply-port").click();
    let prompt;
    for (let index = 0; index < 50 && !prompt; index++) {
      prompt = await app.evaluate(() => globalThis.__portDialogOptions);
      if (!prompt) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(prompt, "changing a live port must request confirmation");
    assert.match(prompt.message, new RegExp(oldPort));
    assert.match(prompt.message, new RegExp(String(selectedPort)));
    assert.match(prompt.detail, /旧端口服务|观看连接/);
    assert.deepEqual(prompt.buttons, ["取消", "确认切换"]);
    assert.equal(
      new URL(await manager.locator("#addresses .address code").first().textContent())
        .port,
      oldPort,
    );
    assert.equal((await fetch(oldAddresses[0])).status, 200);
    await app.evaluate(() => {
      globalThis.__portDialogResponse = 1;
    });

    const occupied = net.createServer();
    occupied.listen(0, "127.0.0.1");
    await new Promise((resolve) => occupied.once("listening", resolve));
    const occupiedPort = occupied.address().port;
    t.after(() =>
      occupied.listening
        ? new Promise((resolve) => occupied.close(resolve))
        : Promise.resolve(),
    );
    await manager.locator("#port").fill(String(occupiedPort));
    await manager.locator("#apply-port").click();
    await manager.waitForFunction(() =>
      document.querySelector("#state")?.textContent.includes("已被占用"),
    );
    assert.equal(
      new URL(await manager.locator("#addresses .address code").first().textContent())
        .port,
      oldPort,
    );
    assert.equal((await fetch(oldAddresses[0])).status, 200);
    await new Promise((resolve) => occupied.close(resolve));

    await manager.locator("#port").fill(String(selectedPort));
    await manager.locator("#apply-port").click();
    await manager.waitForFunction(
      (port) =>
        document
          .querySelector("#online")
          ?.textContent.includes(`服务在线 · ${port}`),
      selectedPort,
    );
    assert.equal(
      await manager.locator("#port").inputValue(),
      String(selectedPort),
    );
    const movedAddresses = await manager
      .locator("#addresses .address code")
      .allTextContents();
    assert.ok(
      movedAddresses.every(
        (address) => new URL(address).port === String(selectedPort),
      ),
    );

    await app.close();
    assertNoMainError(app);
    app = await launch(profile, { useSavedPort: true });
    manager = await managerWindow(app);
    await manager.waitForFunction(
      (port) =>
        document
          .querySelector("#online")
          ?.textContent.includes(`服务在线 · ${port}`),
      selectedPort,
    );
    assert.equal(
      await manager.locator("#port").inputValue(),
      String(selectedPort),
    );
  },
);

test(
  "Electron main-screen menu toggles connection information",
  { timeout: 90000 },
  async (t) => {
    const profile = path.join(temp, "connection-overlay-profile");
    fs.mkdirSync(profile, { recursive: true });
    fs.writeFileSync(
      path.join(profile, "runtime-config.json"),
      JSON.stringify({
        directory: dirs[0],
        entry: "index.html",
        entries: ["index.html", "other.html"],
      }),
    );
    const app = await launch(profile);
    t.after(async () => closeAndAssert(app));
    const manager = await managerWindow(app);
    await manager.waitForFunction(() =>
      document.querySelector("#online")?.textContent.includes("服务在线"),
    );
    const menu = await app.evaluate(({ Menu }) => {
      const application = Menu.getApplicationMenu();
      const connection = application.getMenuItemById("connection-info");
      const managerItem = application.getMenuItemById("show-manager");
      const enterFullscreen =
        application.getMenuItemById("fullscreen-content");
      const exitFullscreen = application.getMenuItemById(
        "exit-fullscreen-content",
      );
      return {
        connectionAccelerator: connection?.accelerator,
        connectionLabel: connection?.label,
        managerAccelerator: managerItem?.accelerator,
        enterFullscreenAccelerator: enterFullscreen?.accelerator,
        enterFullscreenLabel: enterFullscreen?.label,
        exitFullscreenAccelerator: exitFullscreen?.accelerator,
        exitFullscreenLabel: exitFullscreen?.label,
      };
    });
    assert.equal(menu.connectionLabel, "连接信息");
    assert.equal(menu.connectionAccelerator, "CmdOrCtrl+Shift+I");
    assert.equal(menu.managerAccelerator, "CmdOrCtrl+,");
    assert.equal(menu.enterFullscreenLabel, "内容全屏");
    assert.equal(
      menu.enterFullscreenAccelerator,
      process.platform === "darwin" ? "Control+Command+F" : "F11",
    );
    assert.equal(menu.exitFullscreenLabel, "退出内容全屏");
    assert.equal(menu.exitFullscreenAccelerator, "Esc");

    await manager.locator("#open").click();
    const content = await contentWindowPage(app, "/index.html");
    await content.waitForLoadState("domcontentloaded");
    const base = (
      await manager.locator("#addresses .address code").first().textContent()
    ).trim();

    async function waitForOverlay() {
      for (let index = 0; index < 50; index++) {
        const overlay = app.windows().find((page) =>
          page.url().includes("connection-overlay.html"),
        );
        if (overlay) return overlay;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.fail("connection overlay window must open");
    }
    const overlay = await waitForOverlay();
    await overlay.waitForFunction(
      (address) =>
        document.body.textContent.includes(address) &&
        document.body.textContent.includes("观看端") &&
        document.body.textContent.includes("WebRTC"),
      base,
    );
    const display = await app.browserWindow(content);
    const panel = await app.browserWindow(overlay);
    async function expectPanelVisible(expected) {
      for (let attempt = 0; attempt < 50; attempt++) {
        if ((await panel.evaluate((win) => win.isVisible())) === expected) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.equal(await panel.evaluate((win) => win.isVisible()), expected);
    }
    await expectPanelVisible(true);
    await display.evaluate((win) => win.hide());
    await expectPanelVisible(false);
    await display.evaluate((win) => win.show());
    await expectPanelVisible(true);
    assert.equal(await panel.evaluate((win) => win.isAlwaysOnTop()), false);
    assert.equal(
      await panel.evaluate((win) => win.getParentWindow()?.id),
      await display.evaluate((win) => win.id),
    );
    for (const event of ["minimize", "restore"]) {
      await display.evaluate(
        (win, event) => new Promise((resolve) => {
          win.once(event, () => resolve());
          win[event]();
        }),
        event,
      );
      await expectPanelVisible(event === "restore");
    }
    assert.equal(
      await app.evaluate(({ Menu }) =>
        Menu.getApplicationMenu().getMenuItemById("connection-info").checked,
      ),
      true,
    );

    await app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu().getMenuItemById("fullscreen-content").click();
    });
    let enteredFullscreen = false;
    for (let index = 0; index < 100 && !enteredFullscreen; index++) {
      enteredFullscreen = await app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows().find((candidate) =>
          candidate.webContents.getURL().endsWith("/index.html"),
        );
        return !!window?.isFullScreen();
      });
      if (!enteredFullscreen)
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(enteredFullscreen, true);
    let menuState;
    for (let index = 0; index < 100; index++) {
      menuState = await app.evaluate(({ Menu }) => {
        const application = Menu.getApplicationMenu();
        return {
          enterEnabled:
            application.getMenuItemById("fullscreen-content").enabled,
          exitEnabled:
            application.getMenuItemById("exit-fullscreen-content").enabled,
        };
      });
      if (!menuState.enterEnabled && menuState.exitEnabled) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.deepEqual(menuState, { enterEnabled: false, exitEnabled: true });
    await manager.getByRole("button", {name:"退出内容全屏"}).waitFor({timeout:3000});
    await expectPanelVisible(true);
    await app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu()
        .getMenuItemById("exit-fullscreen-content")
        .click();
    });
    let exitedFullscreen = false;
    for (let index = 0; index < 100 && !exitedFullscreen; index++) {
      exitedFullscreen = await app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows().find((candidate) =>
          candidate.webContents.getURL().endsWith("/index.html"),
        );
        return !!window && !window.isFullScreen();
      });
      if (!exitedFullscreen)
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(exitedFullscreen, true);
    await manager.getByRole("button", {name:"内容全屏", exact:true}).waitFor({timeout:3000});
    await expectPanelVisible(true);

    await app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu().getMenuItemById("connection-info").click();
    });
    await expectPanelVisible(false);
    await display.evaluate((win) => {
      win.hide();
      win.show();
    });
    await expectPanelVisible(false);

    await display.evaluate((win) => win.hide());
    const loaded = overlay.waitForEvent("load", { timeout: 5000 });
    await app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu().getMenuItemById("connection-info").click();
    });
    await loaded;
    await expectPanelVisible(false);
    await display.evaluate((win) => win.show());
    await expectPanelVisible(true);
    const original = await display.evaluate((win) => win.getBounds());
    await display.evaluate((win) => win.setContentSize(440, 220));
    await overlay.waitForFunction(
      () => innerWidth <= 440 && innerHeight <= 220,
      null,
      { timeout: 5000 },
    );
    const frame = await display.evaluate((win) => win.getContentBounds());
    const info = await panel.evaluate((win) => win.getBounds());
    assert.ok(info.x >= frame.x && info.y >= frame.y);
    assert.ok(info.x + info.width <= frame.x + frame.width);
    assert.ok(info.y + info.height <= frame.y + frame.height);
    await display.evaluate((win, bounds) => win.setBounds(bounds), original);
    await overlay.waitForFunction(
      () => innerWidth === 560 && innerHeight === 245,
      null,
      { timeout: 5000 },
    );
    const closed = overlay.waitForEvent("close", { timeout: 5000 });
    await display.evaluate((win) => win.destroy());
    await closed;
    await manager.locator("#open").click();
    const reopened = await app.browserWindow(
      await contentWindowPage(app, "/index.html"),
    );
    const newPanel = await app.browserWindow(await waitForOverlay());
    assert.equal(
      await newPanel.evaluate((win) => win.getParentWindow()?.id),
      await reopened.evaluate((win) => win.id),
    );
  },
);

test(
  "Electron reloads changed HTML without replacing either viewer connection",
  { timeout: 90000 },
  async (t) => {
    const directory = path.join(temp, "reload-content");
    fs.mkdirSync(directory);
    const entry = path.join(directory, "index.html");
    const shell = (color, delayed = false) =>
      `<!doctype html><title>${color}</title><style>body{background:${color}}</style><body><script>
      document.addEventListener("keydown", (event) => {
        document.body.dataset.keys = (document.body.dataset.keys || "") + event.key;
      });
      </script>${delayed ? '<script src="/reload-gate.js"></script>' : ""}`;
    fs.writeFileSync(entry, shell("blue"));
    fs.writeFileSync(path.join(directory, "reload-gate.js"), "");
    const app = await launch(path.join(temp, "reload-profile"));
    t.after(() => closeAndAssert(app));
    const browser = await chromium.launch({
      headless: true,
      args: ["--autoplay-policy=no-user-gesture-required"],
    });
    t.after(() => browser.close());
    await app.evaluate(({ dialog, ipcMain, session }, directory) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [directory],
      });
      globalThis.testReloadGate = {};
      session.defaultSession.webRequest.onBeforeRequest(
        { urls: ["http://127.0.0.1/*"] },
        (request, callback) => {
          const pathname = new URL(request.url).pathname;
          if (pathname === "/reload-gate.js") {
            globalThis.testReloadGate.release = () => callback({});
            return;
          }
          if (pathname === "/index.html" && globalThis.testReloadGate.failNext) {
            globalThis.testReloadGate.failNext = false;
            callback({ cancel: true });
            return;
          }
          callback({});
        },
      );
      ipcMain.on("runtime:input", (_event, input) => {
        if (input?.kind === "key" && input.key === "z")
          globalThis.testReloadGate.receivedInput = true;
      });
    }, directory);
    const manager = await managerWindow(app);
    await manager.locator("#import").click();
    await manager.locator("#open").click();
    const content = await contentWindowPage(app, "/index.html");
    const origin = `http://localhost:${app.testPort}`;
    const [room] = await fetch(`${origin}/api/rooms`).then((r) => r.json());
    const viewers = await Promise.all([browser.newPage(), browser.newPage()]);
    const waitForColor = (viewer, channel) =>
      viewer.waitForFunction((channel) => {
        if (window.__initialPeer?.channelClosed) return true;
        const video = document.querySelector("#video");
        if (!video?.videoWidth || video.readyState < 2) return false;
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(video, 0, 0, 1, 1);
        return ctx.getImageData(0, 0, 1, 1).data
          .slice(0, 3)
          .every((value, index) => index === channel ? value > 200 : value < 40);
      }, channel);
    const assertOriginalConnection = async (viewer) => {
      assert.equal(
        await viewer.evaluate(() => {
          const [peer] = window.__connections;
          return (
            window.__connections.length === 1 &&
            peer === window.__initialPeer &&
            peer.connectionState === "connected" &&
            peer.inputChannel === window.__initialChannel &&
            peer.inputChannel.readyState === "open" &&
            !peer.channelClosed
          );
        }),
        true,
        "reload must retain the original peer and control channel",
      );
    };
    const viewerUrl = `${origin}/view?room=${encodeURIComponent(room.id)}`;
    await Promise.all(
      viewers.map(async (viewer) => {
        await viewer.addInitScript(() => {
          window.__connections = [];
          window.RTCPeerConnection = class extends RTCPeerConnection {
            constructor(config) {
              super(config);
              window.__connections.push(this);
              this.addEventListener("datachannel", ({ channel }) => {
                this.inputChannel = channel;
                channel.addEventListener("close", () => {
                  this.channelClosed = true;
                });
              });
            }
          };
        });
        await viewer.goto(viewerUrl);
        await viewer.waitForFunction(() =>
          window.__connections[0]?.inputChannel?.readyState === "open",
        );
        await waitForColor(viewer, 2);
        await viewer.evaluate(() => {
          window.__initialPeer = window.__connections[0];
          window.__initialChannel = window.__initialPeer.inputChannel;
        });
      }),
    );
    await viewers[0].keyboard.press("a");
    await content.waitForFunction(() => document.body.dataset.keys === "a");

    await content.evaluate(() => {
      window.onbeforeunload = (event) => event.preventDefault();
    });
    fs.writeFileSync(entry, shell("red", true));
    await manager.locator("#reload").click();
    await content.waitForFunction(() => document.title === "red");
    await viewers[0].keyboard.press("z");
    await app.evaluate(async () => {
      const gate = globalThis.testReloadGate;
      const deadline = Date.now() + 5000;
      while ((!gate.release || !gate.receivedInput) && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 20));
      if (!gate.release || !gate.receivedInput)
        throw Error("reload gate was not reached");
    });
    assert.equal(
      await content.evaluate(() => document.body.dataset.keys),
      undefined,
    );
    const joiningViewer = await browser.newPage();
    await joiningViewer.goto(viewerUrl);
    await joiningViewer.waitForFunction(() =>
      document.querySelector("#status").textContent.includes("正在连接主屏"),
    );
    await app.evaluate(() => globalThis.testReloadGate.release());
    for (const [index, viewer] of viewers.entries()) {
      await waitForColor(viewer, 0);
      await assertOriginalConnection(viewer);
      await viewer.keyboard.press(index === 0 ? "b" : "c");
      await content.waitForFunction(
        (keys) => document.body.dataset.keys === keys,
        index === 0 ? "b" : "bc",
      );
    }
    await waitForColor(joiningViewer, 0);

    await app.evaluate(() => {
      globalThis.testReloadGate.failNext = true;
    });
    await manager.locator("#reload").click();
    await manager.waitForFunction(() =>
      document.querySelector("#state").textContent.includes("内容重载失败"),
    );
    for (const viewer of viewers) await assertOriginalConnection(viewer);
    fs.writeFileSync(entry, shell("lime"));
    await manager.locator("#reload").click();
    await content.waitForFunction(() => document.title === "lime");
    for (const viewer of viewers) {
      await waitForColor(viewer, 1);
      await assertOriginalConnection(viewer);
    }
  },
);

test(
  "Electron captures actual content window and remote browser input reaches it",
  { timeout: 120000 },
  async (t) => {
    fs.writeFileSync(
      path.join(dirs[0], "index.html"),
      `<!doctype html><meta charset="utf-8"><style>button,input,#drag,#scroll{position:absolute}#button{left:200px;top:140px}#text{left:200px;top:190px}#drag{left:400px;top:240px;width:160px;height:100px;background:#38a;color:white}#scroll{left:650px;top:240px;width:200px;height:160px;overflow:auto;background:#ddd;color:#111}#long{height:1000px}</style><h1 id="value">Fixture 1</h1><button id="button" onclick="document.querySelector('#value').textContent='clicked'">Click</button><input id="text"><div id="drag">drag zone</div><div id="scroll"><div id="long">scroll zone</div></div><script>window.__keys=new Set();window.__codes=new Set();window.__shiftUpFlag=false;window.__mouseDown=false;window.__dragged=false;window.__moveCount=0;window.__hostMoveCount=0;window.__lastKey='';addEventListener('keydown',e=>{window.__keys.add(e.key);window.__codes.add(e.code);window.__lastKey=e.key});addEventListener('keyup',e=>{window.__keys.delete(e.key);window.__codes.delete(e.code);if(e.key==='Shift')window.__shiftUpFlag=!e.shiftKey;sessionStorage.setItem('released-key',e.key)});document.addEventListener('pointermove',()=>window.__hostMoveCount++);document.querySelector('#drag').addEventListener('pointerdown',()=>window.__mouseDown=true);document.querySelector('#drag').addEventListener('pointerup',()=>window.__mouseDown=false);document.querySelector('#drag').addEventListener('pointermove',e=>{window.__moveCount++;if(e.buttons)window.__dragged=true})</script>`,
    );
    const app = await launch(path.join(temp, "capture-profile"));
    const browser = await chromium.launch({
      headless: true,
      args: ["--autoplay-policy=no-user-gesture-required"],
    });
    t.after(async () => {
      await browser.close().catch(() => {});
      await closeAndAssert(app);
    });
    await app.evaluate(
      ({ dialog }, selected) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [selected.shift()],
        });
      },
      [dirs[0]],
    );
    const manager = await managerWindow(app);
    await manager.waitForFunction(() =>
      document.querySelector("#online")?.textContent.includes("服务在线"),
    );
    await manager.locator("#import").click();
    await manager.waitForFunction(() =>
      document.querySelector("#directory")?.textContent.includes("one"),
    );
    const addresses = await manager.evaluate(() =>
      [...document.querySelectorAll("#addresses .address code")].map(
        (node) => node.textContent,
      ),
    );
    const base = addresses.find((value) => value.includes("localhost"));
    const room = await fetch(`${base}/api/rooms`)
      .then((response) => response.json())
      .then((rooms) => rooms[0]);
    const viewer = await browser.newPage();
    await viewer.addInitScript(() => {
      window.__remoteMoves = 0;
      const original = RTCDataChannel.prototype.send;
      RTCDataChannel.prototype.send = function (data) {
        if (this.label === "input") {
          window.__inputChannel = this;
          try {
            const payload = JSON.parse(data);
            if (payload.kind === "pointer" && payload.event === "pointermove")
              window.__remoteMoves++;
          } catch {}
        }
        return original.call(this, data);
      };
    });
    await viewer.goto(`${base}/view?room=${encodeURIComponent(room.id)}`);
    await viewer.waitForFunction(() =>
      document
        .querySelector("#status")
        ?.textContent.includes("等待主屏开始共享画面"),
    );
    await manager.locator("#open").click();
    const content = await contentWindowPage(app, "/index.html");
    await content.waitForLoadState("domcontentloaded");
    await viewer.waitForFunction(
      () =>
        document.querySelector("#status")?.textContent.includes("画面已连接"),
      null,
      { timeout: 50000 },
    );
    await viewer.waitForFunction(
      () => {
        const video = document.querySelector("video");
        return (
          video &&
          video.videoWidth > 0 &&
          video.videoHeight > 0 &&
          video.getVideoPlaybackQuality().totalVideoFrames > 0
        );
      },
      null,
      { timeout: 50000 },
    );
    const connectionOverlay = app
      .windows()
      .find((window) => window.url().includes("connection-overlay.html"));
    assert.ok(connectionOverlay, "connection overlay window must exist");
    await connectionOverlay.waitForFunction(
      () => {
        const text = document.body.textContent;
        return (
          text.includes("WebRTC 已连接 1") &&
          text.includes("Mbps") &&
          text.includes("RTT")
        );
      },
      null,
      { timeout: 15000 },
    );
    await manager.waitForFunction(() =>
      document.querySelector("#state")?.textContent.includes("正在渲染"),
    );
    await manager.click("#network summary");
    await manager.locator("#refresh").click();
    await manager.waitForFunction(
      () =>
        !document.querySelector("#stop")?.disabled &&
        !document.querySelector("#reload")?.disabled &&
        !document.querySelector("#fullscreen")?.disabled,
    );
    assert.equal(await manager.locator("#entry").inputValue(), "index.html");
    assert.equal(await manager.locator("#entry option").count(), 2);
    assert.match(await manager.locator("#state").textContent(), /正在渲染/);
    await viewer.locator("#manager-toggle").click();
    await viewer.locator("#codec").selectOption("video/VP8");
    await viewer.waitForFunction(() =>
      document.querySelector("#applied")?.textContent.includes("/ VP8"),
    );
    await viewer.locator("#codec").selectOption("auto");
    await viewer.waitForFunction(() =>
      document.querySelector("#applied")?.textContent.includes("自动编码"),
    );
    let sourceHeight = await viewer
      .locator("#video")
      .evaluate((video) => video.videoHeight);
    await viewer.locator("#resolution").selectOption("540");
    await viewer.locator("#quality").selectOption("low");
    await viewer.waitForFunction(() =>
      document
        .querySelector("#applied")
        ?.textContent.includes("已应用：540p / 流畅"),
    );
    await viewer.waitForFunction(
      () => document.querySelector("#video")?.videoHeight <= 540,
    );
    await viewer.locator("#resolution").selectOption("source");
    await viewer.locator("#quality").selectOption("high");
    await viewer.waitForFunction(() =>
      document
        .querySelector("#applied")
        ?.textContent.includes("已应用：原始 / 高清"),
    );
    await viewer.waitForFunction(
      () => document.querySelector("#video")?.videoHeight > 540,
    );
    sourceHeight = await viewer
      .locator("#video")
      .evaluate((video) => video.videoHeight);
    assert.ok(
      sourceHeight > 540,
      "source preset restores the original captured size",
    );
    await viewer.locator("#manager-toggle").click();
    assert.equal(await content.locator("#value").textContent(), "Fixture 1");
    const target = await content.locator("#button").boundingBox();
    await content.evaluate(() => {
      window.__clicks = 0;
      document.querySelector("#button").onclick = () => {
        window.__clicks++;
        document.querySelector("#value").textContent = "clicked";
      };
    });
    const dimensions = await content.evaluate(() => ({
      width: innerWidth,
      height: innerHeight,
    }));
    const clickPoint = await viewer.locator("#stage").evaluate(
      (stage, point) => {
        const scale = Number(stage.dataset.scale),
          left = Number(stage.dataset.left),
          top = Number(stage.dataset.top);
        const source = stage.querySelector("video");
        return {
          x:
            left +
            ((point.box.x + point.box.width / 2) / point.dimensions.width) *
              source.videoWidth *
              scale,
          y:
            top +
            ((point.box.y + point.box.height / 2) / point.dimensions.height) *
              source.videoHeight *
              scale,
        };
      },
      { box: target, dimensions },
    );
    await viewer.mouse.click(clickPoint.x, clickPoint.y);
    await content.waitForFunction(
      () => document.querySelector("#value")?.textContent === "clicked",
      null,
      { timeout: 10000 },
    );
    await content.waitForFunction(() => window.__clicks === 1);
    assert.ok(
      (await viewer
        .locator("#video")
        .evaluate(
          (video) => video.getVideoPlaybackQuality().totalVideoFrames,
        )) > 0,
    );
    const movesBefore = await content.evaluate(() => window.__hostMoveCount);
    const wireBefore = await viewer.evaluate(() => window.__remoteMoves);
    await viewer.locator("#stage").evaluate((stage, point) => {
      for (let i = 0; i < 120; i++)
        stage.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            cancelable: true,
            clientX: point.x + (i % 10),
            clientY: point.y + Math.floor(i / 10),
            button: -1,
            pointerId: 1,
            pointerType: "mouse",
          }),
        );
    }, clickPoint);
    await viewer.waitForFunction(
      (before) => window.__remoteMoves > before,
      wireBefore,
    );
    const wireMoves = await viewer.evaluate(
      (before) => window.__remoteMoves - before,
      wireBefore,
    );
    assert.ok(
      wireMoves < 120,
      "viewer coalesces pointer bursts before sending them over RTC",
    );
    await content.waitForFunction(
      (before) => window.__hostMoveCount > before,
      movesBefore,
    );
    assert.ok(
      await content.evaluate(
        (before) => window.__hostMoveCount - before < 120,
        movesBefore,
      ),
      "host dispatches fewer moves than the incoming burst",
    );
    await viewer.mouse.click(clickPoint.x, clickPoint.y);
    await content.waitForFunction(() => window.__clicks === 2);
    async function mapTarget(target) {
      const box = await content.locator(target).boundingBox(),
        dimensions = await content.evaluate(() => ({
          width: innerWidth,
          height: innerHeight,
        }));
      return viewer.locator("#stage").evaluate(
        (stage, point) => {
          const video = stage.querySelector("video"),
            scale = Number(stage.dataset.scale);
          return {
            x:
              Number(stage.dataset.left) +
              ((point.box.x + point.box.width / 2) / point.dimensions.width) *
                video.videoWidth *
                scale,
            y:
              Number(stage.dataset.top) +
              ((point.box.y + point.box.height / 2) / point.dimensions.height) *
                video.videoHeight *
                scale,
          };
        },
        { box, dimensions },
      );
    }
    const textPoint = await mapTarget("#text");
    await viewer.mouse.click(textPoint.x, textPoint.y);
    await content.evaluate(() =>
      document.querySelector("#text").addEventListener("keydown", (event) => {
        if (event.key.toLowerCase() === "a") event.preventDefault();
      }),
    );
    await viewer.keyboard.type("a");
    await content.waitForTimeout(100);
    assert.equal(
      await content.locator("#text").inputValue(),
      "",
      "preventDefault cancels native text insertion",
    );
    await viewer.keyboard.type("x");
    await content.waitForFunction(
      () => document.querySelector("#text")?.value === "x",
    );
    await viewer.keyboard.press("Shift+KeyX");
    await content.waitForFunction(
      () => document.querySelector("#text")?.value === "xX",
    );
    await viewer.keyboard.press("Backspace");
    await content.waitForFunction(
      () => document.querySelector("#text")?.value === "x",
    );
    await viewer.keyboard.press("Backspace");
    await content.waitForFunction(
      () => document.querySelector("#text")?.value === "",
    );
    const scrollPoint = await mapTarget("#scroll");
    await viewer.mouse.move(scrollPoint.x, scrollPoint.y);
    await viewer.mouse.wheel(0, 240);
    await content.waitForFunction(
      () => document.querySelector("#scroll")?.scrollTop > 0,
    );
    const dragPoint = await mapTarget("#drag");
    await viewer.mouse.move(dragPoint.x - 40, dragPoint.y);
    await viewer.mouse.down();
    await viewer.mouse.move(dragPoint.x + 40, dragPoint.y + 25);
    await viewer.mouse.up();
    await content.waitForFunction(() => window.__dragged === true);

    await viewer.locator("#stage").click({ position: { x: 500, y: 500 } });
    await content.evaluate(() => {
      window.__shiftUpFlag = false;
    });
    await viewer.keyboard.down("Shift");
    await content.waitForFunction(() => window.__keys.has("Shift"));
    await viewer.locator("#manager-toggle").click();
    await content.waitForFunction(
      () => !window.__keys.has("Shift") && window.__shiftUpFlag,
    );
    await viewer.keyboard.up("Shift");
    await viewer.locator("#manager-toggle").click();
    await viewer.locator("#stage").click({ position: { x: 500, y: 500 } });
    await viewer.keyboard.press("Tab");
    assert.equal(
      await viewer.evaluate(() => document.activeElement?.id),
      "stage",
      "remote Tab is forwarded without moving focus into viewer controls",
    );
    await content.waitForFunction(() => window.__lastKey === "Tab");
    await viewer.keyboard.down("ShiftLeft");
    await viewer.keyboard.down("ShiftRight");
    await content.waitForFunction(
      () => window.__codes.has("ShiftLeft") && window.__codes.has("ShiftRight"),
    );
    await viewer.keyboard.up("ShiftLeft");
    await content.waitForFunction(
      () =>
        !window.__codes.has("ShiftLeft") && window.__codes.has("ShiftRight"),
    );
    await viewer.keyboard.up("ShiftRight");
    await content.waitForFunction(() => window.__codes.size === 0);

    const viewer2 = await browser.newPage();
    await viewer2.goto(`${base}/view?room=${encodeURIComponent(room.id)}`);
    await viewer2.waitForFunction(
      () =>
        document.querySelector("#status")?.textContent.includes("画面已连接"),
      null,
      { timeout: 30000 },
    );
    await viewer2.waitForFunction(
      () => document.querySelector("#video")?.videoWidth > 0,
    );
    await viewer2.locator("#manager-toggle").click();
    await viewer2.locator("#resolution").selectOption("540");
    await viewer2.locator("#quality").selectOption("low");
    await viewer2.waitForFunction(() =>
      document
        .querySelector("#applied")
        ?.textContent.includes("已应用：540p / 流畅"),
    );
    await viewer2.locator("#manager-toggle").click();
    await viewer.locator("#video").evaluate((video, height) => {
      if (video.videoHeight !== height)
        throw Error("another viewer changed this peer resolution");
    }, sourceHeight);
    const heldPoint = await mapTarget("#drag");
    await viewer2.mouse.move(heldPoint.x, heldPoint.y);
    await viewer2.mouse.down();
    await viewer2.keyboard.down("Shift");
    await content.waitForFunction(
      () => window.__mouseDown && window.__keys.has("Shift"),
    );
    await viewer2.close();
    await content.waitForFunction(
      () => !window.__mouseDown && !window.__keys.has("Shift"),
      null,
      { timeout: 10000 },
    );
    await content.evaluate(() => sessionStorage.removeItem("released-key"));
    await viewer.keyboard.down("Shift");
    await content.waitForFunction(() => window.__keys.has("Shift"));
    await manager.locator("#reload").click();
    await content.waitForLoadState("domcontentloaded");
    await content.waitForFunction(() => window.__keys instanceof Set);
    assert.equal(
      await content.evaluate(() => sessionStorage.getItem("released-key")),
      "Shift",
      "reload emits the held keyup before navigation completes",
    );
    await content.evaluate(() => {
      window.onbeforeunload = (event) => {
        event.preventDefault();
        return "do not close";
      };
    });
    await manager.locator("#stop").click();
    await viewer.waitForFunction(
      async (serviceUrl) => {
        const rooms = await fetch(`${serviceUrl}/api/rooms`).then((response) =>
          response.json(),
        );
        return rooms.length === 1 && !rooms[0].ready;
      },
      base,
      { timeout: 10000 },
    );
    // HTTP readiness and the WebSocket notification arrive independently.
    await viewer.waitForFunction(
      () => document.querySelector("#status").textContent === "主屏暂停共享，等待恢复"
        && document.querySelector("#video").srcObject === null,
      null,
      { timeout: 10000 },
    );
    // A queued callback from the retired channel must not restore the old UI.
    await viewer.evaluate(() => window.__inputChannel.onopen());
    assert.equal(
      await viewer.locator("#status").textContent(),
      "主屏暂停共享，等待恢复",
    );
    const waitingState = await fetch(`${base}/api/rooms`).then((response) =>
      response.json(),
    );
    assert.equal(waitingState[0].ready, false);
    assert.deepEqual(
      await manager.evaluate(() =>
        [...document.querySelectorAll("#addresses .address code")].map(
          (node) => node.textContent,
        ),
      ),
      addresses,
    );
    await manager.locator("#open").click();
    await contentWindowPage(app, "/index.html");
    await viewer.waitForFunction(
      () =>
        document.querySelector("#status")?.textContent.includes("画面已连接"),
      null,
      { timeout: 30000 },
    );
    await viewer.waitForFunction(
      () => document.querySelector("#video")?.videoWidth > 0,
      null,
      { timeout: 30000 },
    );
  },
);

test(
  "Electron contains cross-origin iframe input and GET/POST navigation",
  { timeout: 120000 },
  async (t) => {
    const http = require("node:http");
    const iframeServer = http.createServer((request, response) => {
      if (request.method === "POST" && request.url === "/submitted") {
        let body = "";
        request.on("data", (chunk) => (body += chunk));
        request.on("end", () => {
          response
            .writeHead(200, { "Content-Type": "text/html" })
            .end(`<h1 id="route">POST ${body}</h1>`);
        });
        return;
      }
      response.writeHead(200, { "Content-Type": "text/html" });
      if (request.url === "/next")
        response.end('<h1 id="route">GET success</h1>');
      else
        response.end(
          `<!doctype html><meta charset="utf-8"><style>#remote-button{position:absolute;top:180px;left:220px}#get-link{position:absolute;top:180px;left:360px}#post-button{position:absolute;top:230px;left:220px}</style><button id="remote-button" onclick="document.querySelector('#status').textContent='iframe clicked'">Click remote</button><span id="status">idle</span><a id="get-link" target="_blank" href="/next">GET link</a><form id="post" target="_blank" method="post" action="/submitted"><input name="value" value="kept"><button id="post-button" type="button" onclick="document.querySelector('#post').submit()">POST script submit</button></form>`,
        );
    });
    iframeServer.listen(0, "127.0.0.1");
    await new Promise((resolve) => iframeServer.once("listening", resolve));
    t.after(() => new Promise((resolve) => iframeServer.close(resolve)));
    const frameRoot = path.join(temp, "iframe-content");
    fs.mkdirSync(frameRoot, { recursive: true });
    const port = iframeServer.address().port;
    fs.writeFileSync(
      path.join(frameRoot, "index.html"),
      `<!doctype html><meta charset="utf-8"><iframe id="external" src="http://localhost:${port}/frame" style="position:fixed;inset:0;width:100vw;height:100vh;border:0"></iframe>`,
    );
    const app = await launch(path.join(temp, "iframe-profile"));
    const browser = await chromium.launch({
      headless: true,
      args: ["--autoplay-policy=no-user-gesture-required"],
    });
    t.after(async () => {
      await browser.close().catch(() => {});
      await closeAndAssert(app);
    });
    await app.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [selected],
      });
    }, frameRoot);
    const manager = await managerWindow(app);
    await manager.waitForFunction(() =>
      document.querySelector("#online")?.textContent.includes("服务在线"),
    );
    await manager.locator("#import").click();
    await manager.waitForFunction(() =>
      document
        .querySelector("#directory")
        ?.textContent.includes("iframe-content"),
    );
    await manager.locator("#open").click();
    const content = await contentWindowPage(app, "/index.html");
    await content.waitForFunction(
      () => [...document.querySelectorAll("iframe")].length === 1,
    );
    const addresses = await manager.evaluate(() =>
      [...document.querySelectorAll("#addresses .address code")].map((n) => n.textContent),
    );
    const base = addresses.find((value) => value.includes("localhost"));
    const room = await fetch(`${base}/api/rooms`)
      .then((r) => r.json())
      .then((items) => items[0]);
    const viewer = await browser.newPage();
    await viewer.goto(`${base}/view?room=${room.id}`);
    await viewer.waitForFunction(
      () =>
        document.querySelector("#status")?.textContent.includes("画面已连接"),
      null,
      { timeout: 50000 },
    );
    await viewer.waitForFunction(
      () => document.querySelector("#video")?.videoWidth > 0,
      null,
      { timeout: 50000 },
    );
    async function remoteClick(selector) {
      const box = await content
        .frameLocator("#external")
        .locator(selector)
        .boundingBox();
      const dimensions = await content.evaluate(() => ({
        width: innerWidth,
        height: innerHeight,
      }));
      const point = await viewer.locator("#stage").evaluate(
        (stage, data) => {
          const video = stage.querySelector("video"),
            scale = Number(stage.dataset.scale);
          return {
            x:
              Number(stage.dataset.left) +
              ((data.box.x + data.box.width / 2) / data.dimensions.width) *
                video.videoWidth *
                scale,
            y:
              Number(stage.dataset.top) +
              ((data.box.y + data.box.height / 2) / data.dimensions.height) *
                video.videoHeight *
                scale,
          };
        },
        { box, dimensions },
      );
      await viewer.mouse.click(point.x, point.y);
    }
    await remoteClick("#remote-button");
    await content
      .frameLocator("#external")
      .locator("#status")
      .waitFor({ state: "visible" });
    const status = content.frameLocator("#external").locator("#status");
    const deadline = Date.now() + 4000;
    let result = "";
    while (Date.now() < deadline) {
      result = await status.textContent();
      if (result === "iframe clicked") break;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    assert.equal(result, "iframe clicked");
    const topUrl = content.url();
    await remoteClick("#get-link");
    const waitForChild = async (suffix) => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (content.frames().some((frame) => frame.url().endsWith(suffix)))
          return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw Error(
        `子框架未导航到 ${suffix}: ${content
          .frames()
          .map((frame) => frame.url())
          .join(", ")}`,
      );
    };
    await waitForChild("/next");
    assert.equal(
      content.url(),
      topUrl,
      "iframe _blank GET stays in its source frame",
    );
    assert.equal(
      await content.frameLocator("#external").locator("#route").textContent(),
      "GET success",
    );
    await content.evaluate(
      (url) => (document.querySelector("#external").src = url),
      `http://localhost:${port}/frame`,
    );
    await content.waitForTimeout(100);
    await remoteClick("#post-button");
    await waitForChild("/submitted");
    assert.equal(
      await content.frameLocator("#external").locator("#route").textContent(),
      "POST value=kept",
    );
    assert.equal(
      content.url(),
      topUrl,
      "script submitted POST stays in its source frame",
    );
    assert.equal(
      app.windows().filter((window) => window.url().includes("127.0.0.1"))
        .length,
      2,
      "no popup or replacement content window was created",
    );
  },
);

test("manager opens a manual LAN address in an isolated controller and rejects unsafe URLs", { timeout: 30000 }, async t => {
  const app = await launch(path.join(temp, "discovery"));
  t.after(() => closeAndAssert(app));
  const manager = await managerWindow(app);
  assert.equal(await manager.locator("#nearby").count(), 1);
  await manager.click("#scan");
  await manager.click("#manual-toggle");
  await manager.fill("#remote-url", "javascript:alert(1)");
  await manager.click("#connect");
  await manager.waitForFunction(() => document.querySelector("#discovery-message").textContent.includes("HTTP"));
  const url = "http://127.0.0.1:" + app.testPort;
  await manager.fill("#remote-url", url);
  const incoming = app.waitForEvent("window");
  await manager.click("#connect");
  const viewer = await incoming;
  const [room] = await fetch(url + "/api/rooms").then(r => r.json());
  await viewer.waitForURL(u => u.pathname === "/view" && u.searchParams.get("room") === room.id);
  await viewer.locator("#stage").waitFor();
  assert.equal(await viewer.locator(".room").count(), 0);
  assert.equal(await viewer.evaluate(() => !!(window.runtime || window.require)), false);
  const native = await app.browserWindow(viewer);
  async function toggleFullscreen(enter) {
    if (process.platform === "darwin") {
      await native.evaluate((win, entering) => {
        win.transition = new Promise(resolve =>
          win.once(entering ? "enter-full-screen" : "leave-full-screen", () => resolve(true)));
      }, enter);
    }
    await viewer.click("#manager-toggle");
    await viewer.click("#fullscreen");
    await viewer.waitForFunction(entering => !!document.fullscreenElement === entering, enter);
    if (process.platform === "darwin") await native.evaluate(win => win.transition);
  }
  await toggleFullscreen(true);
  await toggleFullscreen(false);
  assert.equal(await manager.isChecked("#require-code"), false);
  await manager.click("#allow-control");
  await manager.waitForSelector("#room-info");
  assert.equal(await manager.isVisible("#control-code"), false);
  assert.equal(await manager.isVisible("#include-code"), false);
  const direct = await fetch(url + "/remote/pair", {
    method:"POST", headers:{"X-Display-Join":"direct"},
  });
  assert.equal(direct.status, 200);
  const code = direct.headers.get("X-Display-Session");
  assert.ok(code);
  const send = action => fetch(url + "/remote/" + action, {
    method: "POST", headers: { "X-Display-Code": code },
  });
  assert.equal(await (await send("pair")).text(), "viewer");
  const receiver = await chromium.launch();
  t.after(() => receiver.close());
  const paired = await receiver.newPage();
  await paired.goto(url + "/remote");
  await paired.waitForFunction(() => document.querySelector("#video")?.videoWidth > 0,null,{timeout:10000});
  assert.equal((await send("right")).status, 200);
  assert.equal(await viewer.inputValue("#view-mode"), "right");
  await manager.check("#require-code");
  await manager.waitForSelector("#control-code");
  await paired.waitForFunction(() => !document.querySelector("#video")?.srcObject);
  assert.equal((await send("left")).status, 403);
  await paired.reload();
  await paired.waitForSelector("#code");
  await manager.click("#allow-control");
  await manager.waitForSelector("#room-info", {state:"hidden"});
  assert.equal((await send("left")).status, 403);
  await viewer.close();
});

test("mobile lobby and landscape viewer menu fit the screen", async t => {
  const { createDesktopService } = require("../server/desktop-service.cjs");
  const service = createDesktopService({ host: "127.0.0.1" });
  t.after(() => service.close());
  await service.ready;
  const room = service.createRoom("测试");
  const browser = await chromium.launch({headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{width:360,height:600},isMobile:true,hasTouch:true });
  const base = service.addresses().find(url=>url.includes("localhost"));
  await page.goto(base);
  await page.locator(".room").waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=360), "lobby exceeds screen");
  await page.setViewportSize({width:700,height:260});
  await page.goto(base + "/view?room=" + room.id);
  await page.tap("#manager-toggle");
  assert.ok(await page.locator("#manager-menu").evaluate(menu=>menu.getBoundingClientRect().bottom<=innerHeight));
});

test("online content is private until shared, follows links and accepts WebRTC input", { timeout: 45000 }, async t => {
  const profile = path.join(temp, "online");
  const app = await launch(profile);
  const browser = await chromium.launch();
  const site = require("node:http").createServer((req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    if (req.url === "/") return res.writeHead(302, {Location:"/remote?ticket=sample"}).end();
    res.end(req.url === "/next"
      ? '<button style="position:fixed;inset:0" onclick="document.title=\'clicked\'">Test</button>'
      : '<a style="position:fixed;inset:0" target="_blank" href="/next">Next</a>');
  });
  site.listen(0,"127.0.0.1");
  await new Promise(resolve => site.once("listening",resolve));
  t.after(async () => {
    await browser.close();
    await closeAndAssert(app);
    site.close();
  });
  const manager = await managerWindow(app);
  const base = "http://127.0.0.1:" + app.testPort;
  const url = "http://127.0.0.1:" + site.address().port + "/";
  assert.equal(await manager.getByRole("button",{name:"打开在线网页"}).count(),1);
  await manager.click("#open-site");
  for (const invalid of ["javascript:alert(1)", "file:///tmp/x","https://u:p@localhost","http://x:0"]) {
    await manager.fill("#site-url", invalid);
    await manager.click("#preview-site");
    await manager.locator("#site-error").filter({hasText:"HTTP"}).waitFor({timeout:2000});
  }
  await manager.fill("#site-url",url);
  await manager.click("#preview-site");
  const page = await contentWindowPage(app,"/remote");
  assert.equal(await page.evaluate(() => !!(window.runtime || window.require)), false);
  const publicRoom = async () => (await fetch(base + "/api/rooms").then(r=>r.json()))[0];
  assert.equal((await publicRoom()).ready,false);
  assert.equal(await manager.isVisible("#room-info"),false);
  await manager.check("#require-code");
  await manager.click("#allow-control");
  await manager.waitForSelector("#control-code");
  const viewer = await browser.newPage();
  viewer.setDefaultTimeout(8000);
  await viewer.goto(base + "/remote");
  await viewer.fill("#code",(await manager.textContent("#control-code")).slice(-8));
  await viewer.click("#pair");
  await viewer.waitForFunction(()=>document.querySelector("video")?.videoWidth > 0);
  assert.equal(await manager.evaluate(async () => (await window.runtime.status()).rendering),true);
  const click = () => viewer.locator("#video").click({force:true});
  await click();
  await page.waitForURL(url+"next",{timeout:5000});
  await viewer.waitForTimeout(500);
  await click();
  await page.waitForFunction(()=>document.title === "clicked",null,{timeout:5000});
  assert.equal((await publicRoom()).ready,false);
  await manager.click("#allow-control");
  await viewer.waitForFunction(()=>!document.querySelector("video")?.srcObject);
  assert.equal((await publicRoom()).ready,false);
  assert.equal(page.isClosed(),false);
  await manager.click("#stop");
  await manager.uncheck("#require-code");
  await manager.click("#allow-control");
  await manager.click("#choose-site");
  await manager.fill("#site-url",url + "?ticket=private");
  await manager.click("#share-site");
  await manager.waitForSelector("#room-info");
  await viewer.reload();
  await viewer.waitForFunction(()=>document.querySelector("video")?.videoWidth > 0);
  assert.ok(!JSON.stringify(await manager.evaluate(()=>window.runtime.status())).includes("private"));
  await manager.click("#stop");
  await manager.waitForSelector("#room-info",{state:"hidden"});
  assert.equal((await publicRoom()).ready,false);
});

test("manual version check opens only the release page, on a separate click", {timeout:30000}, async t => {
  const app = await launch(path.join(temp, "release-check"));
  t.after(() => closeAndAssert(app));
  const page = await managerWindow(app);
  page.setDefaultTimeout(5000);
  const version = await app.evaluate(({app, net, shell}) => {
    globalThis.releaseRequests = [];
    globalThis.openedPages = [];
    net.fetch = async url => {
      releaseRequests.push(url);
      if (releaseRequests.length === 1) throw Error("offline");
      const tag_name = releaseRequests.length === 2 ? "v" + app.getVersion() : "v99.0.0";
      return Response.json({tag_name, prerelease:false, draft:false, html_url:"https://example.com/"});
    };
    shell.openExternal = async url => { openedPages.push(url); };
    return app.getVersion();
  });
  await page.reload();
  await page.getByText("当前版本 v" + version, {exact:true}).waitFor();
  assert.deepEqual(await app.evaluate(() => releaseRequests), []);
  assert.equal(await page.isVisible("#open-release"), false);
  for (const message of ["检查失败", "当前已是最新版本", "发现新版本 v99.0.0"]) {
    await page.click("#check-release");
    await page.locator("#release-status").filter({hasText:message}).waitFor();
    assert.ok(await page.isEnabled("#check-release"));
    assert.ok(await page.isVisible("#open-release"));
  }
  assert.deepEqual(await app.evaluate(() => releaseRequests),
    Array(3).fill("https://api.github.com/repos/TatsuyaPan/lan-display/releases/latest"));
  assert.deepEqual(await app.evaluate(() => openedPages), []);
  await page.click("#open-release");
  assert.deepEqual(await app.evaluate(() => openedPages), ["https://github.com/TatsuyaPan/lan-display/releases/latest"]);
});
