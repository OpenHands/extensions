/* Tests run against the BUILT bundle (the manifest entrypoint), so they also
   cover the build. The DOM is linkedom; the frame's window is a stub whose
   postMessage records what the App sends to the preview.

   Run: npm test  (after npm run build)
*/

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { fileURLToPath } from "node:url";
import { parseHTML } from "linkedom";

const here = dirname(fileURLToPath(import.meta.url));
const MANIFEST = JSON.parse(readFileSync(join(here, "..", "canvas-extension.json"), "utf8"));
const BUNDLE = join(here, "..", MANIFEST.entrypoint);
const CANVAS_ORIGIN = "http://canvas.test";
const WORKER_URL = "https://work-1-abc.runtime.test/";

const { document, Event: DomEvent } = parseHTML("<!doctype html><html><head></head><body></body></html>");
globalThis.document = document;
const canvasWindow = new EventTarget();
canvasWindow.location = { origin: CANVAS_ORIGIN };
globalThis.window = canvasWindow;
// The window's "message" listeners, so tests can check that disposal removes them.
const messageListeners = new Set();
const addListener = canvasWindow.addEventListener.bind(canvasWindow);
const removeListener = canvasWindow.removeEventListener.bind(canvasWindow);
canvasWindow.addEventListener = (type, listener, options) => {
  if (type === "message") messageListeners.add(listener);
  addListener(type, listener, options);
};
canvasWindow.removeEventListener = (type, listener, options) => {
  if (type === "message") messageListeners.delete(listener);
  removeListener(type, listener, options);
};

const { activate } = await import(BUNDLE);

