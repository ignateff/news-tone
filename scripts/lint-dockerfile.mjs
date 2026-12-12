/**
 * Гейт hadolint: статический разбор `Dockerfile` без установки линтера на хост.
 *
 * Образ линтера закреплён по digest, поэтому проверка воспроизводима: локально и
 * в CI разбирается одна и та же версия правил. Dockerfile читается со stdin
 * рабочей копии, так что проверяется именно то, что попадёт в сборку.
 *
 * Запуск: `pnpm lint:docker`.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
/** Закреплённый по digest образ линтера: тег может переехать, digest — нет. */
const HADOLINT_IMAGE =
  "hadolint/hadolint@sha256:951bcea0b2477d88ccee6bb87c5b089a2f7820e47a0690ad57ba3e1595124d90";

const dockerfile = execFileSync("cat", ["Dockerfile"], { cwd: ROOT, encoding: "utf8" });
const result = spawnSync(
  "docker",
  ["run", "--rm", "-i", "--entrypoint", "hadolint", HADOLINT_IMAGE, "-"],
  { cwd: ROOT, input: dockerfile, encoding: "utf8", timeout: 300_000 },
);

if (result.error) {
  process.stderr.write(`hadolint не запустился: ${result.error.message}\n`);
  process.exit(1);
}
if (result.stdout.trim() !== "") process.stdout.write(result.stdout);
if (result.stderr.trim() !== "") process.stderr.write(result.stderr);
if (result.status !== 0) {
  process.stderr.write("Dockerfile не проходит hadolint\n");
  process.exit(1);
}
process.stdout.write("Dockerfile проходит hadolint\n");
