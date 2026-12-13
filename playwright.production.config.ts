import { defineConfig } from "@playwright/test";

const WEB_PORT = process.env.E2E_PRODUCTION_WEB_PORT ?? "3200";
const createLogDir = `node -e "require('node:fs').mkdirSync('test-results', { recursive: true })"`;

export default defineConfig({
  // The seeded-dark-scheme smoke runs against the production build only:
  // next dev tolerates the hydration mismatch this task pins, next start
  // does not. The API is deliberately not started — the header renders the
  // empty form without it, and a backend failure could only mask the
  // browser diagnostics this spec exists to catch.
  testDir: "./e2e/production",
  timeout: 60_000,
  workers: 1,
  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    screenshot: "only-on-failure",
  },
  webServer: {
    command: `${createLogDir} && pnpm --filter @news-tone/web exec next start -p ${WEB_PORT} -H 127.0.0.1 >test-results/e2e-production-web.log 2>&1`,
    url: `http://127.0.0.1:${WEB_PORT}/`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
