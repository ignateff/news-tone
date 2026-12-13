import { rubric } from "@news-tone/shared";
import { buildApp } from "../src/app.js";
import { createOpenCodeGoModels } from "../src/models/index.js";
import type { ModelAdapters } from "../src/models/index.js";

const JEV_SYSTEMONE_URL = "https://opencode.ai/inference/go/systemone/v1/systemone";

/**
 * KB-011: the ordinary scenario must prove that Jev itself, not a ready-made
 * classifier result, publishes the level. The real adapter therefore runs
 * against a substituted transport that answers the way live Jev 1.14 did: an
 * HTTP 200 whose `probabilities` is an object keyed "0"-"3" (here with the
 * maximum on "2", agreeing with the two verbatim findings below). The key is
 * a synthetic marker that never leaves the server process.
 */
const JEV_RAW_OBJECT_REPLY =
  '{"answers":{"tone":{"probabilities":{"3":0.1,"2":0.7,"0":0.05,"1":0.15},"score":2.1,"confidence":0.9}}}';

const realJev = createOpenCodeGoModels({
  apiKey: "e2e-synthetic-key-marker-do-not-leak",
  rubric,
  fetchImpl: async (url: string | URL | Request) => {
    // Only the declared Jev endpoint is reachable: an unexpected URL fails the
    // scenario instead of silently going to the network.
    const target = String(url);
    if (target !== JEV_SYSTEMONE_URL) {
      throw new Error(`unexpected provider url (e2e): ${target}`);
    }
    return new Response(JEV_RAW_OBJECT_REPLY, {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  },
});

/** Deterministic fake models for Playwright e2e. Never used in the live server. */
export const fakeModels: ModelAdapters = {
  async findEvidence({ title }: { title: string }) {
    // Scenario markers exercised by e2e/analyze.spec.ts.
    if (title.includes("Сатира (e2e)")) return { genre: "satire", findings: [] };
    if (title.includes("Реклама (e2e)")) return { genre: "advertisement", findings: [] };
    if (title.includes("Мнение (e2e)")) return { genre: "opinion", findings: [] };
    if (title.includes("Цитаты (e2e)")) {
      return {
        genre: "news",
        findings: [
          {
            type: "labels",
            source: "body",
            quote: "этой недословной цитаты нет в тексте",
            explanation: "Эта находка должна быть отброшена.",
            strength: 2,
            headlineMismatch: false,
          },
        ],
      };
    }
    if (title.includes("Поиск (e2e)")) throw new Error("search unavailable (e2e)");
    if (title.includes("Нейтрально (e2e)")) return { genre: "news", findings: [] };
    // KB-025: one strong finding. Its real Jev (substituted transport below)
    // answers level 2, agreeing with the baseline this single finding implies.
    if (title.includes("Сильная находка (e2e)")) {
      return {
        genre: "news",
        findings: [
          {
            type: "fear",
            source: "body",
            quote: "срочно бегите покупать",
            explanation: "Искусственная срочность нагнетает тревогу.",
            strength: 2,
            headlineMismatch: false,
          },
        ],
      };
    }
    // The slow scenario's delay lives in classify() (31 s Jev fits under its
    // 45 s cap): the search stays within its 25 s cap, so the whole analysis
    // still takes longer than Next's default 30 s rewrite timeout.
    const delay = 50;
    await new Promise((resolve) => setTimeout(resolve, delay));
    return {
      genre: "news",
      findings: [
        {
          type: "clickbait",
          source: "title",
          quote: "ШОК: цены рухнули",
          explanation: "Сенсационное слово «ШОК» преувеличивает обычную новость.",
          strength: 1,
          headlineMismatch: false,
        },
        {
          type: "fear",
          source: "body",
          quote: "срочно бегите покупать",
          explanation: "Искусственная срочность нагнетает тревогу.",
          strength: 1,
          headlineMismatch: false,
        },
        {
          type: "labels",
          source: "body",
          quote: "этой недословной цитаты нет в тексте",
          explanation: "Эта находка должна быть отброшена.",
          strength: 2,
          headlineMismatch: false,
        },
      ],
    };
  },
  async classify({ title, body }: { title: string; body: string }) {
    // Deterministic e2e scenario markers (synthetic titles only):
    // - "Резерв (e2e)" in the title -> Jev unavailable, fallback agrees (2)
    // - "Расхождение (e2e)" in the title -> Jev valid but disagrees (3 vs 2)
    // - "Нейтрально (e2e)" in the title -> Jev agrees with an empty baseline (none)
    // - "Классификаторы (e2e)" in the title -> Jev down, fallback down
    if (title.includes("Резерв (e2e)") || title.includes("Классификаторы (e2e)")) {
      throw new Error("jev unavailable (e2e)");
    }
    if (title.includes("Расхождение (e2e)")) {
      return { level: 3, score: 0.9, confidence: 0.9, distribution: [0.02, 0.03, 0.05, 0.9] };
    }
    if (title.includes("Нейтрально (e2e)")) {
      return { level: 0, score: 0.1, confidence: 0.9, distribution: [0.9, 0.05, 0.03, 0.02] };
    }
    // Slow rewrite-path scenario: 31 s Jev in parallel with a fast search.
    if (title.endsWith(" (медленный разбор)")) {
      await new Promise((resolve) => setTimeout(resolve, 31_000));
      return { level: 2, score: 0.5, confidence: 0.9, distribution: [0.05, 0.15, 0.7, 0.1] };
    }
    // Ordinary material with a body goes through the real Jev adapter over the
    // substituted transport above, so the browser proves primary provenance
    // and the absence of a fallback call rather than trusting a stub result.
    return realJev.classify({ title, body });
  },
  async classifyFallback(input: { title: string; body: string }) {
    if (input.title.includes("Классификаторы (e2e)")) throw new Error("fallback unavailable (e2e)");
    // The slow scenario keeps its 31s search delay; Jev is the slow path
    // there, so the fallback is not exercised. Default: agree at medium (2),
    // matching the deterministic findings baseline for the shared fixture.
    return { level: 2 };
  },
};

const app = buildApp({
  models: fakeModels,
  // Browser e2e runs with quotas off: one spec sends many analyses from
  // 127.0.0.1, which a real 20 s cooldown would reject.
  env: { NODE_ENV: "development", ANALYSIS_QUOTAS_DISABLED: "1" },
});
const port = Number(process.env.PORT ?? "3101");
await app.listen({ port, host: "127.0.0.1" });
