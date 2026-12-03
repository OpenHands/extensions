/* Unit tests for the Game Studio App against a fake Canvas host.

   Run: npm test
*/

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { fileURLToPath } from "node:url";
import { parseHTML } from "linkedom";

const here = dirname(fileURLToPath(import.meta.url));
const MANIFEST = JSON.parse(readFileSync(join(here, "..", "canvas-extension.json"), "utf8"));
const { document, Event } = parseHTML("<!doctype html><html><head></head><body></body></html>");
globalThis.document = document;
// The App creates events too; in a browser the global Event is the DOM's.
globalThis.Event = Event;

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

// setImmediate, so tests that mock setTimeout can still let promises settle.
const settle = () => new Promise((resolve) => setImmediate(resolve));

/**
 * A Canvas host. `conversation: null` models a Canvas without host.conversation;
 * `start` and `watch` add the studio members, `storage` adds host.storage.
 */
function makeHost({
  kind = "cloud",
  panels = true,
  previews = async () => [{ name: "WORKER_1", url: WORKER_1 }],
  send = async () => {},
  start,
  watch,
  wake,
  exists,
  remove,
  conversation = { getPreviewUrls: previews, send, start, watch, wake, exists, delete: remove },
  storage,
} = {}) {
  const pages = new Map();
  const conversationPanels = new Map();
  const calls = { previews: [], send: [], start: [], watch: [], wake: [], exists: [], delete: [], navigate: [] };
  const host = {
    apiVersion: "1",
    extension: { name: "game-studio", version: MANIFEST.version, resolvedRef: "test" },
    backend: { id: "backend", kind, orgId: null },
    registerPage(id, mount) {
      assert.ok(!pages.has(id), `${id} registered twice`);
      pages.set(id, mount);
      return () => pages.delete(id);
    },
    navigate(path) {
      calls.navigate.push(path);
    },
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
    if (conversation.start) {
      host.conversation.start = (options) => {
        calls.start.push(options);
        return conversation.start(options);
      };
    }
    if (conversation.wake) {
      host.conversation.wake = (id) => {
        calls.wake.push(id);
        return conversation.wake(id);
      };
    }
    if (conversation.exists) {
      host.conversation.exists = (ids) => {
        calls.exists.push(ids);
        return conversation.exists(ids);
      };
    }
    if (conversation.delete) {
      host.conversation.delete = (id) => {
        calls.delete.push(id);
        return conversation.delete(id);
      };
    }
    if (conversation.watch) {
      host.conversation.watch = (id, listener) => {
        calls.watch.push(id);
        return conversation.watch(id, listener);
      };
    }
  }
  if (storage) host.storage = storage;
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

// ---------------------------------------------------------------------------
// The studio: host.conversation.start and .watch.

const PAGE = "/extensions/game-studio/studio";
const RELOAD_DELAY_MS = 1000;

/** host.conversation.watch: tests push items with `emit`. */
function makeWatch() {
  const watchers = [];
  return {
    watchers,
    watch(conversationId, listener) {
      const watcher = { conversationId, listener, disposed: false };
      watchers.push(watcher);
      return () => {
        watcher.disposed = true;
      };
    },
    emit(...items) {
      const watcher = watchers.at(-1);
      for (const item of items) watcher.listener(item);
    },
  };
}

/** host.storage in memory, with the key rules of the contract. */
function makeStorage({ entries = {}, failSet = null, failList = null } = {}) {
  const data = new Map(Object.entries(entries));
  const calls = { set: [] };
  const checkKey = (key) => {
    assert.match(key, /^[A-Za-z0-9._/-]{1,256}$/, `invalid key ${key}`);
    const segments = key.split("/");
    for (const [index, segment] of segments.entries()) {
      assert.ok(segment && segment !== "." && segment !== "..", `bad segment in ${key}`);
      assert.ok(segment.length <= 250, `segment over 250 characters in ${key}`);
      if (index < segments.length - 1) assert.ok(!segment.endsWith(".json"), `inner .json segment in ${key}`);
    }
  };
  return {
    data,
    calls,
    async get(key) {
      checkKey(key);
      return data.has(key) ? structuredClone(data.get(key)) : null;
    },
    async set(key, value, options) {
      checkKey(key);
      calls.set.push([key, value, options]);
      if (failSet) throw failSet;
      data.set(key, structuredClone(value));
    },
    async delete(key) {
      data.delete(key);
    },
    async list(prefix = "") {
      if (failList) throw failList;
      return [...data.keys()].filter((key) => key.startsWith(prefix));
    },
  };
}

/** Options for a Canvas with the studio members. */
function studioHost({ conversationId = CONVERSATION, start, watch = makeWatch(), storage = makeStorage(), ...options } = {}) {
  return {
    watcher: watch,
    storage,
    options: {
      start: start ?? (async () => ({ conversationId })),
      watch: watch.watch,
      storage: storage ?? undefined,
      ...options,
    },
  };
}

/** Activates the App and mounts its page; `navigate` within the page remounts it like Canvas. */
async function openStudio(hostOptions = {}, path = "") {
  const fake = makeHost(hostOptions);
  const dispose = activate(fake.host);
  const container = document.createElement("div");
  const navigations = [];
  let cleanup = null;
  const open = (to) => {
    cleanup?.();
    container.replaceChildren();
    cleanup = fake.pages.get("studio")({ container, path: to, navigate });
  };
  function navigate(to) {
    navigations.push(to);
    assert.ok(to.startsWith(PAGE), `navigated outside the App: ${to}`);
    open(decodeURIComponent(to.slice(PAGE.length).replace(/^\//, "")));
  }
  open(path);
  await settle();
  return { ...fake, dispose, container, navigations, open, close: () => cleanup(), view: studioUi(container) };
}

function studioUi(container) {
  const q = (selector) => container.querySelector(selector);
  const button = (label) => [...container.querySelectorAll("button")].find((node) => node.textContent === label);
  const submit = (name, value) => {
    if (value !== undefined) q(`textarea[name=${name}]`).value = value;
    q(`textarea[name=${name}]`).parentNode.dispatchEvent(new Event("submit", { cancelable: true }));
  };
  return {
    q,
    button,
    click: (label) => button(label).dispatchEvent(new Event("click")),
    frame: () => q("iframe"),
    request: () => q("textarea[name=request]"),
    message: () => q("textarea[name=message]"),
    status: () => q(".status")?.textContent,
    chatStatus: () => q(".chat-status"),
    items: () => [...container.querySelectorAll(".messages > li")].map((node) => `${node.className}: ${node.textContent}`),
    games: () => [...container.querySelectorAll(".games button.open")].map((node) => node.textContent),
    current: () => container.querySelector(".games li[aria-current=page] button.open")?.textContent,
    notice: () => q(".oh-game-studio > .note.error").textContent,
    listNote: () => q(".start > .note").textContent,
    autoReload: () => q("input[name=auto-reload]"),
    start: (value) => submit("request", value),
    send: (value) => submit("message", value),
  };
}

/** Starts a game from the studio and returns the opened game view. */
async function startGame(hostOptions, request = "a space shooter with asteroids") {
  const studio = await openStudio(hostOptions);
  studio.view.start(request);
  await settle();
  return studio;
}

const HISTORY = [
  { type: "message", id: "m1", role: "user", text: "Make this game in Game Studio:\n\na space shooter" },
  { type: "step", id: "s1", summary: "Edit game/main.js", paths: ["game/main.js"] },
  { type: "message", id: "m2", role: "agent", text: "The game is ready." },
  { type: "status", status: "idle" },
];

describe("studio: start a game", () => {
  it("asks what game to make and lists no games yet", async () => {
    const { view, calls } = await openStudio(studioHost().options);
    assert.match(view.q("h1").textContent, /What game do you want to make/);
    assert.ok(view.request());
    assert.ok(view.button("Start"));
    assert.equal(view.frame(), null);
    assert.equal(view.listNote(), "No games yet.");
    assert.deepEqual(calls.start, []);
  });

  it("starts a conversation with the user's words, saves the game and opens it", async () => {
    const fake = studioHost();
    const { view, calls, navigations } = await startGame(fake.options, "  a space shooter where\nasteroids split  ");
    assert.deepEqual(calls.start, [
      { message: "Make this game in Game Studio:\n\na space shooter where\nasteroids split\n\nPort for this game on a local Agent Server: 12001" },
    ]);
    assert.match(calls.start[0].message, /game/i, "the game-dev skill triggers on 'game'");
    assert.deepEqual(navigations, [`${PAGE}/${CONVERSATION}`]);

    const [[key, value, options]] = fake.storage.calls.set;
    assert.equal(key, `games/${CONVERSATION}`);
    assert.equal(options, undefined, "user scope is the default");
    assert.equal(value.title, "a space shooter where asteroids split");
    assert.equal(value.request, "a space shooter where\nasteroids split");
    assert.equal(value.port, 12001);
    assert.ok(Number.isFinite(value.createdAt));

    assert.equal(view.q("h1").textContent, "a space shooter where asteroids split");
    assert.deepEqual(calls.watch, [CONVERSATION]);
    assert.deepEqual(calls.previews, [CONVERSATION]);
    assert.equal(view.frame().getAttribute("src"), WORKER_1);
    assert.ok(view.message());
    assert.equal(view.chatStatus().textContent, "Connecting...");
  });

  it("shows the error, keeps the text and adds no game when start rejects", async () => {
    const fake = studioHost({
      start: async () => {
        throw new Error("No LLM is configured.");
      },
    });
    const studio = await startGame(fake.options, "a platformer");
    const { view, navigations } = studio;
    assert.match(view.status(), /Could not start: No LLM is configured/);
    assert.ok(view.status() && view.q(".status").classList.contains("error"));
    assert.equal(view.request().value, "a platformer");
    assert.equal(view.request().disabled, false);
    assert.equal(view.button("Start").disabled, false);
    assert.deepEqual(navigations, []);
    assert.deepEqual(fake.storage.calls.set, []);
    studio.open("");
    await settle();
    assert.deepEqual(view.games(), []);
  });

  it("reports a start that resolves without a conversation id", async () => {
    const fake = studioHost({ start: async () => ({}) });
    const { view, navigations } = await startGame(fake.options, "a platformer");
    assert.match(view.status(), /no conversation id/);
    assert.deepEqual(navigations, []);
    assert.deepEqual(fake.storage.calls.set, []);
  });

  it("refuses an empty request", async () => {
    const { view, calls } = await startGame(studioHost().options, "  \n ");
    assert.deepEqual(calls.start, []);
    assert.match(view.status(), /Describe the game first/);
  });

  it("starts once when Start is pressed twice", async () => {
    const pending = deferred();
    const { view, calls, navigations } = await openStudio(studioHost({ start: () => pending.promise }).options);
    view.start("a racing game");
    view.start();
    await settle();
    assert.equal(calls.start.length, 1);
    assert.equal(view.button("Start").disabled, true);
    assert.equal(view.request().disabled, true);
    assert.match(view.status(), /Starting a conversation/);
    pending.resolve({ conversationId: CONVERSATION });
    await settle();
    assert.deepEqual(navigations, [`${PAGE}/${CONVERSATION}`]);
  });

  it("starts on Enter and not on Shift+Enter", async () => {
    const { view, calls } = await openStudio(studioHost().options);
    view.request().value = "pong";
    const key = (shiftKey) => Object.assign(new Event("keydown", { cancelable: true }), { key: "Enter", shiftKey });
    view.request().dispatchEvent(key(true));
    await settle();
    assert.equal(calls.start.length, 0);
    view.request().dispatchEvent(key(false));
    await settle();
    assert.equal(calls.start.length, 1);
  });

  it("keeps a game whose start resolves after the page closed, without navigating", async () => {
    const pending = deferred();
    const fake = studioHost({ start: () => pending.promise });
    const studio = await openStudio(fake.options);
    studio.view.start("a puzzle game");
    await settle();
    studio.close();
    pending.resolve({ conversationId: CONVERSATION });
    await settle();
    assert.deepEqual(studio.navigations, []);
    assert.equal(studio.container.childNodes.length, 0);
    assert.deepEqual([...fake.storage.data.keys()], [`games/${CONVERSATION}`]);
    studio.open("");
    await settle();
    assert.deepEqual(studio.view.games(), ["a puzzle game"]);
  });
});

describe("studio: chat and live reload", () => {
  it("shows an agent reply's bold and code as elements, never as HTML", async () => {
    const fake = studioHost();
    const { view, container } = await startGame(fake.options);
    fake.watcher.emit(
      { type: "message", id: "a", role: "agent", text: "Built **Star Catcher**: see `game/main.js` <img src=x onerror=alert(1)>" },
      { type: "message", id: "u", role: "user", text: "keep **this** as typed" },
    );
    const [agent, user] = container.querySelectorAll(".messages > li");
    assert.equal(agent.querySelector("strong").textContent, "Star Catcher");
    assert.equal(agent.querySelector("code").textContent, "game/main.js");
    assert.equal(agent.querySelector("img"), null);
    assert.equal(agent.textContent, "Built Star Catcher: see game/main.js <img src=x onerror=alert(1)>");
    assert.equal(user.querySelector("strong"), null);
    assert.equal(user.textContent, "keep **this** as typed");
    assert.ok(view.items().length === 2);
  });

  it("shows the history as messages and compact steps without reloading the game", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const fake = studioHost();
    const { view } = await startGame(fake.options);
    const frame = view.frame();
    fake.watcher.emit(...HISTORY);
    assert.deepEqual(view.items(), [
      "message user: Make this game in Game Studio:\n\na space shooter",
      "step: Edit game/main.js",
      "message agent: The game is ready.",
    ]);
    assert.equal(view.chatStatus().textContent, "Waiting for you");
    assert.equal(view.chatStatus().dataset.status, "idle");
    t.mock.timers.tick(RELOAD_DELAY_MS * 5);
    assert.ok(view.frame() === frame, "history must not reload the game");
  });

  it("labels each status", async () => {
    const fake = studioHost();
    const { view } = await startGame(fake.options);
    for (const [status, label] of [
      ["starting", /Starting/],
      ["running", /Working/],
      ["idle", /Waiting for you/],
      ["paused", /Paused/],
      ["deleted", /Deleted/],
      ["error", /Error/],
    ]) {
      fake.watcher.emit({ type: "status", status });
      assert.match(view.chatStatus().textContent, label);
      assert.equal(view.chatStatus().dataset.status, status);
    }
  });

  it("reloads once, a second after a burst of live edits under game/", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const fake = studioHost();
    const { view } = await startGame(fake.options);
    fake.watcher.emit({ type: "status", status: "running" });
    const frame = view.frame();
    fake.watcher.emit({ type: "step", id: "s2", summary: "Edit game/main.js", paths: ["game/main.js"] });
    t.mock.timers.tick(RELOAD_DELAY_MS - 100);
    fake.watcher.emit({ type: "step", id: "s3", summary: "Create game/assets/ship.png", paths: ["game/assets/ship.png"] });
    t.mock.timers.tick(RELOAD_DELAY_MS - 100);
    fake.watcher.emit({ type: "step", id: "s4", summary: "Edit game/index.html", paths: ["game/index.html"] });
    t.mock.timers.tick(RELOAD_DELAY_MS - 1);
    assert.ok(view.frame() === frame, "no reload before the burst settles");
    t.mock.timers.tick(1);
    const reloaded = view.frame();
    assert.ok(reloaded !== frame, "one reload after the burst");
    assert.equal(reloaded.getAttribute("src"), WORKER_1);
    t.mock.timers.tick(RELOAD_DELAY_MS * 5);
    assert.ok(view.frame() === reloaded, "only one reload");
    assert.deepEqual(view.items().slice(-1), ["step: Edit game/index.html"]);
  });

  it("does not reload for steps outside game/", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const fake = studioHost();
    const { view } = await startGame(fake.options);
    fake.watcher.emit({ type: "status", status: "running" });
    const frame = view.frame();
    fake.watcher.emit(
      { type: "step", id: "a", summary: "Run python3 game/serve.py", paths: [] },
      { type: "step", id: "b", summary: "Edit README.md", paths: ["README.md"] },
      { type: "step", id: "c", summary: "Edit games/x.js", paths: ["games/x.js", "src/game/y.js"] },
      { type: "step", id: "d", summary: "Think" },
      { type: "message", id: "m", role: "agent", text: "Working on game/main.js" },
    );
    t.mock.timers.tick(RELOAD_DELAY_MS * 5);
    assert.ok(view.frame() === frame);
  });

  it("reloads when the agent's turn ends (running -> idle) and not for other status changes", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const fake = studioHost();
    const { view } = await startGame(fake.options);
    fake.watcher.emit({ type: "status", status: "starting" }, { type: "status", status: "idle" }, { type: "status", status: "error" });
    const frame = view.frame();
    t.mock.timers.tick(RELOAD_DELAY_MS * 2);
    assert.ok(view.frame() === frame, "starting -> idle and idle -> error do not reload");
    fake.watcher.emit({ type: "status", status: "running" }, { type: "status", status: "idle" });
    t.mock.timers.tick(RELOAD_DELAY_MS);
    assert.ok(view.frame() !== frame);
  });

  it("does not reload when the first status (the end of the history) is idle after running", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const fake = studioHost();
    const { view } = await startGame(fake.options);
    const frame = view.frame();
    fake.watcher.emit({ type: "status", status: "idle" });
    t.mock.timers.tick(RELOAD_DELAY_MS * 2);
    assert.ok(view.frame() === frame);
  });

  it("looks for the game again on Cloud when an edit lands before WORKER_1 exists", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let previews = [];
    const fake = studioHost({ previews: async () => previews });
    const { view, calls } = await startGame(fake.options);
    assert.equal(view.frame(), null);
    fake.watcher.emit({ type: "status", status: "running" });
    previews = [{ name: "WORKER_1", url: WORKER_1 }];
    fake.watcher.emit({ type: "step", id: "s", summary: "Create game/main.js", paths: ["game/main.js"] });
    t.mock.timers.tick(RELOAD_DELAY_MS);
    await settle();
    assert.equal(calls.previews.length, 2);
    assert.equal(view.frame().getAttribute("src"), WORKER_1);
  });

  it("does not reload with Auto-reload off, and turning it off cancels a pending reload", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const fake = studioHost();
    const { view } = await startGame(fake.options);
    fake.watcher.emit({ type: "status", status: "running" });
    const frame = view.frame();
    assert.equal(view.autoReload().checked, true);
    const edit = (id) => fake.watcher.emit({ type: "step", id, summary: "Edit game/main.js", paths: ["game/main.js"] });

    edit("a");
    view.autoReload().checked = false;
    view.autoReload().dispatchEvent(new Event("change"));
    t.mock.timers.tick(RELOAD_DELAY_MS * 2);
    assert.ok(view.frame() === frame, "turning it off cancels the pending reload");
    edit("b");
    fake.watcher.emit({ type: "status", status: "idle" });
    t.mock.timers.tick(RELOAD_DELAY_MS * 2);
    assert.ok(view.frame() === frame, "no reload while off");

    view.autoReload().checked = true;
    view.autoReload().dispatchEvent(new Event("change"));
    edit("c");
    t.mock.timers.tick(RELOAD_DELAY_MS);
    assert.ok(view.frame() !== frame, "reloads again once on");
  });

  it("sends a follow-up message as typed and clears it on success", async () => {
    const pending = deferred();
    const fake = studioHost({ send: () => pending.promise });
    const { view, calls } = await startGame(fake.options);
    view.send("  make the ship faster  ");
    view.send();
    assert.deepEqual(calls.send, [[CONVERSATION, "make the ship faster"]], "sent once, without a prefix");
    assert.equal(view.button("Send").disabled, true);
    assert.equal(view.message().disabled, true);
    pending.resolve();
    await settle();
    assert.equal(view.message().value, "");
    assert.equal(view.message().disabled, false);
    assert.equal(view.items().length, 0, "the message shows when watch delivers it");
  });

  it("keeps a follow-up message and shows the error when send rejects", async () => {
    const fake = studioHost({
      send: async () => {
        throw new Error("The sandbox is paused.");
      },
    });
    const { view } = await startGame(fake.options);
    view.send("add a boss");
    await settle();
    assert.equal(view.message().value, "add a boss");
    assert.equal(view.button("Send").disabled, false);
    assert.match(view.q(".chat > .status").textContent, /Could not send: The sandbox is paused/);
  });

  it("refuses an empty follow-up message", async () => {
    const { view, calls } = await startGame(studioHost().options);
    view.send("   ");
    assert.deepEqual(calls.send, []);
    assert.match(view.q(".chat > .status").textContent, /Write a message first/);
  });

  it("opens the conversation in Canvas and goes back to New game", async () => {
    const { view, calls, navigations } = await startGame(studioHost().options);
    view.click("Open conversation");
    assert.deepEqual(calls.navigate, [`/conversations/${CONVERSATION}`]);
    view.click("New game");
    await settle();
    assert.equal(navigations.at(-1), PAGE);
    assert.ok(view.request());
    assert.deepEqual(view.games(), ["a space shooter with asteroids"]);
  });
});

