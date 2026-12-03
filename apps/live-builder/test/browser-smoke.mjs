/* End to end in headless Chrome: serve test/fixture with the oh-inspector
   plugin on a real Vite dev server, load the checked-in bundle the way Canvas
   does (Blob URL import) on another origin with a fake host, then pick the
   fixture's button in the preview and send a request. Set CHROME_PATH if
   Chrome is elsewhere. */

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer as createHttpServer, request } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import ohInspector from "../../../skills/live-builder/oh-inspector.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const MANIFEST = JSON.parse(readFileSync(join(here, "..", "canvas-extension.json"), "utf8"));
const bundle = readFileSync(join(here, "..", MANIFEST.entrypoint), "utf8");
const chrome = process.env.CHROME_PATH
  ?? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome"]
    .find((path) => existsSync(path));
if (!chrome) throw new Error("Chrome not found; set CHROME_PATH.");

// Served as the live-builder skill says for a local Agent Server: on loopback,
// with Vite's default allowedHosts.
const server = await createServer({
  root: join(here, "fixture"),
  cacheDir: join(here, "..", "node_modules", ".vite-fixture"),
  configFile: false,
  logLevel: "silent",
  plugins: [react(), ohInspector()],
  server: { host: "127.0.0.1", port: 0 },
});
await server.listen();
const previewUrl = server.resolvedUrls.local[0];
// Vite's DNS-rebinding check refuses a request for another host name.
const statusFor = (host) => new Promise((resolve, reject) => {
  const { hostname, port } = new URL(previewUrl);
  request({ hostname, port, path: "/src/App.tsx", headers: { host } }, (response) => {
    response.resume();
    resolve(response.statusCode);
  }).on("error", reject).end();
});
assert.equal(await statusFor("evil.example"), 403);
assert.equal(await statusFor(new URL(previewUrl).host), 200);
// Canvas stand-in: another loopback origin (a different port), so the frame is
// cross-origin and Chrome's local network checks allow it.
const canvas = createHttpServer((request, response) => {
  response.setHeader("content-type", "text/html");
  response.end("<!doctype html><html><body style='margin:0;height:100vh'><div id='mount' style='height:100%'></div></body></html>");
});
await new Promise((resolve) => canvas.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ executablePath: chrome, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${canvas.address().port}/`);
  await page.evaluate(async ({ source, previewUrl }) => {
    window.sent = [];
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    const { activate } = await import(url);
    URL.revokeObjectURL(url);
    let panel;
    activate({
      apiVersion: "1",
      extension: { name: "live-builder", version: "0.0.0", resolvedRef: "smoke" },
      backend: { id: "smoke", kind: "cloud", orgId: null },
      registerPage: () => () => {},
      registerConversationPanel: (registered) => {
        panel = registered;
        return () => {};
      },
      navigate() {},
      agentServer: { request: async () => ({}) },
      conversation: {
        getPreviewUrls: async () => [{ name: "WORKER_1", url: previewUrl }],
        send: async (conversationId, text) => {
          window.sent.push([conversationId, text]);
        },
      },
    });
    panel.mount({ container: document.getElementById("mount"), conversationId: "smoke" });
  }, { source: bundle, previewUrl });

  const preview = page.frameLocator("iframe");
  const button = preview.locator("button.counter");
  await button.waitFor();
  assert.equal(await preview.locator("main#top").getAttribute("data-oh-source"), "src/App.tsx:10");
  assert.equal(await button.getAttribute("data-oh-source"), "src/App.tsx:12");
  assert.equal(await preview.locator("h2").getAttribute("data-oh-source"), "src/Card.tsx:2");

  // Escape cancels a pick, whether focus is in the panel or in the preview.
  for (const focusPreview of [false, true]) {
    await page.getByRole("button", { name: "Pick" }).click();
    await page.getByRole("button", { name: "Cancel" }).waitFor();
    await button.hover();
    if (focusPreview) await button.focus();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Pick" }).waitFor();
  }

  // A pick swallows the click: the counter does not move.
  await page.getByRole("button", { name: "Pick" }).click();
  await page.getByRole("button", { name: "Cancel" }).waitFor();
  await button.click();
  await page.locator("code", { hasText: "src/App.tsx:12 · main#top > button.counter" }).waitFor();
  assert.equal((await button.textContent()).trim(), "Count is 0");
  await button.click();
  assert.equal((await button.textContent()).trim(), "Count is 1");

  await page.getByRole("button", { name: "375" }).click();
  assert.equal(Math.round((await page.locator("iframe").boundingBox()).width), 375);

  await page.getByLabel("Change request").fill("make this a pill");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByText("Sent.", { exact: false }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.sent), [[
    "smoke",
    "Live Builder: In src/App.tsx:12 (main#top > button.counter): make this a pill",
  ]]);
  assert.deepEqual(errors, []);
  console.log("browser smoke passed");
} finally {
  await browser.close();
  await server.close();
  canvas.close();
}
