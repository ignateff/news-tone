import { defineConfig } from "@playwright/test";

const API_PORT = process.env.E2E_API_PORT ?? "3101";
const WEB_PORT = process.env.E2E_WEB_PORT ?? "3100";
const createLogDir = `node -e "require('node:fs').mkdirSync('test-results', { recursive: true })"`;

export default defineConfig({
  testDir: "./e2e",
  // The production smoke needs its own `next start` server and would only
  // exercise the dev build here, where hydration mismatches stay silent.
  testIgnore: "**/production/**",
  timeout: 60_000,
  workers: 1,
  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      command: `${createLogDir} && pnpm --filter @news-tone/api exec tsx test/e2e-server.ts >test-results/e2e-api.log 2>&1`,
      url: `http://127.0.0.1:${API_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      // Synthetic marker only: proves the server key boundary. The e2e API
      // uses deterministic fake models and never sends it anywhere; the web
      // server and browser must never see it.
      env: { PORT: API_PORT, OPENCODE_API_KEY: "e2e-synthetic-key-marker-do-not-leak" },
    },
    {
      command: `${createLogDir} && pnpm --filter @news-tone/web exec next dev -p ${WEB_PORT} -H 127.0.0.1 >test-results/e2e-web.log 2>&1`,
      url: `http://127.0.0.1:${WEB_PORT}/`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { NEXT_FASTIFY_ORIGIN: `http://127.0.0.1:${API_PORT}` },
    },
  ],
});
