function presentationAction(action) {
  const click = (element, missing) => {
    if (!element || element.disabled) return missing;
    element.click();
    return "已切换";
  };
  // A presentation can put its controls inside a same-origin scene frame.
  const pages = [document];
  for (const page of pages) {
    for (const frame of page.querySelectorAll("iframe")) {
      if (frame.contentDocument && frame.getClientRects().length)
        pages.push(frame.contentDocument);
    }
  }
  const find = (selector) =>
    pages.map((page) => page.querySelector(selector)).find(Boolean);
  if (action === "play" || action === "pause") {
    const control = find('[data-display-action="' + action + '"]');
    if (control) return click(control, "该操作不可用");
    const media =
      document.querySelector("video#video") ||
      pages
        .flatMap((page) => [...page.querySelectorAll("video,audio")])
        .find(
          (m) =>
            !m.paused || m.tagName === "AUDIO" || m.getClientRects().length,
        );
    if (!media) return "当前页没有可播放媒体";
    // Pausing a live WebRTC element can stall decoding on Android. Hold a
    // snapshot over the live video instead. Keep it aligned on resize/crop.
    const stage = media.closest("#stage");
    if (stage && media.id === "video" && media.srcObject) {
      const resume = document.getElementById("resume-display-stream");
      if (action === "play") {
        resume?.click();
        if (media.paused) media.play().catch(() => {});
        return "已恢复直播";
      }
      if (resume) return "已暂停";
      if (media.readyState < 2 || !media.videoWidth) return "请等待画面连接";
      const frame = document.createElement("canvas");
      frame.width = media.videoWidth;
      frame.height = media.videoHeight;
      frame.getContext("2d").drawImage(media, 0, 0);
      const align = () => {
        frame.style.cssText = media.style.cssText;
        frame.style.position = "absolute";
      };
      align();
      const observer = new MutationObserver(align);
      observer.observe(media, { attributes: true, attributeFilter: ["style"] });
      media.after(frame);
      const muted = media.muted;
      media.muted = true;
      const button = document.createElement("button");
      button.id = "resume-display-stream";
      button.textContent = "继续播放";
      button.style.cssText =
        "position:fixed;bottom:10%;left:50%;transform:translateX(-50%);z-index:5";
      // Do not send taps on a frozen image to the underlying presentation.
      stage.style.pointerEvents = "none";
      stage.after(button);
      button.onclick = () => {
        observer.disconnect();
        frame.remove();
        button.remove();
        stage.style.pointerEvents = "";
        media.muted = muted;
      };
      return "已暂停";
    }
    if (action === "pause") {
      media.pause();
      return "已暂停";
    }
    media.play().catch(() => {});
    return "已请求播放";
  }
  if (["left", "full", "right"].includes(action)) {
    const select = document.getElementById("view-mode");
    if (!select?.querySelector('option[value="' + action + '"]'))
      return "请先进入观看页";
    select.value = action;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return "已切换显示范围";
  }
  if (action === "watch")
    return click(
      document.querySelector("#rooms .room button:enabled"),
      "暂无就绪的展示",
    );
  if (action === "home")
    return click(document.getElementById("return-home"), "当前页没有观看大厅");
  if (action === "next" || action === "previous") {
    const next = action === "next";
    const rel = next ? "next" : "prev";
    const link = find(
      '[data-display-action="' +
        action +
        '"],[rel~="' +
        rel +
        '"]:is(a,button)',
    );
    if (link) return click(link, "该页不可用");
    if (document.scrollingElement?.scrollHeight > innerHeight + 1) {
      window.scrollBy({
        top: innerHeight * (next ? 0.9 : -0.9),
        behavior: "smooth",
      });
      return "已请求翻页";
    }
    return "当前页面没有翻页入口";
  }
  return "不支持此操作";
}
