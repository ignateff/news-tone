// Regression tests for the commitlint scope gate, driven through the real
// production CLI and the repo-root commitlint.config.cjs (no rule copies).
// The scope is accepted by pattern (/^KB-\d{3}$/), not by membership in a
// hand-maintained list, and existence of the task is never checked.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const configPath = join(repoRoot, "commitlint.config.cjs");
const FULL_SHA = /^[0-9a-f]{40}$/;

function runCommitlintStdin(message) {
  const result = spawnSync("pnpm", ["exec", "commitlint"], {
    cwd: repoRoot,
    input: `${message}\n`,
    encoding: "utf8",
  });
  return {
    status: result.status,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

function assertAccepted(message) {
  const { status, output } = runCommitlintStdin(message);
  assert.equal(status, 0, `expected acceptance for "${message}":\n${output}`);
  for (const rule of ["scope-enum", "scope-empty", "scope-fusion-task"]) {
    assert.ok(!output.includes(rule), `output must not name ${rule}:\n${output}`);
  }
}

function assertRejected(message, rule) {
  const { status, output } = runCommitlintStdin(message);
  assert.equal(status, 1, `expected rejection for "${message}":\n${output}`);
  assert.ok(output.includes(rule), `expected ${rule} diagnostic:\n${output}`);
}

describe("stdin: Fusion task scopes accepted by pattern", () => {
  for (const scope of ["KB-000", "KB-006", "KB-014", "KB-021", "KB-024", "KB-999"]) {
    it(`accepts ${scope}`, () => {
      assertAccepted(`feat(${scope}): validate task scopes`);
    });
  }
});

describe("stdin: missing, malformed and foreign scopes rejected", () => {
  const cases = [
    ["feat: validate task scopes", "scope-empty"],
    ["feat(): validate task scopes", "scope-empty"],
    ["feat(KB-24): validate task scopes", "scope-fusion-task"],
    ["feat(KB-0024): validate task scopes", "scope-fusion-task"],
    ["feat(kb-024): validate task scopes", "scope-fusion-task"],
    ["feat(OTHER-024): validate task scopes", "scope-fusion-task"],
    ["feat(KB-006,KB-007): validate task scopes", "scope-fusion-task"],
  ];
  for (const [message, rule] of cases) {
    it(`rejects "${message}" with ${rule}`, () => {
      assertRejected(message, rule);
    });
  }
});

describe("stdin: conventional format rules preserved", () => {
  it("rejects a subject ending with a full stop", () => {
    assertRejected("feat(KB-024): validate task scopes.", "subject-full-stop");
  });

  it("rejects a non-conventional type", () => {
    assertRejected("feature(KB-024): validate task scopes", "type-enum");
  });
});

function git(cwd, args, env = {}) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  assert.equal(
    result.status,
    0,
    `git ${args.join(" ")} failed:\n${result.stdout ?? ""}${result.stderr ?? ""}`,
  );
  return (result.stdout ?? "").trim();
}

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "commitlint-scope-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function commitInRepo(repoDir, message, parent) {
  const env = {
    GIT_AUTHOR_NAME: "Commitlint Test",
    GIT_AUTHOR_EMAIL: "commitlint-test@example.invalid",
    GIT_COMMITTER_NAME: "Commitlint Test",
    GIT_COMMITTER_EMAIL: "commitlint-test@example.invalid",
  };
  const tree = git(repoDir, ["hash-object", "-w", "-t", "tree", "/dev/null"], env);
  const args = ["commit-tree", tree, "-m", message];
  if (parent) args.push("-p", parent);
  const sha = git(repoDir, args, env);
  assert.match(sha, FULL_SHA);
  return sha;
}

function runCommitlintRange(repoDir, from, to) {
  const result = spawnSync(
    "pnpm",
    ["exec", "commitlint", "--config", configPath, "--cwd", repoDir, "--from", from, "--to", to],
    { cwd: repoRoot, encoding: "utf8" },
  );
  return {
    status: result.status,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

describe("CI range mode (--from/--to) on a temporary repository", () => {
  it("accepts new KB-024 and rejects foreign OTHER-024", (t) => {
    const repoDir = makeTempDir(t);
    git(repoDir, ["init", "--quiet", "--template="]);

    const base = commitInRepo(repoDir, "feat(KB-006): validate task scopes", null);
    const head = commitInRepo(repoDir, "feat(KB-024): validate task scopes", base);
    assert.match(base, FULL_SHA);
    assert.match(head, FULL_SHA);

    const accepted = runCommitlintRange(repoDir, base, head);
    assert.equal(accepted.status, 0, `expected range acceptance:\n${accepted.output}`);

    const foreignHead = commitInRepo(repoDir, "feat(OTHER-024): validate task scopes", base);
    const rejected = runCommitlintRange(repoDir, base, foreignHead);
    assert.equal(rejected.status, 1, `expected range rejection:\n${rejected.output}`);
    assert.ok(
      rejected.output.includes("scope-fusion-task"),
      `expected scope-fusion-task diagnostic:\n${rejected.output}`,
    );
  });
});

describe(".husky/commit-msg hook seam (--edit)", () => {
  it("accepts KB-024 and rejects OTHER-024 through the real hook", (t) => {
    const dir = makeTempDir(t);
    const messageFile = join(dir, "COMMIT_EDITMSG");

    writeFileSync(messageFile, "feat(KB-024): validate task scopes\n", "utf8");
    const accepted = spawnSync("sh", [join(repoRoot, ".husky", "commit-msg"), messageFile], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    assert.equal(
      accepted.status,
      0,
      `expected hook acceptance:\n${accepted.stdout ?? ""}${accepted.stderr ?? ""}`,
    );

    writeFileSync(messageFile, "feat(OTHER-024): validate task scopes\n", "utf8");
    const rejected = spawnSync("sh", [join(repoRoot, ".husky", "commit-msg"), messageFile], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    assert.equal(rejected.status, 1);
    assert.ok(
      `${rejected.stdout ?? ""}${rejected.stderr ?? ""}`.includes("scope-fusion-task"),
      `expected scope-fusion-task diagnostic:\n${rejected.stdout ?? ""}${rejected.stderr ?? ""}`,
    );
  });
});
