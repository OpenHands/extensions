import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BoardStore, newBoardId, titleFromId } from "../src/store.js";
import { fakeStorage } from "./fake-storage.mjs";

const ROOT = "/home/test/.openhands/apps/whiteboard/boards";

const notFound = () => {
  const err = new Error("Not Found");
  err.status = 404;
  return err;
};

/* An in-memory Agent Server file API: download, upload, create_directory
   and search_subdirs over a map of absolute paths. */
function fakeServer(files = {}) {
  const disk = new Map(Object.entries(files));
  const dirs = new Set();
  const requests = [];
  const query = (path) => new URL(`http://x${path}`).searchParams;
  const host = {
    agentServer: {
      async request(req) {
        requests.push(req);
        const { path, method = "GET", body } = req;
        if (path === "/api/file/home") return { home: "/home/test/" };
        if (path.startsWith("/api/file/download")) {
          const file = query(path).get("path");
          if (!disk.has(file)) throw notFound();
          return disk.get(file);
        }
        if (path.startsWith("/api/file/create_directory") && method === "POST") {
          dirs.add(query(path).get("path"));
          return {};
        }
        if (path.startsWith("/api/file/upload") && method === "POST") {
          disk.set(query(path).get("path"), await body.get("file").text());
          return {};
        }
        if (path.startsWith("/api/file/search_subdirs")) {
          const parent = query(path).get("path");
          const names = new Set();
          for (const file of [...disk.keys(), ...dirs]) {
            if (file.startsWith(`${parent}/`)) names.add(file.slice(parent.length + 1).split("/")[0]);
          }
          if (!names.size && ![...dirs].some((dir) => dir === parent)) throw notFound();
          return { items: [...names].map((name) => ({ name, path: `${parent}/${name}` })), next_page_id: null };
        }
        throw new Error(`unexpected request ${method} ${path}`);
      },
    },
  };
  return { host, disk, requests };
}

