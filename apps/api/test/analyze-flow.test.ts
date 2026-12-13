import { describe, expect, it, vi } from "vitest";
import { analyze } from "../src/analyze.js";
import { buildTestApp } from "./app-fixture.js";
import type { ModelAdapters } from "../src/models/index.js";

const SAMPLE = { title: "Новость о парке", body: "Город закрыл вход. Это провал." };
const EVIDENCE = {
  genre: "news",
  findings: [
    {
      type: "labels",
      source: "body",
      quote: "Это провал.",
      explanation: "Оценка.",
      strength: 1,
      headlineMismatch: false,
    },
  ],
};
const JEV = { level: 1, score: 0.4, confidence: 0.9, distribution: [0.1, 0.9, 0, 0] };

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

function baseModels(overrides: Partial<ModelAdapters> = {}): ModelAdapters {
  return {
    findEvidence: vi.fn(async () => EVIDENCE),
    classify: vi.fn(async () => JEV),
    classifyFallback: vi.fn(async () => ({ level: 1 })),
    ...overrides,
  };
}

describe("analyze() fallback ordering, timeouts and cancellation", () => {
  it("primary Jev publishes its own metrics with fallback: false", async () => {
    const models = baseModels();
    const out = await analyze(SAMPLE, models);
    expect(out.status).toBe("rated");
    expect(out.findings).toEqual([expect.objectContaining({ type: "labels", strength: 1 })]);
    expect(out.classifier).toEqual({ model: "jev-1.14", fallback: false });
    // The adapter's numbers travel unchanged: the score is the provider's,
    // the distribution keeps rubric order, and neither is recomputed here.
    expect(out.metrics).toEqual({
      score: JEV.score,
      distribution: JEV.distribution,
      confidence: JEV.confidence,
    });
  });

  it("Jev fails before search completes -> still exactly one fallback, same result", async () => {
    const jev = deferred<typeof JEV>();
    const search = deferred<typeof EVIDENCE>();
    const models = baseModels({
      findEvidence: vi.fn(() => search.promise),
      classify: vi.fn(() => jev.promise),
      classifyFallback: vi.fn(async () => ({ level: 1 })),
    });
    const pending = analyze(SAMPLE, models);
    jev.reject(new Error("RegionError"));
    await tick();
    search.resolve(EVIDENCE);
    const out = await pending;
    expect(out.level).toBe("low");
    expect(out.classifier).toEqual({ model: "qwen3.8-flash", fallback: true });
    // KB-014: the reserve model reports only a level, so no numbers leak out.
    expect(out.metrics).toBeNull();
    expect(models.classifyFallback).toHaveBeenCalledTimes(1);
    expect(models.findEvidence).toHaveBeenCalledTimes(1);
  });

  it("Jev fails after search completes -> same result, one fallback", async () => {
    const jev = deferred<typeof JEV>();
    const models = baseModels({
      classify: vi.fn(() => jev.promise),
      classifyFallback: vi.fn(async () => ({ level: 1 })),
    });
    const pending = analyze(SAMPLE, models);
    await tick();
    jev.reject(new Error("boom"));
    const out = await pending;
    expect(out.level).toBe("low");
    expect(out.classifier?.fallback).toBe(true);
    expect(models.classifyFallback).toHaveBeenCalledTimes(1);
  });

  it("valid Jev disagreement never triggers fallback", async () => {
    const models = baseModels({
      classify: vi.fn(async () => ({
        level: 3,
        score: 0.9,
        confidence: 0.9,
        distribution: [0, 0, 0, 1],
      })),
    });
    const out = await analyze(SAMPLE, models);
    expect(out.reason).toBe("level-mismatch");
    // Disagreeing metrics are not published even though Jev answered fully.
    expect(out).not.toHaveProperty("metrics");
    expect(models.classifyFallback).not.toHaveBeenCalled();
  });

  it("fallback timeout (rejects) -> classifier-unavailable, no second fallback", async () => {
    const models = baseModels({
      classify: vi.fn(async () => {
        throw new Error("jev down");
      }),
      classifyFallback: vi.fn(async () => {
        throw new Error("timeout");
      }),
    });
    const out = await analyze(SAMPLE, models);
    expect(out.reason).toBe("classifier-unavailable");
    expect(out.level).toBeNull();
    expect(models.classifyFallback).toHaveBeenCalledTimes(1);
  });

  it("an already closed response starts no model work", async () => {
    const models = baseModels();
    const out = await analyze(SAMPLE, models, { signal: AbortSignal.abort() });
    expect(out.reason).toBe("evidence-unavailable");
    expect(out.level).toBeNull();
    expect(out).not.toHaveProperty("metrics");
    expect(models.findEvidence).not.toHaveBeenCalled();
    expect(models.classify).not.toHaveBeenCalled();
    expect(models.classifyFallback).not.toHaveBeenCalled();
  });

  it("abort between primary outcomes and fallback prevents the paid fallback call", async () => {
    const jev = deferred<typeof JEV>();
    const search = deferred<typeof EVIDENCE>();
    const controller = new AbortController();
    const models = baseModels({
      findEvidence: vi.fn(() => search.promise),
      classify: vi.fn(() => jev.promise),
    });
    const pending = analyze(SAMPLE, models, { signal: controller.signal });
    // Abort after both primaries settled: search resolves first, Jev rejects,
    // and the abort lands before the handler continues to the fallback.
    search.resolve(EVIDENCE);
    jev.reject(new Error("down"));
    controller.abort();
    const out = await pending;
    expect(models.classifyFallback).not.toHaveBeenCalled();
    expect(out.level).toBeNull();
  });

  it("abort in flight passes the signal to transports; late outcomes do not resurrect a level", async () => {
    const jev = deferred<typeof JEV>();
    const search = deferred<typeof EVIDENCE>();
    const seenSignals: AbortSignal[] = [];
    const controller = new AbortController();
    const models = baseModels({
      findEvidence: vi.fn((_input: unknown, opts?: { signal?: AbortSignal }) => {
        if (opts?.signal) seenSignals.push(opts.signal);
        return search.promise;
      }),
      classify: vi.fn((_input: unknown, opts?: { signal?: AbortSignal }) => {
        if (opts?.signal) seenSignals.push(opts.signal);
        return jev.promise;
      }),
    });
    const pending = analyze(SAMPLE, models, { signal: controller.signal });
    await tick();
    controller.abort();
    await tick();
    expect(seenSignals.length).toBeGreaterThan(0);
    expect(seenSignals.every((s) => s.aborted)).toBe(true);
    // Late successes must not produce a published level after cancellation.
    search.resolve(EVIDENCE);
    jev.resolve(JEV);
    const out = await pending;
    expect(out.level).toBeNull();
    expect(models.classifyFallback).not.toHaveBeenCalled();
  });

  it("parallel analyze for another material completes with primary Jev (fallback:false)", async () => {
    const slowJev = deferred<typeof JEV>();
    const modelsA = baseModels({
      classify: vi.fn(() => slowJev.promise),
      classifyFallback: vi.fn(async () => {
        throw new Error("must not be called for A while Jev pending");
      }),
    });
    const modelsB = baseModels();
    const pendingA = analyze(SAMPLE, modelsA);
    const outB = await analyze(
      { title: "Другая", body: "Обычный текст без приёмов." },
      baseModels({
        findEvidence: vi.fn(async () => ({ genre: "news", findings: [] })),
        classify: vi.fn(async () => ({
          level: 0,
          score: 0.1,
          confidence: 0.9,
          distribution: [0.9, 0.05, 0.03, 0.02],
        })),
      }),
    );
    expect(outB.level).toBe("none");
    expect(outB.classifier).toEqual({ model: "jev-1.14", fallback: false });
    expect(outB.metrics).toEqual({
      score: 0.1,
      distribution: [0.9, 0.05, 0.03, 0.02],
      confidence: 0.9,
    });
    slowJev.resolve(JEV);
    const outA = await pendingA;
    expect(outA.classifier).toEqual({ model: "jev-1.14", fallback: false });
    expect(modelsA.classifyFallback).not.toHaveBeenCalled();
    void modelsB;
  });

  it("exhausted overall budget at entry -> no paid calls at all", async () => {
    const models = baseModels();
    const out = await analyze(SAMPLE, models, { budgetMs: 0 });
    // Budget already exhausted before any operation: nothing paid may start.
    expect(models.findEvidence).not.toHaveBeenCalled();
    expect(models.classify).not.toHaveBeenCalled();
    expect(models.classifyFallback).not.toHaveBeenCalled();
    expect(out.level).toBeNull();
    expect(out.reason).toBe("evidence-unavailable");
  });

  it("per-operation caps bound the timeoutMs handed to adapters", async () => {
    const models = baseModels({
      classify: vi.fn(async () => {
        throw new Error("down");
      }),
    });
    await analyze(SAMPLE, models, { budgetMs: 10_000 });
    const evidenceOpts = vi.mocked(models.findEvidence).mock.calls[0]?.[1];
    const classifyOpts = vi.mocked(models.classify).mock.calls[0]?.[1];
    const fallbackOpts = vi.mocked(models.classifyFallback).mock.calls[0]?.[1];
    // Budget is the binding limit here (10 s < every cap).
    expect(evidenceOpts?.timeoutMs).toBeLessThanOrEqual(10_000);
    expect(classifyOpts?.timeoutMs).toBeLessThanOrEqual(10_000);
    expect(fallbackOpts?.timeoutMs).toBeLessThanOrEqual(10_000);
    expect(fallbackOpts?.timeoutMs).toBeGreaterThan(0);

    const models2 = baseModels();
    await analyze(SAMPLE, models2);
    expect(vi.mocked(models2.findEvidence).mock.calls[0]?.[1]?.timeoutMs).toBe(25_000);
    expect(vi.mocked(models2.classify).mock.calls[0]?.[1]?.timeoutMs).toBe(45_000);
  });

  it("hanging Jev that ignores abort is capped at 45s and fallback still runs", async () => {
    vi.useFakeTimers();
    try {
      const jev = deferred<typeof JEV>();
      const models = baseModels({
        classify: vi.fn(() => jev.promise), // never settles in time, ignores signal
        classifyFallback: vi.fn(async () => ({ level: 1 })),
      });
      const pending = analyze(SAMPLE, models, { budgetMs: 60_000 });
      await vi.advanceTimersByTimeAsync(45_000);
      const out = await pending;
      expect(models.classifyFallback).toHaveBeenCalledTimes(1);
      expect(out.level).toBe("low");
      expect(out.classifier).toEqual({ model: "qwen3.8-flash", fallback: true });
      // Late Jev success after the cap must not resurrect or replace anything.
      jev.resolve({ level: 3, score: 0.9, confidence: 0.9, distribution: [0, 0, 0, 1] });
      await vi.advanceTimersByTimeAsync(1);
      expect(out.level).toBe("low");
    } finally {
      vi.useRealTimers();
    }
  });

  it("late Jev success cannot win even when the deadline callback has not run", async () => {
    // Simulate I/O being delivered before a delayed timeout callback. Advance
    // the monotonic clock without running the scheduler's timers.
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    const jev = deferred<typeof JEV>();
    const started = deferred<void>();
    const models = baseModels({
      classify: vi.fn(() => {
        started.resolve();
        return jev.promise;
      }),
    });
    const app = buildTestApp({ models });
    try {
      const pending = app.inject({ method: "POST", url: "/api/analyze", payload: SAMPLE });
      await started.promise;
      await tick(); // Let the already available evidence settle before moving the clock.
      clock.mockReturnValue(45_001);
      jev.resolve(JEV);
      const response = await pending;
      expect(models.classifyFallback).toHaveBeenCalledTimes(1);
      expect(vi.mocked(models.classify).mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        level: "low",
        classifier: { model: "qwen3.8-flash", fallback: true },
        reason: null,
      });
    } finally {
      clock.mockRestore();
      await app.close();
    }
  });

  it("late Jev rejection after its cap is swallowed, fallback result stands", async () => {
    vi.useFakeTimers();
    try {
      const jev = deferred<typeof JEV>();
      const models = baseModels({
        classify: vi.fn(() => jev.promise),
        classifyFallback: vi.fn(async () => ({ level: 1 })),
      });
      const pending = analyze(SAMPLE, models, { budgetMs: 60_000 });
      await vi.advanceTimersByTimeAsync(45_000);
      const out = await pending;
      expect(out.level).toBe("low");
      jev.reject(new Error("late region error"));
      await vi.advanceTimersByTimeAsync(1);
      expect(out.level).toBe("low");
      expect(models.classifyFallback).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stalled fallback settles at the remaining budget with no second attempt", async () => {
    vi.useFakeTimers();
    try {
      const fallback = deferred<{ level: number }>();
      const models = baseModels({
        classify: vi.fn(async () => {
          throw new Error("jev down");
        }),
        classifyFallback: vi.fn(() => fallback.promise),
      });
      const pending = analyze(SAMPLE, models, { budgetMs: 5_000 });
      await vi.advanceTimersByTimeAsync(5_000);
      const out = await pending;
      expect(out.reason).toBe("classifier-unavailable");
      expect(out.level).toBeNull();
      expect(out.classifier).toBeNull();
      expect(models.classifyFallback).toHaveBeenCalledTimes(1);
      fallback.resolve({ level: 1 });
      await vi.advanceTimersByTimeAsync(1);
      expect(out.level).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("with a tiny overall budget, analyze settles at the deadline even if the adapter ignores abort", async () => {
    const models = baseModels({
      classify: vi.fn(
        () =>
          new Promise<typeof JEV>((resolve) =>
            setTimeout(
              () =>
                resolve({ level: 1, score: 0.4, confidence: 0.9, distribution: [0.1, 0.9, 0, 0] }),
              60,
            ),
          ),
      ),
    });
    const started = Date.now();
    const out = await analyze(SAMPLE, models, { budgetMs: 20 });
    expect(Date.now() - started).toBeLessThan(60);
    expect(out.level).toBeNull();
    expect(models.classifyFallback).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 80)); // late success is inert
  });
});
