const $ = (id) => document.getElementById(id);
let state;
function showError(error) {
  $("state").hidden = false;
  $("state").textContent = error?.message || String(error);
}
function render(data) {
  if (!data) return;
  state = data;
  if (data.appVersion) $("version").textContent = "当前版本 v" + data.appVersion;
  $("online").textContent = data.online
    ? `服务在线 · ${data.port}`
    : "服务启动失败";
  $("online").classList.toggle("offline", !data.online);
  $("addresses").replaceChildren();
  for (const address of data.addresses || []) {
    const row = document.createElement("div");
    row.className = "address";
    const label = document.createElement("span");
    label.className = "address-label";
    label.textContent =
      new URL(address).hostname === "localhost" ? "本机" : "局域网";
    const code = document.createElement("code");
    code.textContent = address;
    const button = document.createElement("button");
    button.className = "secondary";
    button.textContent = "复制";
    button.onclick = () =>
      window.runtime.copy(address).then(() => {
        button.textContent = "已复制";
        setTimeout(() => (button.textContent = "复制"), 1200);
      });
    row.append(label, code, button);
    $("addresses").append(row);
  }
  const cfg = data.config || {};
  if (document.activeElement !== $("port"))
    $("port").value = String(cfg.port ?? 12316);
  $("apply-port").disabled = false;
  $("directory").textContent =
    data.content?.site || cfg.importedName || cfg.directory || data.content?.directory || "尚未选择";
  const currentEntry = data.content?.site ? null : data.content?.entry || cfg.entry;
  $("entry").replaceChildren();
  for (const value of data.entries ||
    cfg.entries ||
    (currentEntry ? [currentEntry] : [])) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = value;
    option.selected = value === currentEntry;
    $("entry").append(option);
  }
  const hasContent = !!data.content;
  document.querySelector(".path").hidden = !hasContent;
  document.querySelector(".actions").hidden = !hasContent;
  document.querySelector(".entry-row").hidden = $("entry").options.length < 2;
  $("open").hidden = !!data.contentOpen;
  $("fullscreen").classList.toggle("active", !!data.contentFullscreen);
  $("fullscreen").querySelector("span").textContent = data.contentFullscreen ? "退出内容全屏" : "内容全屏";
  for (const id of ["stop","reload","fullscreen"]) $(id).hidden = !data.contentOpen;
  $("state").hidden = !(hasContent || data.portError || data.restoreError || data.captureError);
  if (data.portError || !data.online) $("network").open = true;
  $("entry").disabled = !hasContent || !currentEntry;
  $("open").disabled = !hasContent || !data.online;
  for (const id of ["reload", "fullscreen"]) $(id).disabled = !data.contentOpen;
  $("stop").disabled = !data.contentOpen;
  $("state").textContent = data.portError || data.siteError || data.restoreError ||
    (data.captureError ? `共享失败：${data.captureError}`
      : data.content?.site && !data.sharingSite ? "网页仅在本机显示。创建被控房间后即可共享。"
      : data.rendering ? "内容正在渲染并向观看端共享。"
      : data.contentOpen ? "内容窗口已打开，正在准备页面共享。"
      : hasContent ? "网页已选择，等待打开内容窗口。"
      : "服务在线，尚未选择内容。可以先复制局域网观看地址。");
}
async function importFile() {
  const result = await window.runtime.importFile();
  if (result?.canceled) return false;
  render(result);
  render(await window.runtime.open());
  return true;
}
$("import-file").onclick = () => importFile().catch(showError);
$("import").onclick = () =>
  window.runtime
    .importFolder()
    .then((result) => {
      if (!result?.canceled) render(result);
    })
    .catch(showError);
$("open").onclick = () => window.runtime.open().then(render).catch(showError);
$("stop").onclick = () => window.runtime.stop().then(render).catch(showError);
$("reload").onclick = () => window.runtime.reload().catch(showError);
$("fullscreen").onclick = () => window.runtime.fullscreen().catch(showError);
$("check-release").onclick = async () => {
  const check = $("check-release");
  const status = $("release-status");
  if (check.disabled) return;
  check.disabled = true;
  $("open-release").hidden = true;
  status.textContent = "正在检查…";
  try {
    const { latest, newer } = await window.runtime.checkRelease();
    status.textContent = newer ? "发现新版本 v" + latest : "当前已是最新版本";
  } catch {
    status.textContent = "检查失败，请稍后重试或查看发布页";
  } finally {
    check.disabled = false;
    $("open-release").hidden = false;
  }
};
$("open-release").onclick = async () => {
  try {
    await window.runtime.openRelease();
  } catch {
    $("release-status").textContent = "无法打开发布页，请检查默认浏览器";
  }
};
$("quit").onclick = () => window.runtime.quit().catch(showError);
$("refresh").onclick = () =>
  window.runtime.refresh().then(render).catch(showError);
