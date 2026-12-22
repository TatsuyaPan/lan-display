// One attempt owns the socket, HTTP negotiation and peer callbacks. Aborting it
// invalidates every async continuation before any replacement is started.
export function recovery({ start, reset, notify }) {
  let attempt, timer, deadline;
  let failures = 0;
  let stopped = false;

  function clear() {
    clearTimeout(timer);
    clearTimeout(deadline);
    timer = deadline = null;
    attempt?.abort();
    attempt = null;
    reset();
  }
  function watch(ms = 15000) {
    if (!attempt) return;
    clearTimeout(deadline);
    deadline = setTimeout(retry, ms);
  }
  function ready() {
    if (!attempt) return;
    clearTimeout(deadline);
    failures = 0;
  }
  function retry() {
    if (stopped || timer) return;
    clear();
    const wait = Math.min(12000, 700 * 2 ** Math.min(failures++, 5)) + Math.random() * 300;
    notify("连接中断，" + Math.ceil(wait / 1000) + " 秒后自动重连");
    timer = setTimeout(run, wait);
  }
  function run() {
    if (stopped || attempt) return;
    clearTimeout(timer);
    timer = null;
    if (failures) notify("正在重新连接…");
    attempt = new AbortController();
    const {signal} = attempt;
    watch();
    try {
      Promise.resolve(start(signal)).catch(() => { if (!signal.aborted) retry(); });
    } catch { retry(); }
  }
  function stop(reason) {
    stopped = true;
    clear();
    if (reason) notify(reason, true);
  }
  function resume() {
    if (timer && !document.hidden) run();
  }
  window.addEventListener("online", resume);
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("pagehide", () => clear());
  window.addEventListener("pageshow", e => { if (e.persisted) run(); });
  return {run, retry, ready, watch, stop};
}

// Both ends check liveness: a lost Wi-Fi route may never deliver a close event.
export function signalSocket(signal, recovery, { join, receive }) {
  const ws = new WebSocket(`ws://${location.host}/signal`);
  let lastReply = Date.now();
  const heartbeat = setInterval(() => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (Date.now() - lastReply > 15000) return recovery.retry();
    ws.send(JSON.stringify({type:"ping"}));
  }, 5000);
  signal.addEventListener("abort", () => {
    clearInterval(heartbeat);
    ws.close();
  }, {once:true});
  ws.onopen = () => {
    if (!signal.aborted && join) ws.send(JSON.stringify(join));
  };
  ws.onmessage = async event => {
    if (signal.aborted) return;
    lastReply = Date.now();
    try {
      const data = JSON.parse(event.data);
      if (data.type === "pong") return;
      if (data.type === "server-moved")
        return recovery.stop(`主机端口已切换到 ${data.port}。请用管理窗口中的新局域网地址重新打开。`);
      if (data.type === "room-closed") return recovery.stop("房间已关闭");
      await receive(data);
    } catch {
      if (!signal.aborted) recovery.retry();
    }
  };
  ws.onclose = event => {
    if (signal.aborted) return;
    if (event.reason === "room changed") return recovery.stop("房间已关闭或验证方式已更改，请重新加入");
    if (event.code === 1012 && event.reason === "service port changed")
      return recovery.stop("服务端口已更改，请使用新地址加入");
    recovery.retry();
  };
  return ws;
}