describe("studio: your games", () => {
  it("lists saved games newest first and reopens one with its history", async () => {
    const storage = makeStorage({
      entries: {
        "games/old": { title: "Snake", createdAt: 1 },
        "games/new": { title: "Tetris", createdAt: 2 },
        "games/broken": "not a game",
        "other/key": { title: "Not a game", createdAt: 3 },
      },
    });
    const fake = studioHost({ storage });
    const studio = await openStudio(fake.options);
    assert.deepEqual(studio.view.games(), ["Tetris", "Snake", "Untitled game"]);
    assert.equal(studio.view.listNote(), "");
    studio.view.q(".games button.open").dispatchEvent(new Event("click"));
    await settle();
    assert.deepEqual(studio.navigations, [`${PAGE}/new`]);
    assert.equal(studio.view.q("h1").textContent, "Tetris");
    assert.deepEqual(studio.calls.watch, ["new"]);
    fake.watcher.emit(...HISTORY);
    assert.equal(studio.view.items().length, 3);
  });

  it("titles a game opened by its address from storage", async () => {
    const storage = makeStorage({ entries: { [`games/${CONVERSATION}`]: { title: "Breakout", createdAt: 1 } } });
    const { view } = await openStudio(studioHost({ storage }).options, CONVERSATION);
    await settle();
    assert.equal(view.q("h1").textContent, "Breakout");
  });

  it("keeps games in memory on a Canvas without host.storage", async () => {
    const fake = studioHost({ storage: null });
    const studio = await openStudio(fake.options);
    assert.match(studio.view.listNote(), /cannot save games .* until Canvas reloads/);
    studio.view.start("tic tac toe");
    await settle();
    assert.equal(studio.view.q("h1").textContent, "tic tac toe");
    assert.equal(studio.view.notice(), "");
    studio.view.click("New game");
    assert.deepEqual(studio.view.games(), ["tic tac toe"]);
  });

  it("still opens the game and notes the error when saving it fails", async () => {
    const storage = makeStorage({ failSet: new Error("Storage is full (1000 keys).") });
    const fake = studioHost({ storage });
    const studio = await startGame(fake.options, "minesweeper");
    assert.deepEqual(studio.navigations, [`${PAGE}/${CONVERSATION}`]);
    assert.match(studio.view.notice(), /not saved for later: Storage is full .* until Canvas reloads/);
    assert.ok(studio.view.frame());
    studio.view.click("New game");
    await settle();
    assert.deepEqual(studio.view.games(), ["minesweeper"]);
  });

  it("notes a failure to load saved games and retries on the next visit", async () => {
    const storage = makeStorage({ failList: new Error("HTTP 503") });
    const studio = await openStudio(studioHost({ storage }).options);
    assert.match(studio.view.listNote(), /Could not load your saved games: HTTP 503/);
    assert.ok(studio.view.q(".start > .note").classList.contains("error"));
    storage.data.set("games/a", { title: "Asteroids", createdAt: 1 });
    storage.data.set("games/b", { title: "Breakout", createdAt: 2 });
    storage.list = async (prefix) => [...storage.data.keys()].filter((key) => key.startsWith(prefix));
    studio.open("");
    await settle();
    assert.deepEqual(studio.view.games(), ["Breakout", "Asteroids"]);
  });

  it("uses valid storage keys and short titles for long requests and ids", async () => {
    const longRequest = `${"supercalifragilistic".repeat(10)} space shooter with many many words in it`;
    const longId = "a".repeat(250);
    const fake = studioHost({ conversationId: longId });
    const studio = await startGame(fake.options, longRequest);
    const [[key, value]] = fake.storage.calls.set;
    assert.equal(key, `games/${longId}`);
    assert.ok(value.title.length <= 63);
    assert.match(value.title, /\.\.\.$/);
    assert.equal(studio.navigations.at(-1), `${PAGE}/${longId}`);

    const words = await startGame(studioHost().options, "one two three four five six seven");
    assert.equal(words.view.q("h1").textContent, "one two three four five six...");
  });

  for (const conversationId of ["a".repeat(251), "conv:1", "..", "a b"]) {
    it(`keeps a game with the id ${conversationId.slice(0, 12)} only in memory`, async () => {
      const fake = studioHost({ conversationId });
      const studio = await startGame(fake.options, "snake");
      assert.deepEqual(fake.storage.calls.set, []);
      assert.match(studio.view.notice(), /cannot be a storage key/);
    });
  }
});

