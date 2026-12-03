/* Unit tests for the Game Studio App against a fake Canvas host.

   Run: npm test
*/

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { parseHTML } from "linkedom";

const here = dirname(fileURLToPath(import.meta.url));
const MANIFEST = JSON.parse(readFileSync(join(here, "..", "canvas-extension.json"), "utf8"));
const { document, Event } = parseHTML("<!doctype html><html><head></head><body></body></html>");
globalThis.document = document;

const { activate } = await import(join(here, "..", MANIFEST.entrypoint));

const CONVERSATION = "conv-1";
const WORKER_1 = "https://work-1-abc.example.test/";

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A Canvas host. `conversation: null` models a Canvas without host.conversation. */
function makeHost({
  kind = "cloud",
  panels = true,
  previews = async () => [{ name: "WORKER_1", url: WORKER_1 }],
  send = async () => {},
  conversation = { getPreviewUrls: previews, send },
} = {}) {
  const pages = new Map();
  const conversationPanels = new Map();
  const calls = { previews: [], send: [] };
  const host = {
    apiVersion: "1",
    extension: { name: "game-studio", version: MANIFEST.version, resolvedRef: "test" },
    backend: { id: "backend", kind, orgId: null },
    registerPage(id, mount) {
      assert.ok(!pages.has(id), `${id} registered twice`);
      pages.set(id, mount);
      return () => pages.delete(id);
    },
    navigate() {},
    agentServer: { request: async () => ({}) },
  };
  if (panels) {
    host.registerConversationPanel = (panel) => {
      assert.ok(!conversationPanels.has(panel.id), `${panel.id} registered twice`);
      conversationPanels.set(panel.id, panel);
      return () => conversationPanels.delete(panel.id);
    };
  }
  if (conversation) {
    host.conversation = {
      getPreviewUrls: conversation.getPreviewUrls && ((id) => {
        calls.previews.push(id);
        return conversation.getPreviewUrls(id);
      }),
      send: conversation.send && ((id, text) => {
        calls.send.push([id, text]);
        return conversation.send(id, text);
      }),
    };
  }
  return { host, pages, conversationPanels, calls };
}

async function mountPanel(options = {}, conversationId = CONVERSATION) {
  const fake = makeHost(options);
  const dispose = activate(fake.host);
  const container = document.createElement("div");
  const cleanup = fake.conversationPanels.get("game").mount({ container, conversationId });
  await settle();
  return { ...fake, dispose, container, cleanup, ui: ui(container) };
}

function ui(container) {
  const q = (selector) => container.querySelector(selector);
  const button = (label) => [...container.querySelectorAll("button")].find((node) => node.textContent === label);
  return {
    frame: () => q("iframe"),
    note: () => q(".note").textContent,
    status: () => q(".status")?.textContent,
    button,
    click: (label) => button(label).dispatchEvent(new Event("click")),
    urlInput: () => q("input[name=url]"),
    feedbackInput: () => q("input[name=feedback]"),
    submitUrl(value) {
      q("input[name=url]").value = value;
      q("input[name=url]").parentNode.dispatchEvent(new Event("submit", { cancelable: true }));
    },
    submitFeedback(value) {
      if (value !== undefined) q("input[name=feedback]").value = value;
      q("input[name=feedback]").parentNode.dispatchEvent(new Event("submit", { cancelable: true }));
    },
  };
}

afterEach(() => {
  delete globalThis.location;
});

describe("activation", () => {
  it("registers the declared page and the Game panel, and disposes both", () => {
    const { host, pages, conversationPanels } = makeHost();
    const dispose = activate(host);
    assert.deepEqual([...pages.keys()], MANIFEST.contributes.pages.map((page) => page.id));
    assert.deepEqual([...conversationPanels.values()].map(({ id, title }) => ({ id, title })), [{ id: "game", title: "Game" }]);
    dispose();
    assert.equal(pages.size, 0);
    assert.equal(conversationPanels.size, 0);
  });

  it("rejects an unsupported host API", () => {
    const { host } = makeHost();
    assert.throws(() => activate({ ...host, apiVersion: "2" }), /host API 1/);
  });

  it("registers only the page on a Canvas without conversation panels", async (t) => {
    const info = t.mock.method(console, "info", () => {});
    const { host, pages } = makeHost({ panels: false, kind: "local", conversation: null });
    activate(host);
    assert.deepEqual([...pages.keys()], ["studio"]);
    assert.match(info.mock.calls[0].arguments[0], /no conversation panels/);

    const container = document.createElement("div");
    pages.get("studio")({ container, path: "", navigate() {} });
    await settle();
    assert.equal(ui(container).frame().getAttribute("src"), "http://localhost:12000/");
    assert.equal(container.querySelector("input[name=feedback]"), null);
  });
});