$("apply-port").onclick = () => {
  const port = Number($("port").value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    showError(Error("端口必须为 1–65535 的整数"));
    return;
  }
  $("apply-port").disabled = true;
  window.runtime
    .setPort(port)
    .then(render)
    .catch(showError)
    .finally(() => {
      $("apply-port").disabled = false;
    });
};
$("entry").onchange = () =>
  window.runtime.selectEntry($("entry").value).then(render).catch(showError);
window.runtime.onStatus(render);
window.runtime.status().then(render).catch(showError);

async function connectRemote(url, button) {
  $("discovery-message").textContent = "";
  button.disabled = true;
  try {
    await window.runtime.connect(url);
  } catch (error) {
    $("discovery-message").textContent = error.message.split("Error: ").at(-1);
  } finally {
    button.disabled = false;
  }
}
$("remote-url").oninput = () => $("discovery-message").textContent = "";
$("manual").onsubmit = (event) => {
  event.preventDefault();
  connectRemote($("remote-url").value, $("connect"));
};
let previousDevices;
let creating = false;
let inviteCode = "";
let activeTarget = null;
const requireCode = $("require-code");
requireCode.checked = localStorage.getItem("requireRoomCode") === "true";
requireCode.onchange = async () => {
  creating = true;
  requireCode.disabled = $("allow-control").disabled = true;
  try {
    if (activeTarget) await window.runtime.allowControl(activeTarget, requireCode.checked);
    localStorage.setItem("requireRoomCode", String(requireCode.checked));
  } catch (error) { showError(error); }
  finally {
    creating = false;
    await updateDevices().catch(showError);
  }
};
let slowScan = false;
let searchTimer;
const includeCode = $("include-code");
includeCode.checked = localStorage.getItem("includeRoomCode") !== "false";

function refreshQR() {
  const address = $("room-address").value;
  if (!address || !activeTarget) {
    $("qr").removeAttribute("src");
    return;
  }
  const code = qrcode(0, "M");
  code.addData(inviteCode && includeCode.checked ? address + "#code=" + inviteCode : address);
  code.make();
  $("qr").src = code.createDataURL(5);
  $("qr-help").textContent = !inviteCode ? "扫码直接加入" : includeCode.checked
    ? "扫码即可控制本机，请仅向可信人员展示"
    : "扫码后需手动输入控制码";
}
includeCode.onchange = () => {
  refreshQR();
  localStorage.setItem("includeRoomCode", String(includeCode.checked));
};
$("room-address").onchange = refreshQR;