describe("studio: one port per game, and the games list", () => {
  const local = (entries) => studioHost({ kind: "local", previews: async () => [], storage: makeStorage({ entries }) });
  // Ports answering on this machine; any other connection is refused.
  let answering = new Set();
  const probed = [];
  beforeEach(() => {
    answering = new Set();
    probed.length = 0;
    mock.method(globalThis, "fetch", async (url, options) => {
      probed.push(url);
      assert.equal(options.mode, "no-cors");
      if (answering.has(Number(new URL(url).port))) return new Response(null);
      throw new TypeError("fetch failed");
    });
  });
  afterEach(() => mock.restoreAll());

  it("skips ports another server answers on, and asks nothing on Cloud", async () => {
    answering = new Set([12001, 12002]);
    const fake = local({ "games/a": { title: "A", createdAt: 1, port: 12003 } });
    const { calls } = await startGame(fake.options, "pong");
    assert.match(calls.start[0].message, /Port for this game on a local Agent Server: 12004$/);
    assert.deepEqual(probed, ["http://localhost:12001/", "http://localhost:12002/", "http://localhost:12004/"]);

    probed.length = 0;
    const cloud = await startGame(studioHost().options, "pong");
    assert.match(cloud.calls.start[0].message, /: 12001$/);
    assert.deepEqual(probed, []);
  });

  it("counts a server that does not answer in time as taken", async () => {
    globalThis.fetch.mock.mockImplementation(async (url) => {
      probed.push(url);
      if (url.includes("12001")) throw new DOMException("The operation timed out.", "TimeoutError");
      throw new TypeError("fetch failed");
    });
    const { calls } = await startGame(local({}).options, "pong");
    assert.match(calls.start[0].message, /: 12002$/);
  });

  it("asks about at most 20 ports, then takes the next one", async () => {
    answering = new Set(Array.from({ length: 30 }, (_, index) => 12001 + index));
    const { calls } = await startGame(local({}).options, "pong");
    assert.equal(probed.length, 20);
    assert.match(calls.start[0].message, /: 12021$/);
  });

  it("gives a new game the lowest port no saved game uses, ignoring invalid saved ports", async () => {
    const fake = local({
      "games/a": { title: "A", createdAt: 1, port: 12001 },
      "games/b": { title: "B", createdAt: 2, port: 12003 },
      "games/c": { title: "C", createdAt: 3, port: "12002" },
      "games/d": { title: "D", createdAt: 4, port: 13000 },
      "games/e": { title: "E", createdAt: 5 },
    });
    const { calls } = await startGame(fake.options, "pong");
    assert.equal(calls.start[0].message, "Make this game in Game Studio:\n\npong\n\nPort for this game on a local Agent Server: 12002");
    assert.equal(fake.storage.data.get(`games/${CONVERSATION}`).port, 12002);
  });

  it("plays a game on its own port locally, on the page and in its Game tab", async () => {
    const entries = { [`games/${CONVERSATION}`]: { title: "Maze", request: "a maze with keys", createdAt: 1, port: 12004 } };
    const fake = local(entries);
    const { view } = await openStudio(fake.options, CONVERSATION);
    await settle();
    assert.equal(view.frame().getAttribute("src"), "http://localhost:12004/");
    assert.match(view.q(".preview .note").textContent, /this game is served on port 12004/);
    assert.match(view.q(".hint").textContent, /ask the agent to serve it again/);
    assert.equal(view.q(".request").textContent, "a maze with keys");
    assert.match(view.q(".games .meta").textContent, /localhost:12004$/);

    const panel = await mountPanel({ kind: "local", previews: async () => [], storage: makeStorage({ entries }) });
    assert.equal(panel.ui.frame().getAttribute("src"), "http://localhost:12004/");
  });

  for (const [label, record] of [["without a port", {}], ["with a port outside 12001-12999", { port: 80 }]]) {
    it(`warns that a game saved ${label} may show another game on port 12000`, async () => {
      const fake = local({ [`games/${CONVERSATION}`]: { title: "Old", createdAt: 1, ...record } });
      const { view } = await openStudio(fake.options, CONVERSATION);
      await settle();
      assert.equal(view.frame().getAttribute("src"), "http://localhost:12000/");
      assert.match(view.q(".preview .note").textContent, /before each game got its own port, so port 12000 may show another game/);
    });
  }

  it("keeps WORKER_1 on Cloud and shows no local address", async () => {
    const storage = makeStorage({ entries: { [`games/${CONVERSATION}`]: { title: "Maze", createdAt: 1, port: 12004 } } });
    const { view } = await openStudio(studioHost({ storage }).options, CONVERSATION);
    await settle();
    assert.equal(view.frame().getAttribute("src"), WORKER_1);
    assert.doesNotMatch(view.q(".games .meta").textContent, /localhost/);
  });

  it("lists every game beside the open one, marks it, and switches games", async () => {
    const fake = local({
      [`games/${CONVERSATION}`]: { title: "Maze", createdAt: 1, port: 12001 },
      "games/other": { title: "Snake", createdAt: 2, port: 12002 },
    });
    const studio = await openStudio(fake.options, CONVERSATION);
    await settle();
    assert.deepEqual(studio.view.games(), ["Snake", "Maze"]);
    assert.equal(studio.view.current(), "Maze");
    assert.ok(studio.view.q(".bar .games"), "the games are a row above the chat and the game");
    assert.equal(studio.view.q(".bar .conversation"), null, "the row has no conversation buttons");
    studio.view.q('.games button.open[data-id="other"]').dispatchEvent(new Event("click"));
    await settle();
    assert.deepEqual(studio.navigations, [`${PAGE}/other`]);
    assert.equal(studio.view.q("h1").textContent, "Snake");
    assert.equal(studio.view.current(), "Snake");
    assert.equal(studio.view.frame().getAttribute("src"), "http://localhost:12002/");
  });

  it("fills the page's height while a game is open and gives it back on close", async () => {
    const studio = await openStudio(local({}).options);
    studio.container.style.height = "auto";
    assert.equal(studio.container.style.height, "auto", "the start page keeps the page's own height");
    studio.open(CONVERSATION);
    await settle();
    assert.equal(studio.container.style.height, "100%");
    studio.close();
    assert.equal(studio.container.style.height, "auto");
  });

  it("opens a game's conversation from the start page", async () => {
    const studio = await openStudio(local({ "games/g1": { title: "Maze", createdAt: 1 } }).options);
    studio.view.q(".games button.conversation").dispatchEvent(new Event("click"));
    assert.deepEqual(studio.calls.navigate, ["/conversations/g1"]);
    assert.deepEqual(studio.navigations, []);
  });
});

