/* Tests run against the BUILT bundle (dist/extension.js), not the sources, so
   they also cover the build: CSS scoping, the rem rescale, and the absence of
   bare imports are all properties of the artifact Canvas actually loads.

   Run: npm test  (after npm run build)
*/

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseHTML } from "linkedom";

const here = dirname(fileURLToPath(import.meta.url));
const MANIFEST = JSON.parse(
  readFileSync(join(here, "..", "canvas-extension.json"), "utf8"),
);
// The bundle is wherever the manifest says the entrypoint is.
const DIST = join(here, "..", MANIFEST.entrypoint);

/* linkedom gives us a DOM without a browser. The bundle reads these as
   globals at module scope, so they must exist before it is imported. */
function installDom() {
  const { window, document } = parseHTML(
    "<!doctype html><html><head></head><body></body></html>",
  );
  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  /* linkedom exposes HTMLSelectElement.value as a getter only; real browsers
     have a setter that selects the matching <option>. The extension assigns
     select.value (as any DOM code would), so add the missing setter rather
     than contort the extension to suit the test double. */
  const selectValue = Object.getOwnPropertyDescriptor(
    window.HTMLSelectElement.prototype,
    "value",
  );
  if (selectValue && !selectValue.set) {
    Object.defineProperty(window.HTMLSelectElement.prototype, "value", {
      get: selectValue.get,
      set(next) {
        for (const option of this.querySelectorAll("option")) {
          if (option.getAttribute("value") === next) option.setAttribute("selected", "");
          else option.removeAttribute("selected");
        }
      },
      configurable: true,
    });
  }

  globalThis.window = window;
  globalThis.document = document;
  globalThis.localStorage = localStorage;
  globalThis.HTMLElement = window.HTMLElement;
  if (!window.location) window.location = { pathname: "/" };
  return { window, document, store };
}

const dom = installDom();
const { activate, mountBoard } = await import(`file://${DIST}`);

/** Minimal host double matching the v1 ABI. */
function makeHost(overrides = {}) {
  const registered = [];
  return {
    apiVersion: "1",
    extension: { name: "kanban-manager", version: "0.1.0", resolvedRef: "test" },
    backend: { id: "test-backend", kind: "local", orgId: null },
    registerPage(id, mount) {
      registered.push({ id, mount });
      return () => registered.splice(0, registered.length);
    },
    navigate() {},
    agentServer: { request: async () => ({}) },
    registered,
    ...overrides,
  };
}

/* The board reaches the agent server only through host.agentServer.request,
   so a host whose request() is programmable is the whole seam. Returns the
   host plus the recorded calls. */
/* Reads use a cache-busting `_` param, so pull `path` out of the query
   properly rather than splitting on "path=". */
function filePath(url) {
  return new URL(url, "http://x").searchParams.get("path") || "";
}

function hostWithStore({
  home = "/home/tester",
  files = {},
  workspaces = {},
  /* What /api/file/search_subdirs reports under every workspace parent. */
  subdirs = [],
  /* Automation backend doubles, keyed by id. `null` for an id the backend
     doesn't have, which is how a deleted automation looks. */
  automations = {},
  /* Agent-server conversation metadata keyed by id, each optionally carrying
     `events` for the action-summary search. An id that isn't here 404s, which
     is how a deleted conversation looks. */
  conversations = {},
  createdAutomationId = "auto-created",
  /* Metadata (and seeded `events`) the agent server answers with for a
     conversation created through POST /api/conversations — the manager chat. */
  createdConversationId = "conv-created",
  createdConversation = null,
  /* Awaited before a download is served, so a test can hold a read open and
     make a response land after something else happened. */
  beforeRead = null,
  /* The same, for a directory listing — the read the board is assembled from. */
  beforeList = null,
  /* The agent server's LLM profiles, which fill the request-settings picker. */
  profiles = { profiles: [], active_profile: null },
} = {}) {
  const calls = [];
  const disk = new Map(Object.entries(files));
  const host = makeHost({
    agentServer: {
      async request({ path, method = "GET", body } = {}) {
        calls.push({ path, method, body });
        if (path === "/api/file/home") return { home };
        if (path === "/api/profiles") return profiles;
        if (path === "/api/workspaces") return workspaces;
        if (path.startsWith("/api/automation/v1")) {
          const rest = path.slice("/api/automation/v1".length);
          if (method === "POST" && rest === "") return { id: createdAutomationId };
          if (rest.startsWith("?")) return { automations: [] };
          const id = rest.split("/")[1]?.split("?")[0];
          if (method === "PATCH") {
            if (!automations[id]) {
              const err = new Error("404 not found");
              err.status = 404;
              throw err;
            }
            Object.assign(automations[id], body);
            return automations[id];
          }
          if (method === "DELETE") {
            if (!automations[id]) {
              const err = new Error("404 not found");
              err.status = 404;
              throw err;
            }
            const gone = automations[id];
            delete automations[id];
            return gone;
          }
          if (rest.endsWith("/runs?limit=10")) return { runs: [] };
          if (!automations[id]) {
            const err = new Error("404 not found");
            err.status = 404;
            throw err;
          }
          return automations[id];
        }
        if (path === "/api/conversations" && method === "POST") {
          conversations[createdConversationId] = createdConversation || {
            id: createdConversationId, execution_status: "running", events: [],
          };
          return { id: createdConversationId };
        }
        if (path.startsWith("/api/conversations/")) {
          const rest = path.slice("/api/conversations/".length);
          const meta = conversations[rest.split(/[?/]/)[0]];
          /* An Error stands in for a conversation lookup that failed for a
             reason other than "gone" — the destructive-action guard has to
             treat that differently from a 404. */
          if (meta instanceof Error) throw meta;
          if (!meta) {
            const err = new Error("404 not found");
            err.status = 404;
            throw err;
          }
          if (rest.includes("/events/search")) return { items: meta.events || [] };
          if (rest.endsWith("/events") && method === "POST") {
            // A user message becomes an event on the conversation, which is
            // how the chat window gets it back.
            meta.events = [...(meta.events || []), {
              id: `ev-${(meta.events || []).length + 1}`,
              kind: "MessageEvent",
              source: "user",
              timestamp: new Date(Date.now() + 1000).toISOString(),
              llm_message: {
                role: body?.role,
                content: (body?.content || []).map((c) => ({ type: "text", ...c })),
              },
            }];
            return {};
          }
          return meta;
        }
        if (path.startsWith("/api/file/download")) {
          const target = filePath(path);
          if (!disk.has(target)) {
            const err = new Error(`404 not found: ${target}`);
            err.status = 404;
            throw err;
          }
          /* A real response carries the bytes as they were when it was
             served, so snapshot before yielding: a caller must not see a
             later write through the object it read, and a held read must
             answer with what the file said when it was requested. */
          const served = structuredClone(disk.get(target));
          if (beforeRead) await beforeRead(target);
          return served;
        }
        if (path.startsWith("/api/file/search_subdirs")) {
          // Outside the store this listing is the workspace picker walking the
          // agent server's workspace parents.
          if (!filePath(path).startsWith(`${home}/.openhands/vibe-manager`)) {
            return { items: subdirs };
          }
          // Tickets are enumerated by listing directories, so the fake disk
          // has to derive the immediate child dirs of `path` from its keys.
          const dir = `${filePath(path)}/`;
          const names = new Set();
          for (const key of disk.keys()) {
            if (!key.startsWith(dir)) continue;
            const rest = key.slice(dir.length);
            if (rest.includes("/")) names.add(rest.split("/")[0]);
          }
          if (!names.size && ![...disk.keys()].some((k) => k.startsWith(dir))) {
            const err = new Error(`404 not found: ${dir}`);
            err.status = 404;
            throw err;
          }
          const items = [...names].map((name) => ({ name }));
          if (beforeList) await beforeList(filePath(path));
          return { items, next_page_id: null };
        }
        if (path.startsWith("/api/file/create_directory")) return {};
        if (path.startsWith("/api/file/upload")) {
          /* The real endpoint takes multipart and stores the file's bytes, so
             unwrap the FormData the store sends and keep parsed JSON on the
             fake disk (which is what download hands back). */
          const target = filePath(path);
          const file = body instanceof FormData ? body.get("file") : null;
          disk.set(target, file ? JSON.parse(await file.text()) : body);
          return {};
        }
        return {};
      },
    },
  });
  return { host, calls, disk, conversations };
}

function makeContainer() {
  const el = dom.document.createElement("div");
  dom.document.body.appendChild(el);
  return el;
}

describe("activate", () => {
  it("registers exactly the pages declared in the manifest", () => {
    const host = makeHost();
    activate(host);
    assert.equal(host.registered.length, 1);
    assert.deepEqual(
      host.registered.map((r) => r.id),
      MANIFEST.contributes.pages.map((p) => p.id),
    );
  });

  it("returns the unregister function so Canvas can dispose activation", () => {
    const unregister = () => {};
    const host = makeHost({ registerPage: () => unregister });
    assert.equal(activate(host), unregister);
  });

  it("fails clearly on an unsupported host API version", () => {
    const host = makeHost({ apiVersion: "2" });
    assert.throws(() => activate(host), /requires Canvas host API 1/);
  });
});

