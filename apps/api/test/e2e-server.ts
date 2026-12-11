import { buildApp } from "../src/app.js";
import type { ModelAdapters } from "../src/models/index.js";

/** Deterministic fake models for Playwright e2e. Never used in the live server. */
export const fakeModels: ModelAdapters = {
  async findEvidence({ title }) {
    // One fixture takes longer than Next's default 30s rewrite timeout.
    const delay = title.endsWith(" (медленный разбор)") ? 31_000 : 50;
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
  async classify() {
    return { level: 2, score: 0.5, confidence: 0.9, distribution: [0.05, 0.15, 0.7, 0.1] };
  },
};

const app = buildApp({ models: fakeModels });
const port = Number(process.env.PORT ?? "3101");
await app.listen({ port, host: "127.0.0.1" });
