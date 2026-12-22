const { test } = require("node:test");
const assert = require("node:assert/strict");
const { checkRelease, releasesPage } = require("../electron/releases.cjs");

test("check only stable metadata and compare three numeric components", async () => {
  for (const [current, latest, newer] of [
    ["1.9.9", "1.10.0", true], ["1.2.3", "1.2.4", true], ["2.0.0", "1.99.99", false],
    ["1.1.0", "1.1.0", false], ["1.10.0", "1.9.0", false], ["1.0.0", "2.0.0", true],
  ]) {
    const calls = [];
    const result = await checkRelease(current, async (url, options) => {
      calls.push(url);
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      assert.ok(options.signal);
      return Response.json({ tag_name: "v" + latest, draft: false, prerelease: false,
        html_url: "https://example.com/", assets: [{browser_download_url: "https://example.com/app.zip"}] });
    });
    assert.deepEqual(calls, ["https://api.github.com/repos/TatsuyaPan/lan-display/releases/latest"]);
    assert.deepEqual(result, {latest, newer});
  }
  assert.equal(releasesPage, "https://github.com/TatsuyaPan/lan-display/releases/latest");
});

test("request failures, non-releases and invalid versions never report success", async () => {
  for (const response of [
    new Response("", {status:403}), new Response("", {status:404}), new Response("invalid"),
    ...[{tag_name:"v9.0.0",draft:true},{tag_name:"v9.0.0",prerelease:true},
      {tag_name:"v1.1.0-rc.1"},{tag_name:"1.1"},{tag_name:"https://example.com"},{}]
        .map(fields => Response.json({draft:false,prerelease:false,...fields})),
  ]) await assert.rejects(checkRelease("1.0.0", async () => response));
  await assert.rejects(checkRelease("1.0.0", async () => {throw Error("offline")}));
});
