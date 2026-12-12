import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { rubric } from "@news-tone/shared";
import { admissionDiagnosticsOf, buildApp } from "../src/app.js";
import { OPENCODE_GO_COST_PROFILE, type OperationCostProfile } from "../src/models/cost-profile.js";
import type { ModelAdapters } from "../src/models/index.js";
import { createOpenCodeGoModels } from "../src/models/index.js";
import { OPENCODE_GO_OPERATIONS } from "../src/models/opencode-go.js";
import { expectMatchesOperationResponse } from "./openapi-guard.js";

const IP_HASH_KEY = "f".repeat(64);
/** 2 Qwen evidence attempts + 1 Jev + 1 Qwen fallback, in micro-USD. */
const MIN_RESERVE_MICRO_USD = 1_285_500;

const SAMPLE = {
  title: "ШОК: цены рухнули",
  body: "Цены рухнули на один процент, сообщили чиновники.",
};

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "news-tone-admission-"));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Env = Record<string, string | undefined>;

function productionEnv(overrides: Env = {}): Env {
  const dir = tempDir();
  return {
    NODE_ENV: "production",
    ANALYSIS_DAILY_BUDGET_MICROUSD: "10000000",
    ANALYSIS_MAX_COST_MICROUSD: String(MIN_RESERVE_MICRO_USD),
    ANALYSIS_SQLITE_PATH: join(dir, "quota.sqlite"),
    ANALYSIS_IP_HASH_KEY: IP_HASH_KEY,
    ...overrides,
  };
}

function countingModels() {
  const calls = { findEvidence: 0, classify: 0, classifyFallback: 0 };
  const models: ModelAdapters = {
    operations: OPENCODE_GO_OPERATIONS,
    async findEvidence() {
      calls.findEvidence += 1;
      return { genre: "news", findings: [] };
    },
    async classify() {
      calls.classify += 1;
      return { level: 2, score: 0.5, confidence: 0.9, distribution: [0.05, 0.15, 0.7, 0.1] };
    },
    async classifyFallback() {
      calls.classifyFallback += 1;
      return { level: 2 };
    },
  };
  return {
    models,
    calls,
    total: () => calls.findEvidence + calls.classify + calls.classifyFallback,
  };
}

function injectAnalyze(
  app: ReturnType<typeof buildApp>,
  remoteAddress = "203.0.113.7",
  headers: Record<string, string> = {},
) {
  return app.inject({
    method: "POST",
    url: "/api/analyze",
    payload: SAMPLE,
    remoteAddress,
    headers,
  });
}

describe("admission: closed by default", () => {
  it("refuses with a typed 503 when no production parameter is configured", async () => {
    const spy = countingModels();
    const app = buildApp({ models: spy.models, env: {} });
    const res = await injectAnalyze(app);
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    await app.close();

    expect(res.statusCode).toBe(503);
    expect(body.code).toBe("analysis-admission-unavailable");
    expect(body.issues).toEqual([]);
    expect(res.headers["retry-after"]).toBeUndefined();
    expect(body.message).not.toMatch(/ANALYSIS_|sqlite|SQLITE|path|key|budget/i);
    expect(spy.total()).toBe(0);
    expect(admissionDiagnosticsOf(app).mode).toBe("unavailable");
  });

  it("keeps /api/health available in every admission state", async () => {
    const cases: Env[] = [
      {},
      productionEnv(),
      { NODE_ENV: "development", ANALYSIS_QUOTAS_DISABLED: "1" },
    ];
    for (const env of cases) {
      const app = buildApp({ models: null, env });
      const res = await app.inject({ method: "GET", url: "/api/health" });
      await app.close();
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ status: "ok" });
    }
  });

  it("reports unavailable admission when both admission and models are unconfigured", async () => {
    const app = buildApp({ models: null, env: {} });
    try {
      const res = await injectAnalyze(app);
      expect(res.statusCode).toBe(503);
      expect(expectMatchesOperationResponse(res, "/api/analyze", "post").code).toBe(
        "analysis-admission-unavailable",
      );
    } finally {
      await app.close();
    }
  });

  it("preserves models_not_configured when the configuration itself is valid", async () => {
    const app = buildApp({ models: null, env: productionEnv() });
    const res = await injectAnalyze(app);
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    await app.close();
    expect(res.statusCode).toBe(503);
    expect(body.code).toBe("models_not_configured");
    expect(res.headers["retry-after"]).toBeUndefined();
  });

  it("disables both limits only for an explicit development flag", async () => {
    const spy = countingModels();
    const app = buildApp({
      models: spy.models,
      env: { NODE_ENV: "development", ANALYSIS_QUOTAS_DISABLED: "1" },
    });
    // No SQLite path, no budget, no IP key: a disabled gate needs none of them.
    for (let i = 0; i < 12; i += 1) {
      const res = await injectAnalyze(app);
      expect(res.statusCode).toBe(200);
    }
    await app.close();
    // Every request reached the paid path: neither the daily quota nor the
    // cooldown applied.
    expect(spy.calls.findEvidence).toBe(12);
    expect(admissionDiagnosticsOf(app).mode).toBe("disabled");
  });

  const broken: [name: string, overrides: Env, issue: string][] = [
    [
      "flag on outside development",
      { NODE_ENV: "production", ANALYSIS_QUOTAS_DISABLED: "1" },
      "quota-flag-invalid",
    ],
    ["flag with a non-0/1 value", { ANALYSIS_QUOTAS_DISABLED: "yes" }, "quota-flag-invalid"],
    ["missing daily budget", { ANALYSIS_DAILY_BUDGET_MICROUSD: undefined }, "daily-budget-invalid"],
    ["zero daily budget", { ANALYSIS_DAILY_BUDGET_MICROUSD: "0" }, "daily-budget-invalid"],
    ["negative daily budget", { ANALYSIS_DAILY_BUDGET_MICROUSD: "-5" }, "daily-budget-invalid"],
    ["fractional daily budget", { ANALYSIS_DAILY_BUDGET_MICROUSD: "1.5" }, "daily-budget-invalid"],
    ["exponent daily budget", { ANALYSIS_DAILY_BUDGET_MICROUSD: "1e6" }, "daily-budget-invalid"],
    ["padded daily budget", { ANALYSIS_DAILY_BUDGET_MICROUSD: " 1000" }, "daily-budget-invalid"],
    [
      "overflowing daily budget",
      { ANALYSIS_DAILY_BUDGET_MICROUSD: "9007199254740992" },
      "daily-budget-invalid",
    ],
    ["missing max cost", { ANALYSIS_MAX_COST_MICROUSD: undefined }, "max-cost-invalid"],
    [
      "max cost below the profile minimum",
      { ANALYSIS_MAX_COST_MICROUSD: "1000" },
      "reserve-below-minimum",
    ],
    ["relative sqlite path", { ANALYSIS_SQLITE_PATH: "quota.sqlite" }, "sqlite-path-invalid"],
    ["in-memory sqlite", { ANALYSIS_SQLITE_PATH: ":memory:" }, "sqlite-path-invalid"],
    [
      "missing sqlite directory",
      { ANALYSIS_SQLITE_PATH: "/nonexistent-dir/quota.sqlite" },
      "sqlite-path-invalid",
    ],
    ["short ip key", { ANALYSIS_IP_HASH_KEY: "f".repeat(63) }, "ip-hash-key-invalid"],
    ["non-hex ip key", { ANALYSIS_IP_HASH_KEY: "z".repeat(64) }, "ip-hash-key-invalid"],
    ["hop-count trusted proxies", { ANALYSIS_TRUSTED_PROXIES: "1" }, "trusted-proxies-invalid"],
    ["boolean trusted proxies", { ANALYSIS_TRUSTED_PROXIES: "true" }, "trusted-proxies-invalid"],
    [
      "range alias trusted proxies",
      { ANALYSIS_TRUSTED_PROXIES: "loopback" },
      "trusted-proxies-invalid",
    ],
    [
      "wide-open trusted network",
      { ANALYSIS_TRUSTED_PROXIES: "0.0.0.0/0" },
      "trusted-proxies-invalid",
    ],
    [
      "wide-open mapped network",
      { ANALYSIS_TRUSTED_PROXIES: "::ffff:0.0.0.0/96" },
      "trusted-proxies-invalid",
    ],
    ["wide-open IPv6 network", { ANALYSIS_TRUSTED_PROXIES: "::/0" }, "trusted-proxies-invalid"],
    [
      "one malformed element in a list",
      { ANALYSIS_TRUSTED_PROXIES: "127.0.0.1, garbage" },
      "trusted-proxies-invalid",
    ],
    [
      "empty element in a list",
      { ANALYSIS_TRUSTED_PROXIES: "127.0.0.1," },
      "trusted-proxies-invalid",
    ],
    ["out-of-range prefix", { ANALYSIS_TRUSTED_PROXIES: "10.0.0.0/33" }, "trusted-proxies-invalid"],
    [
      "legacy inet trusted proxy",
      { ANALYSIS_TRUSTED_PROXIES: "0177.0.0.1" },
      "trusted-proxies-invalid",
    ],
    ["zoned trusted proxy", { ANALYSIS_TRUSTED_PROXIES: "fe80::1%en0" }, "trusted-proxies-invalid"],
  ];

  it.each(broken)("fails closed for %s", async (_name, overrides, issue) => {
    const spy = countingModels();
    const env = productionEnv(overrides);
    const app = buildApp({ models: spy.models, env });
    const res = await injectAnalyze(app);
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    await app.close();

    expect(res.statusCode).toBe(503);
    expect(body.code).toBe("analysis-admission-unavailable");
    expect(body.issues).toEqual([]);
    expect(res.headers["retry-after"]).toBeUndefined();
    expect(spy.total()).toBe(0);
    expect(admissionDiagnosticsOf(app)).toMatchObject({ mode: "unavailable", configIssue: issue });
  });

  it("does not create the counters file when the rest of the configuration is invalid", async () => {
    const dir = tempDir();
    const path = join(dir, "quota.sqlite");
    const app = buildApp({
      models: countingModels().models,
      env: productionEnv({ ANALYSIS_SQLITE_PATH: path, ANALYSIS_IP_HASH_KEY: "short" }),
    });
    await injectAnalyze(app);
    await app.close();
    expect(() => writeFileSync(path, "")).not.toThrow();
    expect(admissionDiagnosticsOf(app).configIssue).toBe("ip-hash-key-invalid");
  });
});

