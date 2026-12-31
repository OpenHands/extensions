// Plays the Three.js starter and screenshots the Engine choice. Follow "Run the starters by hand" in
// skills/game-dev/README.md, serve the game on port 12961, then:
//   PLAYWRIGHT=<playwright>/index.mjs node .pr/game-studio-threejs/play.mjs
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = await import(process.env.PLAYWRIGHT ?? "playwright");
const here = dirname(fileURLToPath(import.meta.url));
const app = readFileSync(join(here, "../../apps/game-studio/extension.js"));
const page = `<!doctype html><meta charset=utf-8><style>body{margin:0;background:#0b0e14;font-family:system-ui}</style><div id=c></div><script type=module>
import { activate } from "./extension.js";
window.sent = [];
const pages = new Map(), off = () => () => {};
activate({ apiVersion: "1", extension: {}, backend: { kind: "cloud" }, navigate() {}, registerConversationPanel: off,
  registerPage(id, mount) { pages.set(id, mount); return () => {}; },
  conversation: { start: async ({ message }) => { sent.push(message); return { conversationId: "c1" }; }, exists: async (ids) => ids },
  storage: { list: async () => [], get: async () => null, set: async () => {}, delete: async () => {} } });
pages.get("studio")({ container: c, path: "", navigate() {} });
</script>`;
const server = createServer((request, response) => {
  const script = request.url === "/extension.js";
  response.setHeader("Content-Type", script ? "text/javascript" : "text/html");
  response.end(script ? app : page);
}).listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));

const browser = await chromium.launch({ executablePath: process.env.CHROME });
const problems = [];
const open = async (url, viewport) => {
  const tab = await browser.newPage({ viewport });
  tab.on("pageerror", (error) => problems.push(String(error)));
  tab.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  await tab.goto(url);
  return tab;
};

const studio = await open(`http://127.0.0.1:${server.address().port}/`, { width: 820, height: 320 });
for (const engine of ["Auto", "Godot", "Three.js"]) {
  await studio.getByLabel("Engine").selectOption({ label: engine });
  await studio.getByLabel("Describe your game").fill("a 3D racing game");
  if (engine === "Three.js") await studio.screenshot({ path: join(here, "engine.png") });
  await studio.getByRole("button", { name: "Start" }).click();
  await studio.waitForTimeout(200);
}
const sent = await studio.evaluate(() => window.sent);
console.log("Engine lines sent:", sent.map((message) => message.match(/^Engine: .*$/m)?.[0] ?? "(none)"));

const game = await open("http://127.0.0.1:12961/", { width: 1000, height: 640 });
await game.waitForTimeout(1500);
await game.keyboard.down("ArrowRight");
await game.waitForTimeout(1500);
await game.keyboard.up("ArrowRight");
await game.screenshot({ path: join(here, "threejs-starter.png") });
await game.mouse.move(100, 400);
const text = () => game.evaluate(() => `${score.textContent} | ${message.textContent}`);
await game.waitForFunction(() => message.textContent, null, { timeout: 60_000 });
console.log("Game over:", await text());
await game.keyboard.press("Space");
await game.waitForTimeout(200);
console.log("After Space:", await text());
console.log("Errors:", problems);
await browser.close();
server.close();
