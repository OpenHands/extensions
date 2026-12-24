/* Manager-automation tests.

   The archive is checked with GNU tar rather than a hand-rolled parser: the
   consumer is the automation backend's `tar -xz`, so "our own reader accepts
   it" would prove nothing. The upload is exercised against the REAL automation
   backend through the ingress, because the whole claim of manager.js is that a
   browser can create the automation app.py used to create — a mock would only
   restate the code. No automation is created here; that has side effects.

   Run: node --test kanban-manager/test/manager.test.mjs
*/

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { Manager, automationName, gzip, tar } from "../src/manager.js";

const here = dirname(fileURLToPath(import.meta.url));
const first = (...paths) => paths.find((p) => existsSync(p));
const run = promisify(execFile);

const INGRESS = process.env.VIBE_TEST_INGRESS || "http://127.0.0.1:8000";
const keyFile = first(
  join(here, "..", "..", "..", ".session-key"),
  "/root/git/vibe-manager/.session-key",
);
const KEY = process.env.OH_SESSION_API_KEYS_0
  || (keyFile ? readFileSync(keyFile, "utf8").trim() : "");

const AUTOMATION_DIR = join(here, "..", "src", "automation");
const MODULES = ["main.py", "vibestore.py", "vibectl.py"];

function realAutomationSources() {
  return Object.fromEntries(
    MODULES.map((name) => [name, readFileSync(join(AUTOMATION_DIR, name), "utf8")]),
  );
}

async function writeArchive(files) {
  const blob = await gzip(tar(files));
  const path = join(mkdtempSync(join(tmpdir(), "vibe-tar-")), "automation.tar.gz");
  writeFileSync(path, Buffer.from(await blob.arrayBuffer()));
  return path;
}

test("the archive is a gzipped tar GNU tar reads back byte for byte", async () => {
  const files = { ...realAutomationSources(), "config.json": '{"workspace_id": "w1"}\n' };
  const path = await writeArchive(files);

  const listed = execFileSync("tar", ["-tzf", path], { encoding: "utf8" })
    .trim().split("\n").sort();
  assert.deepEqual(listed, Object.keys(files).sort());

  for (const [name, content] of Object.entries(files)) {
    const extracted = execFileSync("tar", ["-xzOf", path, name], { encoding: "utf8" });
    assert.equal(extracted, content, `${name} round-trips`);
  }
});

test("sizes are byte counts, not character counts", async () => {
  // main.py is full of em dashes; a length in characters truncates the file
  // and every following header lands mid-stream.
  const path = await writeArchive({ "u.txt": "héllo — ünïcode\n" });
  assert.equal(
    execFileSync("tar", ["-xzOf", path, "u.txt"], { encoding: "utf8" }),
    "héllo — ünïcode\n",
  );
});

test("the automation name matches the one app.py bootstraps", () => {
  assert.equal(
    automationName({ id: "8b3f89df77ab", name: "vibe-manager" }),
    "Vibe Manager — vibe-manager (8b3f89df77ab)",
  );
});

