import { buildApp } from "../src/app.js";
import type { ModelAdapters } from "../src/models/index.js";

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
  async classify({ title }: { title: string }) {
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
    }
    return { level: 2, score: 0.5, confidence: 0.9, distribution: [0.05, 0.15, 0.7, 0.1] };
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