describe("mount", () => {
  it("needs no configuration: opens the store on the connected backend", async () => {
    dom.store.clear();
    const { host, calls } = hostWithStore();
    const container = makeContainer();
    const dispose = mountBoard({ container, path: "", navigate: () => {}, host });

    await waitFor(() => calls.some((c) => c.path === "/api/workspaces"));

    assert.equal(calls[0].path, "/api/file/home", "resolves the store root first");
    assert.equal(
      container.querySelector("#api-setup").hasAttribute("hidden"),
      true,
      "no setup screen: there is nothing to configure",
    );
    dispose();
  });

  it("reads the board out of the agent server filesystem", async () => {
    dom.store.clear();
    const workspace = { id: "w1", name: "demo", path: "/git/demo", max_concurrent: 2 };
    const home = "/home/tester";
    const root = `${home}/.openhands/vibe-manager`;
    const { host, calls } = hostWithStore({
      home,
      files: {
        [`${root}/index.json`]: { workspaces: [workspace] },
        [`${root}/workspaces/w1/tickets/t1/ticket.json`]: {
          id: "t1",
          status: "pending",
          entries: [{ id: "e1", author: "user", body: "hello", created_at: 1 }],
        },
      },
    });

    const container = makeContainer();
    const dispose = mountBoard({ container, path: "demo", navigate: () => {}, host });

    await waitFor(() => container.textContent.includes("hello"));
    assert.ok(
      calls.some((c) => c.path.includes(
        encodeURIComponent(`${root}/workspaces/w1/tickets/t1/ticket.json`))),
      "ticket read from the store path under the resolved home",
    );
    dispose();
  });

  it("renders all five lanes", async () => {
    dom.store.clear();
    const { host } = hostWithStore();
    const container = makeContainer();
    const dispose = mountBoard({ container, path: "", navigate: () => {}, host });
    await waitFor(() => container.querySelector("#empty-state"));
    assert.equal(container.querySelectorAll(".col").length, 5);
    dispose();
  });

  it("surfaces an unreachable agent server instead of failing silently", async () => {
    dom.store.clear();
    const host = makeHost({
      agentServer: {
        request: async () => {
          throw new Error("502 Bad Gateway");
        },
      },
    });
    const container = makeContainer();
    const dispose = mountBoard({ container, path: "", navigate: () => {}, host });

    await waitFor(() => {
      const err = container.querySelector("#api-setup-error");
      return err && !err.hasAttribute("hidden");
    });
    assert.match(
      container.querySelector("#api-setup-error").textContent,
      /Couldn't reach the agent server/,
    );
    dispose();
  });

  it("tolerates a malformed board file without throwing", async () => {
    dom.store.clear();
    const home = "/home/tester";
    const root = `${home}/.openhands/vibe-manager`;
    const { host } = hostWithStore({
      home,
      files: { [`${root}/index.json`]: { nonsense: true } },
    });
    const container = makeContainer();
    const dispose = mountBoard({ container, path: "", navigate: () => {}, host });
    await waitFor(() => container.querySelector("#workspace-select"));
    dispose();
  });

  it("disposer removes all DOM and stops polling", async () => {
    dom.store.clear();
    const { host, calls } = hostWithStore();
    const container = makeContainer();
    const dispose = mountBoard({ container, path: "", navigate: () => {}, host });
    await waitFor(() => calls.length > 0);

    dispose();
    assert.equal(container.childElementCount, 0, "container emptied");

    const afterDispose = calls.length;
    await sleep(60);
    assert.equal(calls.length, afterDispose, "no further requests after dispose");
  });

  it("removes its stylesheet only when the last mount is disposed", () => {
    dom.store.clear();
    const a = makeContainer();
    const b = makeContainer();
    const disposeA = mountBoard({
      container: a, path: "", navigate: () => {}, host: hostWithStore().host,
    });
    const disposeB = mountBoard({
      container: b, path: "", navigate: () => {}, host: hostWithStore().host,
    });

    assert.ok(dom.document.getElementById("vibe-ext-style"), "style injected");
    disposeA();
    assert.ok(
      dom.document.getElementById("vibe-ext-style"),
      "style survives while a mount remains",
    );
    disposeB();
    assert.equal(
      dom.document.getElementById("vibe-ext-style"),
      null,
      "style removed with the last mount",
    );
  });

  it("scopes the light theme to its own root, never the host document", () => {
    dom.store.clear();
    dom.store.set("vibe.theme", "light");
    const container = makeContainer();
    const dispose = mountBoard({
      container,
      path: "",
      navigate: () => {},
      host: hostWithStore().host,
    });
    const root = container.querySelector(".vibe-ext");
    assert.equal(root.getAttribute("data-theme"), "light");
    assert.equal(
      dom.document.documentElement.getAttribute("data-theme"),
      null,
      "host <html> untouched",
    );
    dispose();
  });

  /* The primary colour is a per-workspace field on index.json, and the theme
     is derived from it in CSS — so the whole feature is "the root carries the
     workspace's accent, and picking one writes it back". */
  it("themes the board with the workspace's primary colour", async () => {
    dom.store.clear();
    const home = "/home/tester";
    const root = `${home}/.openhands/vibe-manager`;
    const indexPath = `${root}/index.json`;
    const workspace = {
      id: "w1",
      name: "demo",
      path: "/git/demo",
      max_concurrent: 2,
      accent: "teal",
    };
    const { host, disk } = hostWithStore({
      home,
      files: {
        [indexPath]: { workspaces: [workspace] },
        [`${root}/workspaces/w1/board.json`]: { tickets: [] },
      },
    });

    const container = makeContainer();
    const dispose = mountBoard({ container, path: "demo", navigate: () => {}, host });
    const extRoot = container.querySelector(".vibe-ext");

    await waitFor(() => extRoot.getAttribute("data-accent") === "teal");
    assert.equal(
      container.querySelectorAll(".accent-swatch").length,
      10,
      "ten primaries to choose from",
    );
    assert.equal(
      container
        .querySelector('.accent-swatch[data-accent="teal"]')
        .getAttribute("aria-checked"),
      "true",
    );
    assert.equal(
      dom.document.documentElement.getAttribute("data-accent"),
      null,
      "host <html> untouched",
    );

    container.querySelector('.accent-swatch[data-accent="rose"]').dispatchEvent(
      new dom.window.Event("click", { bubbles: true }),
    );
    await waitFor(() => disk.get(indexPath)?.workspaces[0].accent === "rose");
    await waitFor(() => extRoot.getAttribute("data-accent") === "rose");
    dispose();
  });

  /* Preferences are workspace settings in the store, not browser state: the
     board adopts the record's theme and writes a toggle straight back to it. */
  it("takes the theme and the verified toggle from the workspace record", async () => {
    dom.store.clear();
    const home = "/home/tester";
    const root = `${home}/.openhands/vibe-manager`;
    const indexPath = `${root}/index.json`;
    const workspace = {
      id: "w1",
      name: "demo",
      path: "/git/demo",
      max_concurrent: 2,
      theme: "light",
      show_verified: false,
    };
    const { host, disk } = hostWithStore({
      home,
      files: {
        [indexPath]: { workspaces: [workspace] },
        [`${root}/workspaces/w1/board.json`]: { tickets: [] },
      },
    });

    const container = makeContainer();
    const dispose = mountBoard({ container, path: "demo", navigate: () => {}, host });
    const extRoot = container.querySelector(".vibe-ext");
    await waitFor(() => extRoot.getAttribute("data-theme") === "light");

    const toggle = container.querySelector("#show-verified");
    assert.equal(
      toggle.closest(".col").dataset.status,
      "finished",
      "the switch rides the Finished column's header, beside the lane it reveals",
    );
    assert.equal(toggle.textContent.trim(), "", "an icon, not a label");
    assert.equal(toggle.getAttribute("aria-label"), "Show verified");

    toggle.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
    await waitFor(() => disk.get(indexPath)?.workspaces[0].show_verified === true);
    assert.equal(toggle.getAttribute("aria-pressed"), "true");
    assert.equal(toggle.getAttribute("aria-label"), "Hide verified");
    assert.ok(toggle.classList.contains("active"), "on state is visible, not just spoken");
    dispose();
  });

  /* The control is deliberately unlabelled and sits with the workspace it
     belongs to, so its identity is "the dot beside the workspace picker". */
  it("puts the primary-colour picker beside the workspace picker, as a bare dot", async () => {
    dom.store.clear();
    const container = makeContainer();
    const dispose = mountBoard({
      container,
      path: "",
      navigate: () => {},
      host: hostWithStore().host,
    });

    const picker = container.querySelector(".control-workspace");
    assert.equal(picker.nextElementSibling.id, "ctl-accent");
    const toggle = container.querySelector("#accent-toggle");
    assert.equal(toggle.textContent.trim(), "", "no text label, just the dot");
    assert.ok(toggle.querySelector(".accent-dot"));
    assert.equal(toggle.getAttribute("aria-label"), "Primary colour");
    dispose();
  });

  it("falls back to the default primary for a workspace without one", async () => {
    dom.store.clear();
    const home = "/home/tester";
    const root = `${home}/.openhands/vibe-manager`;
    const { host } = hostWithStore({
      home,
      files: {
        [`${root}/index.json`]: {
          workspaces: [{ id: "w1", name: "demo", path: "/git/demo", max_concurrent: 2 }],
        },
        [`${root}/workspaces/w1/board.json`]: { tickets: [] },
      },
    });

    const container = makeContainer();
    const dispose = mountBoard({ container, path: "demo", navigate: () => {}, host });
    await waitFor(
      () => container.querySelector(".vibe-ext").getAttribute("data-accent") === "ember",
    );
    dispose();
  });

  it("treats the route remainder as the workspace name", async () => {
    dom.store.clear();
    const home = "/home/tester";
    const root = `${home}/.openhands/vibe-manager`;
    const workspace = {
      id: "w1",
      name: "demo",
      path: "/git/demo",
      max_concurrent: 3,
      push_mode: "main",
    };
    const { host, calls } = hostWithStore({
      home,
      files: {
        [`${root}/index.json`]: { workspaces: [workspace] },
        [`${root}/workspaces/w1/tickets/`]: {},
      },
    });

    const container = makeContainer();
    const dispose = mountBoard({ container, path: "demo", navigate: () => {}, host });

    // Resolving the name to w1 and listing its tickets is the whole behaviour.
    await waitFor(() =>
      calls.some((c) => c.path.startsWith("/api/file/search_subdirs")
        && c.path.includes(encodeURIComponent(`${root}/workspaces/w1/tickets`))),
    );
    dispose();
  });

  /* Submitting is the one path that writes. It regressed silently once
     (the composer passed {body} where the store wanted a string), so these
     assert the ticket actually lands in the store, not just that a handler
     ran. */
  describe("submitting a new request", () => {
    const home = "/home/tester";
    const root = `${home}/.openhands/vibe-manager`;
    const ticketsDir = `${root}/workspaces/w1/tickets`;
    const workspace = { id: "w1", name: "demo", path: "/git/demo", max_concurrent: 2 };

    async function mountWithComposer(opts = {}) {
      dom.store.clear();
      const ctx = hostWithStore({
        home,
        files: {
          [`${root}/index.json`]: { workspaces: [workspace] },
          [`${ticketsDir}/`]: {},
        },
        ...opts,
      });
      const container = makeContainer();
      const dispose = mountBoard({ container, path: "demo", navigate: () => {}, host: ctx.host });
      /* The composer is in the initial markup, so waiting for it would race
         the workspace lookup and submit into a board that isn't open yet. */
      await waitFor(() =>
        ctx.calls.some((c) => c.path.startsWith("/api/file/search_subdirs")
          && c.path.includes(encodeURIComponent(ticketsDir))),
      );
      return { ...ctx, container, dispose };
    }

    // Tickets are separate files now, so collect them off the fake disk.
    const written = (disk) => [...disk.entries()]
      .filter(([k]) => k.startsWith(`${ticketsDir}/`) && k.endsWith("/ticket.json"))
      .map(([, v]) => v);

    /* linkedom has no KeyboardEvent constructor, so carry the fields the
       handler actually reads on a plain Event. */
    function keydown(key, props = {}) {
      const e = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
      Object.assign(e, { key, shiftKey: false, metaKey: false, ctrlKey: false, ...props });
      return e;
    }

    it("creates the ticket when the form is submitted", async () => {
      const { container, disk, dispose } = await mountWithComposer();
      container.querySelector("#new-ticket-body").value = "ship it";
      container.querySelector("#new-ticket-form").dispatchEvent(
        new dom.window.Event("submit", { bubbles: true, cancelable: true }),
      );

      await waitFor(() => written(disk).length === 1);
      const [ticket] = written(disk);
      assert.equal(ticket.status, "pending");
      assert.equal(ticket.entries[0].body, "ship it", "body survives the round trip");
      assert.equal(ticket.entries[0].author, "user");
      assert.equal(ticket.llm_profile, null, "defaults to the manager's choice of model");
      assert.equal(ticket.max_budget, 10, "defaults to a $10 budget");
      dispose();
    });

    it("offers the agent server's profiles, manager's choice first", async () => {
      const { container, dispose } = await mountWithComposer({
        profiles: {
          profiles: [
            { name: "fable", model: "anthropic/claude-fable-5" },
            { name: "opus", model: "anthropic/claude-opus-5" },
          ],
          active_profile: "opus",
        },
      });
      const options = () => [...container.querySelectorAll("#settings-profile option")];
      await waitFor(() => options().length === 3);
      assert.deepEqual(
        options().map((o) => [o.getAttribute("value"), o.textContent]),
        [["", "Manager's choice"], ["fable", "fable"], ["opus", "opus (default)"]],
      );
      dispose();
    });

    it("stores the agent and budget on the workspace and uses them for tickets", async () => {
      const { container, disk, dispose } = await mountWithComposer({
        profiles: {
          profiles: [{ name: "opus", model: "anthropic/claude-opus-5" }],
          active_profile: "opus",
        },
      });
      const menu = container.querySelector("#settings-menu");
      assert.equal(menu.hasAttribute("hidden"), true, "settings start collapsed");
      container.querySelector("#settings-toggle").dispatchEvent(
        new dom.window.Event("click", { bubbles: true }),
      );
      assert.equal(menu.hasAttribute("hidden"), false, "the ⚙ button reveals them");
      assert.ok(
        container.querySelector("#settings-menu #push-mode"),
        "where changes land lives in the settings popover",
      );

      await waitFor(
        () => container.querySelectorAll("#settings-profile option").length === 2,
      );
      const profile = container.querySelector("#settings-profile");
      profile.value = "opus";
      profile.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
      const budget = container.querySelector("#settings-budget");
      budget.value = "25";
      budget.dispatchEvent(new dom.window.Event("change", { bubbles: true }));

      // The settings are the workspace's, not the form's: they land in the store.
      const indexPath = `${root}/index.json`;
      await waitFor(() => disk.get(indexPath)?.workspaces[0].llm_profile === "opus");
      await waitFor(() => disk.get(indexPath)?.workspaces[0].max_budget === 25);

      container.querySelector("#new-ticket-body").value = "spare no expense";
      container.querySelector("#new-ticket-form").dispatchEvent(
        new dom.window.Event("submit", { bubbles: true, cancelable: true }),
      );

      await waitFor(() => written(disk).length === 1);
      const [ticket] = written(disk);
      assert.equal(ticket.llm_profile, "opus");
      assert.equal(ticket.max_budget, 25);
      dispose();
    });

    it("creates the ticket when Enter is pressed in the composer", async () => {
      const { container, disk, dispose } = await mountWithComposer();
      const ta = container.querySelector("#new-ticket-body");
      ta.value = "via enter";
      ta.dispatchEvent(keydown("Enter"));

      await waitFor(() => written(disk).length === 1);
      assert.equal(written(disk)[0].entries[0].body, "via enter");
      dispose();
    });

    it("leaves Shift+Enter to insert a newline", async () => {
      const { container, disk, dispose } = await mountWithComposer();
      const ta = container.querySelector("#new-ticket-body");
      ta.value = "not yet";
      ta.dispatchEvent(keydown("Enter", { shiftKey: true }));

      await sleep(80);
      assert.equal(written(disk).length, 0, "no ticket written");
      dispose();
    });

    it("ignores an empty composer", async () => {
      const { container, disk, dispose } = await mountWithComposer();
      container.querySelector("#new-ticket-body").value = "   ";
      container.querySelector("#new-ticket-form").dispatchEvent(
        new dom.window.Event("submit", { bubbles: true, cancelable: true }),
      );

      await sleep(80);
      assert.equal(written(disk).length, 0, "whitespace is not a request");
      dispose();
    });

    /* The board is polled every 5s, so a read is usually in flight when the
       user submits. That response was captured before the ticket existed, and
       rendering it drops the brand new card out of pending until the next
       poll — the "cards don't always show up" report. */
    it("keeps the new card when a read from before it lands late", async () => {
      dom.store.clear();
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      let boardReads = 0;
      const ctx = hostWithStore({
        home,
        files: {
          [`${root}/index.json`]: { workspaces: [workspace] },
          [`${ticketsDir}/`]: {},
        },
        // The board is now assembled from a listing, so that is the read to
        // hold open to reproduce a stale poll landing after a submit.
        beforeList: async (target) => {
          if (target === ticketsDir && ++boardReads === 1) await held;
        },
      });
      const container = makeContainer();
      const dispose = mountBoard({
        container, path: "demo", navigate: () => {}, host: ctx.host,
      });

      try {
        await waitFor(() => boardReads >= 1);
        container.querySelector("#new-ticket-body").value = "ship it";
        container.querySelector("#new-ticket-form").dispatchEvent(
          new dom.window.Event("submit", { bubbles: true, cancelable: true }),
        );

        const pending = () =>
          container.querySelector('.col-cards[data-status="pending"]').textContent;
        await waitFor(() => written(ctx.disk).length === 1);
        await waitFor(() => pending().includes("ship it"));

        release();
        await sleep(80);
        assert.match(pending(), /ship it/, "the card is still in pending");
      } finally {
        // Without this a failure leaves the poll timer holding the runner open.
        release();
        dispose();
      }
    });
  });
});