function makeHost({ previews = async () => [], send = async () => {}, conversation, panels = true } = {}) {
  const pages = new Map();
  const panelsById = new Map();
  const calls = { previews: [], send: [] };
  const host = {
    apiVersion: "1",
    extension: { name: "live-builder", version: MANIFEST.version, resolvedRef: "test" },
    backend: { id: "test", kind: "cloud", orgId: null },
    registerPage(id, mount) {
      assert.ok(!pages.has(id), `${id} registered twice`);
      pages.set(id, mount);
      return () => pages.delete(id);
    },
    navigate() {},
    agentServer: { request: async () => ({}) },
    conversation: conversation === undefined
      ? {
          getPreviewUrls: (id) => {
            calls.previews.push(id);
            return previews(id);
          },
          send: (id, text) => {
            calls.send.push([id, text]);
            return send(id, text);
          },
        }
      : conversation,
  };
  if (panels) {
    host.registerConversationPanel = (panel) => {
      assert.ok(!panelsById.has(panel.id), `${panel.id} registered twice`);
      panelsById.set(panel.id, panel);
      return () => panelsById.delete(panel.id);
    };
  }
  return { host, pages, panels: panelsById, calls };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const q = (container, selector) => container.querySelector(selector);
const text = (container, selector) => q(container, selector).textContent;
const buttonNamed = (container, name) =>
  [...container.querySelectorAll("button")].find((button) => button.textContent === name);

function submit(form) {
  form.dispatchEvent(new DomEvent("submit", { cancelable: true }));
}

const mounted = new Set();

/** Mounts the panel and waits for the preview URL to be resolved. */
async function mountPanel(options = {}, conversationId = "conv-1") {
  const fixture = makeHost(options);
  const dispose = activate(fixture.host);
  const container = document.createElement("div");
  const disposePanel = fixture.panels.get("live-builder").mount({ container, conversationId });
  mounted.add(disposePanel);
  const unmount = () => {
    mounted.delete(disposePanel);
    disposePanel();
  };
  await tick();
  const frame = q(container, "iframe");
  const posted = [];
  const frameWindow = { postMessage: (message, origin) => posted.push({ message, origin }) };
  Object.defineProperty(frame, "contentWindow", { value: frameWindow, configurable: true });
  const fromFrame = (data, { source = frameWindow, origin = frame.src && new URL(frame.src).origin } = {}) => {
    const event = new Event("message");
    Object.assign(event, { data, source, origin });
    canvasWindow.dispatchEvent(event);
  };
  return { ...fixture, dispose, container, unmount, frame, frameWindow, posted, fromFrame };
}

async function pickElement(panel, source = "src/App.tsx:24", selector = "section#center > button.counter") {
  buttonNamed(panel.container, "Pick").click();
  panel.fromFrame({ type: "oh-inspector:picking" });
  panel.fromFrame({ type: "oh-inspector:picked", source, selector, text: "Count is 0", rect: {} });
}

function requestBox(container) {
  return { form: q(container, "form.live-builder-app__request"), input: q(container, "textarea") };
}

describe("live-builder bundle", () => {
  it("is one self-contained ESM file", () => {
    const source = readFileSync(BUNDLE, "utf8");
    assert.doesNotMatch(source, /\bfrom\s*["'](?:\.?\.?\/|[A-Za-z@])/);
    assert.doesNotMatch(source, /\bimport\s*\(/);
    assert.doesNotMatch(source, /\brequire\s*\(/);
  });

  it("rejects an unsupported host API", () => {
    const { host } = makeHost();
    assert.throws(() => activate({ ...host, apiVersion: "2" }), /host API 1/);
  });

  it("registers the declared page and the panel, and unregisters both", () => {
    const { host, pages, panels } = makeHost();
    const dispose = activate(host);
    assert.deepEqual([...pages.keys()], MANIFEST.contributes.pages.map((page) => page.id));
    assert.deepEqual([...panels.keys()], ["live-builder"]);
    assert.equal(panels.get("live-builder").title, "Live Builder");
    dispose();
    assert.equal(pages.size + panels.size, 0);
  });
});

describe("older Agent Canvas", () => {
  it("without conversation panels, registers only the page and says to update", () => {
    const { host, pages } = makeHost({ panels: false });
    activate(host);
    const container = document.createElement("div");
    const cleanup = pages.get("live-builder")({ container, path: "", navigate() {} });
    assert.match(text(container, '[role="alert"]'), /cannot show App panels beside the chat/);
    cleanup();
    assert.equal(container.childElementCount, 0);
  });

  it("with panels, points to the tab beside the chat", () => {
    const { host, pages } = makeHost();
    activate(host);
    const container = document.createElement("div");
    pages.get("live-builder")({ container, path: "", navigate() {} });
    assert.equal(q(container, '[role="alert"]'), null);
    assert.match(container.textContent, /choose the Live Builder tab/);
  });

  it("without host.conversation, the panel explains and cleans up", () => {
    const { host, panels } = makeHost({ conversation: null });
    activate(host);
    const container = document.createElement("div");
    const cleanup = panels.get("live-builder").mount({ container, conversationId: "c" });
    assert.match(text(container, '[role="alert"]'), /Update Agent Canvas to use Live Builder/);
    assert.equal(q(container, "iframe"), null);
    cleanup();
    assert.equal(container.childElementCount, 0);
  });
});

describe("live-builder panel", () => {
  beforeEach(() => mock.timers.reset());
  afterEach(() => {
    for (const unmount of mounted) unmount();
    mounted.clear();
  });

  it("frames the conversation's WORKER_1 URL in a sandboxed frame", async () => {
    const panel = await mountPanel({
      previews: async () => [
        { name: "WORKER_2", url: "https://work-2-abc.runtime.test/" },
        { name: "WORKER_1", url: WORKER_URL },
      ],
    });
    assert.deepEqual(panel.calls.previews, ["conv-1"]);
    assert.equal(panel.frame.src, WORKER_URL);
    assert.equal(panel.frame.getAttribute("sandbox"), "allow-forms allow-modals allow-popups allow-same-origin allow-scripts");
    assert.equal(panel.frame.hasAttribute("srcdoc"), false);
    assert.equal(q(panel.container, 'input[type="url"]').value, WORKER_URL);
    assert.equal(buttonNamed(panel.container, "Pick").disabled, false);
    assert.equal(text(panel.container, '[role="status"]'), "");
  });

  it("falls back to localhost:12000 on a local Agent Server", async () => {
    const panel = await mountPanel({ previews: async () => [] });
    assert.equal(panel.frame.src, "http://localhost:12000/");
    assert.match(text(panel.container, '[role="status"]'), /No preview URL from the sandbox/);
  });

  it("falls back and says why when the preview URLs cannot be read", async () => {
    const panel = await mountPanel({ previews: async () => { throw new Error("sandbox is paused"); } });
    assert.equal(panel.frame.src, "http://localhost:12000/");
    assert.match(text(panel.container, '[role="status"]'), /sandbox is paused/);
  });

  it("opens a user-entered http(s) URL and rejects other schemes and Canvas's own origin", async () => {
    const panel = await mountPanel();
    const input = q(panel.container, 'input[type="url"]');
    const form = q(panel.container, "form.live-builder-app__url");
    for (const [value, error] of [
      ["javascript:alert(1)", /must start with http/],
      ["data:text/html,<p>x</p>", /must start with http/],
      ["not a url", /Enter a full preview URL/],
      [`${CANVAS_ORIGIN}/conversations`, /different origin than Agent Canvas/],
    ]) {
      input.value = value;
      submit(form);
      assert.match(text(panel.container, '[role="alert"]'), error, value);
      assert.equal(panel.frame.src, "http://localhost:12000/", value);
    }
    input.value = "http://127.0.0.1:5173/app";
    submit(form);
    assert.equal(panel.frame.src, "http://127.0.0.1:5173/app");
    assert.equal(text(panel.container, '[role="alert"]'), "");
  });

  it("switches the preview width", async () => {
    const panel = await mountPanel();
    assert.equal(panel.frame.style.width, "100%");
    for (const width of ["375", "768", "1280"]) {
      buttonNamed(panel.container, width).click();
      assert.equal(panel.frame.style.width, `${width}px`);
      assert.equal(buttonNamed(panel.container, width).getAttribute("aria-pressed"), "true");
      assert.equal(buttonNamed(panel.container, "Fit").getAttribute("aria-pressed"), "false");
    }
    buttonNamed(panel.container, "Fit").click();
    assert.equal(panel.frame.style.width, "100%");
  });

  it("picks an element and sends the request with its source location", async () => {
    const panel = await mountPanel({ previews: async () => [{ name: "WORKER_1", url: WORKER_URL }] });
    buttonNamed(panel.container, "Pick").click();
    assert.deepEqual(panel.posted, [{ message: { type: "oh-inspector:pick" }, origin: "https://work-1-abc.runtime.test" }]);
    assert.ok(buttonNamed(panel.container, "Cancel"));
    panel.fromFrame({ type: "oh-inspector:picking" });
    panel.fromFrame({
      type: "oh-inspector:picked",
      source: "src/App.tsx:24",
      selector: "section#center > button.counter",
      text: "Count is 0",
      rect: { x: 1, y: 2, width: 3, height: 4 },
    });
    assert.equal(text(panel.container, "code"), "src/App.tsx:24 · section#center > button.counter");
    assert.ok(buttonNamed(panel.container, "Pick"));
    const { form, input } = requestBox(panel.container);
    input.value = "  make this a pill ";
    submit(form);
    await tick();
    assert.deepEqual(panel.calls.send, [[
      "conv-1",
      "Live Builder: In src/App.tsx:24 (section#center > button.counter): make this a pill",
    ]]);
    assert.equal(input.value, "");
    assert.equal(text(panel.container, "code"), "Pick an element in the preview.");
    assert.match(text(panel.container, '[role="status"]'), /Sent/);
  });

  it("ignores messages from other windows, other origins, and when not picking", async () => {
    const panel = await mountPanel({ previews: async () => [{ name: "WORKER_1", url: WORKER_URL }] });
    const picked = { type: "oh-inspector:picked", source: "src/Evil.tsx:1", selector: "a" };
    panel.fromFrame(picked);
    assert.equal(text(panel.container, "code"), "Pick an element in the preview.");
    buttonNamed(panel.container, "Pick").click();
    panel.fromFrame(picked, { source: { postMessage() {} } });
    panel.fromFrame(picked, { origin: "https://evil.test" });
    panel.fromFrame(picked, { source: canvasWindow, origin: CANVAS_ORIGIN });
    panel.fromFrame("oh-inspector:picked");
    assert.equal(text(panel.container, "code"), "Pick an element in the preview.");
    assert.ok(buttonNamed(panel.container, "Cancel"), "still picking");
  });

  it("rejects a picked element without a valid source location", async () => {
    const panel = await mountPanel();
    for (const source of [undefined, "", "src/App.tsx", "src/App.tsx:abc", " a.tsx:1", "a\nb.tsx:1", "a\tb.tsx:1", `${"a".repeat(600)}:1`]) {
      buttonNamed(panel.container, "Pick").click();
      panel.fromFrame({ type: "oh-inspector:picked", source, selector: "div" });
      assert.match(text(panel.container, '[role="alert"]'), /without a valid source location/, String(source));
      assert.equal(text(panel.container, "code"), "Pick an element in the preview.");
    }
  });

  it("accepts a source path with spaces", async () => {
    const panel = await mountPanel();
    await pickElement(panel, "src/Price Card.tsx:3", "div.price");
    assert.equal(text(panel.container, '[role="alert"]'), "");
    assert.equal(text(panel.container, "code"), "src/Price Card.tsx:3 · div.price");
  });

  it("cancels picking from the button and on Escape in the preview", async () => {
    const panel = await mountPanel();
    buttonNamed(panel.container, "Pick").click();
    buttonNamed(panel.container, "Cancel").click();
    assert.deepEqual(panel.posted.map(({ message }) => message.type), ["oh-inspector:pick", "oh-inspector:cancel"]);
    assert.ok(buttonNamed(panel.container, "Pick"));
    buttonNamed(panel.container, "Pick").click();
    panel.fromFrame({ type: "oh-inspector:cancelled" });
    assert.ok(buttonNamed(panel.container, "Pick"));
    assert.equal(panel.posted.length, 3, "the preview cancelled itself");
  });

  it("cancels picking on Escape in the panel", async () => {
    const panel = await mountPanel();
    const pick = buttonNamed(panel.container, "Pick");
    const escape = () => {
      const event = new DomEvent("keydown", { bubbles: true });
      event.key = "Escape";
      pick.dispatchEvent(event);
    };
    escape();
    assert.equal(panel.posted.length, 0, "nothing to cancel");
    pick.click();
    escape();
    assert.deepEqual(panel.posted.map(({ message }) => message.type), ["oh-inspector:pick", "oh-inspector:cancel"]);
    assert.ok(buttonNamed(panel.container, "Pick"));
  });

  it("says how to add the inspector when the preview does not answer", async () => {
    const panel = await mountPanel();
    mock.timers.enable({ apis: ["setTimeout"] });
    buttonNamed(panel.container, "Pick").click();
    mock.timers.tick(2000);
    assert.match(text(panel.container, '[role="alert"]'), /did not answer.*live-builder skill/);
    assert.ok(buttonNamed(panel.container, "Pick"));
  });

  it("keeps picking once the inspector answers", async () => {
    const panel = await mountPanel();
    mock.timers.enable({ apis: ["setTimeout"] });
    buttonNamed(panel.container, "Pick").click();
    panel.fromFrame({ type: "oh-inspector:picking" });
    mock.timers.tick(5000);
    assert.equal(text(panel.container, '[role="alert"]'), "");
    assert.ok(buttonNamed(panel.container, "Cancel"));
  });

  it("stops picking when the preview reloads", async () => {
    const panel = await mountPanel();
    buttonNamed(panel.container, "Pick").click();
    panel.frame.dispatchEvent(new DomEvent("load"));
    assert.ok(buttonNamed(panel.container, "Pick"));
  });

  it("requires a picked element and a request before sending", async () => {
    const panel = await mountPanel();
    const { form, input } = requestBox(panel.container);
    input.value = "make this a pill";
    submit(form);
    assert.match(text(panel.container, '[role="alert"]'), /Pick an element/);
    await pickElement(panel);
    input.value = "   ";
    submit(form);
    assert.match(text(panel.container, '[role="alert"]'), /Describe the change/);
    await tick();
    assert.deepEqual(panel.calls.send, []);
  });

  it("shows a rejected send and keeps the request to retry", async () => {
    let fail = true;
    const panel = await mountPanel({
      send: async () => {
        if (fail) throw new Error('Conversation "conv-1" is read-only: its sandbox is gone.');
      },
    });
    await pickElement(panel);
    const { form, input } = requestBox(panel.container);
    input.value = "make this a pill";
    submit(form);
    await tick();
    assert.match(text(panel.container, '[role="alert"]'), /Could not send the request: .*sandbox is gone/);
    assert.equal(input.value, "make this a pill");
    assert.match(text(panel.container, "code"), /src\/App.tsx:24/);
    assert.equal(buttonNamed(panel.container, "Send").disabled, false);
    fail = false;
    submit(form);
    await tick();
    assert.equal(panel.calls.send.length, 2);
    assert.equal(text(panel.container, '[role="alert"]'), "");
  });

  it("sends once when submitted twice while the first send is pending", async () => {
    let release;
    const panel = await mountPanel({ send: () => new Promise((resolve) => { release = resolve; }) });
    await pickElement(panel);
    const { form, input } = requestBox(panel.container);
    input.value = "make this a pill";
    submit(form);
    submit(form);
    assert.equal(buttonNamed(panel.container, "Send").disabled, true);
    release();
    await tick();
    assert.equal(panel.calls.send.length, 1);
    assert.equal(buttonNamed(panel.container, "Send").disabled, false);
  });

  it("starts fresh for another conversation and ignores the old one after disposal", async () => {
    let resolveLate;
    const first = await mountPanel({
      previews: () => new Promise((resolve) => { resolveLate = resolve; }),
    });
    assert.equal(first.frame.src, "", "preview not resolved yet");
    first.unmount();
    assert.equal(first.container.childElementCount, 0);
    resolveLate([{ name: "WORKER_1", url: WORKER_URL }]);
    await tick();
    assert.equal(first.container.childElementCount, 0);
    assert.equal(first.frame.src, "", "a preview URL resolved after disposal is not opened");
    assert.equal(text(first.frame.parentElement.parentElement, '[role="status"]'), "Looking for the conversation's preview…");
    first.fromFrame({ type: "oh-inspector:picked", source: "src/App.tsx:1" });

    const second = await mountPanel({}, "conv-2");
    assert.deepEqual(second.calls.previews, ["conv-2"]);
    await pickElement(second);
    second.unmount();
    const third = await mountPanel({}, "conv-3");
    assert.equal(text(third.container, "code"), "Pick an element in the preview.");
    assert.equal(requestBox(third.container).input.value, "");
  });

  it("removes its message listener on disposal", async () => {
    const before = messageListeners.size;
    const panel = await mountPanel({ previews: async () => [{ name: "WORKER_1", url: WORKER_URL }] });
    assert.equal(messageListeners.size, before + 1);
    panel.unmount();
    assert.equal(messageListeners.size, before);
  });

  it("cancels an open pick on disposal and ignores a send that settles afterwards", async () => {
    let release;
    const panel = await mountPanel({ send: () => new Promise((resolve) => { release = resolve; }) });
    await pickElement(panel);
    const { form, input } = requestBox(panel.container);
    input.value = "make this a pill";
    submit(form);
    buttonNamed(panel.container, "Pick").click();
    panel.unmount();
    assert.deepEqual(panel.posted.at(-1).message, { type: "oh-inspector:cancel" });
    release();
    await tick();
    assert.equal(panel.container.childElementCount, 0);
  });
});
