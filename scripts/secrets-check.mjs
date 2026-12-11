import { spawnSync } from "node:child_process";

const baseArgs = ["run", "github.com/zricethezav/gitleaks/v8@v8.28.0"];
function run(extra) {
  const r = spawnSync("go", [...baseArgs, ...extra], { stdio: "inherit" });
  return r.status ?? 1;
}
let code = run(["dir", ".", "--redact", "--no-banner"]);
if (code === 0 && process.env.CI) {
  code = run(["git", ".", "--redact", "--no-banner"]);
}
process.exit(code);