describe("preview URL", () => {
  it("shows the conversation's WORKER_1 URL in a sandboxed frame", async () => {
    const { ui: view, calls } = await mountPanel({
      previews: async () => [{ name: "WORKER_2", url: "https://work-2.example.test/" }, { name: "WORKER_1", url: WORKER_1 }],
    });
    assert.deepEqual(calls.previews, [CONVERSATION]);
    const frame = view.frame();
    assert.equal(frame.getAttribute("src"), WORKER_1);
    assert.equal(frame.hasAttribute("srcdoc"), false);
    assert.doesNotMatch(frame.getAttribute("sandbox"), /allow-top-navigation|allow-popups/);
    assert.match(view.note(), /WORKER_1/);
    assert.equal(view.urlInput().value, WORKER_1);
  });

  it("falls back to localhost:12000 on a local backend with no preview URLs", async () => {
    const { ui: view } = await mountPanel({ kind: "local", previews: async () => [] });
    assert.equal(view.frame().getAttribute("src"), "http://localhost:12000/");
    assert.match(view.note(), /Local Agent Server/);
  });

  it("falls back to localhost:12000 on a Canvas without host.conversation", async () => {
    const { ui: view } = await mountPanel({ kind: "local", conversation: null });
    assert.equal(view.frame().getAttribute("src"), "http://localhost:12000/");
  });

  it("shows an empty state with Retry on Cloud until WORKER_1 exists", async () => {
    let previews = [];
    const { ui: view, calls } = await mountPanel({ previews: async () => previews });
    assert.equal(view.frame()?.getAttribute("src"), undefined);
    assert.match(view.note(), /No preview URL yet/);
    for (const label of ["Play", "Restart", "Fullscreen"]) assert.equal(view.button(label).disabled, true);

    previews = [{ name: "WORKER_1", url: WORKER_1 }];
    view.click("Retry");
    await settle();
    assert.equal(calls.previews.length, 2);
    assert.equal(view.frame().getAttribute("src"), WORKER_1);
    assert.equal(view.button("Play").disabled, false);
  });

  it("reports a rejected preview lookup on Cloud and keeps Retry", async () => {
    const { ui: view } = await mountPanel({
      previews: async () => {
        throw new Error("Conversation sandbox is still starting.");
      },
    });
    assert.equal(view.frame()?.getAttribute("src"), undefined);
    assert.match(view.note(), /Could not read .*still starting/);
    assert.ok(view.button("Retry"));
  });

  it("reports a rejected preview lookup on a local backend and still falls back", async () => {
    const { ui: view } = await mountPanel({
      kind: "local",
      previews: async () => {
        throw new Error("Conversation not found");
      },
    });
    assert.match(view.note(), /Conversation not found/);
    assert.equal(view.frame().getAttribute("src"), "http://localhost:12000/");
  });

  it("never frames a WORKER_1 URL that is not http(s)", async () => {
    const { ui: view } = await mountPanel({ previews: async () => [{ name: "WORKER_1", url: "javascript:alert(1)" }] });
    assert.equal(view.frame()?.getAttribute("src"), undefined);
    assert.match(view.note(), /unusable URL/);
  });

  it("uses a URL the user enters, keeps it for that conversation, and resets on empty", async () => {
    const fake = makeHost({ kind: "local", previews: async () => [] });
    activate(fake.host);
    const mount = (conversationId) => {
      const container = document.createElement("div");
      const cleanup = fake.conversationPanels.get("game").mount({ container, conversationId });
      return { cleanup, view: ui(container) };
    };

    const first = mount(CONVERSATION);
    await settle();
    first.view.submitUrl("http://127.0.0.1:8080/game/");
    await settle();
    assert.equal(first.view.frame().getAttribute("src"), "http://127.0.0.1:8080/game/");
    assert.match(first.view.note(), /URL you entered/);
    first.cleanup();

    const again = mount(CONVERSATION);
    await settle();
    assert.equal(again.view.frame().getAttribute("src"), "http://127.0.0.1:8080/game/");
    const other = mount("conv-2");
    await settle();
    assert.equal(other.view.frame().getAttribute("src"), "http://localhost:12000/");

    again.view.submitUrl("");
    await settle();
    assert.equal(again.view.frame().getAttribute("src"), "http://localhost:12000/");
  });

  for (const url of ["javascript:alert(1)", "data:text/html,<script>1</script>", "file:///etc/passwd", "not a url"]) {
    it(`rejects the user URL ${url}`, async () => {
      const { ui: view } = await mountPanel();
      view.submitUrl(url);
      await settle();
      assert.equal(view.frame().getAttribute("src"), WORKER_1);
      assert.equal(view.frame().hasAttribute("srcdoc"), false);
      assert.match(view.note(), /Only http and https|full URL/);
    });
  }

  it("keeps a URL the user entered while a slow WORKER_1 lookup was pending", async () => {
    const lookup = deferred();
    const { ui: view } = await mountPanel({ previews: () => lookup.promise });
    assert.match(view.note(), /Looking for the game/);
    view.submitUrl("http://127.0.0.1:8080/game/");
    await settle();
    assert.equal(view.frame().getAttribute("src"), "http://127.0.0.1:8080/game/");
    lookup.resolve([{ name: "WORKER_1", url: WORKER_1 }]);
    await settle();
    assert.equal(view.frame().getAttribute("src"), "http://127.0.0.1:8080/game/");
    assert.equal(view.urlInput().value, "http://127.0.0.1:8080/game/");
    assert.match(view.note(), /URL you entered/);
  });

  it("does not frame the local default when Agent Canvas itself runs there", async () => {
    globalThis.location = { origin: "http://localhost:12000" };
    const { ui: view } = await mountPanel({ kind: "local", previews: async () => [] });
    assert.equal(view.frame()?.getAttribute("src"), undefined);
    assert.match(view.note(), /Agent Canvas itself/);
  });

  it("rejects a user URL on Canvas's own origin", async () => {
    globalThis.location = { origin: "https://canvas.example.test" };
    const { ui: view } = await mountPanel();
    view.submitUrl("https://canvas.example.test/settings");
    await settle();
    assert.equal(view.frame().getAttribute("src"), WORKER_1);
    assert.match(view.note(), /Agent Canvas itself/);
  });
});