/* The manager control is the only part of the board that writes to the
   automation backend, and "no manager yet" is the state a fresh install is in
   — so these drive it end to end: the orange offer, the tarball upload, the
   created automation landing on the workspace, and stopping it again. */
describe("manager control", () => {
  const home = "/home/tester";
  const root = `${home}/.openhands/vibe-manager`;
  const indexPath = `${root}/index.json`;

  function workspace(extra = {}) {
    return {
      id: "w1",
      name: "demo",
      path: "/git/demo",
      max_concurrent: 2,
      push_mode: "main",
      automation_id: null,
      ...extra,
    };
  }

  /* The tarball upload is a raw fetch (the host client would JSON-stringify
     the gzip bytes), so the backend registry Canvas keeps in localStorage and
     `fetch` itself are part of the seam. */
  function stubUpload() {
    const uploads = [];
    dom.store.set(
      "openhands-backends",
      JSON.stringify([{ id: "test-backend", host: "https://canvas.example", apiKey: "k" }]),
    );
    const original = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      uploads.push({ url: String(url), init });
      return {
        ok: true,
        status: 201,
        json: async () => ({ tarball_path: "oh-internal://uploads/abc" }),
      };
    };
    return { uploads, restore: () => { globalThis.fetch = original; } };
  }

  async function mount(ws, options = {}) {
    dom.store.clear();
    const ctx = hostWithStore({
      home,
      files: {
        [indexPath]: { workspaces: [ws] },
        [`${root}/workspaces/w1/board.json`]: { version: 1, workspace_id: "w1", tickets: [] },
      },
      ...options,
    });
    const container = makeContainer();
    const dispose = mountBoard({ container, path: "demo", navigate: () => {}, host: ctx.host });
    await waitFor(() => !container.querySelector("#mgr-badge").hasAttribute("hidden"));
    return { ...ctx, container, dispose };
  }

  const badgeText = (container) => container.querySelector("#mgr-text").textContent;

  it("offers to start a manager when the workspace has none", async () => {
    const { container, dispose } = await mount(workspace());
    const badge = container.querySelector("#mgr-badge");
    assert.equal(badgeText(container), "Start manager");
    assert.ok(badge.classList.contains("start"), "orange start state");
    assert.equal(
      container.querySelector("#mgr-stop").hasAttribute("hidden"),
      true,
      "nothing to stop yet",
    );
    dispose();
  });

  it("creates the automation and records it on the workspace", async () => {
    const { container, calls, disk, dispose } = await mount(workspace(), {
      createdAutomationId: "auto-9",
    });
    // After the mount: it clears localStorage, where the backend registry lives.
    const upload = stubUpload();
    try {
      container.querySelector("#mgr-badge").dispatchEvent(
        new dom.window.Event("click", { bubbles: true }),
      );
      await waitFor(() => disk.get(indexPath).workspaces[0].automation_id === "auto-9");

      assert.equal(upload.uploads.length, 1, "tarball uploaded once");
      const [{ url, init }] = upload.uploads;
      assert.match(url, /^https:\/\/canvas\.example\/api\/automation\/v1\/uploads\?/);
      assert.equal(init.headers["Content-Type"], "application/gzip");
      assert.ok(init.body instanceof Blob, "the gzip bytes go up as a blob");

      const created = calls.find((c) => c.method === "POST" && c.path === "/api/automation/v1");
      assert.ok(created, "automation created");
      assert.equal(created.body.trigger.schedule, "* * * * *");
      assert.equal(created.body.entrypoint, "python3 main.py");
      assert.equal(created.body.tarball_path, "oh-internal://uploads/abc");
      assert.match(created.body.name, /demo \(w1\)/, "app.py's naming, so it is not duplicated");
    } finally {
      upload.restore();
      dispose();
    }
  });

  it("shows the running manager with a way to stop it", async () => {
    const { container, dispose } = await mount(workspace({ automation_id: "auto-1" }), {
      automations: { "auto-1": { id: "auto-1", enabled: true } },
    });
    await waitFor(() => !container.querySelector("#mgr-stop").hasAttribute("hidden"));
    assert.equal(container.querySelector("#mgr-badge").classList.contains("start"), false);
    dispose();
  });

  /* Status and start/stop are one control, not two things that happen to sit
     next to each other. */
  it("keeps the status and the stop button in one group", async () => {
    const { container, dispose } = await mount(workspace({ automation_id: "auto-1" }), {
      automations: { "auto-1": { id: "auto-1", enabled: true } },
    });
    await waitFor(() => !container.querySelector("#mgr-stop").hasAttribute("hidden"));
    const group = container.querySelector("#mgr-group");
    assert.equal(container.querySelector("#mgr-badge").parentElement, group);
    assert.equal(container.querySelector("#mgr-stop").parentElement, group);
    assert.equal(group.getAttribute("role"), "group");
    dispose();
  });

  it("stopping disables the automation and offers to start it again", async () => {
    const automations = { "auto-1": { id: "auto-1", enabled: true } };
    const { container, calls, dispose } = await mount(
      workspace({ automation_id: "auto-1" }),
      { automations },
    );
    await waitFor(() => !container.querySelector("#mgr-stop").hasAttribute("hidden"));
    container.querySelector("#mgr-stop").dispatchEvent(
      new dom.window.Event("click", { bubbles: true }),
    );

    await waitFor(() => badgeText(container) === "Start manager");
    const patch = calls.find((c) => c.method === "PATCH" && c.path === "/api/automation/v1/auto-1");
    assert.deepEqual(patch.body, { enabled: false });
    assert.equal(automations["auto-1"].enabled, false, "the automation is kept, disabled");
    assert.equal(container.querySelector("#mgr-stop").hasAttribute("hidden"), true);
    dispose();
  });

  it("offers a start when the workspace points at an automation that is gone", async () => {
    const { container, dispose } = await mount(workspace({ automation_id: "auto-gone" }), {
      automations: {},
    });
    await waitFor(() => badgeText(container) === "Start manager");
    dispose();
  });
});