describe("BoardStore without host.storage (Agent Server files)", () => {
  it("returns null for a board that was never saved", async () => {
    const { host, requests } = fakeServer();
    assert.equal(await new BoardStore(host).load("default"), null);
    const download = requests[1];
    assert.ok(download.path.startsWith(
      `/api/file/download?path=${encodeURIComponent(`${ROOT}/default/board.excalidraw`)}&_=`,
    ));
    assert.equal(download.headers["Cache-Control"], "no-cache");
  });

  it("round-trips a saved .excalidraw document", async () => {
    const { host, disk } = fakeServer();
    const store = new BoardStore(host);
    const scene = { type: "excalidraw", version: 2, elements: [{ id: "a" }], appState: {}, files: {} };
    await store.save("default", JSON.stringify(scene));
    assert.ok(disk.has(`${ROOT}/default/board.excalidraw`));
    assert.deepEqual(await store.load("default"), scene);
  });

  it("rejects documents that are not Excalidraw scenes", async () => {
    const { host } = fakeServer({ [`${ROOT}/default/board.excalidraw`]: '{"type":"other"}' });
    await assert.rejects(new BoardStore(host).load("default"), /not an Excalidraw document/);
  });

  it("propagates errors other than not-found", async () => {
    const host = {
      agentServer: {
        async request({ path }) {
          if (path === "/api/file/home") return { home: "/home/test" };
          const err = new Error("Internal Server Error");
          err.status = 500;
          throw err;
        },
      },
    };
    await assert.rejects(new BoardStore(host).load("default"), /Internal Server Error/);
    await assert.rejects(new BoardStore(host).list(), /Internal Server Error/);
  });

  it("lists nothing before any board exists", async () => {
    const { host } = fakeServer();
    assert.deepEqual(await new BoardStore(host).list(), []);
  });

  it("creates, renames and archives boards, listing the newest first", async () => {
    const { host, disk } = fakeServer({
      // A board saved before it had metadata still appears, titled from its id.
      [`${ROOT}/sprint-notes/board.excalidraw`]: '{"type":"excalidraw","elements":[]}',
    });
    const store = new BoardStore(host);
    const first = await store.create("  Q4   roadmap ");
    assert.equal(first.title, "Q4 roadmap");
    assert.match(first.id, /^q4-roadmap-[a-z0-9]{4}$/);
    await new Promise((resolve) => setTimeout(resolve, 2));
    const second = await store.create("");
    assert.equal(second.title, "Untitled board");

    let boards = await store.list();
    assert.deepEqual(boards.map((b) => b.title), ["Untitled board", "Q4 roadmap", "Sprint notes"]);

    await store.rename(first.id, "Launch plan");
    const meta = JSON.parse(disk.get(`${ROOT}/${first.id}/meta.json`));
    assert.equal(meta.title, "Launch plan");
    assert.equal(meta.createdAt, first.createdAt);

    await store.archive(second.id);
    boards = await store.list();
    assert.deepEqual(boards.map((b) => b.title), ["Launch plan", "Sprint notes"]);
    assert.ok(disk.has(`${ROOT}/${second.id}/meta.json`), "archiving deletes nothing");
    await assert.rejects(store.rename(first.id, "   "), /needs a name/);
  });

  it("preserves all concurrent metadata updates for a board", async () => {
    const { host } = fakeServer();
    const store = new BoardStore(host);
    await Promise.all([
      store.updateMeta("default", { updatedAt: "2026-01-01" }),
      store.rename("default", "Launch plan"),
      store.archive("default"),
    ]);
    const meta = await store.readMeta("default");
    assert.equal(meta.updatedAt, "2026-01-01");
    assert.equal(meta.title, "Launch plan");
    assert.equal(meta.archived, true);
  });

  it("continues metadata updates after an upload failure", async () => {
    const { host } = fakeServer();
    const request = host.agentServer.request;
    let fail = true;
    // Fail only the transport; exercise the real store's queued recovery.
    host.agentServer.request = async (req) => {
      if (fail && req.path.startsWith("/api/file/upload")) {
        fail = false;
        throw new Error("Controlled upload failure");
      }
      return request(req);
    };
    const store = new BoardStore(host);
    const failed = store.rename("default", "Failed title");
    const archived = store.archive("default");
    await assert.rejects(failed, /Controlled upload failure/);
    await archived;
    assert.equal((await store.readMeta("default")).archived, true);
    await store.rename("default", "Recovered title");
    assert.equal((await store.readMeta("default")).title, "Recovered title");
  });

  it("treats unreadable metadata as missing", async () => {
    const { host } = fakeServer({ [`${ROOT}/default/meta.json`]: "{not json" });
    assert.deepEqual(await new BoardStore(host).readMeta("default"), {
      id: "default", title: "Default", createdAt: null, updatedAt: null, archived: false,
    });
  });

  it("refuses board ids that could escape the boards directory", async () => {
    const { host, requests } = fakeServer();
    const store = new BoardStore(host);
    await assert.rejects(store.save("../secrets", "{}"), /Invalid board id/);
    await assert.rejects(store.rename("a/b", "x"), /Invalid board id/);
    assert.ok(requests.every((req) => !req.path.includes("secrets")));
  });

  it("requires an absolute home directory and retries after a failure", async () => {
    let calls = 0;
    const host = {
      agentServer: {
        request: async () => {
          calls += 1;
          return calls === 1 ? { home: "relative" } : { home: "/srv" };
        },
      },
    };
    const boards = new BoardStore(host).boards;
    await assert.rejects(boards.root(), /absolute home/);
    assert.equal(await boards.root(), "/srv/.openhands/apps/whiteboard/boards");
  });
});

const MiB = 1024 * 1024;
const image = (id, bytes = 16) => ({
  id, mimeType: "image/png", dataURL: `data:image/png;base64,${"A".repeat(bytes)}`, created: 1,
});
const sceneWith = (files = {}, elements = [{ id: "r", type: "rectangle", version: 1 }]) => ({
  type: "excalidraw", version: 2, source: "test", elements, appState: { viewBackgroundColor: "#fff" }, files,
});
const sets = (calls) => calls.filter(([op]) => op === "set").map(([, key]) => key);

function cloudHost(options) {
  const fake = fakeStorage(options);
  const requests = [];
  const host = {
    backend: { id: "cloud", kind: "cloud", orgId: "org" },
    storage: fake.storage,
    agentServer: {
      async request(req) {
        requests.push(req);
        throw new Error("no Agent Server file API on Cloud");
      },
    },
  };
  return { host, requests, ...fake };
}

