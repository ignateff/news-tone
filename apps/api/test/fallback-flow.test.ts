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
 */

const SAMPLE = {
  title: "Новость о парке",
  body: "Город закрыл вход в парк на ремонт. Это провал.",
};

function transport(calls: { url: string; body: any; session: string }[]) {
  return vi.fn(async (url: any, init: any) => {
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), body, session: init.headers["x-opencode-session"] });
    if (String(url).includes("systemone")) {
      return new Response(JSON.stringify({ error: { type: "RegionError" } }), {
        status: 403,
        headers: { "content-type": "application/json" },
      });
    }
    const prompt: string = body.messages[0].content;
    const content = prompt.includes('"genre"')
      ? JSON.stringify({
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
        })
      : JSON.stringify({ level: "low" });
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
}

describe("Symptom Verification: Jev 403 RegionError -> one fallback inside one POST", () => {
  it("returns rated low with fallback provenance and exactly three transport calls", async () => {
    const calls: { url: string; body: any; session: string }[] = [];
    const models = createOpenCodeGoModels({
      apiKey: "test-key",
      rubric,
      fetchImpl: transport(calls) as any,
    });
    const app = buildTestApp({ models });
    const res = await app.inject({ method: "POST", url: "/api/analyze", payload: SAMPLE });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.findings).toEqual([
      expect.objectContaining({ type: "labels", quote: "Это провал." }),
    ]);
    expect(body.level).toBe("low");
    expect(body.classifier).toEqual({ model: "qwen3.8-flash", fallback: true });
    expect(body.reason).toBeNull();
    expect(body.status).toBe("rated");

    const searches = calls.filter((c) => c.body.messages?.[0]?.content?.includes('"genre"'));
    const jevAttempts = calls.filter((c) => c.url.includes("systemone"));
    const fallbacks = calls.filter(
      (c) =>
        c.body.messages &&
        !c.body.messages[0].content.includes('"genre"') &&
        c.body.model === "qwen3.8-flash",
    );
    expect(calls).toHaveLength(3);
    expect(searches).toHaveLength(1);
    expect(jevAttempts).toHaveLength(1);
    expect(fallbacks).toHaveLength(1);
    // Same normalized material for search and fallback; distinct sessions.
    expect(searches[0].body.messages[1].content).toBe(fallbacks[0].body.messages[1].content);
    expect(searches[0].session).not.toBe(fallbacks[0].session);
    await app.close();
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
