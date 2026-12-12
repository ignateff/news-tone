"use client";

import { LEVEL_IDS, levels } from "@news-tone/shared";
import type { Level } from "../../../../../generated/sdk/client";
import {
  GAUGE_LABELS,
  GAUGE_LABEL_RADIUS,
  GAUGE_RADIUS,
  GAUGE_STROKE_WIDTH,
  GAUGE_VIEW_BOX,
  TICK_COUNT,
  TICK_OUTER_RADIUS,
  arcPath,
  gaugeAngle,
  gaugePoint,
  type LevelIndex,
  segmentAngles,
  tickAngle,
  tickRadius,
  tickWidth,
} from "./gaugeScale";
import classes from "./YellowToneGauge.module.css";

/** Marker radii, exactly as the prototype draws the dot on the arc. */
const MARKER_RADIUS = 13;
const MARKER_DOT_RADIUS = 4.3;

interface YellowToneGaugeProps {
  /** The published level; also the segment that stays coloured without metrics. */
  level: Level;
  /** Continuous 0–100 position of the marker on the arc, before rounding. */
  position: number;
  /** Whole 0–100 number shown in the middle of the dial. */
  displayScore: number;
  /** Rubric order of the published level (0 = none … 3 = high). */
  activeIndex: LevelIndex;
  /**
   * `false` renders the reserve-model state: the level is published, the
   * metrics are not, so the dial loses its ticks, numbers and marker and keeps
   * only the coloured active segment.
   */
  withMetrics: boolean;
}

/**
 * The yellowish-tone dial from the prototype: an open 264° arc split into the
 * four rubric segments, a ring of ticks with numeric marks, and the rounded
 * score plus the published level inside it.
 *
 * The drawing is decorative — `aria-hidden` on the `<svg>` — because the same
 * facts are printed as text: the level label and score in the readout, and the
 * per-level shares in the legend rendered by `AnalysisResult`. Nothing exists
 * only inside the arc.
 *
 * All geometry comes from `gaugeScale.ts`; this file only places the results,
 * and every colour is a Mantine/theme variable so both schemes work unchanged.
 */
export function YellowToneGauge({
  level,
  position,
  displayScore,
  activeIndex,
  withMetrics,
}: YellowToneGaugeProps) {
  const marker = gaugePoint(gaugeAngle(position), GAUGE_RADIUS);

  return (
    <div className={classes.gauge}>
      <svg className={classes.dial} viewBox={GAUGE_VIEW_BOX} aria-hidden="true" data-gauge="dial">
        <g fill="none" strokeWidth={GAUGE_STROKE_WIDTH} strokeLinecap="round">
          {LEVEL_IDS.map((id, index) => {
            const { start, end } = segmentAngles(index);
            const active = index === activeIndex;
            return (
              <path
                key={id}
                d={arcPath(start, end)}
                data-gauge="segment"
                data-level={id}
                data-active={active ? "true" : undefined}
                // Without metrics only the published level is known, so the
                // other three segments recede to the neutral border colour.
                stroke={
                  withMetrics || active
                    ? `var(--mantine-color-level-${id}-6)`
                    : "var(--mantine-color-default-border)"
                }
              />
            );
          })}
        </g>
        {withMetrics ? (
          <>
            <g className={classes.ticks} data-gauge="ticks">
              {Array.from({ length: TICK_COUNT }, (_, index) => {
                const angle = tickAngle(index);
                const outer = gaugePoint(angle, TICK_OUTER_RADIUS);
                const inner = gaugePoint(angle, tickRadius(index));
                return (
                  <path
                    key={index}
                    d={`M${outer.x} ${outer.y}L${inner.x} ${inner.y}`}
                    strokeWidth={tickWidth(index)}
                  />
                );
              })}
            </g>
            {GAUGE_LABELS.map((value) => {
              const point = gaugePoint(gaugeAngle(value), GAUGE_LABEL_RADIUS);
              return (
                <text key={value} x={point.x} y={point.y}>
                  {value}
                </text>
              );
            })}
            <g data-gauge="marker" transform={`translate(${marker.x} ${marker.y})`}>
              <circle r={MARKER_RADIUS} className={classes.markerRing} />
              <circle r={MARKER_DOT_RADIUS} className={classes.markerDot} />
            </g>
          </>
        ) : null}
      </svg>
      <div className={classes.readout} data-with-score={withMetrics ? "true" : "false"}>
        {withMetrics ? (
          <div className={classes.score} data-gauge="score">
            {displayScore}
          </div>
        ) : null}
        <span className={classes.verdict} data-level={level} data-gauge="verdict">
          {levels[activeIndex]?.label ?? level}
        </span>
      </div>
    </div>
  );
}
