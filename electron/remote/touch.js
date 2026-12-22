function remoteTouch(input) {
  if (!input || typeof input !== "object") return;
  const doc = document;
  const focused = doc.activeElement || doc.body;
  const scroll = (el, x, y) => {
    while (el && el !== doc.body) {
      if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) {
        el.scrollBy(x, y);
        return;
      }
      el = el.parentElement;
    }
    window.scrollBy(x, y);
  };
  if (input.kind === "key" || input.kind === "text") {
    const text = input.kind === "text";
    if (!text && !["keydown","keyup"].includes(input.event)) return;
    if (!text && !focused.dispatchEvent(new KeyboardEvent(input.event,{
      bubbles:true,cancelable:true,key:input.key,code:input.code,shiftKey:!!input.shiftKey,
      ctrlKey:!!input.ctrlKey,altKey:!!input.altKey,metaKey:!!input.metaKey,
    }))) return;
    if (!text && (input.event !== "keydown" || input.ctrlKey || input.altKey || input.metaKey)) return;
    if (focused.matches("input,textarea,[contenteditable=true]")) {
      if (text && typeof input.text === "string") doc.execCommand("insertText", false, input.text.slice(0,1000));
      else if (input.key === "Backspace") doc.execCommand("delete");
      else if (input.key === "Enter") {
        if (focused.tagName === "INPUT") focused.form?.requestSubmit();
        else doc.execCommand("insertLineBreak");
      } else if (typeof input.key === "string" && input.key.length === 1)
        doc.execCommand("insertText", false, input.key);
    } else if (input.key === "ArrowDown" || input.key === "ArrowUp")
      scroll(focused,0,input.key === "ArrowUp" ? -60 : 60);
    return;
  }
  const key = Symbol.for("unidt.display.pointer");
  let drag = window[key];
  const valid = Number.isFinite(input.x) && input.x >= 0 && input.x <= 1 &&
    Number.isFinite(input.y) && input.y >= 0 && input.y <= 1;
  const cancel = input.kind === "release" || input.event === "pointercancel" ||
    (!valid && input.event === "pointerup");
  if (!valid && !(cancel && drag)) return;
  const x = valid ? Math.min(innerWidth-1,input.x*innerWidth) : drag.x;
  const y = valid ? Math.min(innerHeight-1,input.y*innerHeight) : drag.y;
  const hit = doc.elementFromPoint(x,y);
  const opts = {clientX:x,clientY:y,bubbles:true,cancelable:true,composed:true,view:window};
  if (input.kind === "wheel" && hit && Number.isFinite(input.deltaY)) {
    const deltaY = Math.max(-2000,Math.min(2000,input.deltaY));
    if (hit.dispatchEvent(new WheelEvent("wheel",{...opts,deltaY}))) scroll(hit,0,deltaY);
    return;
  }
  const event = cancel ? "pointercancel" : input.event;
  if (!["pointerdown","pointermove","pointerup","pointercancel"].includes(event)) return;
  if (event === "pointerdown" && hit) {
    drag = window[key] = {target:hit,x,y,moved:false};
    hit.focus?.({preventScroll:true});
  }
  const target = drag?.target || hit;
  if (!target) return;
  const held = drag && !cancel && event !== "pointerup";
  const props = {...opts,buttons:held?1:0,button:0,pointerType:"mouse",pointerId:1,isPrimary:true};
  let normal = target.dispatchEvent(new PointerEvent(event, props));
  if (!cancel) normal = target.dispatchEvent(new MouseEvent(event.replace("pointer","mouse"),props)) && normal;
  if (event === "pointermove" && drag) {
    if (Math.hypot(x-drag.x,y-drag.y)>3) drag.moved = true;
    if (normal && drag.moved && getComputedStyle(target).touchAction !== "none" && target.tagName !== "CANVAS")
      scroll(target,drag.x-x,drag.y-y);
    drag.x=x; drag.y=y;
  }
  if (cancel || event === "pointerup") {
    delete window[key];
    if (!cancel && drag && !drag.moved && hit === drag.target)
      target.dispatchEvent(new MouseEvent("click",{...props,detail:1}));
  }
}