describe("player controls", () => {
  it("Restart replaces the frame with a fresh one on the same URL and focuses it", async (t) => {
    const { ui: view } = await mountPanel();
    const before = view.frame();
    const focus = t.mock.method(Object.getPrototypeOf(before), "focus", function focus() {});
    view.click("Restart");
    const after = view.frame();
    assert.ok(after !== before, "Restart should create a new frame");
    assert.equal(after.getAttribute("src"), WORKER_1);
    assert.equal(focus.mock.calls.length, 1);
    assert.ok(focus.mock.calls[0].this === after, "Restart should focus the new frame");
  });

  it("Play focuses the loaded frame without reloading it", async () => {
    const { ui: view } = await mountPanel();
    const frame = view.frame();
    let focused = 0;
    frame.focus = () => focused++;
    view.click("Play");
    assert.ok(view.frame() === frame, "Play should not reload the frame");
    assert.equal(focused, 1);
  });

  it("Fullscreen targets the frame container and reports a refusal", async () => {
    const { ui: view, container } = await mountPanel();
    const stage = container.querySelector(".stage");
    let target = null;
    stage.requestFullscreen = function requestFullscreen() {
      target = this;
      return Promise.reject(new Error("Permissions check failed"));
    };
    view.click("Fullscreen");
    await settle();
    assert.ok(target === stage, "Fullscreen should target the frame container");
    assert.match(view.note(), /Fullscreen failed: Permissions check failed/);
  });

  it("Fullscreen explains when the browser has no Fullscreen API", async () => {
    const { ui: view } = await mountPanel();
    view.click("Fullscreen");
    assert.match(view.note(), /not available/);
  });
});