describe("workspace picker", () => {
  /* The store reports a candidate as {path, name} only, so the old
     `${name}${is_git ? "" : " (not git)"}` label tagged every available
     workspace as "not git". Names, nothing else. */
  it("lists candidate workspaces by name alone", async () => {
    dom.store.clear();
    const { host } = hostWithStore({
      workspaces: { workspaceParents: [{ path: "/git" }] },
      subdirs: [{ path: "/git/demo", name: "demo" }],
    });
    const container = makeContainer();
    const dispose = mountBoard({ container, path: "", navigate: () => {}, host });
    await waitFor(() =>
      [...container.querySelectorAll("#workspace-select option")].some(
        (o) => o.getAttribute("value") === "/git/demo",
      ),
    );
    const option = [...container.querySelectorAll("#workspace-select option")].find(
      (o) => o.getAttribute("value") === "/git/demo",
    );
    assert.equal(option.textContent, "demo");
    dispose();
  });

  it("links unfinished projects with their own colours and visible tooltips", async () => {
    dom.store.clear();
    const home = "/home/tester";
    const root = `${home}/.openhands/vibe-manager`;
    const workspaces = [
      {
        id: "w-alpha", name: "Alpha", path: "/git/alpha",
        max_concurrent: 2, accent: "jade",
      },
      {
        id: "w-beta", name: "Beta", path: "/git/beta",
        max_concurrent: 2, accent: "azure",
      },
      {
        id: "w-done", name: "Done", path: "/git/done",
        max_concurrent: 2, accent: "slate",
      },
    ];
    const ticket = (id, status) => ({
      id, status, entries: [{ id: `e-${id}`, author: "user", body: id, created_at: 1 }],
    });
    const files = {
      [`${root}/index.json`]: { workspaces },
      [`${root}/workspaces/w-alpha/board.json`]: {
        tickets: [ticket("pending", "pending"), ticket("working", "in_progress"),
          ticket("finished", "finished")],
      },
      [`${root}/workspaces/w-beta/board.json`]: {
        tickets: [ticket("waiting", "needs_input"), ticket("verified", "verified")],
      },
      [`${root}/workspaces/w-done/board.json`]: {
        tickets: [ticket("done", "finished"), ticket("checked", "verified")],
      },
    };
    const { host } = hostWithStore({ home, files });
    const navigated = [];
    const container = makeContainer();
    const dispose = mountBoard({
      container, path: "Alpha", navigate: (target) => navigated.push(target), host,
    });

    try {
      await waitFor(() => container.querySelectorAll(".workspace-indicator").length === 1);
      let indicator = container.querySelector(".workspace-indicator");
      assert.equal(indicator.dataset.path, "/git/beta", "the active Alpha badge is hidden");
      assert.equal(indicator.dataset.accent, "azure", "Beta uses its own primary colour");
      assert.equal(indicator.textContent, "1");
      assert.equal(indicator.hasAttribute("title"), false, "native title tooltips are not used");
      assert.equal(indicator.getAttribute("aria-label"), "Beta: 1 unfinished card");
      const tooltip = indicator.parentElement.querySelector('[role="tooltip"]');
      assert.equal(tooltip.textContent, "Beta");
      assert.equal(indicator.getAttribute("aria-describedby"), tooltip.id);
      assert.equal(
        container.querySelector("#workspace-indicators").nextElementSibling.id,
        "workspace-select",
        "indicators sit immediately left of the project picker",
      );
      assert.match(
        document.getElementById("vibe-ext-style").textContent,
        /workspace-indicator-item:hover[^}]+workspace-indicator-tooltip/,
        "the rendered tooltip is exposed on hover",
      );

      indicator.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
      await waitFor(() => navigated.includes("/extensions/kanban-manager/board/Beta"));
      assert.equal(container.querySelector("#workspace-select").value, "/git/beta");
      await waitFor(() =>
        container.querySelector('.workspace-indicator[data-path="/git/alpha"]') !== null,
      );
      indicator = container.querySelector(".workspace-indicator");
      assert.equal(indicator.dataset.path, "/git/alpha", "the new active Beta badge is hidden");
      assert.equal(indicator.dataset.accent, "jade", "Alpha keeps its own primary colour");
      assert.equal(indicator.textContent, "2");
      assert.equal(indicator.parentElement.querySelector('[role="tooltip"]').textContent, "Alpha");
    } finally {
      dispose();
    }
  });
});

describe("worker activity indicator", () => {
  function conversation(status, summary) {
    return {
      execution_status: status,
      agent: { llm: { model: "anthropic/claude-fable-5" } },
      events: [
        {
          tool_call: { name: "terminal", arguments: JSON.stringify({ summary }) },
          timestamp: "2026-08-29T19:37:00Z",
        },
      ],
    };
  }

  function ticket(id, convId) {
    return {
      id,
      status: "in_progress",
      conversation_id: convId,
      entries: [{ id: `e-${id}`, author: "user", body: "beat counter", created_at: 1 }],
    };
  }

  /* The pulsing dot means "this worker is still acting". It kept pulsing after
     the conversation ended, so a finished card claimed live telemetry. */
  it("pulses for a running worker and shows a checkmark once it ends", async () => {
    dom.store.clear();
    const home = "/home/tester";
    const root = `${home}/.openhands/vibe-manager`;
    const { host } = hostWithStore({
      home,
      files: {
        [`${root}/index.json`]: {
          workspaces: [{ id: "w1", name: "demo", path: "/git/demo", max_concurrent: 3 }],
        },
        [`${root}/workspaces/w1/board.json`]: {
          tickets: [
            ticket("t-run", "c-run"),
            ticket("t-done", "c-done"),
            ticket("t-err", "c-err"),
          ],
        },
      },
      conversations: {
        "c-run": conversation("running", "Editing the beat counter"),
        "c-done": conversation("finished", "Pushed beat/cycle divisor readout to main"),
        "c-err": conversation("error", "Pushed beat/cycle divisor readout to main"),
      },
    });

    const container = makeContainer();
    const dispose = mountBoard({ container, path: "demo", navigate: () => {}, host });
    const card = (id) => container.querySelector(`.card[data-id="${id}"]`);
    // dispose() in a finally: a failed assertion would otherwise leave the
    // poll timers running and the test runner would never exit.
    try {
      // Summaries and statuses are fetched in the background during the first
      // render, so they only reach the DOM on the next 5s board poll.
      await waitFor(() => card("t-done")?.querySelector(".card-activity"), 8000);

      assert.ok(card("t-run").classList.contains("live"), "running worker keeps the live rail");
      assert.ok(card("t-run").querySelector(".activity-dot"), "running worker pulses");
      assert.equal(card("t-run").querySelector(".activity-check"), null);

      for (const id of ["t-done", "t-err"]) {
        assert.equal(card(id).classList.contains("live"), false, `${id} drops the live rail`);
        assert.ok(card(id).querySelector(".card-activity.done"), `${id} marked done`);
        assert.equal(card(id).querySelector(".activity-dot"), null, `${id} stops pulsing`);
        assert.equal(card(id).querySelector(".activity-check").textContent, "✓");
      }
    } finally {
      dispose();
    }
  });
});