test("manager and worker launches carry only the provenance of their run", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "vibe automation "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = join(root, "project");
  const store = join(root, "store");
  const automation = join(root, "automation");
  const boardDir = join(store, "workspaces", "w1");
  for (const dir of [workspace, automation, boardDir]) mkdirSync(dir, { recursive: true });
  for (const [file, contents] of Object.entries(realAutomationSources())) {
    writeFileSync(join(automation, file), contents);
  }
  writeFileSync(join(automation, "config.json"), JSON.stringify({
    workspace_id: "w1", workspace_path: workspace, workspace_name: "Project",
    store_dir: store, canvas_base: "https://canvas.example", agent_server: "http://unused",
  }));
  writeFileSync(join(store, "index.json"), JSON.stringify({
    workspaces: [{ id: "w1", max_concurrent: 1, push_mode: "main" }],
  }));

  const existingTags = { status: "keep", automationrunid: "original" };
  const launches = [];
  const followup = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    let result = {};
    if (request.url === "/api/settings") result = { agent_settings: {} };
    if (request.url === "/api/conversations" && request.method === "POST") {
      launches.push(body);
      result = { id: body.conversation_id };
    }
    const manager = launches.find((item) =>
      request.url === `/api/conversations/${item.conversation_id}?include_skills=false`);
    if (manager && request.method === "GET") {
      result = { id: manager.conversation_id, tags: { ...manager.tags, unrelated: "skip" } };
    }
    if (request.url.startsWith("/api/conversations/existing")) {
      followup.push([request.method, request.url, body]);
      result = { tags: existingTags };
    }
    response.end(JSON.stringify(result));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const env = {
    PATH: process.env.PATH, HOME: root, NO_PROXY: "127.0.0.1",
    AGENT_SERVER_URL: `http://127.0.0.1:${server.address().port}`,
    SESSION_API_KEY: "test-session", PYTHONDONTWRITEBYTECODE: "1",
  };
  const cli = join(store, "bin", "w1", "vibectl.py");
  const workerTags = { workspace, viberole: "worker" };
  const managerTags = { workspace, viberole: "manager" };
  const newRun = (automationrunid) => ({ automationrunid, automationtrigger: "automation" });

  async function launchManager(entries, automationEnv) {
    writeFileSync(join(boardDir, "board.json"), JSON.stringify({ tickets: [{
      id: "ticket", status: "pending", sort_order: 0,
      entries: Array.from({ length: entries }, () => ({ author: "user", body: "work", created_at: 1 })),
    }] }));
    const before = launches.length;
    await run("python3", [join(automation, "main.py")], { env: { ...env, ...automationEnv }, cwd: workspace });
    assert.equal(launches.length, before + 1);
    return launches.at(-1);
  }

  async function launchWorker(manager, automationEnv = {}) {
    const prompt = manager.initial_message.content[0].text;
    const [, dispatch] = prompt.match(/^- \*\*Start a worker\*\*: `(.* dispatch) --ticket /m);
    await run("sh", ["-c", `${dispatch} --ticket ticket --prompt work --no-worktree`], {
      env: { ...env, ...automationEnv }, cwd: workspace,
    });
    return launches.at(-1);
  }

  const namePrefix = "Manager's `$(ignored)`\n";
  const name = namePrefix + "🎫".repeat(300);
  const firstOrigin = {
    ...newRun("run-1"), automationid: "manager-1",
    automationname: [...name].slice(0, 256).join(""),
  };
  const firstManager = await launchManager(1, {
    AUTOMATION_RUN_ID: "run-1", AUTOMATION_ID: "manager-1", AUTOMATION_NAME: name,
    AUTOMATION_CALLBACK_API_KEY: "test-callback-key",
    AUTOMATION_EVENT_PAYLOAD: JSON.stringify({ automation_id: "old-id", automation_name: "old name" }),
  });
  assert.deepEqual(firstManager.tags, { ...managerTags, ...firstOrigin });
  assert.ok(!firstManager.initial_message.content[0].text.includes(namePrefix));
  assert.ok(!Object.hasOwn(firstManager, "trigger"));

  const secondOrigin = newRun("run-2");
  const secondManager = await launchManager(2, { AUTOMATION_RUN_ID: "run-2", AUTOMATION_EVENT_PAYLOAD: "{" });
  assert.deepEqual(secondManager.tags, { ...managerTags, ...secondOrigin });
  const firstWorker = await launchWorker(firstManager, { AUTOMATION_RUN_ID: "unrelated" });
  assert.deepEqual(firstWorker.tags, { ...workerTags, ...firstOrigin });
  assert.ok(!Object.hasOwn(firstWorker, "trigger"));
  const count = launches.length;
  for (const flags of [
    ["--manager-id", firstWorker.conversation_id],
    ["--manager-id", firstManager.conversation_id, "--working-dir", join(root, "other")],
  ]) {
    await assert.rejects(run(cli, [...flags, "dispatch", "--prompt", "test", "--no-worktree"], {
      env, cwd: workspace,
    }), /expected a manager from this workspace/);
  }
  assert.equal(launches.length, count);
  assert.deepEqual((await launchWorker(secondManager)).tags, { ...workerTags, ...secondOrigin });

  const manualEnv = {
    ...env, AUTOMATION_ID: "unrelated-id", AUTOMATION_NAME: "unrelated name",
  };
  await run(cli, ["dispatch", "--prompt", "manual", "--no-worktree"], { env: manualEnv, cwd: workspace });
  assert.deepEqual(launches.at(-1).tags, workerTags);
  const manualManager = await launchManager(3, { AUTOMATION_ID: "unrelated-id" });
  assert.deepEqual(manualManager.tags, managerTags);
  assert.deepEqual((await launchWorker(manualManager)).tags, workerTags);

  await run(cli, ["dispatch", "--prompt", "automated", "--no-worktree"], {
    env: { ...env, AUTOMATION_RUN_ID: "legacy", AUTOMATION_EVENT_PAYLOAD: JSON.stringify({
      trigger: "cron", automation_id: "old-id", automation_name: "Legacy name", secret: "test-secret",
    }) },
    cwd: workspace,
  });
  assert.deepEqual(launches.at(-1).tags, {
    ...workerTags, ...newRun("legacy"), automationid: "old-id", automationname: "Legacy name",
  });

  const beforeFollowup = launches.length;
  await run(cli, ["followup", "existing", "--prompt", "more work"], {
    env: { ...env, AUTOMATION_RUN_ID: "later" }, cwd: workspace,
  });
  assert.equal(launches.length, beforeFollowup);
  assert.deepEqual(followup, [
    ["POST", "/api/conversations/existing/events", { role: "user", content: [{ text: "more work" }], run: true }],
    ["GET", "/api/conversations/existing?include_skills=false", null],
    ["PATCH", "/api/conversations/existing", { tags: { ...existingTags, ...workerTags } }],
  ]);
});

/* --------------------------------------------------------------- live calls */

function hostAndCreds(base = INGRESS) {
  globalThis.localStorage = {
    getItem: (key) =>
      (key === "openhands-backends"
        ? JSON.stringify([{ id: "local", host: base, apiKey: KEY }])
        : null),
  };
  return {
    backend: { id: "local" },
    agentServer: {
      async request({ method = "GET", path, body }) {
        const res = await fetch(`${base}${path}`, {
          method,
          headers: { "Content-Type": "application/json", "X-Session-API-Key": KEY },
          ...(body !== undefined && method !== "GET" ? { body: JSON.stringify(body) } : {}),
        });
        if (!res.ok) {
          const err = new Error(`${res.status} ${res.statusText}`);
          err.status = res.status;
          throw err;
        }
        return res.json();
      },
    },
  };
}

const live = { skip: !KEY && "no session key available" };

test("the automation backend accepts the browser-built tarball", live, async () => {
  const manager = new Manager(hostAndCreds(), { storeRoot: async () => "/tmp/vibe-store" });
  const blob = await gzip(tar({
    ...realAutomationSources(),
    "config.json": '{"workspace_id": "probe"}\n',
  }));
  const tarballPath = await manager.upload({ id: "probe", path: "/tmp/probe" }, blob);
  assert.match(tarballPath, /^oh-internal:\/\/uploads\//);
});

test("an automation nobody created is not found", live, async () => {
  const manager = new Manager(hostAndCreds(), { storeRoot: async () => "/tmp/vibe-store" });
  assert.equal(await manager.findByName("Vibe Manager — nope (0000deadbeef)"), null);
});