describe("studio: paused and deleted sandboxes", () => {
  const SERVE = /^The game preview does not answer: .*Serve the game again as in step 2 of the game-dev skill/;
  const order = [];
  const tracked = (options = {}) =>
    studioHost({
      wake: async (id) => {
        order.push(`wake ${id}`);
      },
      send: async (id, text) => {
        order.push(`send ${text.split(":")[0]}`);
      },
      ...options,
    });
  beforeEach(() => {
    order.length = 0;
  });

  it("wakes the game's sandbox when it is opened, and looks for the game after", async () => {
    const waking = deferred();
    const fake = studioHost({ wake: () => waking.promise });
    const { view, calls } = await openStudio(fake.options, CONVERSATION);
    assert.deepEqual(calls.wake, [CONVERSATION]);
    assert.deepEqual(calls.previews, [], "no preview lookup before the sandbox runs");
    assert.match(view.q(".preview .note").textContent, /Waking the game's sandbox/);

    waking.resolve();
    await settle();
    assert.deepEqual(calls.previews, [CONVERSATION]);
    assert.equal(view.frame().getAttribute("src"), WORKER_1);
  });

  it("shows why a wake failed and still looks for the game", async () => {
    const fake = studioHost({ wake: async () => { throw new Error('Conversation "conv-1" cannot be woken: its sandbox is gone.'); } });
    const { view, calls } = await openStudio(fake.options, CONVERSATION);
    await settle();
    assert.match(view.notice(), /Could not wake this game's sandbox: .*its sandbox is gone/);
    assert.deepEqual(calls.previews, [CONVERSATION]);
  });

  it("looks for the game at once and wakes nothing on a Canvas without wake", async () => {
    const { calls, view } = await openStudio(studioHost().options, CONVERSATION);
    assert.deepEqual(calls.wake, []);
    assert.deepEqual(calls.previews, [CONVERSATION]);
    assert.equal(view.frame().getAttribute("src"), WORKER_1);
  });

  it("stops after the page closes during a wake", async () => {
    const waking = deferred();
    const fake = studioHost({ wake: () => waking.promise });
    const studio = await openStudio(fake.options, CONVERSATION);
    studio.close();
    waking.resolve();
    await settle();
    assert.deepEqual(studio.calls.previews, []);
  });

  it("disables the chat of a deleted game and says why", async () => {
    const fake = studioHost();
    const { view } = await openStudio(fake.options, CONVERSATION);
    fake.watcher.emit(...HISTORY.slice(0, -1), { type: "status", status: "deleted" });
    assert.equal(view.chatStatus().dataset.status, "deleted");
    assert.equal(view.message().disabled, true);
    assert.match(view.status(), /deleted after 10 days without use/);
  });

  it("wakes a paused sandbox before sending, and only then", async () => {
    const fake = tracked();
    const { view } = await openStudio(fake.options, CONVERSATION);
    fake.watcher.emit({ type: "status", status: "idle" });
    order.length = 0;
    view.send("faster");
    await settle();
    assert.deepEqual(order, ["send faster"]);

    fake.watcher.emit({ type: "status", status: "paused" });
    view.send("slower");
    await settle();
    assert.deepEqual(order, ["send faster", `wake ${CONVERSATION}`, "send slower"]);
  });

  it("does not send when waking a paused sandbox fails", async () => {
    const fake = studioHost({ wake: async () => { throw new Error("did not start in time"); } });
    const { view, calls } = await openStudio(fake.options, CONVERSATION);
    await settle();
    fake.watcher.emit({ type: "status", status: "paused" });
    view.send("faster");
    await settle();
    assert.deepEqual(calls.send, []);
    assert.match(view.status(), /Could not send: did not start in time/);
    assert.equal(view.message().value, "faster");
  });

  it("says a resumed sandbox may have lost the game server, and finds a game it could not show", async () => {
    let previews = [];
    const fake = studioHost({ previews: async () => previews });
    const { view, calls } = await openStudio(fake.options, CONVERSATION);
    fake.watcher.emit({ type: "status", status: "paused" }, { type: "status", status: "starting" });
    assert.equal(view.notice(), "", "no notice before it runs");
    previews = [{ name: "WORKER_1", url: WORKER_1 }];
    fake.watcher.emit({ type: "status", status: "idle" });
    await settle();
    assert.match(view.notice(), /paused and runs again.*Serve the game again/);
    assert.equal(view.frame().getAttribute("src"), WORKER_1);
    assert.equal(calls.previews.length, 2);
  });

  it("keeps a game already shown when the sandbox runs again", async () => {
    const fake = studioHost();
    const { view, calls } = await openStudio(fake.options, CONVERSATION);
    const frame = view.frame();
    fake.watcher.emit({ type: "status", status: "paused" }, { type: "status", status: "running" });
    await settle();
    assert.ok(view.frame() === frame);
    assert.equal(calls.previews.length, 1);
  });

  it("asks the agent to serve the game again, waking the sandbox first", async () => {
    const fake = tracked();
    const { view, calls } = await openStudio(fake.options, CONVERSATION);
    order.length = 0;
    view.click("Serve the game again");
    assert.equal(view.button("Serve the game again").disabled, true);
    await settle();
    assert.deepEqual(order, [`wake ${CONVERSATION}`, "send The game preview does not answer"]);
    assert.match(calls.send[0][1], SERVE);
    assert.doesNotMatch(calls.send[0][1], /Port for this game/, "Cloud games keep WORKER_1");
    assert.match(view.q(".preview .note").textContent, /Asked the agent to serve the game again/);
    assert.equal(view.button("Serve the game again").disabled, false);
  });

  it("gives the agent a local game's own port", async () => {
    const entries = { [`games/${CONVERSATION}`]: { title: "Maze", createdAt: 1, port: 12004 } };
    const fake = studioHost({ kind: "local", previews: async () => [], storage: makeStorage({ entries }) });
    const { view, calls } = await openStudio(fake.options, CONVERSATION);
    view.click("Serve the game again");
    await settle();
    assert.match(calls.send[0][1], /\n\nPort for this game on a local Agent Server: 12004$/);
  });

  it("shows why the agent could not be asked", async () => {
    const fake = studioHost({ send: async () => { throw new Error("sandbox is gone"); } });
    const { view } = await openStudio(fake.options, CONVERSATION);
    view.click("Serve the game again");
    await settle();
    assert.match(view.q(".preview .note").textContent, /Could not ask the agent: sandbox is gone/);
    assert.equal(view.button("Serve the game again").disabled, false);
  });

  it("offers Serve the game again in the Game tab, and not on the page without a conversation", async () => {
    const panel = await mountPanel();
    panel.ui.click("Serve the game again");
    await settle();
    assert.match(panel.calls.send[0][1], SERVE);

    const { host, pages } = makeHost({ kind: "local" });
    activate(host);
    const container = document.createElement("div");
    pages.get("studio")({ container, path: "", navigate() {} });
    await settle();
    assert.equal(ui(container).button("Serve the game again"), undefined);
  });
});

describe("studio: lifecycle and older Canvas", () => {
  it("stops watching, clears the reload timer and ignores late items and answers on close", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const sending = deferred();
    const fake = studioHost({ send: () => sending.promise });
    const studio = await startGame(fake.options);
    const watcher = fake.watcher.watchers.at(-1);
    fake.watcher.emit({ type: "status", status: "running" }, { type: "step", id: "s", summary: "Edit game/main.js", paths: ["game/main.js"] });
    studio.view.send("faster");
    const frame = studio.view.frame();
    const status = studio.view.chatStatus();
    const message = studio.view.message();
    studio.close();
    assert.equal(watcher.disposed, true);
    assert.equal(studio.container.childNodes.length, 0);

    t.mock.timers.tick(RELOAD_DELAY_MS * 2);
    watcher.listener({ type: "status", status: "idle" });
    watcher.listener({ type: "message", id: "late", role: "agent", text: "late" });
    sending.resolve();
    await settle();
    assert.ok(frame.parentNode.querySelector("iframe") === frame, "no reload after close");
    assert.equal(status.textContent, "Working");
    assert.equal(message.value, "faster");
  });

  it("gives the Game tab the same live reload and stops watching on remount", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const watch = makeWatch();
    const fake = makeHost({ watch: watch.watch });
    activate(fake.host);
    const container = document.createElement("div");
    const cleanup = fake.conversationPanels.get("game").mount({ container, conversationId: CONVERSATION });
    await settle();
    const view = ui(container);
    assert.deepEqual(fake.calls.watch, [CONVERSATION]);
    const frame = view.frame();
    watch.emit(...HISTORY);
    t.mock.timers.tick(RELOAD_DELAY_MS * 2);
    assert.ok(view.frame() === frame, "history does not reload the tab");
    assert.equal(container.querySelector(".messages"), null, "the tab shows no chat");
    watch.emit({ type: "status", status: "running" }, { type: "step", id: "s", summary: "Edit game/main.js", paths: ["game/main.js"] });
    t.mock.timers.tick(RELOAD_DELAY_MS);
    assert.ok(view.frame() !== frame);

    view.submitFeedback("faster");
    await settle();
    assert.match(view.status(), /reloads when the agent changes it/);

    cleanup();
    assert.equal(watch.watchers[0].disposed, true);
  });

  it("has no Auto-reload in a Game tab without watch", async () => {
    const { container, ui: view } = await mountPanel();
    assert.equal(container.querySelector("input[name=auto-reload]"), null);
    view.submitFeedback("faster");
    await settle();
    assert.match(view.status(), /press Restart/);
  });

  for (const [name, options] of [
    ["no start or watch", {}],
    ["start without watch", { start: async () => ({ conversationId: CONVERSATION }) }],
    ["watch without start", { watch: makeWatch().watch }],
    ["no host.conversation", { kind: "local", conversation: null }],
  ]) {
    it(`keeps the fallback player on a Canvas with ${name}`, async () => {
      const { host, pages, calls } = makeHost({ kind: "local", ...options });
      activate(host);
      const container = document.createElement("div");
      pages.get("studio")({ container, path: "", navigate() {} });
      await settle();
      assert.equal(container.querySelector("textarea"), null);
      assert.ok(
        [...container.querySelectorAll(".note")].some((node) => /newer Agent Canvas lets you describe a game here/.test(node.textContent)),
      );
      assert.equal(container.querySelector("iframe").getAttribute("src"), "http://localhost:12000/");
      assert.deepEqual(calls.start, []);
      assert.deepEqual(calls.watch, []);
    });
  }

  it("refuses a nested studio route", async () => {
    const { container } = await openStudio(studioHost().options, "a/b");
    assert.match(container.textContent, /Unknown Game Studio page/);
  });
});