function localHost(files, options) {
  const server = fakeServer(files);
  const fake = fakeStorage(options);
  const host = { ...server.host, backend: { id: "local", kind: "local", orgId: null }, storage: fake.storage };
  return { host, server, ...fake };
}

describe("BoardStore on host.storage", () => {
  it("keeps the scene and each image under their own user-scope keys", async () => {
    const { host, calls, read, requests } = cloudHost();
    const scene = sceneWith({ "img-b": image("img-b"), "img-a": image("img-a") });
    await new BoardStore(host).save("default", JSON.stringify(scene, null, 2));
    assert.deepEqual(sets(calls).sort(), ["boards/default/files/img-a", "boards/default/files/img-b", "boards/default/scene"]);
    assert.ok(calls.every(([, , scope]) => scope === "user"));
    const stored = read("boards/default/scene");
    assert.deepEqual(stored.fileIds, ["img-a", "img-b"]);
    assert.equal(stored.files, undefined);
    assert.deepEqual(read("boards/default/files/img-a"), image("img-a"));
    assert.deepEqual(await new BoardStore(host).load("default"), scene);
    assert.equal(requests.length, 0, "Cloud never reaches for the Agent Server file API");
  });

  it("writes each image once and deletes the keys of removed images", async () => {
    const { host, calls, read } = cloudHost();
    const store = new BoardStore(host);
    await store.save("default", JSON.stringify(sceneWith({ a: image("a"), b: image("b") })));
    const reopened = new BoardStore(host);
    await reopened.load("default");
    calls.length = 0;
    await reopened.save("default", JSON.stringify(sceneWith({ b: image("b"), c: image("c") })));
    assert.deepEqual(sets(calls), ["boards/default/files/c", "boards/default/scene"]);
    assert.deepEqual(calls.filter(([op]) => op === "delete").map(([, key]) => key), ["boards/default/files/a"]);
    assert.equal(read("boards/default/files/a"), undefined);
    assert.deepEqual(Object.keys((await reopened.load("default")).files).sort(), ["b", "c"]);
  });

  it("deletes the image keys of another tab's scene that a save replaces", async () => {
    const { host, read } = cloudHost();
    const a = new BoardStore(host);
    const b = new BoardStore(host);
    await a.save("default", JSON.stringify(sceneWith({ x: image("x") })));
    await a.load("default");
    await b.load("default");
    // Tab B adds an image; tab A, which never saw it, then saves over B's scene.
    await b.save("default", JSON.stringify(sceneWith({ x: image("x"), y: image("y") })));
    await a.save("default", JSON.stringify(sceneWith({ x: image("x") }, [{ id: "r", type: "rectangle", version: 2 }])));
    assert.equal(read("boards/default/files/y"), undefined);
    assert.deepEqual(read("boards/default/files/x"), image("x"));
  });

  it("writes again an image another tab's save deleted", async () => {
    let failing = false;
    const { host, read } = cloudHost({
      fail: (op, key) => (failing && op === "set" && key === "boards/default/scene" ? new Error("503 Service Unavailable") : null),
    });
    const a = new BoardStore(host);
    await a.save("default", JSON.stringify(sceneWith({ f0: image("f0") })));
    // Tab A adds f1, but its scene write fails; tab B opens the board and saves it.
    failing = true;
    await assert.rejects(a.save("default", JSON.stringify(sceneWith({ f0: image("f0"), f1: image("f1") }))), /503/);
    failing = false;
    const b = new BoardStore(host);
    await b.load("default");
    await b.save("default", JSON.stringify(sceneWith({ f0: image("f0") }, [{ id: "r", type: "rectangle", version: 2 }])));
    assert.equal(read("boards/default/files/f1"), undefined);
    await a.save("default", JSON.stringify(sceneWith({ f0: image("f0"), f1: image("f1") })));
    assert.deepEqual(Object.keys((await new BoardStore(host).load("default")).files).sort(), ["f0", "f1"]);
  });

  it("shows an image whose key is missing as missing instead of failing the board", async () => {
    const { host, scopes } = cloudHost();
    await new BoardStore(host).save("default", JSON.stringify(sceneWith({ a: image("a"), b: image("b") })));
    scopes.user.delete("boards/default/files/a");
    assert.deepEqual(Object.keys((await new BoardStore(host).load("default")).files), ["b"]);
  });

  it("refuses an image or a drawing over 1 MiB before writing anything", async () => {
    const { host, calls } = cloudHost();
    const store = new BoardStore(host);
    const big = sceneWith({ ok: image("ok"), big: image("big", 1.1 * MiB) });
    await assert.rejects(store.save("default", JSON.stringify(big)), /An image on this board is 1\.1 MiB, over the 1 MiB/);
    const huge = sceneWith({ ok: image("ok") }, [{ id: "r", type: "freedraw", points: "x".repeat(1.2 * MiB) }]);
    await assert.rejects(store.save("default", JSON.stringify(huge)), /This drawing is 1\.2 MiB without its images/);
    assert.deepEqual(sets(calls), []);
    await store.save("default", JSON.stringify(sceneWith({ edge: image("edge", MiB - 200) })));
    assert.deepEqual(sets(calls), ["boards/default/files/edge", "boards/default/scene"]);
  });

  it("refuses an image id that cannot be a storage key", async () => {
    const { host } = cloudHost();
    await assert.rejects(
      new BoardStore(host).save("default", JSON.stringify(sceneWith({ "../x": image("../x") }))),
      /id that cannot be stored \(\.\.\/x\)/,
    );
  });

  it("propagates rejected writes and keeps the last stored scene", async () => {
    let failing = true;
    const { host, read } = cloudHost({
      fail: (op, key) => (failing && op === "set" && key === "boards/default/scene" ? new Error("503 Service Unavailable") : null),
    });
    const store = new BoardStore(host);
    failing = false;
    await store.save("default", JSON.stringify(sceneWith()));
    failing = true;
    await assert.rejects(store.save("default", JSON.stringify(sceneWith({ a: image("a") }))), /503/);
    assert.deepEqual(read("boards/default/scene").fileIds, []);
    // The image written before the failure is listed, so this save deletes its key.
    failing = false;
    await store.save("default", JSON.stringify(sceneWith()));
    assert.equal(read("boards/default/files/a"), undefined);
  });

  it("surfaces the per-owner key limit", async () => {
    const { host } = cloudHost({ maxKeys: 2 });
    const store = new BoardStore(host);
    await store.create("One");
    await store.create("Two");
    await assert.rejects(store.create("Three"), /at most 2 keys/);
  });

  it("creates, renames and archives boards, listing the newest first", async () => {
    const { host, read } = cloudHost();
    const store = new BoardStore(host);
    // A board saved before its metadata was written still appears.
    await store.save("sprint-notes", JSON.stringify(sceneWith()));
    const first = await store.create("Q4 roadmap");
    await new Promise((resolve) => setTimeout(resolve, 2));
    const second = await store.create("");
    assert.deepEqual((await store.list()).map((b) => b.title), ["Untitled board", "Q4 roadmap", "Sprint notes"]);

    await store.rename(first.id, "Launch plan");
    assert.deepEqual(read(`boards/${first.id}/meta`), {
      title: "Launch plan", createdAt: first.createdAt, updatedAt: first.updatedAt,
    });
    await store.archive(second.id);
    assert.deepEqual((await store.list()).map((b) => b.title), ["Launch plan", "Sprint notes"]);
    assert.equal(read(`boards/${second.id}/meta`).archived, true, "archiving deletes nothing");
    assert.equal((await new BoardStore(host).readMeta(second.id)).archived, true);
    assert.deepEqual(await store.notImported(), []);
  });
});

