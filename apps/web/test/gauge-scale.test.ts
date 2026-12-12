import { describe, expect, it } from "vitest";

import { levels } from "@news-tone/shared";

import { NoLevelReason } from "../../../generated/sdk/client";
import {
  GAUGE_CENTER,
  GAUGE_LABELS,
  GAUGE_LABEL_RADIUS,
  GAUGE_RADIUS,
  GAUGE_SWEEP_DEGREES,
  SCORE_MAX,
  SEGMENT_GAP_DEGREES,
  TICK_COUNT,
  TICK_INNER_RADIUS,
  TICK_MAJOR_RADIUS,
  TICK_MAJOR_WIDTH,
  TICK_STEP_PERCENT,
  TICK_WIDTH,
  arcPath,
  boundedScore,
  displayScore,
  gaugeAngle,
  gaugePoint,
  noLevelExplanation,
  position,
  segmentAngles,
  tickAngle,
  tickPercent,
  tickRadius,
  tickWidth,
  toPercentages,
} from "../src/app/_components/gaugeScale";

describe("boundedScore", () => {
  it("keeps a published score unchanged", () => {
    expect(boundedScore(0)).toBe(0);
    expect(boundedScore(2.1)).toBe(2.1);
    expect(boundedScore(SCORE_MAX)).toBe(SCORE_MAX);
  });

  it("clamps values outside the published 0…3 range", () => {
    expect(boundedScore(-1)).toBe(0);
    expect(boundedScore(4.5)).toBe(SCORE_MAX);
  });

  it("maps a non-finite score to 0 instead of leaking NaN into the SVG", () => {
    expect(boundedScore(Number.NaN)).toBe(0);
    expect(boundedScore(Number.POSITIVE_INFINITY)).toBe(0);
    expect(boundedScore(Number.NEGATIVE_INFINITY)).toBe(0);
  });
});

describe("position and displayScore", () => {
  it("spreads the score over the whole arc", () => {
    expect(position(0)).toBe(0);
    expect(position(1.5)).toBe(50);
    expect(position(3)).toBe(100);
  });

  it("keeps the marker position unrounded", () => {
    expect(position(0.1)).toBeCloseTo(3.333, 3);
    expect(displayScore(0.1)).toBe(3);
  });

  it("rounds the printed number", () => {
    expect(displayScore(2.1)).toBe(70);
    expect(displayScore(0)).toBe(0);
    expect(displayScore(3)).toBe(100);
    expect(displayScore(1.5)).toBe(50);
    expect(displayScore(1.66)).toBe(55);
    expect(displayScore(1.65)).toBe(55);
  });

  it("shows a clamped number for an out-of-range score", () => {
    expect(displayScore(-1)).toBe(0);
    expect(displayScore(9)).toBe(100);
  });
});

describe("toPercentages", () => {
  it("renders the deterministic Jev distribution as whole percents", () => {
    // score 2.1, distribution {3: .1, 2: .7, 0: .05, 1: .15}
    expect(toPercentages([0.05, 0.15, 0.7, 0.1])).toEqual([5, 15, 70, 10]);
  });

  it("always sums to exactly 100", () => {
    const cases = [
      [0.9, 0.05, 0.03, 0.02],
      [0.333, 0.333, 0.334, 0],
      [0.25, 0.25, 0.25, 0.25],
      [0.001, 0.001, 0.001, 0.997],
      [0.4, 0.3, 0.2, 0.1],
    ];
    for (const distribution of cases) {
      const percents = toPercentages(distribution);
      expect(percents).toHaveLength(4);
      expect(percents.reduce((sum, value) => sum + value, 0)).toBe(100);
      expect(percents.every((value) => Number.isInteger(value) && value >= 0)).toBe(true);
    }
  });

  it("gives the leftover units to the largest fractional remainders", () => {
    // 0.9 * 100 → 90, 0.05 → 5, 0.03 → 3, 0.02 → 2: nothing to distribute.
    expect(toPercentages([0.9, 0.05, 0.03, 0.02])).toEqual([90, 5, 3, 2]);
    // 1/3 each floors to 33 and the leftover unit goes to the largest remainder.
    expect(toPercentages([0.3333, 0.3333, 0.3334, 0])).toEqual([33, 33, 34, 0]);
  });

  it("normalises a distribution whose sum drifts within the tolerance", () => {
    // The adapter allows the sum to be 1 ± 0.02; the printed percents still total 100.
    expect(toPercentages([0.25, 0.25, 0.25, 0.25])).toEqual([25, 25, 25, 25]);
    // 1.01 normalises to 49.5 / 49.5 / 0.99 / 0; the two leftover units go to the
    // largest remainders (0.99 first, then the earlier of the two 0.5 remainders).
    expect(toPercentages([0.5, 0.5, 0.01, 0])).toEqual([50, 49, 1, 0]);
  });

  it("keeps an all-zero distribution at zero instead of inventing shares", () => {
    expect(toPercentages([0, 0, 0, 0])).toEqual([0, 0, 0, 0]);
  });

  it("ignores negative and non-finite values", () => {
    expect(toPercentages([1, -0.5, Number.NaN, 0])).toEqual([100, 0, 0, 0]);
  });

  it("handles an empty distribution", () => {
    expect(toPercentages([])).toEqual([]);
  });
});

