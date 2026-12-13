import { request as httpRequest } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { rubric } from "@news-tone/shared";
import { buildTestApp } from "./app-fixture.js";
import { createOpenCodeGoModels } from "../src/models/index.js";
import type { ModelAdapters } from "../src/models/index.js";

/**
 * Symptom Verification (KB-007): one POST /api/analyze whose Jev call fails
 * with a regional 403 must still produce a rated result via exactly one
 * Qwen fallback call — searched, primary-attempted and fallback calls each
 * happen once, through the real adapters over a substituted transport.
 *
 * Symptom Verification (KB-011): the same chain must use Jev when its 200
 * response carries the indexed probabilities object instead of an array, so
 * agreeing findings publish a primary level and the fallback never runs.
 */

const SAMPLE = {
  title: "Новость о парке",
  body: "Город закрыл вход в парк на ремонт. Это провал.",
};

const EVIDENCE_MAX_TOKENS = 3000;
const FALLBACK_MAX_TOKENS = 200;

const FINDINGS_CONTENT = JSON.stringify({
  genre: "news",
  findings: [
    {
      type: "labels",
      source: "body",
      quote: "Это провал.",
      explanation: "Оценочное замечание вместо факта.",
      strength: 1,
      headlineMismatch: false,
    },
  ],
});

/**
 * Raw Jev response bodies. The unsorted one is written by hand because
 * `JSON.stringify` always emits integer-like keys in ascending order, and the
 * point of the indexed shape is that the wire order carries no meaning.
 */
const JEV_UNSORTED_OBJECT =
  '{"answers":{"tone":{"score":1.7,"confidence":0.8,"probabilities":{"3":0.05,"1":0.7,"0":0.1,"2":0.15}}}}';
const JEV_ARRAY = JSON.stringify({
  answers: { tone: { probabilities: [0.1, 0.7, 0.15, 0.05], score: 1.7, confidence: 0.8 } },
});
/** Same material, but one required index is absent: not a valid distribution. */
const JEV_MISSING_INDEX =
  '{"answers":{"tone":{"score":1.7,"confidence":0.8,"probabilities":{"0":0.1,"1":0.7,"2":0.2}}}}';
/** Valid distribution whose argmax (2 = medium) disagrees with findings (low). */
const JEV_DISAGREEING_OBJECT =
  '{"answers":{"tone":{"score":2.1,"confidence":0.8,"probabilities":{"0":0.05,"1":0.15,"2":0.7,"3":0.1}}}}';

interface TransportCall {
  url: string;
  body: any;
  session: string;
}

/** Jev outcome per scenario: a raw 200 body or an HTTP error. */
type JevReply = { status: 200; raw: string } | { status: 403; errorType: string };

const REGION_ERROR: JevReply = { status: 403, errorType: "RegionError" };