describe("studio: deleted conversations", () => {
  const OLD = 1;
  const saved = (extra = {}) => ({
    [`games/${CONVERSATION}`]: { title: "Maze", request: "a maze", createdAt: OLD },
    "games/gone-1": { title: "Pong", request: "pong", createdAt: OLD },
    ...extra,
  });
  const only = (...ids) => async (asked) => asked.filter((id) => ids.includes(id));

  it("drops a game whose conversation was deleted, from the list and from storage", async () => {
    const storage = makeStorage({ entries: saved() });
    const { view, calls } = await openStudio(studioHost({ storage, exists: only(CONVERSATION) }).options);
    await settle();
    assert.deepEqual(view.games(), ["Maze"]);
    assert.deepEqual(calls.exists, [[CONVERSATION, "gone-1"]]);
    assert.equal(storage.data.has("games/gone-1"), false);
    assert.equal(storage.data.has(`games/${CONVERSATION}`), true);
  });

  it("keeps a game younger than two minutes even if Canvas does not know it yet", async () => {
    const storage = makeStorage({ entries: saved({ "games/new-1": { title: "Fresh", createdAt: Date.now() } }) });
    const { view, calls } = await openStudio(studioHost({ storage, exists: only(CONVERSATION) }).options);
    await settle();
    assert.deepEqual(view.games(), ["Fresh", "Maze"]);
    assert.ok(!calls.exists.flat().includes("new-1"), "a young game is not asked about");
  });

  it("asks about at most 100 games per call", async () => {
    const entries = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`games/c${i}`, { title: `G${i}`, createdAt: OLD }]));
    const { calls } = await openStudio(studioHost({ storage: makeStorage({ entries }), exists: async (ids) => ids }).options);
    await settle();
    assert.deepEqual(calls.exists.map((ids) => ids.length), [100, 50]);
  });

  it("keeps every game when Canvas cannot tell", async () => {
    const storage = makeStorage({ entries: saved() });
    const { view } = await openStudio(studioHost({ storage, exists: async () => { throw new Error("offline"); } }).options);
    await settle();
    assert.deepEqual(view.games().sort(), ["Maze", "Pong"]);
    assert.equal(storage.data.size, 2);
  });

  it("says a deleted game's page is gone, without waking or following it", async () => {
    const storage = makeStorage({ entries: saved() });
    const wake = async () => {};
    const { view, calls } = await openStudio(studioHost({ storage, wake, exists: only(CONVERSATION) }).options, "gone-1");
    await settle();
    assert.equal(view.q("h1").textContent, "This game was deleted");
    assert.equal(view.frame(), null);
    assert.deepEqual(calls.wake, []);
    assert.deepEqual(calls.watch, []);
    assert.equal(storage.data.has("games/gone-1"), false);
    assert.equal(view.button("Delete"), undefined);
  });

  it("deletes a game and its conversation from the first screen, after asking again", async () => {
    const storage = makeStorage({ entries: saved() });
    const { view, calls } = await openStudio(studioHost({ storage, exists: async (ids) => ids, remove: async () => {} }).options);
    await settle();
    const remove = () => view.q(`.games button[aria-label="Delete Pong and its conversation"]`);
    remove().dispatchEvent(new Event("click"));
    await settle();
    assert.equal(remove().textContent, "Delete game and conversation?");
    assert.deepEqual(calls.delete, [], "the first click only asks");
    remove().dispatchEvent(new Event("click"));
    await settle();
    await settle();
    assert.deepEqual(calls.delete, ["gone-1"]);
    assert.deepEqual(view.games(), ["Maze"]);
    assert.equal(storage.data.has("games/gone-1"), false);
  });

  it("deletes the open game and its conversation, then goes back to the first screen", async () => {
    const storage = makeStorage({ entries: saved() });
    const { view, calls, navigations } = await openStudio(studioHost({ storage, exists: async (ids) => ids, remove: async () => {} }).options, CONVERSATION);
    await settle();
    const remove = view.q(".game-heading button.delete");
    remove.dispatchEvent(new Event("click"));
    remove.dispatchEvent(new Event("click"));
    await settle();
    await settle();
    assert.deepEqual(calls.delete, [CONVERSATION]);
    assert.deepEqual(navigations, [PAGE]);
    assert.equal(storage.data.has(`games/${CONVERSATION}`), false);
  });

  it("keeps the game and says why when the delete fails", async () => {
    const storage = makeStorage({ entries: saved() });
    const remove = async () => { throw new Error("Forbidden"); };
    const { view } = await openStudio(studioHost({ storage, exists: async (ids) => ids, remove }).options);
    await settle();
    const node = view.q(`.games button[aria-label="Delete Pong and its conversation"]`);
    node.dispatchEvent(new Event("click"));
    node.dispatchEvent(new Event("click"));
    await settle();
    await settle();
    assert.deepEqual(view.games().sort(), ["Maze", "Pong"]);
    assert.equal(storage.data.has("games/gone-1"), true);
    assert.match(view.listNote(), /Could not delete Pong: Forbidden/);
  });

  it("offers no Delete without host.conversation.delete", async () => {
    const { view } = await openStudio(studioHost({ storage: makeStorage({ entries: saved() }) }).options);
    await settle();
    assert.equal(view.q(".games button.delete"), null);
  });

  it("goes back to Delete when the second click does not come", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { view, calls } = await openStudio(studioHost({ storage: makeStorage({ entries: saved() }), remove: async () => {} }).options);
    const node = view.q(".games button.delete");
    node.dispatchEvent(new Event("click"));
    assert.equal(node.textContent, "Delete game and conversation?");
    t.mock.timers.tick(5000);
    assert.equal(node.textContent, "Delete");
    node.dispatchEvent(new Event("click"));
    assert.deepEqual(calls.delete, []);
  });
});