describe("copying Agent Server boards into host.storage", () => {
  const legacyScene = sceneWith({ pic: image("pic") });
  const legacyFiles = () => ({
    [`${ROOT}/notes/meta.json`]: JSON.stringify({ title: "Notes", createdAt: "2026-01-01", updatedAt: "2026-02-01" }),
    [`${ROOT}/notes/board.excalidraw`]: JSON.stringify(legacyScene, null, 2),
    [`${ROOT}/old/meta.json`]: JSON.stringify({ title: "Old", archived: true }),
    [`${ROOT}/bare-board/board.excalidraw`]: JSON.stringify(sceneWith()),
  });

  it("copies every board once, archived ones included, and never again", async () => {
    const { host, server, calls, read } = localHost(legacyFiles());
    const store = new BoardStore(host);
    assert.deepEqual((await store.list()).map((b) => b.title), ["Notes", "Bare board"]);
    assert.deepEqual(await store.load("notes"), legacyScene);
    assert.deepEqual(read("boards/old/meta"), { title: "Old", createdAt: null, updatedAt: null, archived: true });
    assert.deepEqual(read("boards/notes/meta"), { title: "Notes", createdAt: "2026-01-01", updatedAt: "2026-02-01" });
    assert.deepEqual(read("legacy-import").skipped, []);

    const requests = server.requests.length;
    calls.length = 0;
    const again = new BoardStore(host);
    assert.deepEqual((await again.list()).map((b) => b.title), ["Notes", "Bare board"]);
    assert.equal(server.requests.length, requests);
    assert.deepEqual(sets(calls), []);
    await again.rename("notes", "Notes v2");
    assert.equal(JSON.parse(server.disk.get(`${ROOT}/notes/meta.json`)).title, "Notes");
    assert.equal(server.requests.length, requests);
  });

  it("runs once per activation even when calls race", async () => {
    const { host, calls } = localHost(legacyFiles());
    const store = new BoardStore(host);
    await Promise.all([store.list(), store.load("notes"), store.readMeta("notes")]);
    assert.equal(sets(calls).filter((key) => key === "legacy-import").length, 1);
  });

  it("keeps boards storage already holds and resumes after a failure", async () => {
    let broken = true;
    const { host, server, storage, read } = localHost(legacyFiles());
    await storage.set("boards/notes/meta", { title: "Kept" });
    const request = host.agentServer.request;
    host.agentServer.request = async (req) => {
      if (broken && req.path.includes("bare-board")) {
        const err = new Error("Internal Server Error");
        err.status = 500;
        throw err;
      }
      return request(req);
    };
    const store = new BoardStore(host);
    await assert.rejects(store.list(), /Internal Server Error/);
    await assert.rejects(store.load("notes"), /Internal Server Error/);
    assert.equal(read("legacy-import"), undefined, "a failed copy is not recorded as done");
    broken = false;
    assert.deepEqual((await store.list()).map((b) => b.title).sort(), ["Bare board", "Kept"]);
    assert.equal(read("boards/notes/scene"), undefined, "a board storage holds is not overwritten");
    assert.ok(server.requests.length > 0);
  });

  it("finishes a board whose metadata was not written before the copy failed", async () => {
    let failing = true;
    const files = {
      ...legacyFiles(),
      [`${ROOT}/plan/meta.json`]: JSON.stringify({ title: "Plan", createdAt: "2026-01-01", updatedAt: "2026-01-02", archived: true }),
      [`${ROOT}/plan/board.excalidraw`]: JSON.stringify(sceneWith()),
    };
    const { host, read } = localHost(files, {
      fail: (op, key) => (failing && op === "set" && key === "boards/plan/meta" ? new Error("503 Service Unavailable") : null),
    });
    const store = new BoardStore(host);
    await assert.rejects(store.list(), /503/);
    assert.ok(read("boards/plan/scene"), "the scene was copied before the failure");
    failing = false;
    assert.deepEqual((await store.list()).map((b) => b.title), ["Notes", "Bare board"], "the archived board stays archived");
    assert.deepEqual(read("boards/plan/meta"), { title: "Plan", createdAt: "2026-01-01", updatedAt: "2026-01-02", archived: true });
    assert.deepEqual(read("legacy-import").skipped, []);
  });

  it("lists boards it cannot copy, with the reason, and copies the rest", async () => {
    const files = {
      ...legacyFiles(),
      [`${ROOT}/photos/meta.json`]: JSON.stringify({ title: "Photos" }),
      [`${ROOT}/photos/board.excalidraw`]: JSON.stringify(sceneWith({ big: image("big", 1.5 * MiB) })),
      [`${ROOT}/broken/board.excalidraw`]: "{not json",
    };
    const { host, read } = localHost(files);
    const store = new BoardStore(host);
    assert.deepEqual((await store.list()).map((b) => b.title), ["Notes", "Bare board"]);
    const skipped = await store.notImported();
    assert.deepEqual(skipped.map((b) => [b.id, b.title]).sort(), [["broken", "Broken"], ["photos", "Photos"]]);
    assert.match(skipped.find((b) => b.id === "photos").reason, /image on this board is 1\.5 MiB/);
    assert.match(skipped.find((b) => b.id === "broken").reason, /not an Excalidraw document/);
    assert.equal(read("boards/photos/scene"), undefined);
    assert.equal(read("boards/photos/files/big"), undefined);
    assert.deepEqual(await new BoardStore(host).notImported(), skipped);
  });

  it("does not let a second tab's copy overwrite a board the first tab edited", async () => {
    const server = fakeServer(legacyFiles());
    const fake = fakeStorage();
    const tab = (request) => new BoardStore({
      agentServer: { request }, backend: { id: "local", kind: "local", orgId: null }, storage: fake.storage,
    });
    // Tab B's copy stalls on its first read of a board file.
    let release;
    const stalled = new Promise((resolve) => { release = resolve; });
    let reached;
    const atStall = new Promise((resolve) => { reached = resolve; });
    const b = tab(async (req) => {
      if (req.path.startsWith("/api/file/download")) {
        reached();
        await stalled;
      }
      return server.host.agentServer.request(req);
    });
    const copyB = b.list();
    await atStall;
    const a = tab(server.host.agentServer.request);
    assert.deepEqual((await a.list()).map((board) => board.title), ["Notes", "Bare board"]);
    const edited = sceneWith({}, [{ id: "r", type: "rectangle", version: 7 }]);
    await a.save("notes", JSON.stringify(edited));
    await a.save("bare-board", JSON.stringify(edited));
    release();
    assert.deepEqual((await copyB).map((board) => board.title), ["Notes", "Bare board"]);
    assert.deepEqual(await new BoardStore({ ...server.host, backend: { kind: "local" }, storage: fake.storage }).load("notes"), edited);
    assert.deepEqual(fake.read("boards/bare-board/scene").elements, edited.elements);
    assert.equal(sets(fake.calls).filter((key) => key === "legacy-import").length, 1);
  });

  it("skips a board it cannot address or read and copies the rest", async () => {
    // The key of image "p" fits in 256 characters; that of image "pic" does not.
    const long = `a${"-b".repeat(120)}`;
    const files = {
      ...legacyFiles(),
      [`${ROOT}/${long}/board.excalidraw`]: JSON.stringify(sceneWith({ p: image("p"), pic: image("pic") })),
      [`${ROOT}/locked/meta.json`]: JSON.stringify({ title: "Locked" }),
      [`${ROOT}/locked/board.excalidraw`]: JSON.stringify(sceneWith()),
    };
    const { host, read } = localHost(files);
    const request = host.agentServer.request;
    host.agentServer.request = async (req) => {
      if (req.path.includes("locked%2Fboard.excalidraw")) {
        const err = new Error("Forbidden");
        err.status = 403;
        throw err;
      }
      return request(req);
    };
    const store = new BoardStore(host);
    assert.deepEqual((await store.list()).map((b) => b.title), ["Notes", "Bare board"]);
    const skipped = await store.notImported();
    assert.deepEqual(skipped.map((b) => [b.id, b.title]).sort(), [[long, titleFromId(long)], ["locked", "Locked"]]);
    assert.match(skipped.find((b) => b.id === long).reason, /too long for an App storage key/);
    assert.match(skipped.find((b) => b.id === "locked").reason, /refused to read its files \(HTTP 403\)/);
    assert.ok(read("legacy-import"), "the copy is recorded");
    assert.deepEqual(read(`boards/${long}/files/p`), undefined, "nothing of a skipped board is written");
  });

  it("records an empty copy when the Agent Server has no boards", async () => {
    const { host, read } = localHost({});
    assert.deepEqual(await new BoardStore(host).list(), []);
    assert.deepEqual(read("legacy-import").skipped, []);
  });
});

describe("board ids and titles", () => {
  it("derives URL-safe ids from titles", () => {
    const zero = () => 0;
    assert.equal(newBoardId("Café Ideas!", zero), "cafe-ideas-0000");
    assert.equal(newBoardId("日本語", zero), "board-0000");
    assert.match(newBoardId("x".repeat(100)), /^x{40}-[a-z0-9]{4}$/);
  });

  it("titles boards that have no metadata", () => {
    assert.equal(titleFromId("sprint-plan"), "Sprint plan");
  });
});


