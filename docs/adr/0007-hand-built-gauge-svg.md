# The yellowish-tone dial is hand-built SVG, not a chart library

The level card draws the prototype's open circular gauge as plain SVG in `apps/web/src/app/_components/YellowToneGauge.tsx`. The geometry, the marker position and the integer percentages come from a React-free module next to it (`gaugeScale.ts`), which is what the unit tests exercise.

The drawing is small and fixed: one 264° arc split into four segments with a 5.4° gap, a ring of 41 ticks with five printed numbers, and one marker. A charting dependency would have to be configured to reproduce that (open arc, custom segment gaps, ticks that line up with the printed labels, a decorative shape that must stay out of the accessibility tree) and would still ship kilobytes for a single static figure. The prototype is itself hand-built SVG, so keeping the same shape keeps the redesign faithful.

## Considered options

- **Recharts / visx / chart.js** — an extra runtime dependency, and every prototype detail above becomes configuration that is harder to review than the arithmetic it hides.
- **A `conic-gradient` ring in CSS** — cannot express round caps, the tick ring, printed labels inside the arc, or a marker that sits exactly on the arc; it also cannot be verified as geometry in node.
- **An exported image** — no colour tokens, no light/dark scheme, no accessible text.

## Consequences

- All numbers behind the drawing are unit-tested in a node environment with no React, DOM or theme imports: segment angles, arc paths, tick radii, percentage normalisation that always sums to 100.
- The SVG is decorative (`aria-hidden`); the level, the score, the per-level shares and the confidence are ordinary text in the same card, so nothing is carried by colour alone.
- Colours come from the Mantine theme (`--mantine-color-level-*`, `--news-tone-level-*-badge-*`, `--mantine-color-dimmed`) and follow the light and dark schemes without per-scheme rules in the component.
- Changing the dial's proportions means editing the constants in `gaugeScale.ts` and the expectations pinned next to them, not fighting a library's internals.
