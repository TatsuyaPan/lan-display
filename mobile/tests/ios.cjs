const { test } = require("node:test");
const { _electron } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const assert = require("node:assert/strict");

test("iOS discovers a real Electron host and sends a tap while viewing WebRTC video", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ios-controller-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const directory = path.join(folder, "content");
  fs.mkdirSync(directory);
  fs.writeFileSync(
    path.join(directory, "index.html"),
    '<body style="margin:0;height:100vh;background:#26a" onclick="document.title=\'clicked\'">Touch</body>',
  );
  fs.writeFileSync(
    path.join(folder, "runtime-config.json"),
    JSON.stringify({ directory, entry: "index.html" }),
  );
  const app = await _electron.launch({
    args: [path.resolve(__dirname, "../..")],
    env: { ...process.env, ELECTRON_USER_DATA_DIR: folder },
  });
  t.after(() => app.close());
  await app.firstWindow();
  let manager;
  for (let i = 0; i < 100 && !manager; i++) {
    manager = app.windows().find(page => page.url().endsWith("/manager.html"));
    if (!manager) await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(manager, "expected the display manager window");
  await manager.click("#open");
  await manager.waitForFunction(() =>
    document.querySelector("#state").textContent.includes("正在渲染"),
  );
  const { name } = await manager.evaluate(() => window.runtime.devices());
  const content = app.windows().find((w) => w.url().endsWith("/index.html"));
  await content.evaluate(() => {
    window.taps = [];
    for (const type of ["pointerdown", "pointerup", "click"])
      document.addEventListener(type, () => window.taps.push(type), true);
  });
  const site = require("node:http").createServer((req, res) => {
    if (req.headers["x-display-client"]) return res.writeHead(400).end();
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    if (req.url === "/") return res.writeHead(302, {Location:"/remote"}).end();
    res.end('<meta name="viewport" content="width=device-width">' +
      (req.url === "/remote" ? '<a href="/next" target="_blank">Online test</a>' : '<h1>Second page</h1>'));
  });
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  t.after(() => site.close());
  const run = spawn(
    "xcodebuild",
    [
      "-project",
      "mobile/ios/DisplayControl.xcodeproj",
      "-scheme",
      "DisplayControl",
      "-destination",
      "platform=iOS Simulator," +
        (process.env.IOS_SIMULATOR
          ? "id=" + process.env.IOS_SIMULATOR
          : "name=iPhone 17 Pro"),
      "-derivedDataPath",
      "tmp/ios-build",
      "-parallel-testing-enabled",
      "NO",
      "LAN_TEST_DISPLAY=" + name,
      "LAN_TEST_SITE=http://127.0.0.1:" + site.address().port,
      "test",
    ],
    { stdio: "inherit" },
  );
  const [code] = await once(run, "exit");
  assert.equal(code, 0);
  assert.deepEqual(await content.evaluate(() => window.taps), [
    "pointerdown",
    "pointerup",
    "click",
  ]);
  assert.equal(await content.title(), "clicked");
});
