import type { Level, NoLevelReason } from "../../../../../generated/sdk/client";

/**
 * The whole arithmetic of the yellow-tone gauge, kept apart from its rendering.
 *
 * The prototype (`apps/web/news-tone.prototype.html`, `toPercentages()` and
 * `dial()`) computes every number and every point of the SVG in the browser. The
 * same maths lives here as pure functions with no React, DOM or theme imports,
 * so `apps/web/test/gauge-scale.test.ts` can pin it in a node environment and
 * the component only has to place the results.
 *
 * Nothing here decides a level: `level` is published by the API
 * (`apps/api/src/publication.ts`) and is only ever read, never derived from a
 * score.
 */

/** Upper bound of `metrics.score` in the contract (`@maximum 3`). */
export const SCORE_MAX = 3;

/** Position of a level in rubric order, i.e. the index of its segment. */
export type LevelIndex = 0 | 1 | 2 | 3;

const LEVEL_POSITIONS: Record<Level, LevelIndex> = { none: 0, low: 1, medium: 2, high: 3 };

/** Rubric order of a published level; the same order `levels` uses. */
export function levelIndex(level: Level): LevelIndex {
  return LEVEL_POSITIONS[level];
}

/**
 * The score clamped to the published 0…3 range.
 *
 * The server rejects a non-finite score, so a non-finite value can only be a
 * programming mistake; it is mapped to 0 rather than rendered as `NaN`.
 */
export function boundedScore(score: number): number {
  if (!Number.isFinite(score)) return 0;
  return Math.min(SCORE_MAX, Math.max(0, score));
}

/**
 * Continuous position of the score on the 0…100 arc.
 *
 * The marker is placed from this value, before rounding, so a score of 0.1 sits
 * at 3.33… rather than at the rounded 3.
 */
export function position(score: number): number {
  return (boundedScore(score) / SCORE_MAX) * 100;
}

/**
 * The whole number shown in the middle of the dial: the position rounded, with
 * no denominator, no percent sign and no decimals (prototype: `Math.round`).
 */
export function displayScore(score: number): number {
  return Math.round(position(score));
}

/**
 * Whole percents per level that always add up to 100.
 *
 * The API publishes `metrics.distribution` as four probabilities with a
 * tolerance on their sum, so the values are normalised first. Every percent is
 * then floored and the leftover units go to the largest fractional remainders
 * (prototype `toPercentages`), which is what keeps the printed sum at exactly
 * 100 without inventing a distribution: an all-zero vector stays all zeros.
 */
