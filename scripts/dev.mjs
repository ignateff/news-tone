import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const webPort = process.env.WEB_PORT ?? "3000";
const apiPort = process.env.API_PORT ?? "3001";
const build = spawnSync("pnpm", ["--filter", "@news-tone/shared", "build"], { stdio: "inherit" });
if (build.status !== 0) process.exit(build.status ?? 1);

const children = [];
function start(command, args, env) {
  const child = spawn(command, args, {
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  children.push(child);
  return child;
}

// Load the optional root .env.local in the API process only.
const localEnvFile = fileURLToPath(new URL("../.env.local", import.meta.url));
start(
  "pnpm",
  [
    "--filter",
    "@news-tone/api",
    "exec",
    "tsx",
    `--env-file-if-exists=${localEnvFile}`,
    "src/server.ts",
  ],
  {
    PORT: apiPort,
    // Local scenario: quotas stay off, but only through the explicit
    // development-only flag. Without it the server fails closed (503) because
    // no budget, SQLite volume or IP key exists on a dev box.
    NODE_ENV: "development",
    ANALYSIS_QUOTAS_DISABLED: process.env.ANALYSIS_QUOTAS_DISABLED ?? "1",
  },
);
start(
  "pnpm",
  ["--filter", "@news-tone/web", "exec", "next", "dev", "-p", webPort, "-H", "127.0.0.1"],
  {
    NEXT_FASTIFY_ORIGIN: `http://127.0.0.1:${apiPort}`,
  },
);

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) child.kill("SIGTERM");
  }
  setTimeout(() => process.exit(code), 300);
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
for (const child of children) {
  child.on("exit", (code) => {
    if (!shuttingDown && code !== null && code !== 0) shutdown(code);
  });
}
// Keep alive
setInterval(() => {}, 1 << 30);
