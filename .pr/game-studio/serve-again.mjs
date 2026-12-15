// Game server stopped: press "Serve the game again" and wait for the agent to bring it back.
import { chromium } from "playwright";
const [OUT, ID] = process.argv.slice(2);
const ORIGIN = "http://localhost:8200";
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM });
const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
await page.goto(ORIGIN);
await page.evaluate(() => {
  localStorage.setItem("openhands-onboarded", "true");
  localStorage.setItem("openhands-sidebar-onboarding-checklist-dismissed", "true");
});
await page.goto(`${ORIGIN}/extensions/game-studio/studio/${ID}`);
await page.waitForSelector(".oh-game-studio iframe", { timeout: 30000 });
await page.waitForTimeout(3000);
await page.screenshot({ path: `${OUT}/1-server-stopped.png` });
await page.getByRole("button", { name: "Serve the game again" }).click();
const t0 = Date.now();
let sawWorking = false;
for (let i = 0; i < 40; i++) {
  await page.waitForTimeout(6000);
  const status = await page.locator(".chat-status").innerText();
  if (status.includes("Working")) sawWorking = true;
  const up = await fetch("http://localhost:12004/").then((r) => r.status, () => "down");
  console.log(`${Math.round((Date.now() - t0) / 1000)}s status=${status} port12004=${up}`);
  if (sawWorking && status.includes("Waiting")) break;
}
await page.waitForTimeout(3000);
console.log("note:", await page.locator(".preview .note").innerText());
console.log("last items:", (await page.locator(".messages > li").allInnerTexts()).slice(-4));
await page.screenshot({ path: `${OUT}/2-served-again.png` });
await browser.close();