describe("admission: valid development configuration", () => {
  it("accepts a directory-backed sqlite file and reports enabled mode", async () => {
    const dir = tempDir();
    const nested = join(dir, "missing");
    mkdirSync(nested, { recursive: true });
    const app = buildApp({
      models: countingModels().models,
      env: productionEnv({ ANALYSIS_SQLITE_PATH: join(nested, "quota.sqlite") }),
    });
    const res = await injectAnalyze(app);
    await app.close();
    expect(res.statusCode).toBe(200);
    expect(admissionDiagnosticsOf(app)).toMatchObject({ mode: "enabled", configIssue: null });
  });
});

const DAY_MS = 86_400_000;
/** Mid-day UTC instant; every quota test derives its own times from it. */
const T0 = Date.UTC(2026, 0, 15, 9, 0, 0);

function manualClock(startMs: number) {
  let now = startMs;
  return {
    now: () => now,
    set: (value: number) => {
      now = value;
    },
  };
}

function endOfUtcDay(nowMs: number): number {
  return (Math.floor(nowMs / DAY_MS) + 1) * DAY_MS;
}

/** A promise a test can hold model calls open on until it releases them. */
function deferred(): { promise: Promise<void>; release: () => void } {
  let settle: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return {
    promise,
    release: () => {
      settle?.();
    },
  };
}

/** Seconds until midnight, computed independently of the implementation. */
function secondsToMidnight(nowMs: number): string {
  return String(Math.ceil((endOfUtcDay(nowMs) - nowMs) / 1000));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** One entry of the production cost profile, asserted present for the tests below. */
function costedOperation(id: keyof OperationCostProfile) {
  const operation = OPENCODE_GO_COST_PROFILE[id];
  if (operation === undefined) throw new Error(`cost profile has no ${id}`);
  return operation;
}

/**
 * A forwarded chain whose two rightmost hops are trusted proxies, so the
 * observable client sits immediately before them and the left prefix is
 * unusable junk that must not move the quota key.
 */
function forwardedChain(client: string, junk: string): string {
  return `${junk}, ${client}, 10.1.2.3, 10.1.2.4`;
}

/** Spends a full address-day, then retries once more at the same instant. */ async function exhaustAddress(
  app: ReturnType<typeof buildApp>,
  remoteAddress: string,
  headers: Record<string, string>,
  clock: { set: (ms: number) => void },
) {
  for (let i = 0; i < 10; i += 1) {
    clock.set(T0 + i * 20_000);
    const res = await injectAnalyze(app, remoteAddress, {
      ...headers,
      "x-forwarded-for": `${String(i)}.${headers["x-forwarded-for"] ?? ""}`,
    });
    expect(res.statusCode, `admission #${i + 1}`).toBe(200);
  }
  clock.set(T0 + 10 * 20_000);
  return injectAnalyze(app, remoteAddress, {
    ...headers,
    "x-forwarded-for": `9.9.9.9, ${headers["x-forwarded-for"] ?? ""}`,
  });
}

function quotaApp(options: {
  reserve?: number;
  budget?: number;
  clock: { now: () => number };
  models?: ModelAdapters;
  trustedProxies?: string;
}) {
  const spy = countingModels();
  const reserve = options.reserve ?? MIN_RESERVE_MICRO_USD;
  const env: Env = productionEnv({
    ANALYSIS_MAX_COST_MICROUSD: String(reserve),
    // Enough for a full address-day plus a second address unless a test says otherwise.
    ANALYSIS_DAILY_BUDGET_MICROUSD: String(options.budget ?? 20 * reserve),
    ...(options.trustedProxies === undefined
      ? {}
      : { ANALYSIS_TRUSTED_PROXIES: options.trustedProxies }),
  });
  const app = buildApp({ models: options.models ?? spy.models, env, clock: options.clock.now });
  return { app, spy };
}

/**
 * App whose per-request cancellation is driven by the test instead of the
 * socket. `light-my-request` keeps one live response for the whole handler, so
 * a mid-transaction disconnect is only observable through an injected source.
 */
function cancellableApp(options: {
  reserve?: number;
  budget?: number;
  clock: { now: () => number };
  models?: ModelAdapters;
}) {
  const spy = countingModels();
  const reserve = options.reserve ?? MIN_RESERVE_MICRO_USD;
  const env: Env = productionEnv({
    ANALYSIS_MAX_COST_MICROUSD: String(reserve),
    ANALYSIS_DAILY_BUDGET_MICROUSD: String(options.budget ?? 20 * reserve),
  });
  let current: AbortController | undefined;
  let gone = false;
  const app = buildApp({
    models: options.models ?? spy.models,
    env,
    clock: options.clock.now,
    cancellation: () => {
      const controller = new AbortController();
      if (gone) controller.abort();
      current = controller;
      return { signal: controller.signal, cleanup: () => {} };
    },
  });
  return {
    app,
    spy,
    /** Every following request starts with a client that is already gone. */
    setGone: (value: boolean) => {
      gone = value;
    },
    /** Drops the connection of the request the server is handling right now. */
    disconnect: () => current?.abort(),
  };
}

describe("admission: per-address quota", () => {
  it("admits ten analyses a UTC day at a 20 s gap and refuses the eleventh", async () => {
    const clock = manualClock(T0);
    const { app, spy } = quotaApp({ clock });
    for (let i = 0; i < 10; i += 1) {
      clock.set(T0 + i * 20_000);
      expect((await injectAnalyze(app)).statusCode, `admission #${i + 1}`).toBe(200);
    }
    const callsBefore = spy.total();

    const now = T0 + 10 * 20_000;
    clock.set(now);
    const res = await injectAnalyze(app);
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(res.statusCode).toBe(429);
    expect(body.code).toBe("ip-daily-limit");
    expect(res.headers["retry-after"]).toBe(secondsToMidnight(now));
    expect(spy.total()).toBe(callsBefore);

    // Another address still passes: the daily count is per key, not global.
    clock.set(now + 20_000);
    expect((await injectAnalyze(app, "198.51.100.8")).statusCode).toBe(200);
    await app.close();
  });

  it("refuses a second analysis 19 999 ms later and admits it at exactly 20 000 ms", async () => {
    const clock = manualClock(T0);
    const { app, spy } = quotaApp({ clock });
    expect((await injectAnalyze(app)).statusCode).toBe(200);
    const callsBefore = spy.total();

    clock.set(T0 + 19_999);
    const early = await injectAnalyze(app);
    const body = expectMatchesOperationResponse(early, "/api/analyze", "post");
    expect(early.statusCode).toBe(429);
    expect(body.code).toBe("ip-cooldown");
    expect(early.headers["retry-after"]).toBe("1");
    expect(spy.total()).toBe(callsBefore);

    clock.set(T0 + 20_000);
    expect((await injectAnalyze(app)).statusCode).toBe(200);
    await app.close();
  });

  it("keeps the cooldown across midnight while resetting the daily count", async () => {
    const lastOfDay = Date.UTC(2026, 0, 15, 23, 59, 50);
    const clock = manualClock(lastOfDay);
    const { app } = quotaApp({ clock });
    expect((await injectAnalyze(app)).statusCode).toBe(200);

    clock.set(lastOfDay + 19_000);
    const early = await injectAnalyze(app);
    expect(early.statusCode).toBe(429);
    expect(early.json().code).toBe("ip-cooldown");

    clock.set(lastOfDay + 20_000);
    expect((await injectAnalyze(app)).statusCode).toBe(200);

    // A fresh day allows ten more, still respecting the 20 s gap. The second
    // admission above already landed at 00:00:10 of the new day.
    const dayStart = Date.UTC(2026, 0, 16, 0, 0, 0);
    for (let i = 1; i <= 9; i += 1) {
      clock.set(dayStart + 10_000 + i * 20_000);
      expect((await injectAnalyze(app)).statusCode).toBe(200);
    }
    clock.set(dayStart + 10_000 + 10 * 20_000);
    expect((await injectAnalyze(app)).json().code).toBe("ip-daily-limit");
    await app.close();
  });

  it("waits for the later of midnight and the cooldown when the limit is reached", async () => {
    const clock = manualClock(T0);
    const { app } = quotaApp({ clock });
    const lastAdmit = Date.UTC(2026, 0, 15, 23, 59, 59, 500);
    for (let i = 0; i < 10; i += 1) {
      clock.set(lastAdmit - 9 * 20_000 + i * 20_000);
      expect((await injectAnalyze(app)).statusCode).toBe(200);
    }
    clock.set(lastAdmit + 100);
    const res = await injectAnalyze(app);
    expect(res.json().code).toBe("ip-daily-limit");
    // Midnight is 400 ms away, the cooldown 19.9 s: the header must cover both.
    expect(res.headers["retry-after"]).toBe("20");
    await app.close();
  });

  it("does not admit early when the clock moves backwards inside the day", async () => {
    const clock = manualClock(T0);
    const { app } = quotaApp({ clock });
    clock.set(T0 + 100_000);
    expect((await injectAnalyze(app)).statusCode).toBe(200);

    clock.set(T0 + 30_000);
    const res = await injectAnalyze(app);
    expect(res.statusCode).toBe(429);
    expect(res.json().code).toBe("ip-cooldown");
    await app.close();
  });

  it("refuses with 503 when the stored calendar is ahead of the clock", async () => {
    const clock = manualClock(T0);
    const { app } = quotaApp({ clock });
    expect((await injectAnalyze(app)).statusCode).toBe(200);

    clock.set(T0 - DAY_MS);
    const res = await injectAnalyze(app, "198.51.100.9");
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe("analysis-admission-unavailable");
    expect(admissionDiagnosticsOf(app).lastFailure).toMatchObject({ phase: "clock" });

    // Today's spend is not zeroed by the refusal.
    clock.set(T0 + 20_000);
    expect((await injectAnalyze(app, "198.51.100.10")).statusCode).toBe(200);
    await app.close();
  });

  it("admits exactly one of two simultaneous requests from one address", async () => {
    const clock = manualClock(T0);
    const { app, spy } = quotaApp({ clock });
    const [first, second] = await Promise.all([injectAnalyze(app), injectAnalyze(app)]);
    expect([first.statusCode, second.statusCode].toSorted()).toEqual([200, 429]);
    expect(spy.calls.findEvidence).toBe(1);
    await app.close();
  });

  it("does not charge a rejected input", async () => {
    const clock = manualClock(T0);
    const { app, spy } = quotaApp({ clock });
    const invalid = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: "", body: "" },
      remoteAddress: "203.0.113.7",
    });
    expect(invalid.statusCode).toBe(400);
    expect(spy.total()).toBe(0);

    // No cooldown was recorded, so an immediate valid request passes.
    expect((await injectAnalyze(app)).statusCode).toBe(200);
    await app.close();
  });
});