describe("budget and spend", () => {
  const home = "/home/tester";
  const root = `${home}/.openhands/vibe-manager`;

  function conversation(spends) {
    return {
      execution_status: "running",
      agent: { llm: { model: "anthropic/claude-fable-5" } },
      stats: {
        usage_to_metrics: Object.fromEntries(
          Object.entries(spends).map(([usage, cost]) => [usage, { accumulated_cost: cost }]),
        ),
      },
    };
  }

  function ticket(id, convId, maxBudget) {
    return {
      id,
      status: convId ? "in_progress" : "pending",
      conversation_id: convId,
      max_budget: maxBudget,
      entries: [{ id: `e-${id}`, author: "user", body: "spend wisely", created_at: 1 }],
    };
  }

  /* The card has to answer "what is this ticket allowed to spend, and what has
     it spent?" — the same total the poller pauses a worker at. */
  it("shows spend against the budget on every card", async () => {
    dom.store.clear();
    const { host } = hostWithStore({
      home,
      files: {
        [`${root}/index.json`]: {
          workspaces: [{ id: "w1", name: "demo", path: "/git/demo", max_concurrent: 3 }],
        },
        [`${root}/workspaces/w1/board.json`]: {
          tickets: [
            ticket("t-spend", "c-spend", 25),
            ticket("t-over", "c-over", 10),
            ticket("t-idle", null, 10),
          ],
        },
      },
      conversations: {
        // Two LLMs on one conversation: the chip shows their sum.
        "c-spend": conversation({ default: 4, condenser: 0.25 }),
        "c-over": conversation({ default: 12.5 }),
      },
    });

    const container = makeContainer();
    const dispose = mountBoard({ container, path: "demo", navigate: () => {}, host });
    const chip = (id) => container.querySelector(`.card[data-id="${id}"] .chip.budget`);
    try {
      // A ticket with no conversation has nothing to fetch: it reports $0.00
      // of its budget as soon as the board renders.
      await waitFor(() => chip("t-idle"));
      assert.equal(chip("t-idle").textContent, "$0.00 / $10.00");

      // The spends are fetched in the background, so they reach the DOM on the
      // next 5s board poll.
      await waitFor(() => chip("t-spend")?.textContent === "$4.25 / $25.00", 8000);
      assert.equal(
        chip("t-spend").getAttribute("title"),
        "spent $4.25 of the $25.00 budget",
      );
      assert.equal(chip("t-spend").classList.contains("over"), false);

      assert.equal(chip("t-over").textContent, "$12.50 / $10.00");
      assert.ok(chip("t-over").classList.contains("over"), "a ticket past its cap stands out");
      assert.equal(chip("t-idle").classList.contains("over"), false);
    } finally {
      dispose();
    }
  });
});

describe("talk to the manager", () => {
  const home = "/home/tester";
  const root = `${home}/.openhands/vibe-manager`;
  const boardPath = `${root}/workspaces/w1/board.json`;
  const workspace = {
    id: "w1", name: "demo", path: "/git/demo", max_concurrent: 2, push_mode: "main",
  };
  const skillTurn = {
    id: "e1", kind: "MessageEvent", source: "user", timestamp: "2026-05-21T10:00:00",
    llm_message: {
      role: "user",
      content: [{ type: "text", text: "<!-- vibe-manager-skill -->\nYou are the Vibe Manager…" }],
    },
  };
  const greeting = {
    id: "e2", kind: "MessageEvent", source: "agent", timestamp: "2026-05-21T10:00:05",
    llm_message: {
      role: "assistant",
      content: [{ type: "text", text: "3 queued, 1 agent working." }],
    },
  };

  /* The agent settings come back through a raw fetch, because they need an
     X-Expose-Secrets header the host client does not forward. */
  function stubSettings() {
    dom.store.set(
      "openhands-backends",
      JSON.stringify([{ id: "test-backend", host: "https://canvas.example", apiKey: "k" }]),
    );
    const original = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return {
        ok: true,
        status: 200,
        json: async () => ({ agent_settings: { llm: { model: "m" }, tools: [] } }),
      };
    };
    return { calls, restore: () => { globalThis.fetch = original; } };
  }

  async function mount() {
    dom.store.clear();
    const ctx = hostWithStore({
      home,
      files: {
        [`${root}/index.json`]: { workspaces: [workspace] },
        [boardPath]: { version: 1, workspace_id: "w1", tickets: [] },
      },
      createdConversation: {
        id: "conv-created",
        execution_status: "running",
        events: [skillTurn, greeting],
      },
    });
    const container = makeContainer();
    const dispose = mountBoard({ container, path: "demo", navigate: () => {}, host: ctx.host });
    await waitFor(() => ctx.calls.some((c) => c.path.includes(encodeURIComponent(boardPath))));
    return { ...ctx, container, dispose };
  }

  const click = (el) => el.dispatchEvent(new dom.window.Event("click", { bubbles: true }));

  it("starts a conversation pre-loaded with the manager skill", async () => {
    const { container, calls, dispose } = await mount();
    const settings = stubSettings();
    try {
      click(container.querySelector("#manager-chat-open"));
      await waitFor(() =>
        calls.some((c) => c.path === "/api/conversations" && c.method === "POST"));
      const body = calls.find((c) => c.path === "/api/conversations" && c.method === "POST").body;

      // Same workspace association the manager's own conversations get.
      assert.deepEqual(body.workspace, { kind: "LocalWorkspace", working_dir: "/git/demo" });
      assert.equal(body.worktree, false);
      assert.deepEqual(body.tags, { workspace: "/git/demo", viberole: "manager_chat" });
      assert.equal(body.agent_settings.tools, null, "default exec toolset, not a bare agent");

      const skill = body.initial_message.content[0].text;
      assert.match(skill, /## Manager/, "records requests under a Manager section");
      assert.match(skill, /AGENTS\.md/);
      assert.ok(skill.includes(`${root}/bin/w1/vibectl.py`), "knows how to read the board");
      assert.match(skill, /execution_status/, "knows how to read the conversations");
      assert.ok(skill.includes("/git/demo"), "names the project");
    } finally {
      settings.restore();
      dispose();
    }
  });

  it("shows the conversation as a chat and sends what the user types", async () => {
    const { container, calls, dispose } = await mount();
    const settings = stubSettings();
    try {
      click(container.querySelector("#manager-chat-open"));
      assert.equal(container.querySelector("#manager-chat").hasAttribute("hidden"), false);

      // The seeded skill is not a chat turn: only the greeting shows.
      await waitFor(() => container.querySelectorAll("#manager-chat-log .chat-msg").length === 1);
      const first = container.querySelector("#manager-chat-log .chat-msg");
      assert.ok(first.classList.contains("assistant"));
      assert.equal(first.querySelector(".chat-msg-body").textContent, "3 queued, 1 agent working.");
      assert.equal(first.querySelector(".chat-msg-head").textContent, "manager");
      // A running manager pulses, like a live card.
      assert.ok(container.querySelector("#manager-chat-activity .activity-dot"));

      container.querySelector("#manager-chat-body").value = "prioritise the login bug";
      container.querySelector("#manager-chat-form").dispatchEvent(
        new dom.window.Event("submit", { bubbles: true, cancelable: true }),
      );
      await waitFor(() =>
        calls.some((c) => c.path === "/api/conversations/conv-created/events" && c.method === "POST"));
      const sent = calls.find(
        (c) => c.path === "/api/conversations/conv-created/events" && c.method === "POST").body;
      assert.equal(sent.content[0].text, "prioritise the login bug");
      assert.equal(sent.run, true);

      // It comes back from the conversation itself — no optimistic copy.
      await waitFor(() => container.querySelectorAll("#manager-chat-log .chat-msg.user").length === 1);
      assert.equal(
        container.querySelector(".chat-msg.user .chat-msg-body").textContent,
        "prioritise the login bug",
      );
      assert.equal(container.querySelector("#manager-chat-body").value, "");

      // Escape closes it and stops the poll.
      const escape = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
      Object.assign(escape, { key: "Escape" });
      dom.document.dispatchEvent(escape);
      assert.equal(container.querySelector("#manager-chat").hasAttribute("hidden"), true);
    } finally {
      settings.restore();
      dispose();
    }
  });
});

/* ------------------------------------------------------------------ cleanup

   Everything behind the ⚙ popover: delete a request, clear the completed ones,
   reset the board, remove the workspace. They share one contract — an explicit
   confirmation, nothing written until it is accepted, and no write outside the
   store directory. */

const CLEANUP_HOME = "/home/tester";
const CLEANUP_ROOT = `${CLEANUP_HOME}/.openhands/vibe-manager`;
const CLEANUP_INDEX = `${CLEANUP_ROOT}/index.json`;
const CLEANUP_TICKETS = `${CLEANUP_ROOT}/workspaces/w1/tickets`;
const CLEANUP_BOARD = `${CLEANUP_ROOT}/workspaces/w1/board.json`;

function cleanupTicket(id, status, extra = {}) {
  return {
    id,
    status,
    sort_order: 0,
    created_at: 1,
    conversation_id: null,
    entries: [{ id: `e-${id}`, author: "user", body: `body of ${id}`, created_at: 1 }],
    attachments: [],
    ...extra,
  };
}

function workspaceRecord(extra = {}) {
  return {
    id: "w1",
    name: "demo",
    path: "/git/demo",
    max_concurrent: 2,
    push_mode: "main",
    automation_id: null,
    ...extra,
  };
}

const click = (el) => el.dispatchEvent(new dom.window.Event("click", { bubbles: true }));

function pressEscape() {
  const e = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
  Object.assign(e, { key: "Escape" });
  dom.document.dispatchEvent(e);
}

const uploadCount = (ctx) =>
  ctx.calls.filter((c) => c.path.startsWith("/api/file/upload")).length;
const ticketOnDisk = (ctx, id) => ctx.disk.get(`${CLEANUP_TICKETS}/${id}/ticket.json`);
const legacyTickets = (ctx) => ctx.disk.get(CLEANUP_BOARD)?.tickets || [];
const confirmOpen = (container) =>
  !container.querySelector("#confirm").hasAttribute("hidden");
const noticeText = (container) => {
  const notice = container.querySelector("#notice");
  return notice.hasAttribute("hidden") ? null : container.querySelector("#notice-text").textContent;
};

/** Mount the demo board on a fresh fake store. `legacy` seeds board.json and
    deliberately leaves tickets/ missing, which is the pre-split layout. */
async function mountCleanup({ tickets = [], workspace = {}, legacy = null, ...options } = {}) {
  dom.store.clear();
  const files = { [CLEANUP_INDEX]: { workspaces: [workspaceRecord(workspace)] } };
  if (legacy) {
    files[CLEANUP_BOARD] = { version: 1, workspace_id: "w1", tickets: legacy };
  } else {
    /* The marker keeps the split layout in play even for an empty board:
       without it the listing 404s and the store falls back to board.json. */
    files[`${CLEANUP_TICKETS}/`] = {};
    for (const t of tickets) files[`${CLEANUP_TICKETS}/${t.id}/ticket.json`] = t;
  }
  const ctx = hostWithStore({ home: CLEANUP_HOME, files, ...options });
  const container = makeContainer();
  const dispose = mountBoard({ container, path: "demo", navigate: () => {}, host: ctx.host });
  await waitFor(() => !container.querySelector("#board-wrap").hasAttribute("hidden"));
  return { ...ctx, container, dispose };
}

