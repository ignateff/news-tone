import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = "generated";
function snapshot() {
  const map = new Map();
  if (!existsSync(root)) return map;
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else map.set(relative(root, p), createHash("sha256").update(readFileSync(p)).digest("hex"));
    }
  };
  walk(root);
  return map;
}
const before = snapshot();
const r = spawnSync("pnpm", ["generate"], {
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (r.status !== 0) process.exit(r.status ?? 1);
const after = snapshot();
const problems = [];
for (const key of new Set([...before.keys(), ...after.keys()])) {
  if (!before.has(key)) problems.push(`new file: ${key}`);
  else if (!after.has(key)) problems.push(`missing file: ${key}`);
  else if (before.get(key) !== after.get(key)) problems.push(`changed file: ${key}`);
}
if (problems.length) {
  console.error("generated/ differs after regeneration:\n" + problems.join("\n"));
  process.exit(1);
}
console.log("generated/ is up to date");