describe("noLevelExplanation", () => {
  const reasons = Object.values(NoLevelReason);

  it("explains every withheld reason", () => {
    expect(reasons).toHaveLength(8);
    for (const reason of reasons) {
      const explanation = noLevelExplanation(reason);
      expect(explanation.length).toBeGreaterThan(20);
      expect(explanation).not.toContain(reason);
    }
  });

  it("gives every reason its own wording", () => {
    const explanations = new Set([
      ...reasons.map((reason) => noLevelExplanation(reason)),
      noLevelExplanation(null),
    ]);
    expect(explanations.size).toBe(reasons.length + 1);
  });

  it("falls back to a neutral sentence for a null reason", () => {
    expect(noLevelExplanation(null)).toBe("Общий уровень не показан.");
  });

  it("names the withheld verdict, never a level of the rubric", () => {
    for (const reason of reasons) {
      for (const level of levels) {
        expect(noLevelExplanation(reason)).not.toContain(level.label);
      }
    }
  });
});

describe("gauge geometry", () => {
  it("opens the arc at the bottom", () => {
    expect(gaugeAngle(0)).toBe(-132);
    expect(gaugeAngle(50)).toBe(0);
    expect(gaugeAngle(100)).toBe(132);
    expect(GAUGE_SWEEP_DEGREES).toBe(264);
  });

  it("measures angles clockwise from twelve o'clock", () => {
    expect(gaugePoint(0, GAUGE_RADIUS)).toEqual({ x: 160, y: 41 });
    expect(gaugePoint(90, GAUGE_RADIUS)).toEqual({ x: 276, y: 157 });
    expect(gaugePoint(180, GAUGE_RADIUS)).toEqual({ x: 160, y: 273 });
    expect(gaugePoint(0, 0)).toEqual({ x: GAUGE_CENTER.x, y: GAUGE_CENTER.y });
  });

  it("rounds points to two decimals so the path stays stable", () => {
    const point = gaugePoint(-132, TICK_INNER_RADIUS);
    expect(point.x.toString()).toMatch(/^-?\d+(\.\d{1,2})?$/);
    expect(point.y.toString()).toMatch(/^-?\d+(\.\d{1,2})?$/);
  });

  it("leaves the outer ends of the arc unrounded and gaps the inner joints", () => {
    const span = 100 / 4;
    expect(segmentAngles(0)).toEqual({
      start: gaugeAngle(0),
      end: gaugeAngle(span) - SEGMENT_GAP_DEGREES,
    });
    expect(segmentAngles(3)).toEqual({
      start: gaugeAngle(3 * span) + SEGMENT_GAP_DEGREES,
      end: gaugeAngle(100),
    });
    expect(segmentAngles(1)).toEqual({
      start: gaugeAngle(span) + SEGMENT_GAP_DEGREES,
      end: gaugeAngle(2 * span) - SEGMENT_GAP_DEGREES,
    });
  });

  it("draws each segment as its own arc", () => {
    const path = arcPath(-132, -71.4);
    expect(path).toMatch(
      /^M-?\d+(\.\d+)? -?\d+(\.\d+)? A116 116 0 0 1 -?\d+(\.\d+)? -?\d+(\.\d+)?$/,
    );
    expect(path.split(" ")[0]).toBe(`M${gaugePoint(-132, GAUGE_RADIUS).x}`);
  });

  it("marks the ticks every 2.5 percent of the arc with a longer, heavier one every tenth", () => {
    expect(TICK_COUNT).toBe(41);
    expect(TICK_STEP_PERCENT).toBe(2.5);
    expect(tickPercent(TICK_COUNT - 1)).toBe(100);
    expect(tickAngle(0)).toBe(gaugeAngle(0));
    expect(tickAngle(TICK_COUNT - 1)).toBe(gaugeAngle(100));
    expect(tickRadius(0)).toBe(TICK_MAJOR_RADIUS);
    expect(tickRadius(10)).toBe(TICK_MAJOR_RADIUS);
    expect(tickRadius(1)).toBe(TICK_INNER_RADIUS);
    expect(tickWidth(0)).toBe(TICK_MAJOR_WIDTH);
    expect(tickWidth(1)).toBe(TICK_WIDTH);
    expect(TICK_MAJOR_RADIUS).toBeLessThan(TICK_INNER_RADIUS);
  });

  it("lines every long tick up with one of the printed numbers", () => {
    for (let index = 0; index < TICK_COUNT; index += 10) {
      expect(GAUGE_LABELS.map((value) => gaugeAngle(value))).toContain(tickAngle(index));
    }
  });

  it("prints five numeric marks around the arc", () => {
    expect(GAUGE_LABELS).toEqual([0, 25, 50, 75, 100]);
    expect(GAUGE_LABEL_RADIUS).toBeGreaterThan(GAUGE_RADIUS);
  });
});