/** A second mount on the same store: the read a page refresh or an Agent
    Canvas restart does, because the board is rebuilt from the filesystem. */
async function remountCleanup(ctx, { expectBoard = true } = {}) {
  const container = makeContainer();
  const dispose = mountBoard({ container, path: "demo", navigate: () => {}, host: ctx.host });
  if (expectBoard) {
    await waitFor(() => !container.querySelector("#board-wrap").hasAttribute("hidden"));
  }
  return { container, dispose };
}

describe("cleanup: deleting one request", () => {
  it("deletes a card behind a confirmation and leaves the rest alone", async () => {
    const ctx = await mountCleanup({
      tickets: [cleanupTicket("t1", "pending"), cleanupTicket("t2", "pending")],
    });
    try {
      const { container } = ctx;
      click(container.querySelector('.card[data-id="t1"] .card-delete'));

      assert.equal(confirmOpen(container), true, "deleting asks first");
      assert.match(container.querySelector("#confirm-title").textContent, /Delete this request/);
      assert.match(
        container.querySelector("#confirm-body").textContent,
        /body of t1/,
        "the dialog names what will go",
      );
      assert.equal(container.querySelector("#confirm-accept").textContent, "Delete request");

      click(container.querySelector("#confirm-accept"));
      await waitFor(() => ticketOnDisk(ctx, "t1")?.deleted === true);
      await waitFor(() => !container.querySelector('.card[data-id="t1"]'));

      // Marked, not unlinked: the file API can upload but not delete, so the
      // ticket stays on disk with a marker every reader filters out.
      assert.equal(ticketOnDisk(ctx, "t1").status, "pending", "the record itself is intact");
      assert.equal(ticketOnDisk(ctx, "t2").deleted, undefined, "the other request is untouched");
      assert.ok(container.querySelector('.card[data-id="t2"]'));
      assert.deepEqual(
        ctx.disk.get(CLEANUP_INDEX).workspaces.map((w) => w.id),
        ["w1"],
        "the workspace record is untouched",
      );
      assert.equal(noticeText(container), null, "nothing to report");
    } finally {
      ctx.dispose();
    }
  });

  it("writes nothing when the confirmation is cancelled", async () => {
    const ctx = await mountCleanup({ tickets: [cleanupTicket("t1", "pending")] });
    try {
      const { container } = ctx;
      const before = uploadCount(ctx);

      click(container.querySelector('.card[data-id="t1"] .card-delete'));
      assert.equal(confirmOpen(container), true);
      click(container.querySelector("#confirm-cancel"));
      assert.equal(confirmOpen(container), false);

      await sleep(60);
      assert.equal(uploadCount(ctx), before, "no write at all");
      assert.equal(ticketOnDisk(ctx, "t1").deleted, undefined);
      assert.ok(container.querySelector('.card[data-id="t1"]'), "the card is still there");
    } finally {
      ctx.dispose();
    }
  });

  it("writes nothing when Escape dismisses the confirmation", async () => {
    const ctx = await mountCleanup({ tickets: [cleanupTicket("t1", "pending")] });
    try {
      const { container } = ctx;
      const before = uploadCount(ctx);

      click(container.querySelector('.card[data-id="t1"]'));
      await waitFor(() => !container.querySelector("#drawer").hasAttribute("hidden"));
      click(container.querySelector("#drawer-delete"));
      assert.equal(confirmOpen(container), true);

      pressEscape();
      assert.equal(confirmOpen(container), false);
      assert.equal(
        container.querySelector("#drawer").hasAttribute("hidden"),
        false,
        "the confirmation owns Escape, not the drawer under it",
      );

      await sleep(60);
      assert.equal(uploadCount(ctx), before, "no write at all");
      assert.equal(ticketOnDisk(ctx, "t1").deleted, undefined);
    } finally {
      ctx.dispose();
    }
  });

  it("deletes from the drawer and closes it", async () => {
    const ctx = await mountCleanup({
      tickets: [cleanupTicket("t1", "pending"), cleanupTicket("t2", "pending")],
    });
    try {
      const { container } = ctx;
      click(container.querySelector('.card[data-id="t1"]'));
      await waitFor(() => !container.querySelector("#drawer").hasAttribute("hidden"));
      assert.equal(container.querySelector("#drawer-id").textContent, "#t1");

      click(container.querySelector("#drawer-delete"));
      assert.match(container.querySelector("#confirm-body").textContent, /body of t1/);
      click(container.querySelector("#confirm-accept"));

      await waitFor(() => ticketOnDisk(ctx, "t1")?.deleted === true);
      await waitFor(() => container.querySelector("#drawer").hasAttribute("hidden"));
      assert.equal(container.querySelector('.card[data-id="t1"]'), null);
      assert.ok(container.querySelector('.card[data-id="t2"]'));
    } finally {
      ctx.dispose();
    }
  });

  it("keeps a deleted request off the board when it is re-read", async () => {
    const ctx = await mountCleanup({
      tickets: [cleanupTicket("t1", "pending"), cleanupTicket("t2", "pending")],
    });
    try {
      const { container } = ctx;
      click(container.querySelector('.card[data-id="t1"] .card-delete'));
      click(container.querySelector("#confirm-accept"));
      await waitFor(() => !container.querySelector('.card[data-id="t1"]'));
    } finally {
      ctx.dispose();
    }

    // A fresh mount is the same read the 5s poll and a page refresh do: the
    // board is rebuilt from the store, and a marked ticket is not on it.
    const again = await remountCleanup(ctx);
    try {
      assert.equal(again.container.querySelector('.card[data-id="t1"]'), null);
      assert.ok(again.container.querySelector('.card[data-id="t2"]'));
    } finally {
      again.dispose();
    }
  });
});

describe("cleanup: clearing finished requests", () => {
  const mixedBoard = () => [
    cleanupTicket("f1", "finished"),
    cleanupTicket("v1", "verified"),
    cleanupTicket("p1", "pending"),
    cleanupTicket("i1", "in_progress"),
    cleanupTicket("n1", "needs_input"),
  ];
  const untouched = ["p1", "i1", "n1"];

  it("clears finished only while the archive lane is hidden", async () => {
    const ctx = await mountCleanup({ tickets: mixedBoard() });
    try {
      const { container } = ctx;
      click(container.querySelector("#clear-finished"));
      assert.equal(confirmOpen(container), true, "the bulk clear asks first");
      assert.match(
        container.querySelector("#confirm-body").textContent,
        /Finished lane/,
        "the dialog says which lanes it will empty",
      );

      click(container.querySelector("#confirm-accept"));
      await waitFor(() => ticketOnDisk(ctx, "f1")?.deleted === true);
      await sleep(60);

      assert.equal(
        ticketOnDisk(ctx, "v1").deleted,
        undefined,
        "verified is archived, not finished: the hidden lane is left alone",
      );
      for (const id of untouched) {
        assert.equal(ticketOnDisk(ctx, id).deleted, undefined, `${id} stays`);
        assert.ok(container.querySelector(`.card[data-id="${id}"]`), `${id} is still on the board`);
      }
      assert.equal(container.querySelector('.card[data-id="f1"]'), null);
    } finally {
      ctx.dispose();
    }
  });

  it("clears finished and verified while the archive lane is shown", async () => {
    const ctx = await mountCleanup({
      tickets: mixedBoard(),
      workspace: { show_verified: true },
    });
    try {
      const { container } = ctx;
      click(container.querySelector("#clear-finished"));
      assert.match(
        container.querySelector("#confirm-body").textContent,
        /Finished and Verified/,
      );

      click(container.querySelector("#confirm-accept"));
      await waitFor(
        () => ticketOnDisk(ctx, "f1")?.deleted === true
          && ticketOnDisk(ctx, "v1")?.deleted === true,
      );
      for (const id of untouched) {
        assert.equal(ticketOnDisk(ctx, id).deleted, undefined, `${id} stays`);
      }
    } finally {
      ctx.dispose();
    }
  });

  it("keeps the cleared requests off the board after a reload", async () => {
    const ctx = await mountCleanup({ tickets: mixedBoard() });
    try {
      const { container } = ctx;
      click(container.querySelector("#clear-finished"));
      click(container.querySelector("#confirm-accept"));
      await waitFor(() => !container.querySelector('.card[data-id="f1"]'));
    } finally {
      ctx.dispose();
    }

    const again = await remountCleanup(ctx);
    try {
      assert.equal(again.container.querySelector('.card[data-id="f1"]'), null);
      assert.equal(
        again.container.querySelector('.col[data-status="verified"]').hidden,
        true,
        "the archive lane stays hidden, so verified work stays out of sight",
      );
      for (const id of untouched) {
        assert.ok(again.container.querySelector(`.card[data-id="${id}"]`), `${id} came back`);
      }
    } finally {
      again.dispose();
    }
  });

  it("writes nothing when the confirmation is cancelled", async () => {
    const ctx = await mountCleanup({ tickets: mixedBoard() });
    try {
      const { container } = ctx;
      const before = uploadCount(ctx);
      click(container.querySelector("#clear-finished"));
      click(container.querySelector("#confirm-cancel"));
      await sleep(60);
      assert.equal(uploadCount(ctx), before);
      assert.equal(ticketOnDisk(ctx, "f1").deleted, undefined);
    } finally {
      ctx.dispose();
    }
  });

  it("says so instead of opening a dialog when nothing is finished", async () => {
    const ctx = await mountCleanup({ tickets: [cleanupTicket("p1", "pending")] });
    try {
      const { container } = ctx;
      click(container.querySelector("#clear-finished"));
      assert.equal(confirmOpen(container), false, "no dialog to confirm");
      assert.match(noticeText(container), /no finished requests/);
    } finally {
      ctx.dispose();
    }
  });
});

