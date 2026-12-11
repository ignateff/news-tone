import { spawnSync } from "node:child_process";
const r = spawnSync(
  "go",
  [
    "run",
    "github.com/zricethezav/gitleaks/v8@v8.28.0",
    "protect",
    "--staged",
    "--redact",
    "--no-banner",
  ],
  { stdio: "inherit" },
);
process.exit(r.status ?? 1);