describe("admission: daily spend ceiling", () => {
  const RESERVE = 2 * MIN_RESERVE_MICRO_USD;

  it("admits two analyses for a 2R budget and refuses the third", async () => {
    const clock = manualClock(T0);
    const { app, spy } = quotaApp({ clock, reserve: RESERVE, budget: 2 * RESERVE });
    expect((await injectAnalyze(app, "203.0.113.1")).statusCode).toBe(200);
    expect((await injectAnalyze(app, "203.0.113.2")).statusCode).toBe(200);
    const callsBefore = spy.total();

    const now = T0 + 1_000;
    clock.set(now);
    const res = await injectAnalyze(app, "203.0.113.3");
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(res.statusCode).toBe(429);
    expect(body.code).toBe("daily-budget-exhausted");
    expect(res.headers["retry-after"]).toBe(secondsToMidnight(now));
    expect(spy.total()).toBe(callsBefore);
    await app.close();
  });

  it("refuses with a non-zero remainder once the budget cannot cover a whole reserve", async () => {
    const clock = manualClock(T0);
    const { app } = quotaApp({ clock, reserve: RESERVE, budget: 2 * RESERVE + RESERVE / 2 });
    expect((await injectAnalyze(app, "203.0.113.1")).statusCode).toBe(200);
    expect((await injectAnalyze(app, "203.0.113.2")).statusCode).toBe(200);
    // Half a reserve is left: less than one full reserve, so nothing may start.
    expect((await injectAnalyze(app, "203.0.113.3")).json().code).toBe("daily-budget-exhausted");
    await app.close();
  });

  it("restores the ceiling on the next UTC day", async () => {
    const clock = manualClock(T0);
    const { app } = quotaApp({ clock, reserve: RESERVE, budget: RESERVE });
    expect((await injectAnalyze(app, "203.0.113.1")).statusCode).toBe(200);
    expect((await injectAnalyze(app, "203.0.113.2")).json().code).toBe("daily-budget-exhausted");

    clock.set(Date.UTC(2026, 0, 16, 0, 0, 1));
    expect((await injectAnalyze(app, "203.0.113.2")).statusCode).toBe(200);
    await app.close();
  });

  it("keeps the reserve of a failed analysis (no refund)", async () => {
    const clock = manualClock(T0);
    const failing: ModelAdapters = {
      operations: OPENCODE_GO_OPERATIONS,
      async findEvidence() {
        throw new Error("upstream exploded");
      },
      async classify() {
        throw new Error("upstream exploded");
      },
      async classifyFallback() {
        throw new Error("upstream exploded");
      },
    };
    const { app } = quotaApp({ clock, reserve: RESERVE, budget: RESERVE, models: failing });
    expect((await injectAnalyze(app, "203.0.113.1")).statusCode).toBe(200);

    // The paid attempt stays charged, so the whole ceiling is consumed.
    const second = await injectAnalyze(app, "203.0.113.2");
    expect(second.statusCode).toBe(429);
    expect(second.json().code).toBe("daily-budget-exhausted");
    await app.close();
  });

  it("does not let an address-limit refusal consume the shared budget", async () => {
    const clock = manualClock(T0);
    const reserve = MIN_RESERVE_MICRO_USD;
    // Exactly ten reserves: a full address-day, and not one analysis more.
    const { app } = quotaApp({ clock, reserve, budget: 10 * reserve });
    for (let i = 0; i < 10; i += 1) {
      clock.set(T0 + i * 20_000);
      expect((await injectAnalyze(app, "203.0.113.1")).statusCode).toBe(200);
    }
    clock.set(T0 + 10 * 20_000);
    expect((await injectAnalyze(app, "203.0.113.1")).json().code).toBe("ip-daily-limit");
    // The refusal above spent nothing, so the ceiling is exactly consumed.
    expect((await injectAnalyze(app, "203.0.113.2")).json().code).toBe("daily-budget-exhausted");
    await app.close();
  });
});

