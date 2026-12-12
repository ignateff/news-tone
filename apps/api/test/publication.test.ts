import { describe, expect, it } from "vitest";
import { publishResult } from "../src/publication.js";

/**
 * Contract invariant for rated results: a published level must always carry
 * classifier provenance. Agreement without provenance (or with an empty
 * model id) withholds the level instead of publishing an unattributed one.
 */
describe("publishResult rated invariant", () => {
  const sample = { title: "Заголовок", body: "Обычный текст новости без приёмов." };
  const evidence = { genre: "news", findings: [] };

  it("agreement with provenance publishes none with the classifier", () => {
    const out = publishResult({
      sample,
      evidence,
      classifierLevel: 0,
      classifierInfo: { model: "qwen3.8-flash", fallback: true },
    });
    expect(out.level).toBe("none");
    expect(out.classifier).toEqual({ model: "qwen3.8-flash", fallback: true });
    expect(out.reason).toBeNull();
    expect(out.status).toBe("rated");
  });

  it("agreement without provenance withholds the level", () => {
    const out = publishResult({
      sample,
      evidence,
      classifierLevel: 0,
      classifierInfo: null,
    });
    expect(out.level).toBeNull();
    expect(out.classifier).toBeNull();
    expect(out.reason).toBe("classifier-unavailable");
    expect(out.status).toBe("missing-classifier");
  });

  it("agreement with an empty model id withholds the level", () => {
    const out = publishResult({
      sample,
      evidence,
      classifierLevel: 0,
      classifierInfo: { model: "", fallback: false },
    });
    expect(out.level).toBeNull();
    expect(out.classifier).toBeNull();
    expect(out.reason).toBe("classifier-unavailable");
  });
});

/**
 * KB-014 seam: the classifier metrics travel with the published level and
 * nowhere else. A rated result always states its `metrics` slot (the primary
 * model's numbers, or null when the reserve supplied the level); a withheld
 * result must not carry the property at all, because the withheld contract
 * branch forbids it (`additionalProperties: false`).
 */
describe("publishResult classifier metrics", () => {
  // One verified moderate technique -> baseline 1 (low), so a classifier level
  // of 1 agrees and the level is actually published.
  const sample = { title: "Заголовок", body: "Город закрыл вход. Это провал." };
  const evidence = {
    genre: "news",
    findings: [
      {
        type: "labels",
        source: "body",
        quote: "Это провал.",
        explanation: "Оценка вместо факта.",
        strength: 1,
        headlineMismatch: false,
      },
    ],
  };
  const metrics = { score: 0.4, distribution: [0.1, 0.9, 0, 0], confidence: 0.9 };

  it("rated with the primary model publishes its metrics", () => {
    const out = publishResult({
      sample,
      evidence,
      classifierLevel: 1,
      classifierInfo: { model: "jev-1.14", fallback: false },
      classifierMetrics: metrics,
    });
    expect(out.status).toBe("rated");
    expect(out.metrics).toEqual(metrics);
  });

  it("rated with the reserve model publishes metrics: null even if numbers arrive", () => {
    const out = publishResult({
      sample,
      evidence,
      classifierLevel: 1,
      classifierInfo: { model: "qwen3.8-flash", fallback: true },
      classifierMetrics: metrics,
    });
    expect(out.status).toBe("rated");
    expect(out.metrics).toBeNull();
  });

  it("rated by a caller without metrics still states the slot as null", () => {
    // The eval script and any other level-only caller take this path.
    const out = publishResult({
      sample,
      evidence: { genre: "news", findings: [] },
      classifierLevel: 0,
      classifierInfo: { model: "jev-1.14", fallback: false },
    });
    expect(out.status).toBe("rated");
    expect(out).toHaveProperty("metrics", null);
  });

  for (const [name, input] of [
    [
      "evidence-unavailable",
      {
        sample,
        evidence: null,
        classifierLevel: 1,
        classifierInfo: null,
        classifierMetrics: metrics,
      },
    ],
    [
      "outside-scale-satire",
      {
        sample,
        evidence: { genre: "satire", findings: [] },
        classifierLevel: 1,
        classifierInfo: null,
        classifierMetrics: metrics,
      },
    ],
    [
      "headline-only",
      {
        sample: { title: "Заголовок", body: "  " },
        evidence: { genre: "news", findings: [] },
        classifierLevel: 1,
        classifierInfo: null,
        classifierMetrics: metrics,
      },
    ],
    [
      "evidence-unverified",
      {
        sample,
        evidence: {
          genre: "news",
          findings: [
            { type: "labels", source: "body", quote: "нет такой цитаты", explanation: "x" },
          ],
        },
        classifierLevel: 1,
        classifierInfo: null,
        classifierMetrics: metrics,
      },
    ],
    [
      "classifier-unavailable",
      {
        sample,
        evidence: { genre: "news", findings: [] },
        classifierLevel: null,
        classifierInfo: null,
        classifierMetrics: metrics,
      },
    ],
    [
      "level-mismatch",
      {
        sample,
        evidence: { genre: "news", findings: [] },
        classifierLevel: 2,
        classifierInfo: null,
        classifierMetrics: metrics,
      },
    ],
    [
      "missing provenance",
      {
        sample,
        evidence: { genre: "news", findings: [] },
        classifierLevel: 0,
        classifierInfo: { model: "", fallback: false },
        classifierMetrics: metrics,
      },
    ],
  ] as const) {
    it(`withheld (${name}) never carries metrics`, () => {
      const out = publishResult(input as Parameters<typeof publishResult>[0]);
      expect(out.level).toBeNull();
      expect(out).not.toHaveProperty("metrics");
    });
  }
});