export function toPercentages(distribution: readonly number[]): number[] {
  if (distribution.length === 0) return [];
  const values = distribution.map((value) => (Number.isFinite(value) ? Math.max(0, value) : 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return values.map(() => 0);

  const exact = values.map((value) => (value / total) * 100);
  const percents = exact.map((value) => Math.floor(value));
  let leftover = 100 - percents.reduce((sum, value) => sum + value, 0);
  // Tie-break on the level order, so the same response always renders the same
  // way instead of depending on the engine's sort stability.
  const byRemainder = exact
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    // The mapped array is a throwaway copy, so sorting it in place is safe.
    // oxlint-disable-next-line unicorn/no-array-sort
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (let step = 0; leftover > 0; step += 1) {
    const target = byRemainder[step % byRemainder.length];
    if (!target) break;
    percents[target.index] = (percents[target.index] ?? 0) + 1;
    leftover -= 1;
  }
  return percents;
}

/**
 * Human-readable explanation for every reason a level was withheld. The browser
 * only renders the server-chosen reason; it never sees provider errors or
 * technical codes.
 *
 * The switch is exhaustive: adding a value to the contract's `NoLevelReason`
 * makes the `default` branch fail typecheck instead of silently falling back.
 */
export function noLevelExplanation(reason: NoLevelReason | null): string {
  switch (reason) {
    case "level-mismatch":
      return "Общий уровень не показан: независимые оценки расходятся. Подтверждённые находки ниже остались без общей оценки.";
    case "classifier-unavailable":
      return "Общий уровень не показан: классификаторы недоступны. Подтверждённые находки ниже остались без общей оценки.";
    case "evidence-unavailable":
      return "Общий уровень не показан: поиск находок недоступен, поэтому подтвердить цитаты не удалось.";
    case "evidence-unverified":
      return "Общий уровень не показан: ни одна цитата не подтвердилась дословно, поэтому делать вывод о подаче нельзя.";
    case "headline-only":
      return "Показан разбор только заголовка. Чтобы показать общий уровень, нужен текст новости.";
    case "outside-scale-satire":
      return "Материал вне шкалы: это сатира, поэтому шкала новостей к нему не применима и общий уровень не показан.";
    case "outside-scale-advertisement":
      return "Материал вне шкалы: это реклама, поэтому шкала новостей к нему не применима и общий уровень не показан.";
    case "outside-scale-opinion":
      return "Материал вне шкалы: это личное мнение, поэтому шкала новостей к нему не применима и общий уровень не показан.";
    case null:
      return "Общий уровень не показан.";
    default: {
      // A new reason has no wording yet: fail compilation rather than guess.
      const unhandled: never = reason;
      return unhandled;
    }
  }
}

/** The SVG view box of the dial, exactly as the prototype draws it. */
export const GAUGE_VIEW_BOX = "0 0 320 266";

/** Centre of the arc: the dial's 157px vertical centre line. */
export const GAUGE_CENTER = { x: 160, y: 157 } as const;

/** Radius of the coloured arc (stroke width is centred on it). */
export const GAUGE_RADIUS = 116;

/** Arc stroke width, and the gaps that separate the four segments. */
export const GAUGE_STROKE_WIDTH = 17;
export const SEGMENT_GAP_DEGREES = 5.4;

/** The arc opens at the bottom: -132° … +132° measured from twelve o'clock. */
const GAUGE_START_ANGLE = -132;
export const GAUGE_SWEEP_DEGREES = 264;

/** Inner tick marks: 41 marks every 2.5 percent of the arc, every tenth longer. */
export const TICK_COUNT = 41;
export const TICK_STEP_PERCENT = 2.5;
export const TICK_OUTER_RADIUS = 99;
export const TICK_INNER_RADIUS = 94;
export const TICK_MAJOR_RADIUS = 88;
export const TICK_WIDTH = 1.3;
export const TICK_MAJOR_WIDTH = 2;

/** Numeric marks printed around the inside of the arc. */
export const GAUGE_LABELS = [0, 25, 50, 75, 100] as const;
export const GAUGE_LABEL_RADIUS = 145;

/** Degrees of an arc for a 0…100 value: 0 → -132°, 50 → 0°, 100 → +132°. */
export function gaugeAngle(percent: number): number {
  return GAUGE_START_ANGLE + (GAUGE_SWEEP_DEGREES * percent) / 100;
}

/** SVG coordinates are printed with two decimals, exactly like the prototype. */
function roundCoordinate(value: number): number {
  return Math.round(value * 100) / 100;
}

/** A point on the dial, measured clockwise from twelve o'clock. */
export function gaugePoint(angle: number, radius: number): { x: number; y: number } {
  const radians = (angle * Math.PI) / 180;
  return {
    x: roundCoordinate(GAUGE_CENTER.x + radius * Math.sin(radians)),
    y: roundCoordinate(GAUGE_CENTER.y - radius * Math.cos(radians)),
  };
}

/** Start and end angle of one quarter segment, gaps already applied. */
export function segmentAngles(index: number, count = 4): { start: number; end: number } {
  const span = 100 / count;
  return {
    // The first segment has no left gap and the last one no right gap, so the
    // arc keeps its rounded ends at both extremes.
    start: gaugeAngle(index * span) + (index > 0 ? SEGMENT_GAP_DEGREES : 0),
    end: gaugeAngle((index + 1) * span) - (index < count - 1 ? SEGMENT_GAP_DEGREES : 0),
  };
}

/** SVG path of an arc segment between two angles. */
export function arcPath(start: number, end: number, radius = GAUGE_RADIUS): string {
  const from = gaugePoint(start, radius);
  const to = gaugePoint(end, radius);
  return `M${from.x} ${from.y} A${radius} ${radius} 0 0 1 ${to.x} ${to.y}`;
}

/** Percent of the arc where one tick sits (the prototype steps by percent, not degrees). */
export function tickPercent(index: number): number {
  return index * TICK_STEP_PERCENT;
}

/** Angle of one tick; the tenth marks line up with the printed numbers. */
export function tickAngle(index: number): number {
  return gaugeAngle(tickPercent(index));
}

/** Outer radius of one tick; every tenth mark is drawn longer. */
export function tickRadius(index: number): number {
  return index % 10 === 0 ? TICK_MAJOR_RADIUS : TICK_INNER_RADIUS;
}

/** Stroke width of one tick; every tenth mark is drawn heavier. */
export function tickWidth(index: number): number {
  return index % 10 === 0 ? TICK_MAJOR_WIDTH : TICK_WIDTH;
}