describe("admission: cost profile gate", () => {
  it("agrees with the independently computed minimum reserve", () => {
    // Qwen attempt: ceil(1_000_000 × (150 + 16 + 200) + 131_072 × 470) / 1_000
    // = 427_604 µUSD; Jev: ceil(64_000 × 42 / 1_000) = 2_688 µUSD.
    // 2 Qwen evidence attempts + 1 Jev + 1 Qwen fallback = 1_285_500 µUSD.
    expect(MIN_RESERVE_MICRO_USD).toBe(2 * 427_604 + 2_688 + 427_604);
  });

  it("refuses when the configured reserve is one micro-USD below the minimum", async () => {
    const clock = manualClock(T0);
    const { app, spy } = quotaApp({
      clock,
      reserve: MIN_RESERVE_MICRO_USD - 1,
      budget: 100_000_000,
    });
    const res = await injectAnalyze(app);
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(res.statusCode).toBe(503);
    expect(body.code).toBe("analysis-admission-unavailable");
    expect(spy.total()).toBe(0);
    expect(admissionDiagnosticsOf(app).configIssue).toBe("reserve-below-minimum");

    const health = await app.inject({ method: "GET", url: "/api/health" });
    expect(health.statusCode).toBe(200);
    await app.close();
  });

  it("admits exactly the minimum reserve", async () => {
    const clock = manualClock(T0);
    const { app } = quotaApp({ clock, budget: MIN_RESERVE_MICRO_USD });
    const res = await injectAnalyze(app);
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(res.statusCode).toBe(200);
    expect(["rated", "unverified"]).toContain(body.status);
    await app.close();
  });

  it("refuses when one enabled operation has no cost data", async () => {
    const clock = manualClock(T0);
    const incomplete = { ...OPENCODE_GO_COST_PROFILE, classifyFallback: undefined };
    const spy = countingModels();
    const app = buildApp({
      models: spy.models,
      env: productionEnv(),
      clock: clock.now,
      costProfile: incomplete,
    });
    const res = await injectAnalyze(app);
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(res.statusCode).toBe(503);
    expect(body.code).toBe("analysis-admission-unavailable");
    expect(spy.total()).toBe(0);
    expect(admissionDiagnosticsOf(app).configIssue).toBe("cost-profile-incomplete");

    const health = await app.inject({ method: "GET", url: "/api/health" });
    expect(health.statusCode).toBe(200);
    await app.close();
  });

  // A profile that prices a different call than the adapters make is worse than
  // a missing one: the reserve would look sufficient while the real operation
  // costs more (a bigger attempt cap) or bills elsewhere (another endpoint/model).
  it.each([
    {
      name: "an attempt cap the adapter does not honour",
      patch: (profile: OperationCostProfile): OperationCostProfile => ({
        ...profile,
        findEvidence: { ...costedOperation("findEvidence"), maxAttempts: 1 },
      }),
    },
    {
      name: "an endpoint the adapter never calls",
      patch: (profile: OperationCostProfile): OperationCostProfile => ({
        ...profile,
        classify: { ...costedOperation("classify"), endpoint: "https://example.invalid/systemone" },
      }),
    },
    {
      name: "a model the adapter never sends",
      patch: (profile: OperationCostProfile): OperationCostProfile => ({
        ...profile,
        classifyFallback: { ...costedOperation("classifyFallback"), model: "qwen-unpriced" },
      }),
    },
  ])("refuses a cost profile that prices $name", async ({ patch }) => {
    const clock = manualClock(T0);
    const spy = countingModels();
    const env = productionEnv();
    const app = buildApp({
      models: spy.models,
      env,
      clock: clock.now,
      costProfile: patch(OPENCODE_GO_COST_PROFILE),
    });
    try {
      const res = await injectAnalyze(app);
      const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
      expect(res.statusCode).toBe(503);
      expect(body.code).toBe("analysis-admission-unavailable");
      expect(body.issues).toEqual([]);
      // Verified before the counters are opened at all.
      expect(admissionDiagnosticsOf(app).configIssue).toBe("cost-profile-mismatch");
      expect(existsSync(String(env.ANALYSIS_SQLITE_PATH))).toBe(false);
      expect(spy.total()).toBe(0);
      const health = await app.inject({ method: "GET", url: "/api/health" });
      expect(health.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it.each([
    undefined,
    { ...OPENCODE_GO_OPERATIONS, classify: { ...OPENCODE_GO_OPERATIONS.classify, maxAttempts: 2 } },
  ])(
    "refuses when the configured adapter set is not covered by the default cost profile",
    async (operations) => {
      const spy = countingModels();
      const { operations: _declared, ...adapters } = spy.models;
      const models = operations === undefined ? adapters : { ...adapters, operations };
      const env = productionEnv();
      const app = buildApp({ models, env });
      try {
        const res = await injectAnalyze(app);
        expect(res.statusCode).toBe(503);
        expect(expectMatchesOperationResponse(res, "/api/analyze", "post").code).toBe(
          "analysis-admission-unavailable",
        );
        expect(existsSync(String(env.ANALYSIS_SQLITE_PATH))).toBe(false);
        expect(spy.total()).toBe(0);
      } finally {
        await app.close();
      }
    },
  );

  it("charges exactly one reserve for a timed-out evidence retry plus a fallback", async () => {
    // Real adapters and the real cost profile: the retry and the fallback of this
    // request are exactly what the one admitted reserve was priced for.
    const clock = manualClock(T0);
    const calls: string[] = [];
    let evidenceAttempts = 0;
    const fetchImpl = async (_url: unknown, init: { body?: unknown }) => {
      const body = JSON.parse(String(init.body)) as {
        state?: string;
        messages?: { content?: string }[];
      };
      if (body.state !== undefined) {
        calls.push("classify");
        return jsonResponse({ error: { type: "RegionError" } }, 500);
      }
      const prompt = String(body.messages?.[0]?.content ?? "");
      if (prompt.includes('"level"')) {
        calls.push("fallback");
        return jsonResponse({
          choices: [{ message: { content: JSON.stringify({ level: "medium" }) } }],
        });
      }
      evidenceAttempts += 1;
      calls.push(`evidence-${evidenceAttempts}`);
      if (evidenceAttempts === 1) {
        // A timed-out attempt is billed, and it must leave budget for the retry.
        return {
          ok: true,
          status: 200,
          json: async () => {
            throw new DOMException("Deadline expired", "TimeoutError");
          },
        };
      }
      return jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                genre: "news",
                findings: [
                  {
                    type: "fear",
                    source: "body",
                    quote: "Цены рухнули на один процент",
                    explanation: "нагнетание",
                    strength: 1,
                  },
                ],
              }),
            },
          },
        ],
      });
    };
    const models = createOpenCodeGoModels({
      apiKey: "test-key",
      rubric,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const reserve = MIN_RESERVE_MICRO_USD;
    const env = productionEnv({
      ANALYSIS_MAX_COST_MICROUSD: String(reserve),
      ANALYSIS_DAILY_BUDGET_MICROUSD: String(reserve),
    });
    const app = buildApp({ models, env, clock: clock.now });
    try {
      const res = await injectAnalyze(app, "203.0.113.70");
      const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
      expect(res.statusCode).toBe(200);
      expect(["rated", "unverified"]).toContain(body.status);
      // Two paid evidence attempts, one failing classification, one fallback.
      expect(evidenceAttempts).toBe(2);
      expect(calls.filter((call) => call === "classify")).toHaveLength(1);
      expect(calls.filter((call) => call === "fallback")).toHaveLength(1);
      // All of that stayed inside the single charged reserve: the day ceiling is
      // spent, so the next address is refused instead of overspending.
      const other = await injectAnalyze(app, "203.0.113.71");
      expect(other.statusCode).toBe(429);
      expect(other.json().code).toBe("daily-budget-exhausted");
      expect(admissionDiagnosticsOf(app).lastFailure).toBeNull();
    } finally {
      await app.close();
    }
  });
});

