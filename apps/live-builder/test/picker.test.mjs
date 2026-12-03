/* The picker the oh-inspector plugin injects into the previewed page, run in
   linkedom with a stub parent window that records what it is sent. */

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import ohInspector from "../../../skills/live-builder/oh-inspector.mjs";

const [{ children: PICKER }] = ohInspector().transformIndexHtml();
const APP_ORIGIN = "https://canvas.test";

function loadPicker({ framed = true } = {}) {
  const { document, Event } = parseHTML(`<!doctype html><html><body>
    <section id="center" data-oh-source="src/App.tsx:12">
      <div class="hero big extra" data-oh-source="src/App.tsx:13">
        <button class="counter" data-oh-source="src/App.tsx:24">Count   is
          0</button>
      </div>
    </section>
    <footer><span id="plain">untagged</span></footer>
  </body></html>`);
  const sent = [];
  const parent = { postMessage: (message, origin) => sent.push({ message, origin }) };
  const win = new EventTarget();
  win.postMessage = parent.postMessage;
  win.parent = framed ? parent : win;
  new Function("window", "document", PICKER)(win, document);
  const fromParent = (data, { source = parent, origin = APP_ORIGIN } = {}) => {
    const event = new globalThis.Event("message");
    Object.assign(event, { data, source, origin });
    win.dispatchEvent(event);
  };
  const dispatch = (target, type, init = {}) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, init);
    target.dispatchEvent(event);
    return event;
  };
  const button = document.querySelector("button");
  button.getBoundingClientRect = () => ({ left: 10.4, top: 20.6, width: 100, height: 30.2 });
  return { win, document, sent, fromParent, dispatch, button };
}

describe("oh-inspector picker", () => {
  let page;
  beforeEach(() => {
    page = loadPicker();
  });

  it("answers a pick request from the parent, to the parent's origin only", () => {
    page.fromParent({ type: "oh-inspector:pick" });
    assert.deepEqual(page.sent, [{ message: { type: "oh-inspector:picking" }, origin: APP_ORIGIN }]);
    assert.equal(page.document.documentElement.style.cursor, "crosshair");
  });

  it("ignores requests from other windows, opaque origins and malformed data", () => {
    page.fromParent({ type: "oh-inspector:pick" }, { source: {} });
    page.fromParent({ type: "oh-inspector:pick" }, { origin: "null" });
    page.fromParent({ type: "oh-inspector:pick" }, { origin: "" });
    page.fromParent("oh-inspector:pick");
    page.fromParent(null);
    assert.deepEqual(page.sent, []);
    const event = page.dispatch(page.button, "click");
    assert.equal(event.defaultPrevented, false, "clicks pass through when not picking");
  });

  /* linkedom runs listeners in bubbling order only, so whether the app's own
     click handler is skipped is checked in a real browser by
     test/browser-smoke.mjs; here the click is default-prevented. */
  it("reports the clicked element's source, selector, text and box, and swallows the click", () => {
    page.fromParent({ type: "oh-inspector:pick" });
    page.dispatch(page.button, "mousemove");
    const overlay = page.document.documentElement.lastElementChild;
    assert.equal(overlay.textContent, "src/App.tsx:24");
    assert.equal(overlay.style.display, "block");
    const down = page.dispatch(page.button, "mousedown");
    const click = page.dispatch(page.button, "click");
    assert.equal(down.defaultPrevented, true);
    assert.equal(click.defaultPrevented, true);
    assert.deepEqual(page.sent.at(-1), {
      origin: APP_ORIGIN,
      message: {
        type: "oh-inspector:picked",
        source: "src/App.tsx:24",
        selector: "section#center > div.hero.big > button.counter",
        text: "Count is 0",
        rect: { x: 10, y: 21, width: 100, height: 30 },
      },
    });
    // Picking ends with the pick: the overlay is gone and clicks reach the app.
    assert.equal(page.document.documentElement.style.cursor, "");
    assert.ok(![...page.document.documentElement.children].includes(overlay));
    assert.equal(page.dispatch(page.button, "click").defaultPrevented, false);
    assert.equal(page.sent.length, 2);
  });

  it("keeps picking when the click is not on a tagged element", () => {
    page.fromParent({ type: "oh-inspector:pick" });
    page.dispatch(page.document.getElementById("plain"), "click");
    assert.equal(page.sent.length, 1);
    page.dispatch(page.button, "click");
    assert.equal(page.sent.at(-1).message.source, "src/App.tsx:24");
  });

  it("cancels on Escape and tells the parent", () => {
    page.fromParent({ type: "oh-inspector:pick" });
    page.dispatch(page.document, "keydown", { key: "Enter" });
    assert.equal(page.sent.length, 1);
    page.dispatch(page.document, "keydown", { key: "Escape" });
    assert.deepEqual(page.sent.at(-1), { message: { type: "oh-inspector:cancelled" }, origin: APP_ORIGIN });
    assert.equal(page.dispatch(page.button, "click").defaultPrevented, false);
  });

  it("stops when the requesting origin cancels, but not for another origin", () => {
    page.fromParent({ type: "oh-inspector:pick" });
    page.fromParent({ type: "oh-inspector:cancel" }, { origin: "https://other.test" });
    assert.equal(page.dispatch(page.button, "mousedown").defaultPrevented, true);
    page.fromParent({ type: "oh-inspector:cancel" });
    assert.equal(page.dispatch(page.button, "click").defaultPrevented, false);
    assert.equal(page.sent.length, 1, "a cancel from the parent is not echoed back");
  });

  it("does nothing in a page that is not framed", () => {
    const top = loadPicker({ framed: false });
    top.fromParent({ type: "oh-inspector:pick" }, { source: top.win });
    assert.deepEqual(top.sent, []);
    assert.equal(top.dispatch(top.button, "click").defaultPrevented, false);
  });
});
