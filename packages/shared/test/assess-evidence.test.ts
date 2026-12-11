import { describe, expect, it } from "vitest";
import { assessEvidence, rubric } from "../src/index.js";

const techniques = rubric.techniques;
const sample = {
  title: "ШОК: цены рухнули",
  body: "Цены рухнули на один процент, сообщили власти.",
};

function finding(overrides: Record<string, unknown> = {}) {
  return {
    type: "clickbait",
    source: "title",
    quote: "ШОК: цены рухнули",
    explanation: "Сенсационная подача",
    strength: 1,
    headlineMismatch: false,
    ...overrides,
  };
}

describe("assessEvidence", () => {
  it("accepts a verbatim quote", () => {
    const result = assessEvidence(
      sample,
      { genre: "news", findings: [finding()] },
      { level: 1 },
      techniques,
    );
    expect(result.findings).toHaveLength(1);
    expect(result.rejected).toHaveLength(0);
    expect(result.baseline).toBe(1);
    expect(result.status).toBe("rated");
    expect(result.level).toBe(1);
  });

  it("rejects quote from other field, case/space change, empty quote, unknown technique, invalid strength", () => {
    const cases = [
      finding({ source: "body" }), // quote only in title
      finding({ quote: "шок: цены рухнули" }),
      finding({ quote: "ШОК:  цены рухнули" }),
      finding({ quote: "" }),
      finding({ quote: "   " }),
      finding({ quote: Object.create(null) }),
      finding({ type: "unknown_tech" }),
      finding({ strength: 3 }),
      finding({ strength: "2" }),
      finding({ explanation: " " }),
      null,
      "text",
      42,
    ];
    for (const item of cases) {
      const result = assessEvidence(
        sample,
        { genre: "news", findings: [item] },
        { level: 0 },
        techniques,
      );
      expect(result.findings).toHaveLength(0);
      expect(result.rejected).toHaveLength(1);
      expect(result.baseline).toBeNull();
      // body present, all rejected -> unverified (baseline unknown)
      expect(result.status).toBe("unverified");
    }
  });

  it("deduplicates by (source,type,quote)", () => {
    const result = assessEvidence(
      sample,
      { genre: "news", findings: [finding(), finding()] },
      { level: 1 },
      techniques,
    );
    expect(result.findings).toHaveLength(1);
    expect(result.rejected).toHaveLength(0);
  });

  it("two strengths of one technique give max 2", () => {
    const result = assessEvidence(
      sample,
      {
        genre: "news",
        findings: [finding({ strength: 1 }), finding({ strength: 2, quote: "ШОК" })],
      },
      { level: 2 },
      techniques,
    );
    expect(result.baseline).toBe(2);
  });

  it("two different weights 1+2 give 3 (not global max)", () => {
    const result = assessEvidence(
      sample,
      {
        genre: "news",
        findings: [
          finding({ strength: 1 }),
          finding({ type: "fear", source: "body", quote: "рухнули", strength: 2 }),
        ],
      },
      { level: 3 },
      techniques,
    );
    expect(result.baseline).toBe(3);
    expect(result.status).toBe("rated");
  });

  it("clickbait headlineMismatch with body and strength 2 gives weight 3", () => {
    const r = assessEvidence(
      sample,
      { genre: "news", findings: [finding({ strength: 2, headlineMismatch: true })] },
      { level: 3 },
      techniques,
    );
    expect(r.findings[0]?.headlineMismatch).toBe(true);
    expect(r.baseline).toBe(3);
  });

  it("clickbait headlineMismatch without body gives weight 2 and headline-only", () => {
    const r = assessEvidence(
      { title: sample.title, body: "" },
      { genre: "news", findings: [finding({ strength: 2, headlineMismatch: true })] },
      null,
      techniques,
    );
    expect(r.findings[0]?.headlineMismatch).toBe(false);
    expect(r.baseline).toBeNull();
    expect(r.status).toBe("headline-only");
    expect(r.level).toBeNull();
  });

  it("none when body, no findings and no rejected, classifier agrees 0", () => {
    const r = assessEvidence(sample, { genre: "news", findings: [] }, { level: 0 }, techniques);
    expect(r.baseline).toBe(0);
    expect(r.status).toBe("rated");
    expect(r.level).toBe(0);
  });

  it("none baseline but missing classifier -> missing-classifier", () => {
    const r = assessEvidence(sample, { genre: "news", findings: [] }, null, techniques);
    expect(r.status).toBe("missing-classifier");
    expect(r.level).toBeNull();
  });

  it("mismatch classifier -> unverified", () => {
    const r = assessEvidence(
      sample,
      { genre: "news", findings: [finding()] },
      { level: 3 },
      techniques,
    );
    expect(r.status).toBe("unverified");
    expect(r.level).toBeNull();
    expect(r.findings).toHaveLength(1);
  });

  it("all rejected -> baseline null unverified", () => {
    const r = assessEvidence(
      sample,
      { genre: "news", findings: [finding({ quote: "нет такого" })] },
      { level: 0 },
      techniques,
    );
    expect(r.baseline).toBeNull();
    expect(r.status).toBe("unverified");
  });

  it("genre excluded hides findings", () => {
    const r = assessEvidence(
      sample,
      { genre: "satire", findings: [finding()] },
      { level: 0 },
      techniques,
    );
    expect(r.status).toBe("excluded");
    expect(r.findings).toHaveLength(0);
  });

  it("missing analysis", () => {
    const r = assessEvidence(sample, null, null, techniques);
    expect(r.status).toBe("missing-analysis");
  });

  it("does not prototype-pollute via __proto__ type", () => {
    const r = assessEvidence(
      sample,
      { genre: "news", findings: [finding({ type: "__proto__" })] },
      { level: 0 },
      techniques,
    );
    expect(r.findings).toHaveLength(0);
    expect(r.rejected).toHaveLength(1);
  });
});
