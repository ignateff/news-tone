import { JEV_MODEL, QWEN_MODEL, type ModelAdapters } from "./models/index.js";
import {
  canEvaluateBaseline,
  publishResult,
  type Publication,
  type PublicationInput,
} from "./publication.js";

export interface AnalyzeInput {
  title: string;
  body: string;
}

export type AnalyzeOutput = Publication;

/**
 * Overall server budget for one analyze request. The Next.js rewrite waits
 * 55 s, so the model chain must finish (including serialization) well before
 * that; the fallback receives only what remains of this budget, capped by
 * its own per-attempt limit in the adapter.
 */
const ANALYZE_BUDGET_MS = 50_000;

/** Per-operation caps, mirroring the adapter defaults (25 s search/fallback, 45 s Jev). */
const EVIDENCE_CAP_MS = 25_000;
const CLASSIFY_CAP_MS = 45_000;
const FALLBACK_CAP_MS = 25_000;

export interface AnalyzeOptions {
  signal?: AbortSignal;
  budgetMs?: number;
}

type Settled<T> = { ok: true; value: T } | { ok: false };

/**
 * Races one model operation against its own deadline and the outer signal.
 * Each operation gets a fresh AbortController chained from `outerSignal` so a
 * timed-out operation aborts its transport without cancelling sibling calls.
 * The race settles at the deadline even if the adapter ignores abort; late
 * resolutions/rejections are swallowed (handlers attached up-front) and
 * timers/listeners are always cleared.
 */
function runCapped<T>(
  start: (signal: AbortSignal, timeoutMs: number) => Promise<T>,
  capMs: number,
  requestDeadline: number,
  outerSignal: AbortSignal,
): Promise<Settled<T>> {
  const started = performance.now();
  const operationDeadline = Math.min(started + capMs, requestDeadline);
  const timeoutMs = Math.ceil(operationDeadline - started);
  if (timeoutMs <= 0 || outerSignal.aborted) {
    // No budget left (or caller gone): never start a paid operation.
    return Promise.resolve<Settled<T>>({ ok: false });
  }
  const opController = new AbortController();
  let stop!: () => void;
  const stopped = new Promise<Settled<T>>((resolve) => {
    stop = () => {
      resolve({ ok: false });
      opController.abort();
    };
  });
  const timer = setTimeout(stop, timeoutMs);
  outerSignal.addEventListener("abort", stop, { once: true });

  const handled = (async (): Promise<Settled<T>> => {
    try {
      const value = await start(opController.signal, timeoutMs);
      // A transport callback can run before an overdue timer callback.
      if (opController.signal.aborted || performance.now() >= operationDeadline) {
        stop();
        return { ok: false };
      }
      return { ok: true, value };
    } catch {
      return { ok: false };
    }
  })();
  return Promise.race([handled, stopped]).finally(() => {
    clearTimeout(timer);
    outerSignal.removeEventListener("abort", stop);
  });
}

/**
 * Runs one analysis: evidence search (Qwen) and primary classification (Jev)
 * in parallel when a body exists; if Jev fails and the evidence baseline is
 * publishable, exactly one fallback Qwen classification attempt follows —
 * inside this same call, with no repeated search and no new HTTP request.
 * A valid Jev level (even a disagreeing one) never triggers the fallback.
 */
export async function analyze(
  sample: AnalyzeInput,
  models: ModelAdapters,
  opts: AnalyzeOptions = {},
): Promise<AnalyzeOutput> {
  const budgetMs = opts.budgetMs ?? ANALYZE_BUDGET_MS;
  const deadline = performance.now() + budgetMs;
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  if (opts.signal?.aborted) onOuterAbort();
  else opts.signal?.addEventListener("abort", onOuterAbort, { once: true });
  const budgetTimer = setTimeout(() => controller.abort(), budgetMs);
  const expired = () => performance.now() >= deadline;

  try {
    const hasBody = sample.body.trim().length > 0;

    const evidencePromise = runCapped(
      (signal, timeoutMs) => models.findEvidence(sample, { signal, timeoutMs }),
      EVIDENCE_CAP_MS,
      deadline,
      controller.signal,
    );
    const classifierPromise = hasBody
      ? runCapped(
          (signal, timeoutMs) => models.classify(sample, { signal, timeoutMs }),
          CLASSIFY_CAP_MS,
          deadline,
          controller.signal,
        )
      : Promise.resolve<Settled<Awaited<ReturnType<ModelAdapters["classify"]>>>>({ ok: false });

    const [evidence, primary] = await Promise.all([evidencePromise, classifierPromise]);

    const evidenceValue = evidence.ok ? evidence.value : null;

    let classifierLevel: number | null = null;
    let classifierInfo: PublicationInput["classifierInfo"] = null;
    let classifierMetrics: PublicationInput["classifierMetrics"] = null;
    const cancelled = controller.signal.aborted || expired();

    if (cancelled) {
      // Client disconnect or budget expiry: late successes must not
      // resurrect a published level, and no new paid call may start.
      return publishResult({
        sample,
        evidence: evidenceValue,
        classifierLevel: null,
        classifierInfo: null,
      });
    }

    if (hasBody && primary.ok) {
      classifierLevel = primary.value.level;
      classifierInfo = { model: JEV_MODEL, fallback: false };
      // The adapter's metrics travel with the level they describe; they are
      // published only if this level is the one that gets published.
      classifierMetrics = {
        score: primary.value.score,
        distribution: primary.value.distribution,
        confidence: primary.value.confidence,
      };
    } else if (
      hasBody &&
      !primary.ok &&
      !controller.signal.aborted &&
      evidenceValue !== null &&
      canEvaluateBaseline(sample, evidenceValue) &&
      !expired()
    ) {
      // Exactly one fallback attempt, only when Jev is unavailable and the
      // evidence baseline could justify publishing a level.
      const fallback = await runCapped(
        (signal, timeoutMs) => models.classifyFallback(sample, { signal, timeoutMs }),
        FALLBACK_CAP_MS,
        deadline,
        controller.signal,
      );
      if (fallback.ok && !controller.signal.aborted && !expired()) {
        classifierLevel = fallback.value.level;
        classifierInfo = { model: QWEN_MODEL, fallback: true };
      }
    }

    return publishResult({
      sample,
      evidence: evidenceValue,
      classifierLevel,
      classifierInfo,
      classifierMetrics,
    });
  } finally {
    clearTimeout(budgetTimer);
    opts.signal?.removeEventListener("abort", onOuterAbort);
  }
}