describe("Send feedback", () => {
  it("sends prefixed feedback, disables the form while sending, and clears on success", async () => {
    const pending = deferred();
    const { ui: view, calls } = await mountPanel({ send: () => pending.promise });
    view.submitFeedback("  make the ship faster  ");
    assert.deepEqual(calls.send, [[CONVERSATION, "Game feedback from the Game tab:\n\nmake the ship faster"]]);
    assert.equal(view.button("Send feedback").disabled, true);
    assert.equal(view.feedbackInput().disabled, true);
    assert.match(view.status(), /Sending/);

    pending.resolve();
    await settle();
    assert.equal(view.feedbackInput().value, "");
    assert.equal(view.button("Send feedback").disabled, false);
    assert.match(view.status(), /Sent/);
  });

  it("keeps the text and shows the error when the host rejects", async () => {
    const { ui: view } = await mountPanel({
      send: async () => {
        throw new Error('Conversation "conv-1" is read-only: its sandbox is gone.');
      },
    });
    view.submitFeedback("add a boss");
    await settle();
    assert.equal(view.feedbackInput().value, "add a boss");
    assert.equal(view.button("Send feedback").disabled, false);
    assert.match(view.status(), /Could not send: .*read-only/);
  });

  it("does not send empty feedback", async () => {
    const { ui: view, calls } = await mountPanel();
    view.submitFeedback("   ");
    await settle();
    assert.equal(calls.send.length, 0);
    assert.match(view.status(), /Describe what to change/);
  });

  it("sends once when submitted twice while a message is in flight", async () => {
    const pending = deferred();
    const { ui: view, calls } = await mountPanel({ send: () => pending.promise });
    view.submitFeedback("faster");
    view.submitFeedback();
    assert.equal(calls.send.length, 1);
    pending.resolve();
    await settle();
  });

  it("is disabled on a Canvas without host.conversation.send", async () => {
    const { ui: view, calls } = await mountPanel({ kind: "local", conversation: { getPreviewUrls: async () => [] } });
    assert.equal(view.button("Send feedback").disabled, true);
    assert.match(view.status(), /type your feedback in the chat/);
    view.submitFeedback("faster");
    assert.equal(calls.send.length, 0);
  });

  it("is absent on the page, which has no conversation", async () => {
    const { host, pages, calls } = makeHost({ kind: "local" });
    activate(host);
    const container = document.createElement("div");
    pages.get("studio")({ container, path: "", navigate() {} });
    await settle();
    assert.equal(container.querySelector("input[name=feedback]"), null);
    assert.equal(calls.previews.length, 0);
    assert.match(container.querySelector(".intro").textContent, /Game tab/);
  });
});

describe("lifecycle", () => {
  it("cleans up on remount for another conversation", async () => {
    const lookup = deferred();
    const sending = deferred();
    const fake = makeHost({ previews: () => lookup.promise, send: () => sending.promise });
    activate(fake.host);
    const panel = fake.conversationPanels.get("game");

    const oldContainer = document.createElement("div");
    const cleanup = panel.mount({ container: oldContainer, conversationId: CONVERSATION });
    const old = ui(oldContainer);
    const oldForm = old.feedbackInput().parentNode;
    const oldInput = old.feedbackInput();
    const oldNote = oldContainer.querySelector(".note");
    oldInput.value = "faster";
    oldForm.dispatchEvent(new Event("submit", { cancelable: true }));
    assert.equal(fake.calls.send.length, 1);

    cleanup();
    assert.equal(oldContainer.childNodes.length, 0);

    const newContainer = document.createElement("div");
    panel.mount({ container: newContainer, conversationId: "conv-2" });
    assert.deepEqual(fake.calls.previews, [CONVERSATION, "conv-2"]);

    // Late answers for the old mount change nothing.
    lookup.resolve([{ name: "WORKER_1", url: WORKER_1 }]);
    sending.resolve();
    await settle();
    assert.equal(oldContainer.childNodes.length, 0);
    assert.equal(oldNote.textContent, "Looking for the game...");
    assert.equal(oldInput.value, "faster");

    // Listeners of the old mount are gone.
    oldInput.disabled = false;
    oldForm.querySelector("button").disabled = false;
    oldForm.dispatchEvent(new Event("submit", { cancelable: true }));
    assert.equal(fake.calls.send.length, 1);
    assert.equal(newContainer.querySelectorAll(".oh-game-studio").length, 1);
  });

  it("offers a way back from an unknown page route", () => {
    const { host, pages } = makeHost();
    activate(host);
    const container = document.createElement("div");
    const navigations = [];
    const cleanup = pages.get("studio")({ container, path: "nope", navigate: (path) => navigations.push(path) });
    assert.match(container.textContent, /Unknown Game Studio page/);
    container.querySelector("button").dispatchEvent(new Event("click"));
    assert.deepEqual(navigations, ["/extensions/game-studio/studio"]);
    cleanup();
    assert.equal(container.childNodes.length, 0);
  });
});