describe("cleanup: resetting the board", () => {
  const config = {
    max_concurrent: 4,
    push_mode: "branch",
    accent: "teal",
    theme: "light",
    llm_profile: "opus",
    max_budget: 25,
    automation_id: "auto-1",
  };

  it("empties every lane and keeps the workspace and its manager", async () => {
    const ctx = await mountCleanup({
      tickets: [
        cleanupTicket("p1", "pending"),
        cleanupTicket("i1", "in_progress"),
        cleanupTicket("f1", "finished"),
      ],
      workspace: config,
      automations: { "auto-1": { id: "auto-1", enabled: true } },
    });
    try {
      const { container, calls } = ctx;
      click(container.querySelector("#reset-board"));
      assert.equal(confirmOpen(container), true, "the reset asks first");
      assert.match(container.querySelector("#confirm-body").textContent, /3 requests/);
      assert.match(container.querySelector("#confirm-body").textContent, /stays registered/);

      click(container.querySelector("#confirm-accept"));
      await waitFor(() => container.querySelectorAll(".card").length === 0);

      for (const id of ["p1", "i1", "f1"]) {
        assert.equal(ticketOnDisk(ctx, id).deleted, true, `${id} is gone`);
      }
      assert.equal(
        container.querySelector("#board-wrap").hasAttribute("hidden"),
        false,
        "the board is still open",
      );
      assert.equal(
        container.querySelector("#workspace-select").value,
        "/git/demo",
        "the workspace is still selected",
      );
      assert.deepEqual(
        ctx.disk.get(CLEANUP_INDEX).workspaces[0],
        workspaceRecord(config),
        "the workspace record is unchanged",
      );
      assert.equal(
        calls.some((c) => c.method === "DELETE" && c.path.startsWith("/api/automation/v1")),
        false,
        "the manager automation is not part of a reset",
      );
    } finally {
      ctx.dispose();
    }
  });

  it("stays empty after a reload", async () => {
    const ctx = await mountCleanup({
      tickets: [cleanupTicket("p1", "pending"), cleanupTicket("f1", "finished")],
    });
    try {
      const { container } = ctx;
      click(container.querySelector("#reset-board"));
      click(container.querySelector("#confirm-accept"));
      await waitFor(() => container.querySelectorAll(".card").length === 0);
    } finally {
      ctx.dispose();
    }

    const again = await remountCleanup(ctx);
    try {
      assert.equal(again.container.querySelectorAll(".card").length, 0);
      assert.equal(
        again.container.querySelector("#workspace-select").value,
        "/git/demo",
        "the workspace is still registered after the reload",
      );
    } finally {
      again.dispose();
    }
  });

  it("writes nothing when the confirmation is cancelled", async () => {
    const ctx = await mountCleanup({ tickets: [cleanupTicket("p1", "pending")] });
    try {
      const { container } = ctx;
      const before = uploadCount(ctx);
      click(container.querySelector("#reset-board"));
      click(container.querySelector("#confirm-cancel"));
      await sleep(60);
      assert.equal(uploadCount(ctx), before);
      assert.equal(ticketOnDisk(ctx, "p1").deleted, undefined);
      assert.ok(container.querySelector('.card[data-id="p1"]'));
    } finally {
      ctx.dispose();
    }
  });
});

describe("cleanup: removing a workspace", () => {
  const automationCalls = (calls, method) => calls.filter(
    (c) => c.method === method && c.path.startsWith("/api/automation/v1"),
  );

  it("removes it from the selector and deletes its automation", async () => {
    const automations = { "auto-1": { id: "auto-1", enabled: true } };
    const ctx = await mountCleanup({
      tickets: [cleanupTicket("t1", "pending")],
      workspace: { automation_id: "auto-1" },
      automations,
    });
    try {
      const { container, calls } = ctx;
      click(container.querySelector("#remove-workspace"));
      assert.equal(confirmOpen(container), true, "removing a workspace asks first");
      const body = container.querySelector("#confirm-body").textContent;
      assert.match(body, /demo/);
      assert.match(body, /Git repository/, "the dialog promises the project is untouched");

      click(container.querySelector("#confirm-accept"));
      await waitFor(() => (ctx.disk.get(CLEANUP_INDEX).workspaces || []).length === 0);

      const patch = calls.find(
        (c) => c.method === "PATCH" && c.path === "/api/automation/v1/auto-1",
      );
      assert.deepEqual(patch.body, { enabled: false }, "disabled before it is deleted");
      assert.ok(
        calls.some((c) => c.method === "DELETE" && c.path === "/api/automation/v1/auto-1"),
        "the automation is deleted, not just stopped",
      );
      assert.equal(automations["auto-1"], undefined, "gone from the automation backend");

      await waitFor(() => !container.querySelector("#empty-state").hasAttribute("hidden"));
      assert.equal(container.querySelector("#board-wrap").hasAttribute("hidden"), true);
      assert.equal(
        [...container.querySelectorAll("#workspace-select option")]
          .some((o) => o.value === "/git/demo"),
        false,
        "no longer in the workspace selector",
      );

      // Nothing outside the store directory or the automation API was written,
      // and the ticket files stay where they are: no endpoint could remove them.
      const outsideStore = calls.filter((c) => {
        const target = filePath(c.path);
        return c.method !== "GET" && c.path.startsWith("/api/file/")
          && target && !target.startsWith(CLEANUP_ROOT);
      });
      assert.deepEqual(outsideStore, [], "no write outside the store directory");
      assert.equal(
        calls.some((c) => c.path.includes("/git/demo")),
        false,
        "the project directory is not ours to touch",
      );
      assert.equal(ticketOnDisk(ctx, "t1").deleted, undefined, "board data is left on disk");
    } finally {
      ctx.dispose();
    }
  });

  it("removes a workspace whose automation is already gone", async () => {
    const ctx = await mountCleanup({
      workspace: { automation_id: "auto-gone" },
      automations: {},
    });
    try {
      const { container, calls } = ctx;
      click(container.querySelector("#remove-workspace"));
      click(container.querySelector("#confirm-accept"));

      await waitFor(() => (ctx.disk.get(CLEANUP_INDEX).workspaces || []).length === 0);
      assert.equal(noticeText(container), null, "a missing automation is not an error");
      assert.deepEqual(
        automationCalls(calls, "DELETE"),
        [],
        "the 404 on the disable step is the end of it",
      );
    } finally {
      ctx.dispose();
    }
  });

  it("removes a workspace that never had a manager", async () => {
    const ctx = await mountCleanup({ workspace: {} });
    try {
      const { container, calls } = ctx;
      click(container.querySelector("#remove-workspace"));
      click(container.querySelector("#confirm-accept"));

      await waitFor(() => (ctx.disk.get(CLEANUP_INDEX).workspaces || []).length === 0);
      assert.deepEqual(automationCalls(calls, "PATCH"), [], "nothing to disable");
      assert.deepEqual(automationCalls(calls, "DELETE"), [], "nothing to delete");
    } finally {
      ctx.dispose();
    }
  });

  it("writes nothing when the confirmation is cancelled", async () => {
    const automations = { "auto-1": { id: "auto-1", enabled: true } };
    const ctx = await mountCleanup({
      workspace: { automation_id: "auto-1" },
      automations,
    });
    try {
      const { container, calls } = ctx;
      click(container.querySelector("#remove-workspace"));
      click(container.querySelector("#confirm-cancel"));
      await sleep(60);
      assert.equal(automations["auto-1"].enabled, true, "the manager keeps running");
      assert.deepEqual(automationCalls(calls, "DELETE"), []);
      assert.equal(
        (ctx.disk.get(CLEANUP_INDEX).workspaces || []).length,
        1,
        "the workspace is still registered",
      );
      assert.equal(container.querySelector("#board-wrap").hasAttribute("hidden"), false);
    } finally {
      ctx.dispose();
    }
  });

  it("closes the board when the workspace disappears from another tab", async () => {
    const ctx = await mountCleanup({ tickets: [cleanupTicket("t1", "pending")] });
    try {
      const { container } = ctx;
      // Another tab removes it, so the record this tab is looking at is gone.
      ctx.disk.set(CLEANUP_INDEX, { version: 1, workspaces: [] });

      // The next board poll re-reads the index and finds no workspace behind
      // the tickets it just listed.
      await waitFor(
        () => !container.querySelector("#empty-state").hasAttribute("hidden"),
        8000,
      );
      assert.equal(container.querySelector("#board-wrap").hasAttribute("hidden"), true);
    } finally {
      ctx.dispose();
    }
  });

  it("reports a removal that could not finish instead of pretending it did", async () => {
    const ctx = await mountCleanup({ workspace: {} });
    try {
      const { container } = ctx;
      click(container.querySelector("#remove-workspace"));
      // Another tab removed it while the dialog was open.
      ctx.disk.set(CLEANUP_INDEX, { version: 1, workspaces: [] });
      click(container.querySelector("#confirm-accept"));

      await waitFor(() => noticeText(container));
      assert.match(noticeText(container), /The cleanup did not finish: workspace not found/);
    } finally {
      ctx.dispose();
    }
  });

  it("stays removed after a reload", async () => {
    const ctx = await mountCleanup({ workspace: {} });
    try {
      const { container } = ctx;
      click(container.querySelector("#remove-workspace"));
      click(container.querySelector("#confirm-accept"));
      await waitFor(() => (ctx.disk.get(CLEANUP_INDEX).workspaces || []).length === 0);
    } finally {
      ctx.dispose();
    }

    const again = await remountCleanup(ctx, { expectBoard: false });
    try {
      await waitFor(() => !again.container.querySelector("#empty-state").hasAttribute("hidden"));
      assert.equal(
        again.container.querySelector("#board-wrap").hasAttribute("hidden"),
        true,
        "the board cannot be opened any more",
      );
      assert.equal(
        again.container.querySelectorAll("#workspace-select option").length,
        1,
        "only the placeholder is left",
      );
    } finally {
      again.dispose();
    }
  });
});

