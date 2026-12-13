import { Badge, Paper, Text, Title } from "@mantine/core";
import { levels, LEVEL_IDS } from "@news-tone/shared";
import { IconCpu, IconFileText } from "@tabler/icons-react";
import type {
  NoLevelReason,
  RatedAnalyzeResult,
  WithheldAnalyzeResult,
  JevMetrics,
  Level,
} from "../../../../../generated/sdk/client";
import {
  displayScore,
  levelIndex,
  noLevelExplanation,
  position,
  toPercentages,
} from "./gaugeScale";
import { FindingCard } from "./FindingCard";
import { YellowToneGauge } from "./YellowToneGauge";
import gaugeClasses from "./YellowToneGauge.module.css";

/** Published level with provenance, or a withheld level with its reason. */
export type AnalyzeResult = RatedAnalyzeResult | WithheldAnalyzeResult;

function levelLabel(level: Level): string {
  return levels[levelIndex(level)]?.label ?? level;
}

/**
 * Provenance of a published level: the confidence of the primary model, or the
 * reserve-model mark when the level came from the fallback classifier, plus the
 * model that produced it. A fallback result publishes no metrics at all, so
 * `metrics` is `null` there and the numeric rows are dropped instead of faked.
 */
function Provenance({
  result,
  metrics,
}: {
  result: RatedAnalyzeResult;
  metrics: JevMetrics | null;
}) {
  return (
    <div className={gaugeClasses.meta}>
      {metrics ? (
        <span data-meta="confidence">
          Уверенность Jev{" "}
          <strong className={gaugeClasses.metaValue}>
            {Math.round(metrics.confidence * 100)}%
          </strong>
        </span>
      ) : result.classifier.fallback ? (
        <Badge size="sm" variant="light" color="gray" data-meta="fallback">
          Резервная модель
        </Badge>
      ) : null}
      <span className={gaugeClasses.metaModel} data-meta="model">
        <IconCpu size={14} stroke={1.8} aria-hidden="true" />
        Модель: {result.classifier.model}
      </span>
    </div>
  );
}

/**
 * The yellowish-tone card of a published level: the dial, the legend with the
 * share of each level and the provenance row.
 *
 * The shares are printed as ordinary text in the legend, so the dial being
 * decorative never costs a reader the numbers; a reserve-model result has no
 * shares at all and renders the legend as bare level names.
 */
function LevelCard({ result }: { result: RatedAnalyzeResult }) {
  // The contract publishes metrics only together with a level from the primary
  // model; an explicit guard keeps a malformed fallback from rendering as one.
  const metrics = result.classifier.fallback ? null : result.metrics;
  const percents = metrics ? toPercentages(metrics.distribution) : null;
  const activeIndex = levelIndex(result.level);

  return (
    <>
      <YellowToneGauge
        level={result.level}
        position={metrics ? position(metrics.score) : 0}
        displayScore={metrics ? displayScore(metrics.score) : 0}
        activeIndex={activeIndex}
        withMetrics={metrics !== null}
      />
      <ul
        className={gaugeClasses.legend}
        aria-label={percents ? "Вероятности уровней" : "Уровни желтизны"}
        data-legend=""
      >
        {LEVEL_IDS.map((id, index) => (
          <li
            key={id}
            className={gaugeClasses.legendItem}
            data-level={id}
            data-active={index === activeIndex ? "true" : undefined}
            data-legend-item={id}
          >
            <span className={gaugeClasses.legendDot} data-level={id} aria-hidden="true" />
            <span>{levelLabel(id)}</span>
            {percents ? (
              // The number stays outside the aria-hidden dial, so a screen
              // reader gets the whole distribution as ordinary text.
              <span className={gaugeClasses.legendShare} data-legend-percent={id}>
                {percents[index]}%
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      <Provenance result={result} metrics={metrics} />
    </>
  );
}

/**
 * The withheld card: no level, no dial and no numbers, only the reason the
 * server chose. The heading of the card stays the same, so the reader sees that
 * the gauge is missing rather than that something else replaced it.
 */
function WithheldCard({ reason }: { reason: NoLevelReason }) {
  return (
    <div className={gaugeClasses.withheld}>
      <IconFileText
        className={gaugeClasses.withheldIcon}
        size={40}
        stroke={1.5}
        aria-hidden="true"
      />
      <Title order={3} className={gaugeClasses.withheldTitle}>
        Без общей оценки
      </Title>
      <Text size="sm" c="dimmed">
        {noLevelExplanation(reason)}
      </Text>
    </div>
  );
}

/**
 * The result of an analysis: the yellowish-tone card in the narrow left column
 * and the findings card in the wide right one. The cards are Mantine `Paper`
 * surfaces — the grid that places them lives in `globals.css`, which is the one
 * stylesheet that can express the prototype's media queries.
 */
export function AnalysisResult({ result }: { result: AnalyzeResult }) {
  const findings = result.findings;
  const hasFindings = findings.length > 0;

  return (
    // A withheld result gets its own marker so colour never stands in for a
    // level: only a published level, including "none", carries one.
    <section className="result" data-level={result.level ?? "withheld"} aria-live="polite">
      <Paper className="meter" data-card={result.level === null ? "withheld" : "meter"}>
        <Title order={2} mb="sm">
          Уровень желтизны
        </Title>
        {result.level === null ? (
          <WithheldCard reason={result.reason} />
        ) : (
          <LevelCard result={result} />
        )}
      </Paper>

      {/*
        The findings card exists where there is something to say: a published
        level always reports its findings (an empty list is an answer), a
        withheld one only repeats what the gauge card above already says.
      */}
      {result.level !== null || hasFindings ? (
        <Paper className="findings" data-card="findings">
          <FindingCard findings={findings} rejectedCount={result.rejectedFindings.length} />
        </Paper>
      ) : null}
    </section>
  );
}