describe("admission: storage failures", () => {
  it("refuses a corrupt counters file without replacing it", async () => {
    const dir = tempDir();
    const path = join(dir, "quota.sqlite");
    const junk = Buffer.from("this is not a sqlite database, not even close");
    writeFileSync(path, junk);

    const spy = countingModels();
    const app = buildApp({
      models: spy.models,
      env: productionEnv({ ANALYSIS_SQLITE_PATH: path }),
    });
    const res = await injectAnalyze(app);
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(res.statusCode).toBe(503);
    expect(body.code).toBe("analysis-admission-unavailable");
    expect(body.issues).toEqual([]);
    expect(spy.total()).toBe(0);
    const diagnostics = admissionDiagnosticsOf(app);
    expect(diagnostics.mode).toBe("enabled");
    expect(diagnostics.lastFailure).toEqual({ phase: "open", code: "SQLITE_NOTADB" });

    const health = await app.inject({ method: "GET", url: "/api/health" });
    expect(health.statusCode).toBe(200);
    await app.close();
    expect(readFileSync(path)).toEqual(junk);
  });

  it("refuses a file of a foreign schema without recreating it", async () => {
    const dir = tempDir();
    const path = join(dir, "quota.sqlite");
    const foreign = new DatabaseSync(path);
    foreign.exec("CREATE TABLE foreign_counters (id INTEGER PRIMARY KEY)");
    foreign.close();
    const before = readFileSync(path);

    const spy = countingModels();
    const app = buildApp({
      models: spy.models,
      env: productionEnv({ ANALYSIS_SQLITE_PATH: path }),
    });
    const res = await injectAnalyze(app);
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe("analysis-admission-unavailable");
    expect(spy.total()).toBe(0);
    expect(admissionDiagnosticsOf(app).configIssue).toBe("schema:UNKNOWN_SCHEMA");
    await app.close();
    expect(readFileSync(path)).toEqual(before);
  });

  it("keeps health available when an existing schema cannot prepare the counter writes", async () => {
    const path = join(tempDir(), "quota.sqlite");
    const incompatible = new DatabaseSync(path);
    try {
      // The tables have the expected names and columns, but lack the key the upsert needs.
      incompatible.exec(`
        CREATE TABLE ip_quota (ip_key TEXT, day INTEGER, admitted INTEGER, last_admitted_ms INTEGER);
        CREATE TABLE daily_spend (id INTEGER PRIMARY KEY, day INTEGER, spent_micro_usd INTEGER);
      `);
    } finally {
      incompatible.close();
    }
    const spy = countingModels();
    const app = buildApp({
      models: spy.models,
      env: productionEnv({ ANALYSIS_SQLITE_PATH: path }),
    });
    try {
      const res = await injectAnalyze(app);
      expect(res.statusCode).toBe(503);
      expect(res.json().code).toBe("analysis-admission-unavailable");
      expect(spy.total()).toBe(0);
      expect(admissionDiagnosticsOf(app).lastFailure?.phase).toBe("schema");
      expect((await app.inject({ method: "GET", url: "/api/health" })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  // Every fixture below prepares the counter statements successfully — only the
  // version, the STRICT typing or the singleton guard makes it a foreign schema,
  // so statement preparation alone would happily serve it.
  it.each([
    {
      name: "a newer counter schema version",
      seed: (db: DatabaseSync) => {
        db.exec(`
          CREATE TABLE ip_quota (
            ip_key TEXT NOT NULL PRIMARY KEY,
            day INTEGER NOT NULL,
            admitted INTEGER NOT NULL,
            last_admitted_ms INTEGER NOT NULL
          ) STRICT;
          CREATE TABLE daily_spend (
            id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
            day INTEGER NOT NULL,
            spent_micro_usd INTEGER NOT NULL
          ) STRICT;
        `);
        db.exec("PRAGMA user_version = 2");
      },
    },
    {
      name: "a counter schema without the singleton day guard",
      seed: (db: DatabaseSync) => {
        db.exec(`
          CREATE TABLE ip_quota (
            ip_key TEXT NOT NULL PRIMARY KEY,
            day INTEGER NOT NULL,
            admitted INTEGER NOT NULL,
            last_admitted_ms INTEGER NOT NULL
          ) STRICT;
          CREATE TABLE daily_spend (
            id INTEGER NOT NULL PRIMARY KEY,
            day INTEGER NOT NULL,
            spent_micro_usd INTEGER NOT NULL
          ) STRICT;
        `);
        db.exec("PRAGMA user_version = 1");
      },
    },
    {
      name: "counter tables that are not STRICT",
      seed: (db: DatabaseSync) => {
        db.exec(`
          CREATE TABLE ip_quota (
            ip_key TEXT NOT NULL PRIMARY KEY,
            day INTEGER NOT NULL,
            admitted INTEGER NOT NULL,
            last_admitted_ms INTEGER NOT NULL
          );
          CREATE TABLE daily_spend (
            id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
            day INTEGER NOT NULL,
            spent_micro_usd INTEGER NOT NULL
          );
        `);
        db.exec("PRAGMA user_version = 1");
      },
    },
  ])("refuses %s it could still prepare statements against", async ({ seed }) => {
    const path = join(tempDir(), "quota.sqlite");
    const seeded = new DatabaseSync(path);
    try {
      seed(seeded);
    } finally {
      seeded.close();
    }
    const before = readFileSync(path);

    const spy = countingModels();
    const app = buildApp({
      models: spy.models,
      env: productionEnv({ ANALYSIS_SQLITE_PATH: path }),
    });
    try {
      const res = await injectAnalyze(app);
      const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
      expect(res.statusCode).toBe(503);
      expect(body.code).toBe("analysis-admission-unavailable");
      expect(spy.total()).toBe(0);
      expect(admissionDiagnosticsOf(app).configIssue).toBe("schema:UNKNOWN_SCHEMA");
      expect((await app.inject({ method: "GET", url: "/api/health" })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
    // Refused, never migrated in place or recreated: recreation would hand every
    // address a fresh quota.
    expect(readFileSync(path)).toEqual(before);
  });

  it("refuses a supported-version file with an additional schema object", async () => {
    const env = productionEnv();
    const path = String(env.ANALYSIS_SQLITE_PATH);
    const spy = countingModels();
    await buildApp({ env, models: spy.models }).close();
    const connection = new DatabaseSync(path);
    try {
      connection.exec("CREATE TABLE unrelated_metadata (name TEXT NOT NULL) STRICT");
    } finally {
      connection.close();
    }
    const before = readFileSync(path);
    const app = buildApp({ env, models: spy.models });
    try {
      const res = await injectAnalyze(app);
      expect(res.statusCode).toBe(503);
      expect(expectMatchesOperationResponse(res, "/api/analyze", "post").code).toBe(
        "analysis-admission-unavailable",
      );
      expect(spy.total()).toBe(0);
      expect((await app.inject({ method: "GET", url: "/api/health" })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
    expect(readFileSync(path)).toEqual(before);
  });

  it("refuses a path it cannot open", async () => {
    const dir = tempDir();
    const readOnly = join(dir, "read-only");
    mkdirSync(readOnly, { recursive: true });
    chmodSync(readOnly, 0o500);
    const spy = countingModels();
    const app = buildApp({
      models: spy.models,
      env: productionEnv({ ANALYSIS_SQLITE_PATH: join(readOnly, "quota.sqlite") }),
    });
    const res = await injectAnalyze(app);
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe("analysis-admission-unavailable");
    expect(spy.total()).toBe(0);
    expect(admissionDiagnosticsOf(app).configIssue).toBe("open:SQLITE_CANTOPEN");

    // Repairing the volume does not resurrect a process that could not open its
    // counters: it stays closed until it is restarted with a usable file.
    chmodSync(readOnly, 0o700);
    const afterRepair = await injectAnalyze(app);
    expect(afterRepair.statusCode).toBe(503);
    expect(afterRepair.json().code).toBe("analysis-admission-unavailable");
    expect(spy.total()).toBe(0);
    const health = await app.inject({ method: "GET", url: "/api/health" });
    expect(health.statusCode).toBe(200);
    await app.close();
  });

  it("recovers on the same connection once a write lock is released", async () => {
    const clock = manualClock(T0);
    const dir = tempDir();
    const path = join(dir, "quota.sqlite");
    const env = productionEnv({ ANALYSIS_SQLITE_PATH: path });
    const spy = countingModels();
    let clockReads = 0;
    const app = buildApp({
      models: spy.models,
      env,
      clock: () => {
        clockReads += 1;
        return clock.now();
      },
    });

    try {
      const blocker = new DatabaseSync(path);
      try {
        blocker.exec("BEGIN IMMEDIATE");
        const res = await injectAnalyze(app);
        expect(res.statusCode).toBe(503);
        expect(res.json().code).toBe("analysis-admission-unavailable");
        expect(spy.total()).toBe(0);
        expect(admissionDiagnosticsOf(app).lastFailure?.phase).toBe("begin");
        expect(clockReads).toBe(0);
      } finally {
        blocker.close();
      }
      clock.set(T0 + 1_000);
      const retry = await injectAnalyze(app);
      expect(retry.statusCode).toBe(200);
      expect(clockReads).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("rolls both counters back when COMMIT cannot be confirmed", async () => {
    const reserve = MIN_RESERVE_MICRO_USD;
    const dir = tempDir();
    const path = join(dir, "quota.sqlite");
    const env = productionEnv({
      ANALYSIS_SQLITE_PATH: path,
      ANALYSIS_MAX_COST_MICROUSD: String(reserve),
      ANALYSIS_DAILY_BUDGET_MICROUSD: String(10 * reserve),
    });
    const clock = manualClock(T0);
    const spy = countingModels();
    const app = buildApp({ models: spy.models, env, clock: clock.now });

    // Nine admissions of one address, with exactly one reserve left.
    for (let i = 0; i < 9; i += 1) {
      clock.set(T0 + i * 20_000);
      expect((await injectAnalyze(app)).statusCode).toBe(200);
    }
    const callsBefore = spy.total();

    // A second connection holds a read transaction, so the write transaction
    // body succeeds but COMMIT cannot take the exclusive lock.
    const reader = new DatabaseSync(path);
    reader.exec("BEGIN");
    reader.prepare("SELECT day, spent_micro_usd FROM daily_spend WHERE id = 1").get();
    try {
      clock.set(T0 + 9 * 20_000);
      const blocked = await injectAnalyze(app);
      const body = expectMatchesOperationResponse(blocked, "/api/analyze", "post");
      expect(blocked.statusCode).toBe(503);
      expect(body.code).toBe("analysis-admission-unavailable");
      expect(spy.total()).toBe(callsBefore);
      expect(admissionDiagnosticsOf(app).lastFailure).toEqual({
        phase: "commit",
        code: "SQLITE_BUSY",
      });

      const health = await app.inject({ method: "GET", url: "/api/health" });
      expect(health.statusCode).toBe(200);
    } finally {
      reader.exec("ROLLBACK");
      reader.close();
    }

    // Neither counter kept the rolled-back attempt: the tenth admission of the
    // same address still succeeds at the same instant, without a restart.
    expect((await injectAnalyze(app)).statusCode).toBe(200);
    clock.set(T0 + 10 * 20_000);
    expect((await injectAnalyze(app)).json().code).toBe("ip-daily-limit");
    // The budget was charged exactly ten reserves, so another address is spent out.
    expect((await injectAnalyze(app, "198.51.100.20")).json().code).toBe("daily-budget-exhausted");
    await app.close();
  });
});

/**
 * The counters live in SQLite precisely so a redeploy cannot hand every address
 * a fresh quota: the state must be readable by a brand-new process.
 */
interface ChildServer {
  readonly url: string;
  /** Everything the child process wrote to stdout and stderr so far. */
  output: () => string;
  stop: () => Promise<void>;
}

/** Posts one analysis to a child-process server, exactly over HTTP. */
async function postAnalyze(server: ChildServer, remoteAddress: string, payload: unknown = SAMPLE) {
  const res = await fetch(`${server.url}/api/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": remoteAddress },
    body: JSON.stringify(payload),
  });
  return { status: res.status, body: (await res.json()) as { code?: string } };
}

describe("admission: process boundaries", () => {
  const FIXTURE = fileURLToPath(new URL("./fixtures/admission-server.ts", import.meta.url));
  const API_DIR = fileURLToPath(new URL("..", import.meta.url));

  const children: ChildProcess[] = [];
  afterEach(() => {
    for (const child of children.splice(0)) {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  });

  async function startServer(env: Env, clockFile: string): Promise<ChildServer> {
    const child = spawn(process.execPath, ["--import", "tsx", FIXTURE], {
      cwd: API_DIR,
      env: { ...process.env, ...env, ADMISSION_TEST_CLOCK_FILE: clockFile },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    let log = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      log += chunk.toString();
    });

    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`server did not start: ${log}`));
      }, 30_000);
      child.stdout?.on("data", (chunk: Buffer) => {
        log += chunk.toString();
        const found = /PORT=(\d+)/.exec(log);
        if (found === null) return;
        clearTimeout(timer);
        resolve(Number(found[1]));
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`server exited early with ${String(code)}: ${log}`));
      });
    });

    return {
      url: `http://127.0.0.1:${String(port)}`,
      output: () => log,
      async stop() {
        if (child.exitCode !== null || child.signalCode !== null) return;
        child.kill("SIGTERM");
        await once(child, "exit");
      },
    };
  }

  it("keeps the per-address count and the spend across a restart", async () => {
    const dir = tempDir();
    const clockFile = join(dir, "now-ms");
    const setClock = (ms: number) => writeFileSync(clockFile, String(ms));
    const reserve = MIN_RESERVE_MICRO_USD;
    const databasePath = join(dir, "quota.sqlite");
    const env = productionEnv({
      ANALYSIS_SQLITE_PATH: databasePath,
      ANALYSIS_MAX_COST_MICROUSD: String(reserve),
      ANALYSIS_DAILY_BUDGET_MICROUSD: String(10 * reserve),
      // The loopback socket is a trusted hop, so x-forwarded-for carries the
      // address under test exactly as it would behind the production proxy.
      ANALYSIS_TRUSTED_PROXIES: "127.0.0.1",
    });

    setClock(T0);
    const first = await startServer(env, clockFile);
    expect((await postAnalyze(first, "203.0.113.40")).status).toBe(200);
    setClock(T0 + 20_000);
    expect((await postAnalyze(first, "203.0.113.40")).status).toBe(200);
    await first.stop();
    expect(readFileSync(databasePath).byteLength).toBeGreaterThan(0);

    // A new process, same file: the cooldown of the last admission is intact.
    const second = await startServer(env, clockFile);
    setClock(T0 + 39_000);
    const cooling = await postAnalyze(second, "203.0.113.40");
    expect(cooling.status).toBe(429);
    expect(cooling.body.code).toBe("ip-cooldown");

    // Eight more admissions bring the address to its tenth of the day.
    for (let i = 1; i <= 8; i += 1) {
      setClock(T0 + 20_000 + i * 20_000);
      expect((await postAnalyze(second, "203.0.113.40")).status).toBe(200);
    }
    setClock(T0 + 20_000 + 9 * 20_000);
    expect((await postAnalyze(second, "203.0.113.40")).body.code).toBe("ip-daily-limit");

    // Ten reserves were charged in total, two of them by the previous process.
    const other = await postAnalyze(second, "198.51.100.41");
    expect(other.status).toBe(429);
    expect(other.body.code).toBe("daily-budget-exhausted");
    await second.stop();
  }, 60_000);

  it("keeps the text, the address and provider messages out of the process output", async () => {
    const marker = "zz-output-marker-9182";
    const dir = tempDir();
    const clockFile = join(dir, "now-ms");
    const setClock = (ms: number) => writeFileSync(clockFile, String(ms));
    const env = productionEnv({
      ANALYSIS_SQLITE_PATH: join(dir, "quota.sqlite"),
      ANALYSIS_DAILY_BUDGET_MICROUSD: String(20 * MIN_RESERVE_MICRO_USD),
      ANALYSIS_TRUSTED_PROXIES: "127.0.0.1",
      // The adapters throw with this marker, so a leaked provider message
      // would be visible in the captured output.
      ADMISSION_TEST_FAILURE_MARKER: marker,
    });
    setClock(T0);
    const server = await startServer(env, clockFile);
    const payload = { title: `${marker} заголовок`, body: `${marker} текст статьи` };

    // A provider failure is answered with a typed 200, not with a logged trace.
    const failed = await postAnalyze(server, "203.0.113.98", payload);
    expect(failed.status).toBe(200);

    // Nine more admissions, then a refusal: neither may be logged with details.
    for (let i = 1; i <= 10; i += 1) {
      setClock(T0 + i * 20_000);
      const res = await postAnalyze(server, "203.0.113.98", payload);
      if (i === 10) {
        expect(res.status).toBe(429);
        expect(res.body.code).toBe("ip-daily-limit");
      }
    }
    await server.stop();

    const output = server.output();
    expect(output.length).toBeGreaterThan(0);
    for (const needle of [marker, "203.0.113.98", "заголовок", "текст статьи"]) {
      expect(output).not.toContain(needle);
    }
    expect(output).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
  }, 60_000);
});

describe("admission: partial writes and in-flight requests", () => {
  it("rolls back the first counter when the second write fails", async () => {
    const reserve = MIN_RESERVE_MICRO_USD;
    const dir = tempDir();
    const path = join(dir, "quota.sqlite");
    const env = productionEnv({
      ANALYSIS_SQLITE_PATH: path,
      ANALYSIS_MAX_COST_MICROUSD: String(reserve),
      // Exactly two reserves: one for the first admission, one for the retry.
      ANALYSIS_DAILY_BUDGET_MICROUSD: String(2 * reserve),
    });
    const clock = manualClock(T0);
    const spy = countingModels();
    const app = buildApp({ models: spy.models, env, clock: clock.now });
    expect((await injectAnalyze(app, "203.0.113.60")).statusCode).toBe(200);
    const callsBefore = spy.total();

    // The IP row is written before the day counter, so a failure on the second
    // write is the one case where a committed-looking attempt could survive.
    const breaker = new DatabaseSync(path);
    breaker.exec(
      "CREATE TRIGGER reject_spend BEFORE UPDATE ON daily_spend " +
        "BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END",
    );
    clock.set(T0 + 20_000);
    const failed = await injectAnalyze(app, "203.0.113.61");
    const body = expectMatchesOperationResponse(failed, "/api/analyze", "post");
    expect(failed.statusCode).toBe(503);
    expect(body.code).toBe("analysis-admission-unavailable");
    expect(spy.total()).toBe(callsBefore);
    expect(admissionDiagnosticsOf(app).lastFailure).toEqual({
      phase: "write",
      // A trigger abort surfaces as SQLITE_CONSTRAINT_TRIGGER: the static code
      // keeps the primary result and never the driver message.
      code: "SQLITE_ERROR_1811",
    });

    breaker.exec("DROP TRIGGER reject_spend");
    breaker.close();

    // Neither counter kept the failed attempt: the same address is admitted at
    // once (no cooldown was recorded) and one reserve is still available, which
    // the next address no longer has.
    const retry = await injectAnalyze(app, "203.0.113.61");
    expect(retry.statusCode).toBe(200);
    clock.set(T0 + 40_000);
    expect((await injectAnalyze(app, "203.0.113.62")).json().code).toBe("daily-budget-exhausted");
    await app.close();
  });

  it("refuses a second request from one address while the first model call is in flight", async () => {
    const clock = manualClock(T0);
    const gate = deferred();
    const started = deferred();
    let calls = 0;
    const models: ModelAdapters = {
      operations: OPENCODE_GO_OPERATIONS,
      async findEvidence() {
        calls += 1;
        started.release();
        await gate.promise;
        return { genre: "news", findings: [] };
      },
      async classify() {
        await gate.promise;
        return { level: 2, score: 0.5, confidence: 0.9, distribution: [0.05, 0.15, 0.7, 0.1] };
      },
      async classifyFallback() {
        await gate.promise;
        return { level: 2 };
      },
    };
    const { app } = quotaApp({ clock, models });

    const inFlight = injectAnalyze(app);
    await started.promise;
    const second = await injectAnalyze(app);
    expect(second.statusCode).toBe(429);
    expect(second.json().code).toBe("ip-cooldown");
    expect(calls).toBe(1);

    gate.release();
    expect((await inFlight).statusCode).toBe(200);
    await app.close();
  });

  it("admits one of two addresses competing for the last reserve", async () => {
    const reserve = MIN_RESERVE_MICRO_USD;
    const clock = manualClock(T0);
    const gate = deferred();
    const started = deferred();
    const models: ModelAdapters = {
      operations: OPENCODE_GO_OPERATIONS,
      async findEvidence() {
        started.release();
        await gate.promise;
        return { genre: "news", findings: [] };
      },
      async classify() {
        await gate.promise;
        return { level: 2, score: 0.5, confidence: 0.9, distribution: [0.05, 0.15, 0.7, 0.1] };
      },
      async classifyFallback() {
        await gate.promise;
        return { level: 2 };
      },
    };
    const { app } = quotaApp({ clock, reserve, budget: reserve, models });

    const inFlight = injectAnalyze(app, "203.0.113.70");
    await started.promise;
    const competitor = await injectAnalyze(app, "203.0.113.71");
    expect(competitor.statusCode).toBe(429);
    expect(competitor.json().code).toBe("daily-budget-exhausted");

    gate.release();
    expect((await inFlight).statusCode).toBe(200);
    await app.close();
  });
});

describe("admission: cancellation", () => {
  it("does not charge a real HTTP upload interrupted before parsing", async () => {
    const clock = manualClock(T0);
    const { app, spy } = quotaApp({ clock, budget: MIN_RESERVE_MICRO_USD });
    const entered = deferred();
    const closed = deferred();
    app.addHook("onRequest", (request, _reply, done) => {
      if (request.headers["content-length"] === "1000") {
        request.raw.once("close", closed.release);
        entered.release();
      }
      done();
    });
    const url = `${await app.listen({ host: "127.0.0.1", port: 0 })}/api/analyze`;
    const client = httpRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "1000" },
    });
    client.on("error", () => {}); // The socket is intentionally destroyed.
    try {
      client.write('{"title":');
      await entered.promise;
      client.destroy();
      await closed.promise;
      expect(spy.total()).toBe(0);

      const submit = () =>
        fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(SAMPLE),
        });
      const retry = await submit();
      expect(retry.status).toBe(200);
      await retry.json();
      clock.set(T0 + 20_000);
      const exhausted = await submit();
      expect(exhausted.status).toBe(429);
      expect(await exhausted.json()).toMatchObject({ code: "daily-budget-exhausted" });
    } finally {
      client.destroy();
      await app.close();
    }
  });

  it("charges nothing for a client that is already gone", async () => {
    const clock = manualClock(T0);
    const reserve = MIN_RESERVE_MICRO_USD;
    const handle = cancellableApp({ clock, reserve, budget: reserve });
    handle.setGone(true);

    const res = await injectAnalyze(handle.app, "203.0.113.80");
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(res.statusCode).toBe(503);
    expect(body.code).toBe("analysis-admission-unavailable");
    expect(handle.spy.total()).toBe(0);
    // A cancellation is neither a failure nor a refusal.
    expect(admissionDiagnosticsOf(handle.app).lastFailure).toBeNull();

    // Nothing was billed or counted: the same address is admitted at the very
    // same instant and the single available reserve is still there for it.
    handle.setGone(false);
    expect((await injectAnalyze(handle.app, "203.0.113.80")).statusCode).toBe(200);
    expect((await injectAnalyze(handle.app, "203.0.113.81")).json().code).toBe(
      "daily-budget-exhausted",
    );
    await handle.app.close();
  });

  it("rolls the admission back when the client disappears before COMMIT", async () => {
    const reserve = MIN_RESERVE_MICRO_USD;
    const armed = { first: true };
    const holder: { disconnect: () => void } = { disconnect: () => {} };
    // The only moment a client can be lost inside the transaction is while the
    // gate reads the clock, which happens after BEGIN and before any write.
    const handle = cancellableApp({
      clock: {
        now: () => {
          if (armed.first) {
            armed.first = false;
            holder.disconnect();
          }
          return T0;
        },
      },
      reserve,
      budget: reserve,
    });
    holder.disconnect = handle.disconnect;

    const res = await injectAnalyze(handle.app, "203.0.113.82");
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(res.statusCode).toBe(503);
    expect(body.code).toBe("analysis-admission-unavailable");
    expect(handle.spy.total()).toBe(0);
    expect(admissionDiagnosticsOf(handle.app).lastFailure).toBeNull();

    // The rolled-back transaction left no trace: no cooldown, no daily count and
    // no spend, so the one available reserve is still spendable by this address.
    const retry = await injectAnalyze(handle.app, "203.0.113.82");
    expect(retry.statusCode).toBe(200);
    expect((await injectAnalyze(handle.app, "203.0.113.83")).json().code).toBe(
      "daily-budget-exhausted",
    );
    await handle.app.close();
  });

  it("keeps a committed reserve but starts no fallback after a real HTTP disconnect", async () => {
    const clock = manualClock(T0);
    const started = deferred();
    const modelAborted = deferred();
    const controller = new AbortController();
    let fallbackCalls = 0;
    const { app } = quotaApp({
      clock,
      budget: MIN_RESERVE_MICRO_USD,
      models: {
        operations: OPENCODE_GO_OPERATIONS,
        async findEvidence(_sample, options) {
          options?.signal?.addEventListener("abort", modelAborted.release, { once: true });
          started.release();
          await modelAborted.promise;
          return { genre: "news", findings: [] };
        },
        async classify() {
          throw new Error("primary unavailable");
        },
        async classifyFallback() {
          fallbackCalls += 1;
          return { level: 0 };
        },
      },
    });
    const url = `${await app.listen({ host: "127.0.0.1", port: 0 })}/api/analyze`;
    const submit = (signal?: AbortSignal) =>
      fetch(url, {
        ...(signal === undefined ? {} : { signal }),
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(SAMPLE),
      });
    try {
      const inFlight = submit(controller.signal);
      await started.promise;
      controller.abort();
      await expect(inFlight).rejects.toMatchObject({ name: "AbortError" });
      await modelAborted.promise;

      // After cooldown only the retained spend can explain this refusal.
      clock.set(T0 + 20_000);
      const refused = await submit();
      expect(refused.status).toBe(429);
      expect(await refused.json()).toMatchObject({ code: "daily-budget-exhausted" });
      expect(fallbackCalls).toBe(0);
    } finally {
      controller.abort();
      modelAborted.release();
      await app.close();
    }
  });
});

describe("admission: counter housekeeping", () => {
  it("drops address rows older than the previous day on the first admission of a day", async () => {
    const clock = manualClock(T0);
    const dir = tempDir();
    const path = join(dir, "quota.sqlite");
    const app = buildApp({
      models: countingModels().models,
      env: productionEnv({ ANALYSIS_SQLITE_PATH: path }),
      clock: clock.now,
    });
    expect((await injectAnalyze(app)).statusCode).toBe(200);
    const today = Math.floor(T0 / DAY_MS);

    // Two stale rows: the first admission of the next day keeps yesterday (a
    // cooldown may still be running across midnight) and drops anything older.
    const seed = new DatabaseSync(path);
    const insert = seed.prepare(
      "INSERT INTO ip_quota (ip_key, day, admitted, last_admitted_ms) VALUES (?, ?, ?, ?)",
    );
    insert.run("a".repeat(64), today - 2, 4, T0 - 2 * DAY_MS);
    insert.run("b".repeat(64), today - 1, 5, T0 - DAY_MS);
    seed.close();

    clock.set(Date.UTC(2026, 0, 16, 0, 0, 10));
    expect((await injectAnalyze(app, "203.0.113.80")).statusCode).toBe(200);
    await app.close();

    const inspection = new DatabaseSync(path);
    const rows = inspection.prepare("SELECT ip_key, day FROM ip_quota ORDER BY day").all() as {
      ip_key: string;
      day: number;
    }[];
    inspection.close();
    expect(rows.filter((row) => row.day <= today - 1)).toEqual([]);
    // Yesterday's counter of the address admitted on the previous day survives.
    expect(rows.filter((row) => row.day === today)).toHaveLength(1);
    expect(rows.filter((row) => row.day === today + 1)).toHaveLength(1);
  });
});

describe("admission: input bounds on the enabled path", () => {
  it("keeps the byte and code-point limits ahead of the quota", async () => {
    const clock = manualClock(T0);
    const { app, spy } = quotaApp({ clock });

    // Exactly 6 000 code points, then one more.
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/analyze",
          payload: { body: "а".repeat(6000) },
          remoteAddress: "203.0.113.7",
        })
      ).statusCode,
    ).toBe(200);
    const callsAfterFirst = spy.total();
    const tooLong = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { body: "а".repeat(6001) },
      remoteAddress: "203.0.113.7",
    });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json().issues).toContainEqual(
      expect.objectContaining({ field: "body", code: "too_long" }),
    );
    expect(spy.total()).toBe(callsAfterFirst);

    // Exactly 48 000 raw bytes, then one more: padded with JSON whitespace so
    // the body itself stays inside the text limits.
    const core = JSON.stringify({ title: "x", body: "y" });
    const pad = 48_000 - Buffer.byteLength(core);
    const exact = core.slice(0, -1) + " ".repeat(pad) + core.slice(-1);
    expect(Buffer.byteLength(exact)).toBe(48_000);
    clock.set(T0 + 20_000);
    const atLimit = await app.inject({
      method: "POST",
      url: "/api/analyze",
      headers: { "content-type": "application/json" },
      payload: exact,
      remoteAddress: "203.0.113.7",
    });
    expect(atLimit.statusCode).toBe(200);
    const callsAfterSecond = spy.total();
    clock.set(T0 + 40_000);
    const over = await app.inject({
      method: "POST",
      url: "/api/analyze",
      headers: { "content-type": "application/json" },
      payload: exact + " ",
      remoteAddress: "203.0.113.7",
    });
    expect(over.statusCode).toBe(413);
    expect(over.json().code).toBe("payload_too_large");
    expect(spy.total()).toBe(callsAfterSecond);

    // A rejected transport never starts the cooldown, so the next valid request
    // of that address passes at the same instant.
    clock.set(T0 + 40_000);
    const afterRejections = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: SAMPLE,
      remoteAddress: "203.0.113.7",
    });
    expect(afterRejections.statusCode).toBe(200);
    await app.close();
  });
});