describe("cleanup: the legacy board.json layout", () => {
  /* A workspace that has never been migrated keeps all its tickets in one
     document, so the same cleanup outcomes have to be reachable there. */
  const legacy = () => [
    cleanupTicket("t1", "pending"),
    cleanupTicket("t2", "finished"),
    cleanupTicket("t3", "pending"),
  ];

  it("reads the board out of board.json", async () => {
    const ctx = await mountCleanup({ legacy: legacy() });
    try {
      assert.equal(ctx.container.querySelectorAll(".card").length, 3);
    } finally {
      ctx.dispose();
    }
  });

  it("deletes one ticket by dropping it from the document", async () => {
    const ctx = await mountCleanup({ legacy: legacy() });
    try {
      const { container } = ctx;
      click(container.querySelector('.card[data-id="t1"] .card-delete'));
      click(container.querySelector("#confirm-accept"));

      await waitFor(() => !legacyTickets(ctx).some((t) => t.id === "t1"));
      assert.deepEqual(legacyTickets(ctx).map((t) => t.id), ["t2", "t3"]);
      await waitFor(() => !container.querySelector('.card[data-id="t1"]'));
    } finally {
      ctx.dispose();
    }
  });

  it("clears finished tickets from the document", async () => {
    const ctx = await mountCleanup({ legacy: legacy() });
    try {
      const { container } = ctx;
      click(container.querySelector("#clear-finished"));
      click(container.querySelector("#confirm-accept"));

      await waitFor(() => !legacyTickets(ctx).some((t) => t.id === "t2"));
      assert.deepEqual(legacyTickets(ctx).map((t) => t.id), ["t1", "t3"]);
    } finally {
      ctx.dispose();
    }
  });

  it("resets the document while keeping the workspace", async () => {
    const ctx = await mountCleanup({ legacy: legacy() });
    try {
      const { container } = ctx;
      click(container.querySelector("#reset-board"));
      click(container.querySelector("#confirm-accept"));

      await waitFor(() => legacyTickets(ctx).length === 0);
      assert.equal(container.querySelectorAll(".card").length, 0);
      assert.deepEqual(
        ctx.disk.get(CLEANUP_INDEX).workspaces.map((w) => w.id),
        ["w1"],
        "the workspace is still registered",
      );
    } finally {
      ctx.dispose();
    }
  });
});

describe("deleted conversations", () => {
  const conversation = (status, summary) => ({
    execution_status: status,
    agent: { llm: { model: "anthropic/claude-fable-5" } },
    events: [{
      tool_call: { name: "terminal", arguments: JSON.stringify({ summary }) },
      timestamp: "2026-08-29T19:37:00Z",
    }],
  });

  it("says the conversation is gone instead of linking to a 404", async () => {
    const ctx = await mountCleanup({
      tickets: [
        cleanupTicket("t-gone", "in_progress", { conversation_id: "c-gone" }),
        cleanupTicket("t-live", "in_progress", { conversation_id: "c-live" }),
      ],
      // c-gone is absent, which the fake answers with 404 — exactly what a
      // conversation deleted from Canvas looks like from the board.
      conversations: { "c-live": conversation("running", "Editing the beat counter") },
    });
    try {
      const { container } = ctx;
      const card = (id) => container.querySelector(`.card[data-id="${id}"]`);

      // The 404 lands in the background during the first render, so it reaches
      // the DOM on the next board poll.
      await waitFor(() => card("t-gone")?.querySelector(".chip.convo.missing"), 8000);

      const gone = card("t-gone").querySelector(".chip.convo.missing");
      assert.equal(gone.textContent, "conversation deleted");
      assert.equal(gone.tagName, "SPAN", "nothing to click through to");
      assert.equal(card("t-gone").querySelector("a.chip.convo"), null);
      assert.ok(card("t-live").querySelector("a.chip.convo"), "a live one is still a link");

      // The drawer says the same thing.
      click(card("t-gone"));
      await waitFor(() => !container.querySelector("#drawer").hasAttribute("hidden"));
      assert.equal(
        container.querySelector("#drawer-links .chip.convo.missing").textContent,
        "conversation deleted",
      );
      assert.equal(container.querySelector("#drawer-links a.chip.convo"), null);

      // And it does not stop the ticket from being deleted.
      click(container.querySelector("#drawer-delete"));
      click(container.querySelector("#confirm-accept"));
      await waitFor(() => ticketOnDisk(ctx, "t-gone")?.deleted === true);
      assert.equal(noticeText(container), null, "no refusal: the worker is gone");
    } finally {
      ctx.dispose();
    }
  });
});

describe("cleanup: running workers are protected", () => {
  const running = { execution_status: "running", events: [] };
  const finishedConversation = { execution_status: "finished", events: [] };

  it("refuses to delete a request whose worker is still running", async () => {
    const ctx = await mountCleanup({
      tickets: [cleanupTicket("t1", "in_progress", { conversation_id: "c-run" })],
      conversations: { "c-run": running },
    });
    try {
      const { container } = ctx;
      const before = uploadCount(ctx);
      click(container.querySelector('.card[data-id="t1"] .card-delete'));
      click(container.querySelector("#confirm-accept"));

      await waitFor(() => noticeText(container));
      assert.match(noticeText(container), /Refused, nothing was changed/);
      assert.match(noticeText(container), /worker is running/);
      await sleep(60);
      assert.equal(uploadCount(ctx), before, "nothing was written");
      assert.equal(ticketOnDisk(ctx, "t1").deleted, undefined);
      assert.ok(container.querySelector('.card[data-id="t1"]'));
    } finally {
      ctx.dispose();
    }
  });

  it("refuses the bulk clear while a finished worker is still running", async () => {
    const ctx = await mountCleanup({
      tickets: [
        cleanupTicket("f1", "finished", { conversation_id: "c-run" }),
        cleanupTicket("p1", "pending"),
      ],
      conversations: { "c-run": running },
    });
    try {
      const { container } = ctx;
      click(container.querySelector("#clear-finished"));
      click(container.querySelector("#confirm-accept"));

      await waitFor(() => noticeText(container));
      assert.match(noticeText(container), /finished requests cannot be cleared/);
      await sleep(60);
      assert.equal(ticketOnDisk(ctx, "f1").deleted, undefined);
      assert.ok(container.querySelector('.card[data-id="p1"]'));
    } finally {
      ctx.dispose();
    }
  });

  it("refuses the reset while any worker on the board is running", async () => {
    const ctx = await mountCleanup({
      tickets: [
        cleanupTicket("p1", "pending"),
        cleanupTicket("t1", "in_progress", { conversation_id: "c-run" }),
      ],
      conversations: { "c-run": running },
    });
    try {
      const { container } = ctx;
      click(container.querySelector("#reset-board"));
      click(container.querySelector("#confirm-accept"));

      await waitFor(() => noticeText(container));
      assert.match(noticeText(container), /this board cannot be reset/);
      await sleep(60);
      assert.equal(ticketOnDisk(ctx, "p1").deleted, undefined);
      assert.equal(ticketOnDisk(ctx, "t1").deleted, undefined);
      assert.equal(container.querySelectorAll(".card").length, 2);
    } finally {
      ctx.dispose();
    }
  });

  it("refuses to remove the workspace while a worker is running", async () => {
    const automations = { "auto-1": { id: "auto-1", enabled: true } };
    const ctx = await mountCleanup({
      tickets: [cleanupTicket("t1", "in_progress", { conversation_id: "c-run" })],
      workspace: { automation_id: "auto-1" },
      automations,
      conversations: { "c-run": running },
    });
    try {
      const { container, calls } = ctx;
      click(container.querySelector("#remove-workspace"));
      click(container.querySelector("#confirm-accept"));

      await waitFor(() => noticeText(container));
      assert.match(noticeText(container), /this workspace cannot be removed/);
      await sleep(60);
      assert.equal(automations["auto-1"].enabled, true, "the manager is untouched");
      assert.equal(
        calls.some((c) => c.method === "DELETE" && c.path.startsWith("/api/automation/v1")),
        false,
      );
      assert.equal((ctx.disk.get(CLEANUP_INDEX).workspaces || []).length, 1);
      assert.equal(container.querySelector("#board-wrap").hasAttribute("hidden"), false);
    } finally {
      ctx.dispose();
    }
  });

  it("refuses when a worker's status cannot be established at all", async () => {
    // A lookup that fails for any reason other than "gone" cannot prove the
    // worker is idle, so it is treated as busy rather than guessed at.
    const boom = new Error("500 boom");
    boom.status = 500;
    const ctx = await mountCleanup({
      tickets: [cleanupTicket("t1", "in_progress", { conversation_id: "c-boom" })],
      conversations: { "c-boom": boom },
    });
    try {
      const { container } = ctx;
      click(container.querySelector('.card[data-id="t1"] .card-delete'));
      click(container.querySelector("#confirm-accept"));

      await waitFor(() => noticeText(container));
      assert.match(noticeText(container), /could not be checked \(500 boom\)/);
      await sleep(60);
      assert.equal(ticketOnDisk(ctx, "t1").deleted, undefined);
    } finally {
      ctx.dispose();
    }
  });

  it("lets a ticket through once its worker has finished", async () => {
    const ctx = await mountCleanup({
      tickets: [cleanupTicket("t1", "in_progress", { conversation_id: "c-done" })],
      conversations: { "c-done": finishedConversation },
    });
    try {
      const { container } = ctx;
      click(container.querySelector('.card[data-id="t1"] .card-delete'));
      click(container.querySelector("#confirm-accept"));
      await waitFor(() => ticketOnDisk(ctx, "t1")?.deleted === true);
      assert.equal(noticeText(container), null);
    } finally {
      ctx.dispose();
    }
  });
});

describe("bundle", () => {
  const source = readFileSync(DIST, "utf8");

  it("is loadable as browser ESM with no bare or remote imports", () => {
    /* An import specifier lives on one line. The pattern must say so: the
       bundle also carries the automation's python sources, whose `import json`
       lines would otherwise pair up with a quote several lines later. */
    const bare = source.match(/^\s*import\s+[^"'\n]*["'][^./][^"'\n]*["']/gm) || [];
    assert.deepEqual(bare, [], "no bare imports");
    assert.equal(/from\s*["']https?:/.test(source), false, "no remote imports");
    assert.equal(/\brequire\(/.test(source), false, "no CJS require");
  });

  it("exports activate", () => {
    assert.match(source, /export\s*\{[\s\S]*?\bactivate\b/);
  });

  it("embeds the stylesheet with every selector scoped", () => {
    // Guards the build's scoping transform: a page-level selector escaping
    // into the bundle would restyle Canvas itself.
    assert.match(source, /\.vibe-ext \{ --vibe-rem/);
    assert.equal(
      /\n(html|body|:root)\s*[,{]/.test(source),
      false,
      "no unscoped page-level selectors",
    );
  });

  it("only registers page ids declared in the manifest", () => {
    const ids = MANIFEST.contributes.pages.map((p) => p.id);
    const registered = [...source.matchAll(/registerPage\(\s*"([^"]+)"/g)].map((m) => m[1]);
    assert.ok(registered.length > 0, "registerPage called with a literal id");
    for (const id of registered) {
      assert.ok(ids.includes(id), `${id} is declared in the manifest`);
    }
  });
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeout = 2000) {
  const started = Date.now();
  for (;;) {
    if (predicate()) return;
    if (Date.now() - started > timeout) throw new Error("waitFor timed out");
    await sleep(10);
  }
}