function showInvite(pin) {
  const urls = activeTarget ? (state?.addresses || [])
    .filter(base => !["localhost","127.0.0.1"].includes(new URL(base).hostname))
    .map(base => new URL("/remote",base).href) : [];
  $("invite").hidden = !urls.length;
  $("room-unavailable").hidden = !activeTarget || !!urls.length;
  const picker = $("room-address");
  if (picker.dataset.key !== urls.join()) {
    const previous = picker.value;
    picker.dataset.key = urls.join();
    picker.hidden = urls.length < 2;
    picker.replaceChildren(...urls.map(url => new Option(url, url)));
    if (urls.includes(previous)) picker.value = previous;
  } else if (inviteCode === pin) return;
  inviteCode = pin;
  refreshQR();
}
async function updateDevices(refresh = false) {
  const { name, devices, available, targets, controlledId, controlCode } = await window.runtime.devices(refresh);
  const select = $("control-target");
  const keyTargets = JSON.stringify(targets);
  if (select.dataset.targets !== keyTargets) {
    const previous = select.value;
    select.dataset.targets = keyTargets;
    select.replaceChildren(...targets.map(t => new Option(t.name, t.id)));
    if (!targets.length) select.add(new Option("本机展示", ""));
    if (targets.some(t => String(t.id) === previous)) select.value = previous;
  }
  activeTarget = controlledId;
  const active = !!activeTarget;
  if (active) {
    select.value = String(controlledId);
    if (!creating) requireCode.checked = !!controlCode;
  }
  requireCode.disabled = creating;
  select.disabled = !targets.length || active;
  $("allow-control").disabled = creating || (!active && !state?.online);
  $("room-info").hidden = !active;
  select.hidden = targets.length < 2;
  $("room-help").textContent = !requireCode.checked
    ? "同一局域网内的设备可直接观看和操作。"
    : active ? "在另一台设备搜索此房间，输入控制码加入。"
    : "加入房间时需要 8 位控制码。";
  $("room-name").textContent = active ? name : "";
  $("create-label").textContent = active ? "关闭房间" : "创建被控房间";
  $("allow-control").classList.toggle("close", active);
  $("control-code").hidden = includeCode.parentElement.hidden = !controlCode;
  $("control-code").textContent = controlCode ? "控制码 " + controlCode : "";
  showInvite(controlCode);
  $("link-help").textContent =
    state?.online && available
      ? "本机名称 · " + name + "　也可复制下方地址连接。"
      : "也可复制下方地址，在同一网络的设备打开。";
  if ($("search-results").hidden) return;
  const count = devices.filter(device => device.url.endsWith("/remote")).length;
  $("discovery-status").textContent = devices.length
    ? [count && count + " 个可控房间", devices.length > count && (devices.length - count) + " 台展示设备"].filter(Boolean).join(" · ")
    : available
      ? slowScan ? "还没找到房间。请确认在同一网络，并在播放设备上创建房间。" : "正在搜索同一网络…"
      : "自动发现不可用，请检查网络或手动输入 URL。";
  const key = JSON.stringify(devices);
  if (previousDevices === key) return;
  previousDevices = key;
  $("nearby").replaceChildren();
  devices.sort((a,b) => Number(b.url.endsWith("/remote")) - Number(a.url.endsWith("/remote")));
  for (const { name, url } of devices) {
    const row = document.createElement("div");
    row.className = "address";
    const title = document.createElement("strong");
    title.textContent = name;
    const address = document.createElement("code");
    address.textContent = new URL(url).host;
    const connect = document.createElement("button");
    connect.textContent = url.endsWith("/remote") ? "加入房间" : "直接观看";
    connect.onclick = () => connectRemote(url, connect);
    row.append(title, address, connect);
    $("nearby").append(row);
  }
}
$("scan").onclick = () => {
  $("search-results").hidden = false;
  $("search-help").hidden = true;
  $("scan").setAttribute("aria-expanded","true");
  slowScan = false;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { slowScan = true; }, 5000);
  $("scan").disabled = true;
  updateDevices(true).catch(showError);
  setTimeout(() => ($("scan").disabled = false), 1000);
};
$("collapse").onclick = () => {
  $("search-results").hidden = true;
  $("manual-panel").open = false;
  $("discovery-message").textContent = "";
  $("search-help").hidden = false;
  $("scan").setAttribute("aria-expanded","false");
  $("scan").focus();
};
updateDevices().catch(showError);
setInterval(() => updateDevices().catch(showError), 1500);

$("copy-room").onclick = async () => {
  await window.runtime.copy($("room-address").value);
  $("copy-room").textContent = "已复制";
  setTimeout(() => $("copy-room").textContent = "复制房间地址", 1200);
};
function openSiteDialog() {
  $("site-hint").textContent = (state?.contentOpen ? "打开后将替换当前展示。" : "") +
    (requireCode.checked ? "加入房间需要控制码。" : "开房后，同一局域网的设备可直接观看和操作网页。");
  $("site-error").textContent = "";
  $("site-dialog").showModal();
}
$("open-site").onclick = openSiteDialog;
$("cancel-site").onclick = () => $("site-dialog").close();
$("site-dialog").onclose = () => $("site-form").reset();
$("site-url").oninput = () => $("site-error").textContent = "";
$("site-form").onsubmit = async event => {
  event.preventDefault();
  const share = event.submitter === $("share-site");
  $("share-site").disabled = $("preview-site").disabled = true;
  try {
    render(await window.runtime.openSite($("site-url").value, share, requireCode.checked));
    $("site-dialog").close();
    await updateDevices();
  } catch (error) {
    $("site-error").textContent = error.message.split("Error: ").at(-1);
  } finally {
    $("share-site").disabled = $("preview-site").disabled = false;
  }
};
$("choose-site").onclick = () => { $("choose-source").close(); openSiteDialog(); };
$("cancel-source").onclick = () => $("choose-source").close();
$("choose-file").onclick = () => { $("choose-source").close(); createRoom(true); };
$("allow-control").onclick = () => createRoom(false);
async function createRoom(pickFile) {
  if (creating) return;
  creating = true;
  requireCode.disabled = $("allow-control").disabled = true;
  try {
    if (activeTarget) {
      await window.runtime.allowControl(null);
      return;
    }
    let {targets} = await window.runtime.devices();
    let target = targets.find(t => t.id === Number($("control-target").value)) || targets[0];
    if (!target) {
      if (state.content) render(await window.runtime.open());
      else if (!pickFile) { $("choose-source").showModal(); return; }
      else if (!(await importFile())) return;
      target = (await window.runtime.devices()).targets.find(t => t.content);
    }
    if (!target) throw Error("请先打开内容或观看窗口");
    await window.runtime.allowControl(target.id, requireCode.checked);
  } catch (error) { showError(error); }
  finally {
    creating = false;
    await updateDevices().catch(showError);
  }
}