describe("admission: client identity", () => {
  it("ignores forwarded headers on an untrusted socket", async () => {
    const clock = manualClock(T0);
    const { app, spy } = quotaApp({ clock });
    // Every request claims a different client; the socket address is what counts.
    const refused = await exhaustAddress(app, "203.0.113.90", {}, clock);
    expect(refused.statusCode).toBe(429);
    expect(refused.json().code).toBe("ip-daily-limit");
    const callsBefore = spy.total();

    // Forwarded, X-Forwarded-For and X-Real-IP cannot buy a fresh quota.
    clock.set(T0 + 11 * 20_000);
    for (const headers of [
      { forwarded: "for=198.51.100.1" },
      { "x-forwarded-for": "198.51.100.2" },
      { "x-real-ip": "198.51.100.3" },
    ]) {
      const res = await injectAnalyze(app, "203.0.113.90", headers);
      expect(res.statusCode).toBe(429);
      expect(res.json().code).toBe("ip-daily-limit");
    }
    expect(spy.total()).toBe(callsBefore);
    await app.close();
  });

  it("uses the client address behind two trusted hops and ignores the far left", async () => {
    const clock = manualClock(T0);
    const { app } = quotaApp({
      clock,
      trustedProxies: "127.0.0.1, 10.0.0.0/8",
    });
    // Hint: forwardedChain builds the chain below.
    for (let i = 0; i < 10; i += 1) {
      clock.set(T0 + i * 20_000);
      const res = await injectAnalyze(app, "127.0.0.1", {
        "x-forwarded-for": forwardedChain("203.0.113.5", `1.1.${String(i)}.1`),
      });
      expect(res.statusCode, `admission #${i + 1}`).toBe(200);
    }
    clock.set(T0 + 10 * 20_000);
    const refused = await injectAnalyze(app, "127.0.0.1", {
      "x-forwarded-for": forwardedChain("203.0.113.5", "8.8.8.8"),
    });
    expect(refused.statusCode).toBe(429);
    expect(refused.json().code).toBe("ip-daily-limit");

    // The same chain with another real client gets its own quota.
    const other = await injectAnalyze(app, "127.0.0.1", {
      "x-forwarded-for": forwardedChain("203.0.113.6", "8.8.8.8"),
    });
    expect(other.statusCode).toBe(200);
    await app.close();
  });

  it("refuses a trusted socket with no usable client address", async () => {
    const clock = manualClock(T0);
    const { app, spy } = quotaApp({ clock, trustedProxies: "127.0.0.0/8" });

    // No chain at all.
    const missing = await injectAnalyze(app, "127.0.0.1");
    expect(missing.statusCode).toBe(503);
    expect(missing.json().code).toBe("analysis-admission-unavailable");

    // A malformed nearest hop.
    const invalid = await injectAnalyze(app, "127.0.0.1", { "x-forwarded-for": "not-an-ip" });
    expect(invalid.statusCode).toBe(503);
    expect(invalid.json().code).toBe("analysis-admission-unavailable");

    // A chain whose only hop is itself trusted.
    const allTrusted = await injectAnalyze(app, "127.0.0.1", { "x-forwarded-for": "127.0.0.9" });
    expect(allTrusted.statusCode).toBe(503);
    expect(allTrusted.json().code).toBe("analysis-admission-unavailable");

    expect(spy.total()).toBe(0);
    const health = await app.inject({ method: "GET", url: "/api/health" });
    expect(health.statusCode).toBe(200);
    await app.close();
  });

  it("shares one quota between equivalent IPv4, mapped and IPv6 spellings", async () => {
    const clock = manualClock(T0);
    const { app } = quotaApp({ clock });
    expect((await injectAnalyze(app, "203.0.113.95")).statusCode).toBe(200);

    // The IPv4-mapped form of the same peer lands on the same counters.
    clock.set(T0 + 19_999);
    const mapped = await injectAnalyze(app, "::ffff:203.0.113.95");
    expect(mapped.statusCode).toBe(429);
    expect(mapped.json().code).toBe("ip-cooldown");

    clock.set(T0 + 40_000);
    expect((await injectAnalyze(app, "2001:db8::1")).statusCode).toBe(200);
    clock.set(T0 + 59_999);
    const expanded = await injectAnalyze(app, "2001:0db8:0000:0000:0000:0000:0000:0001");
    expect(expanded.statusCode).toBe(429);
    expect(expanded.json().code).toBe("ip-cooldown");
    await app.close();
  });

  it("refuses when the socket address is not an IP address", async () => {
    const clock = manualClock(T0);
    const { app, spy } = quotaApp({ clock });
    // A unix domain socket or any non-IP peer has no quota key, and guessing one
    // would either merge unrelated clients or hand out free capacity.
    const res = await injectAnalyze(app, "news-tone.sock");
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe("analysis-admission-unavailable");
    expect(spy.total()).toBe(0);
    await app.close();
  });

  it("refuses legacy inet spellings that are not addresses a peer can have", async () => {
    const clock = manualClock(T0);
    const { app, spy } = quotaApp({ clock });
    // `0177.0.0.1`, `0x7f.0.0.1` and `010.1.1.1` collapse onto other hosts'
    // addresses in permissive parsers, and `1.2.3` expands to `1.2.0.3`: each
    // would either steal or fork a quota, so none is accepted as an identity.
    for (const address of ["0177.0.0.1", "0x7f.0.0.1", "010.1.1.1", "1.2.3"]) {
      const res = await injectAnalyze(app, address);
      expect(res.statusCode, address).toBe(503);
      expect(res.json().code, address).toBe("analysis-admission-unavailable");
    }
    expect(spy.total()).toBe(0);
    await app.close();
  });

  it("refuses a forwarded hop written in a legacy or zoned form", async () => {
    const clock = manualClock(T0);
    const { app, spy } = quotaApp({ clock, trustedProxies: "127.0.0.0/8" });
    for (const hop of ["0177.0.0.1", "1.2.3", "fe80::1%en0"]) {
      const res = await injectAnalyze(app, "127.0.0.1", { "x-forwarded-for": hop });
      expect(res.statusCode, hop).toBe(503);
      expect(res.json().code, hop).toBe("analysis-admission-unavailable");
    }
    expect(spy.total()).toBe(0);
    await app.close();
  });

  it("matches a mapped trusted network against an IPv4 socket", async () => {
    const clock = manualClock(T0);
    // `::ffff:127.0.0.0/120` is the IPv4 network 127.0.0.0/24: the loopback
    // socket is therefore a trusted hop and the chain decides the client.
    const { app, spy } = quotaApp({ clock, trustedProxies: "::ffff:127.0.0.0/120" });
    const withoutChain = await injectAnalyze(app, "127.0.0.1");
    expect(withoutChain.statusCode).toBe(503);
    expect(spy.total()).toBe(0);

    const withChain = await injectAnalyze(app, "127.0.0.1", {
      "x-forwarded-for": "203.0.113.96",
    });
    expect(withChain.statusCode).toBe(200);
    await app.close();
  });
});

describe("admission: data minimisation", () => {
  it("stores only an HMAC of the address, never the address or the text", async () => {
    const MARK = "zz-marker-4711";
    const clock = manualClock(T0);
    const dir = tempDir();
    const path = join(dir, "quota.sqlite");
    const app = buildApp({
      models: countingModels().models,
      env: productionEnv({ ANALYSIS_SQLITE_PATH: path }),
      clock: clock.now,
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: `${MARK} заголовок`, body: `${MARK} текст статьи` },
      remoteAddress: "203.0.113.97",
      headers: { "x-forwarded-for": "198.51.100.77" },
    });
    expect(res.statusCode).toBe(200);
    await app.close();

    const file = readFileSync(path).toString("latin1");
    const banned = [MARK, "203.0.113.97", "198.51.100.77", "заголовок", "текст статьи"];
    for (const needle of banned) expect(file).not.toContain(needle);

    const inspection = new DatabaseSync(path);
    const rows = inspection.prepare("SELECT ip_key FROM ip_quota").all() as { ip_key: string }[];
    inspection.close();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.ip_key).toMatch(/^[0-9a-f]{64}$/);
  });
});