function transport(calls: TransportCall[], jevReply: JevReply) {
  return vi.fn(async (url: any, init: any) => {
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), body, session: init.headers["x-opencode-session"] });
    if (String(url).includes("systemone")) {
      if (jevReply.status !== 200) {
        return new Response(JSON.stringify({ error: { type: jevReply.errorType } }), {
          status: jevReply.status,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(jevReply.raw, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    // Search and fallback share the Chat Completions endpoint; the local
    // output cap sent on the wire tells the two operations apart.
    const content = body.max_tokens === EVIDENCE_MAX_TOKENS ? FINDINGS_CONTENT : '{"level":"low"}';
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
}

/** Splits recorded transport calls into the paid operations they belong to. */
function operationCalls(calls: TransportCall[]) {
  return {
    searches: calls.filter((c) => c.body.max_tokens === EVIDENCE_MAX_TOKENS),
    jevAttempts: calls.filter((c) => c.url.includes("systemone")),
    fallbacks: calls.filter((c) => c.body.max_tokens === FALLBACK_MAX_TOKENS),
  };
}

async function analyzeWith(jevReply: JevReply) {
  const calls: TransportCall[] = [];
  const models = createOpenCodeGoModels({
    apiKey: "test-key",
    rubric,
    fetchImpl: transport(calls, jevReply) as any,
  });
  const app = buildTestApp({ models });
  try {
    const res = await app.inject({ method: "POST", url: "/api/analyze", payload: SAMPLE });
    return { res, calls, body: res.json() };
  } finally {
    await app.close();
  }
}

describe("Symptom Verification: Jev 403 RegionError -> one fallback inside one POST", () => {
  it("returns rated low with fallback provenance and exactly three transport calls", async () => {
    const { res, calls, body } = await analyzeWith(REGION_ERROR);
    expect(res.statusCode).toBe(200);
    expect(body.findings).toEqual([
      expect.objectContaining({ type: "labels", quote: "Это провал.", strength: 1 }),
    ]);
    expect(body.level).toBe("low");
    expect(body.classifier).toEqual({ model: "qwen3.8-flash", fallback: true });
    expect(body.reason).toBeNull();
    expect(body.status).toBe("rated");
    // KB-014: the reserve model reports only a level, so the metrics slot is
    // null — the browser shows the scale without score, confidence or shares.
    expect(body.metrics).toBeNull();

    const { searches, jevAttempts, fallbacks } = operationCalls(calls);
    expect(calls).toHaveLength(3);
    expect(searches).toHaveLength(1);
    expect(jevAttempts).toHaveLength(1);
    expect(fallbacks).toHaveLength(1);
    // Same normalized material for search and fallback; distinct sessions.
    expect(searches[0].body.messages[1].content).toBe(fallbacks[0].body.messages[1].content);
    expect(searches[0].session).not.toBe(fallbacks[0].session);
  });
});

describe("Symptom Verification: agreeing Jev response keeps the primary provenance", () => {
  it.each([
    ["indexed object with unsorted keys", JEV_UNSORTED_OBJECT],
    ["four-entry array", JEV_ARRAY],
  ])("publishes low from Jev (%s) with two provider calls and no fallback", async (_name, raw) => {
    const { res, calls, body } = await analyzeWith({ status: 200, raw });
    expect(res.statusCode).toBe(200);
    expect(body.status).toBe("rated");
    expect(body.level).toBe("low");
    expect(body.reason).toBeNull();
    expect(body.findings).toEqual([
      expect.objectContaining({
        type: "labels",
        source: "body",
        quote: "Это провал.",
        strength: 1,
      }),
    ]);
    expect(body.classifier).toEqual({ model: "jev-1.14", fallback: false });
    // KB-014: both provider shapes yield the same published metrics.
    expect(body.metrics).toEqual({
      score: 1.7,
      confidence: 0.8,
      distribution: [0.1, 0.7, 0.15, 0.05],
    });

    const { searches, jevAttempts, fallbacks } = operationCalls(calls);
    expect(calls).toHaveLength(2);
    expect(searches).toHaveLength(1);
    expect(jevAttempts).toHaveLength(1);
    expect(fallbacks).toHaveLength(0);
  });

  it("keeps exactly one fallback when the Jev object lacks a required index", async () => {
    const { res, calls, body } = await analyzeWith({ status: 200, raw: JEV_MISSING_INDEX });
    expect(res.statusCode).toBe(200);
    expect(body.status).toBe("rated");
    expect(body.level).toBe("low");
    expect(body.classifier).toEqual({ model: "qwen3.8-flash", fallback: true });

    const { searches, jevAttempts, fallbacks } = operationCalls(calls);
    expect(calls).toHaveLength(3);
    expect(searches).toHaveLength(1);
    expect(jevAttempts).toHaveLength(1);
    expect(fallbacks).toHaveLength(1);
  });

  it("withholds the level on a valid disagreeing object without a fallback call", async () => {
    const { res, calls, body } = await analyzeWith({ status: 200, raw: JEV_DISAGREEING_OBJECT });
    expect(res.statusCode).toBe(200);
    expect(body.level).toBeNull();
    expect(body.classifier).toBeNull();
    expect(body.reason).toBe("level-mismatch");
    expect(body).not.toHaveProperty("metrics");
    expect(body.findings).toEqual([
      expect.objectContaining({ type: "labels", quote: "Это провал.", strength: 1 }),
    ]);

    const { searches, jevAttempts, fallbacks } = operationCalls(calls);
    expect(calls).toHaveLength(2);
    expect(searches).toHaveLength(1);
    expect(jevAttempts).toHaveLength(1);
    expect(fallbacks).toHaveLength(0);
  });
});

const tick = () => new Promise((r) => setTimeout(r, 0));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Real-socket disconnect regression (KB-007 review P0): on Node 24
 * `request.raw.signal` is undefined, so cancellation must come from the
 * unfinished response's `close`. The client connects over a loopback socket,
 * both model calls start, then the client destroys the socket; when search
 * completes and Jev fails afterwards, the in-flight signals must be aborted
 * and no fallback may start.
 */
describe("client disconnect over a real socket cancels model work", () => {
  it("aborts in-flight calls and never starts the fallback after disconnect", async () => {
    let resolveSearch!: (v: { genre: string; findings: never[] }) => void;
    let rejectJev!: (e: unknown) => void;
    const searchPromise = new Promise<{ genre: string; findings: never[] }>((res) => {
      resolveSearch = res;
    });
    const jevPromise = new Promise<never>((_res, rej) => {
      rejectJev = rej;
    });
    const seenSignals: AbortSignal[] = [];
    const models: ModelAdapters = {
      findEvidence: vi.fn((_input: unknown, opts?: { signal?: AbortSignal }) => {
        if (opts?.signal) seenSignals.push(opts.signal);
        return searchPromise;
      }),
      classify: vi.fn((_input: unknown, opts?: { signal?: AbortSignal }) => {
        if (opts?.signal) seenSignals.push(opts.signal);
        return jevPromise;
      }),
      classifyFallback: vi.fn(async () => ({ level: 1 })),
    };
    const app = buildTestApp({ models });
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const port = (app.server.address() as { port: number }).port;
    expect(address).toContain("127.0.0.1");

    const payload = JSON.stringify(SAMPLE);
    const client = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: "/api/analyze",
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(payload),
        },
      },
      () => {},
    );
    client.on("error", () => {});
    client.end(payload);

    // Wait until both model calls are in flight.
    for (let i = 0; i < 50 && seenSignals.length < 2; i++) await sleep(10);
    expect(seenSignals).toHaveLength(2);

    client.destroy();
    await tick();
    await sleep(30);

    // Complete the primary outcomes *after* the disconnect.
    resolveSearch({ genre: "news", findings: [] });
    rejectJev(new Error("RegionError"));
    await sleep(60);

    expect(seenSignals.every((s) => s.aborted)).toBe(true);
    expect(models.classifyFallback).not.toHaveBeenCalled();
    expect(models.findEvidence).toHaveBeenCalledTimes(1);
    expect(models.classify).toHaveBeenCalledTimes(1);
    await app.close();
  });
});
