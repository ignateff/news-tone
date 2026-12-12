/**
 * Test entry point for the "counters survive a restart" scenario.
 *
 * It is deliberately *not* a product entry point: it builds the same `buildApp`
 * with the same route, `onClose` hook and models as production, and only swaps
 * the two things the spec allows tests to inject - the clock (read from a file
 * the test rewrites, so any instant can be chosen between requests) and the
 * model adapters (deterministic stand-ins, no network).
 *
 * Environment:
 * - all `ANALYSIS_*` parameters of a normal server;
 * - `ADMISSION_TEST_CLOCK_FILE`: path whose contents are the current time in ms;
 * - `PORT` (optional, default 0): listening port, 0 picks a free one.
 *
 * Prints `PORT=<port>` on stdout once listening, then serves until SIGTERM.
 */
import { readFileSync } from "node:fs";
import { buildApp } from "../../src/app.js";
import type { ModelAdapters } from "../../src/models/index.js";
import { OPENCODE_GO_OPERATIONS } from "../../src/models/opencode-go.js";

const clockFile = process.env.ADMISSION_TEST_CLOCK_FILE;
if (clockFile === undefined || clockFile === "") {
  console.error("ADMISSION_TEST_CLOCK_FILE is required");
  process.exit(2);
}

/** When set, every adapter throws a message carrying the marker, so the test
 * can prove that a provider failure never reaches the process log. */
const failureMarker = process.env.ADMISSION_TEST_FAILURE_MARKER;

function testClock(): number {
  const value = Number(readFileSync(clockFile, "utf8").trim());
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error("ADMISSION_TEST_CLOCK_FILE must contain a positive integer");
  }
  return value;
}

const models: ModelAdapters = {
  operations: OPENCODE_GO_OPERATIONS,
  async findEvidence() {
    if (failureMarker !== undefined) throw new Error(`provider failed: ${failureMarker}`);
    return { genre: "news", findings: [] };
  },
  async classify() {
    if (failureMarker !== undefined) throw new Error(`provider failed: ${failureMarker}`);
    return { level: 2, score: 0.5, confidence: 0.9, distribution: [0.05, 0.15, 0.7, 0.1] };
  },
  async classifyFallback() {
    if (failureMarker !== undefined) throw new Error(`provider failed: ${failureMarker}`);
    return { level: 2 };
  },
};

const app = buildApp({ models, env: process.env, clock: testClock });

await app.listen({ host: "127.0.0.1", port: Number(process.env.PORT ?? "0") });
const address = app.server.address();
if (address === null || typeof address === "string") {
  console.error("failed to bind a TCP port");
  process.exit(1);
}
console.log(`PORT=${address.port}`);

let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  void app.close().then(
    () => process.exit(0),
    () => process.exit(1),
  );
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
