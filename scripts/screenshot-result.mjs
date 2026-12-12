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
  const BODY = "Цены рухнули на один процент. Власти сказали: срочно бегите покупать запасы.";
  for (const [name, vp] of [
    ["wide", { width: 1280, height: 900 }],
    ["mobile", { width: 375, height: 667 }],
  ]) {
    // Fallback level with the «Резервная модель» badge.
    const fallbackPage = await browser.newPage({ viewport: vp });
    await fallbackPage.goto(`http://127.0.0.1:${WEB_PORT}/`);
    await fallbackPage.getByLabel("Заголовок").fill("ШОК: цены рухнули Резерв (e2e)");
    await fallbackPage.getByLabel("Текст новости").fill(BODY);
    await fallbackPage.getByRole("button", { name: "Разобрать" }).click();
    await fallbackPage.getByText("Резервная модель", { exact: true }).waitFor();
    await fallbackPage.screenshot({ path: `screenshot-fallback-${name}.png`, fullPage: true });
    await fallbackPage.close();

    // Withheld level (mismatch): findings + explanation, no level card.
    const withheldPage = await browser.newPage({ viewport: vp });
    await withheldPage.goto(`http://127.0.0.1:${WEB_PORT}/`);
    await withheldPage.getByLabel("Заголовок").fill("ШОК: цены рухнули Расхождение (e2e)");
    await withheldPage.getByLabel("Текст новости").fill(BODY);
    await withheldPage.getByRole("button", { name: "Разобрать" }).click();
    await withheldPage.getByText(/независимые оценки расходятся/).waitFor();
    await withheldPage.screenshot({ path: `screenshot-withheld-${name}.png`, fullPage: true });
    await withheldPage.close();
  }
  await browser.close();
  console.log(
    "captured screenshot-fallback-wide.png screenshot-fallback-mobile.png screenshot-withheld-wide.png screenshot-withheld-mobile.png",
  );
} finally {
  for (const child of children) child.kill("SIGTERM");
}
