// Keep iframe navigation inside the originating frame when a link or form would open a window.
function keepNavigationInFrame() {
  if (window === window.top) return;
  window.open = function (url) {
    if (url)
      window.location.assign(new URL(String(url), document.baseURI).href);
    return window;
  };
  const submit = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function () {
    this.target = "_self";
    return submit.call(this);
  };
  const click = HTMLElement.prototype.click;
  HTMLElement.prototype.click = function () {
    if (this.matches("a,area")) this.setAttribute("target", "_self");
    if (this.form) this.setAttribute("formtarget", "_self");
    return click.call(this);
  };
  function linkDestination(event) {
    const link = event
      .composedPath()
      .find((node) => ["a", "area"].includes(node.localName));
    if (!link) return null;
    const href =
      link.getAttribute("href") ??
      link.getAttributeNS("http://www.w3.org/1999/xlink", "href");
    if (href === null) return null;
    link.setAttribute("target", "_self");
    return new URL(href, document.baseURI).href;
  }
  document.addEventListener(
    "click",
    (event) => {
      const destination = linkDestination(event);
      if (!destination) return;
      if (event.ctrlKey || event.metaKey || event.shiftKey) {
        event.preventDefault();
        window.location.assign(destination);
      }
    },
    true,
  );
  document.addEventListener(
    "auxclick",
    (event) => {
      const destination = linkDestination(event);
      if (event.button !== 1 || !destination) return;
      event.preventDefault();
      window.location.assign(destination);
    },
    true,
  );
  document.addEventListener(
    "submit",
    (event) => {
      event.target.target = "_self";
      event.submitter?.removeAttribute("formtarget");
    },
    true,
  );
}
module.exports = { keepNavigationInFrame };
