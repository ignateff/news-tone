import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  formatReport,
  runEvaluation,
  summarize,
  type EvalCase,
} from "../scripts/evaluate-fallback.js";

const cases = JSON.parse(
  readFileSync(new URL("./fixtures/proto-news-tone/cases.json", import.meta.url), "utf8"),
) as EvalCase[];

/** Deterministic scripted outcomes keyed by case id (title+body lookup via the fixture). */
function scriptedModels(candidateById: Record<string, number | null>) {
  const byMaterial = new Map(
    cases.map((c) => [JSON.stringify({ title: c.title, body: c.body }), c]),
  );
  const seenMaterials: string[] = [];
  const models = {
    findEvidence: vi.fn(async (input: { title: string; body: string }) => {
      seenMaterials.push(JSON.stringify(input));
      const item = byMaterial.get(JSON.stringify(input));
      if (item?.id === "water-yellow") {
        return {
          genre: "news",
          findings: [
            {
              type: "fear",
              source: "title",
              quote: "Причину от вас скрывают",
              explanation: "Нагнетание.",
              strength: 2,
              headlineMismatch: false,
            },
          ],
        };
      }
      if (item?.id === "satire") {
        return { genre: "satire", findings: [] };
      }
      if (item?.id === "advertisement") {
        return { genre: "advertisement", findings: [] };
      }
      if (item?.id === "opinion") {
        return { genre: "opinion", findings: [] };
      }
      return { genre: "news", findings: [] };
    }),
    classifyFallback: vi.fn(async (input: { title: string; body: string }) => {
      seenMaterials.push(JSON.stringify(input));
      const item = byMaterial.get(JSON.stringify(input));
      const level = item ? candidateById[item.id] : null;
      if (level === null || level === undefined) throw new Error("candidate unavailable");
      return { level };
    }),
  };
  return { models, seenMaterials };
}

describe("eval:fallback deterministic run", () => {
  it("covers 18 rows: 14 scaled, 7 neutral, 5 pairs, 4 specials", async () => {
    const candidates: Record<string, number | null> = {
      "water-neutral": 0, // exact
      "water-yellow": 3, // overestimates vs baseline 2 -> mismatch, unpublished
      "factory-neutral": 1, // overestimated neutral
      "factory-yellow": null, // no second answer in pair
      "roads-neutral": 0,
      "roads-yellow": 2,
      "flood-neutral": 0,
      "flood-yellow": 3,
      "school-neutral": 0,
      "school-yellow": 1,
      "quoted-and-rebutted": 0,
      uncertainty: 0,
      labels: 1,
      conspiracy: 2,
      "headline-only": 1, // isolated measurement; policy must not publish
      satire: 1,
      advertisement: 1,
      opinion: 1,
    };
    const { models, seenMaterials } = scriptedModels(candidates);
    const rows = await runEvaluation(cases, models);
    const summary = summarize(rows);

    expect(rows).toHaveLength(18);
    expect(summary.total).toBe(18);
    expect(summary.scaled).toBe(14);
    expect(summary.neutralTotal).toBe(7);
    expect(summary.pairsTotal).toBe(5);
    expect(summary.specialsTotal).toBe(4);
    expect(summary.specialWithExpectedReason).toBe(4);

    // Both transports received only the material (title+body pairs).
    expect(seenMaterials).toHaveLength(36);
    for (const material of seenMaterials) {
      const parsed = JSON.parse(material) as Record<string, unknown>;
      expect(Object.keys(parsed).toSorted()).toEqual(["body", "title"]);
    }

    const waterNeutral = rows.find((r) => r.id === "water-neutral")!;
    expect(waterNeutral.candidateOutcome).toBe("answered");
    expect(waterNeutral.candidateLevel).toBe(0);
    expect(waterNeutral.publishedLevel).toBe("none");

    const factoryNeutral = rows.find((r) => r.id === "factory-neutral")!;
    expect(factoryNeutral.candidateLevel).toBe(1);
    expect(factoryNeutral.publishedLevel).toBeNull();

    const factoryYellow = rows.find((r) => r.id === "factory-yellow")!;
    expect(factoryYellow.candidateOutcome).toBe("no-answer");
    expect(factoryYellow.candidateLevel).toBeNull();

    const waterYellow = rows.find((r) => r.id === "water-yellow")!;
    expect(waterYellow.baselineLevel).toBe(2);
    expect(waterYellow.publishedLevel).toBeNull();
    expect(waterYellow.publishedReason).toBe("level-mismatch");

    expect(rows.find((r) => r.id === "headline-only")!.publishedReason).toBe("headline-only");
    expect(rows.find((r) => r.id === "satire")!.publishedReason).toBe("outside-scale-satire");
    expect(rows.find((r) => r.id === "advertisement")!.publishedReason).toBe(
      "outside-scale-advertisement",
    );
    expect(rows.find((r) => r.id === "opinion")!.publishedReason).toBe("outside-scale-opinion");

    // Coverage counted separately from accuracy; null is never none.
    expect(summary.candidateAnswered).toBe(13);
    expect(summary.candidateExact).toBe(12);
    expect(summary.neutralAnswered).toBe(7);
    expect(summary.neutralOverestimated).toBe(1);
    expect(summary.pairsBothAnswered).toBe(4);
    expect(summary.pairsDistinguished).toBe(4);

    const report = formatReport(rows, summary);
    expect(report).toContain("water-neutral");
    expect(report).toContain("factory-yellow");
    expect(report).toContain("no-answer");
    // No raw material in the report.
    expect(report).not.toContain("В трёх домах");
  });
});
