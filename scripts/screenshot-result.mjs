// One-off helper (not part of e2e): captures the analysis result on wide and
// narrow viewports with deterministic fake models, for artifact registration.
// Run: node scripts/screenshot-result.mjs
import { spawn } from "node:child_process";
import { chromium } from "@playwright/test";

const API_PORT = 3101;
const WEB_PORT = 3100;
const children = [];
function start(command, args, env) {
  const child = spawn(command, args, {
    env: { ...process.env, ...env },
    stdio: "ignore",
  });
  children.push(child);
  return child;
}
async function waitFor(url, timeoutMs = 120_000) {
  const t0 = Date.now();
  for (;;) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for ${url}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}
try {
  start("pnpm", ["--filter", "@news-tone/api", "exec", "tsx", "test/e2e-server.ts"], {
    PORT: String(API_PORT),
  });
  await waitFor(`http://127.0.0.1:${API_PORT}/api/health`);
  start(
    "pnpm",
    [
      "--filter",
      "@news-tone/web",
      "exec",
      "next",
      "dev",
      "-p",
      String(WEB_PORT),
      "-H",
      "127.0.0.1",
    ],
    { NEXT_FASTIFY_ORIGIN: `http://127.0.0.1:${API_PORT}` },
  );
  await waitFor(`http://127.0.0.1:${WEB_PORT}/`);

  const browser = await chromium.launch();
  for (const [name, vp] of [
    ["wide", { width: 1280, height: 900 }],
    ["mobile", { width: 375, height: 667 }],
  ]) {
    const page = await browser.newPage({ viewport: vp });
    await page.goto(`http://127.0.0.1:${WEB_PORT}/`);
    await page.getByLabel("Заголовок").fill("ШОК: цены рухнули");
    await page
      .getByLabel("Текст новости")
      .fill("Цены рухнули на один процент. Власти сказали: срочно бегите покупать запасы.");
    await page.getByRole("button", { name: "Разобрать" }).click();
    await page.locator("blockquote", { hasText: "ШОК: цены рухнули" }).waitFor();
    await page.screenshot({ path: `screenshot-${name}.png`, fullPage: true });
    await page.close();
  }
  await browser.close();
  console.log("captured screenshot-wide.png screenshot-mobile.png");
} finally {
  for (const child of children) child.kill("SIGTERM");
}
