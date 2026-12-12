import type { CSSProperties } from "react";
import { rubric, levels } from "@news-tone/shared";
import type {
  RatedAnalyzeResult,
  WithheldAnalyzeResult,
  JevMetrics,
  Level,
  NoLevelReason,
  Finding,
} from "../../../../../generated/sdk/client";

/** Published level with provenance, or a withheld level with its reason. */
export type AnalyzeResult = RatedAnalyzeResult | WithheldAnalyzeResult;

/** Scale order, taken from the contract's `Level` enum. */
const SCALE_LEVELS: readonly Level[] = ["none", "low", "medium", "high"];

const LEVEL_INDEX: Record<Level, number> = { none: 0, low: 1, medium: 2, high: 3 };

/** Short captions used under the scale on narrow screens. */
const SHORT_LABELS: readonly string[] = ["Не выявл.", "Низкая", "Умерен.", "Высокая"];

/** Segment colour per level, declared as custom properties in `globals.css`. */
const SEGMENT_COLOR: Record<Level, string> = {
  none: "var(--level-none)",
  low: "var(--level-low)",
  medium: "var(--level-medium)",
  high: "var(--level-high)",
};

function techniqueLabel(type: string): string {
  return rubric.techniques[type]?.label ?? type;
}

function levelLabel(level: Level): string {
  return levels[LEVEL_INDEX[level]]?.label ?? level;
}

/**
 * Human-readable explanation for every reason a level was withheld. The
 * browser only renders the server-chosen reason; it never sees provider
 * errors or technical codes.
 */
function noLevelExplanation(reason: NoLevelReason | null): string {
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
    default:
      return "Общий уровень не показан.";
  }
}

/** Score rescaled onto 100 points (`score / 3 * 100`), rounded to whole points. */
function formatScore(score: number): string {
  const bounded = Math.min(3, Math.max(0, score));
  return `${Math.round((bounded / 3) * 100)}`;
}

/**
 * Whole percents per level that still add up to 100. Independent rounding can
 * show 33 / 33 / 33 / 1 or even 101, so the largest remainders take the
 * leftover units (the total is the only thing that changes, never a value).
 */
function toPercentages(distribution: readonly number[]): number[] {
  const scaled = distribution.map((value) => Math.max(0, value) * 100);
  const percents = scaled.map((value) => Math.floor(value));
  let leftover = 100 - percents.reduce((sum, value) => sum + value, 0);
  // The array is built just above, so sorting it in place is contained.
  const byRemainder = scaled
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    // oxlint-disable-next-line unicorn/no-array-sort
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of byRemainder) {
    if (leftover <= 0) break;
    percents[index] = (percents[index] ?? 0) + 1;
    leftover -= 1;
  }
  return percents;
}

/**
 * The four-segment scale. It is purely decorative: the level label, the score,
 * the confidence and the per-segment percents are rendered as plain text
 * elsewhere (or as ordinary text inside the segments), so nothing here is the
 * only carrier of the verdict.
 */
function LevelScale({ level, metrics }: { level: Level; metrics: JevMetrics | null }) {
  const activeIndex = LEVEL_INDEX[level];
  const percents = metrics ? toPercentages(metrics.distribution) : null;
  return (
    <div className="scale-wrap">
      <div className="scale" aria-hidden="true">
        <div className="scale-track">
          {SCALE_LEVELS.map((id, index) => (
            <span
              key={id}
              className={[
                "scale-segment",
                index === activeIndex ? "is-active" : "is-muted",
                percents ? "" : "is-empty",
              ]
                .filter(Boolean)
                .join(" ")}
              style={{ "--segment-color": SEGMENT_COLOR[id] } as CSSProperties}
            >
              {percents ? `${percents[index]}%` : null}
            </span>
          ))}
          {metrics ? (
            <span
              className="scale-marker"
              style={{ left: `${(Math.min(3, Math.max(0, metrics.score)) / 3) * 100}%` }}
            />
          ) : null}
        </div>
        <div className="scale-captions">
          {SCALE_LEVELS.map((id, index) => (
            <span
              key={id}
              className={index === activeIndex ? "scale-caption is-active" : "scale-caption"}
            >
              <span className="scale-caption-full">{levels[index]?.label ?? id}</span>
              <span className="scale-caption-short">{SHORT_LABELS[index]}</span>
            </span>
          ))}
        </div>
      </div>
      {percents ? (
        // The scale itself is decorative; the same numbers stay available to
        // assistive technology as one ordinary sentence. It must live OUTSIDE
        // the aria-hidden wrapper — aria-hidden would swallow it too.
        <p className="sr-only">
          Распределение:{" "}
          {SCALE_LEVELS.map((id, index) => `${levels[index]?.label ?? id} — ${percents[index]}%`)}.
        </p>
      ) : null}
    </div>
  );
}

interface TechniqueTally {
  type: string;
  label: string;
  count: number;
}

/**
 * Confirmed techniques with their confirmed-finding counts. Ordering is by
 * count and then by rubric order; the server publishes no per-finding
 * strength, so chip colour never pretends to encode one.
 */
function tallyTechniques(findings: readonly Finding[]): TechniqueTally[] {
  const rubricOrder = Object.keys(rubric.techniques);
  const counts = new Map<string, number>();
  for (const finding of findings) {
    counts.set(finding.type, (counts.get(finding.type) ?? 0) + 1);
  }
  // The array is built just above, so sorting it in place is contained.
  return (
    [...counts.entries()]
      .map(([type, count]) => ({ type, label: techniqueLabel(type), count }))
      // oxlint-disable-next-line unicorn/no-array-sort
      .sort((a: TechniqueTally, b: TechniqueTally) => {
        if (b.count !== a.count) return b.count - a.count;
        const rank = rubricOrder.indexOf(a.type) - rubricOrder.indexOf(b.type);
        return rank !== 0 ? rank : a.type.localeCompare(b.type);
      })
  );
}

function TechniqueSummary({ findings }: { findings: readonly Finding[] }) {
  if (findings.length === 0) return <p className="no-findings">Приёмы не выявлены</p>;
  const tallies = tallyTechniques(findings);
  const total = findings.length;
  return (
    <div className="techniques">
      <p className="techniques-title">
        Приёмы: <strong>{total}</strong>
      </p>
      <ul className="chips">
        {tallies.map((tally) => (
          <li className="chip" key={tally.type} data-technique={tally.type}>
            <span className="chip-label">{tally.label}</span>
            <span className="chip-count">{tally.count}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function AnalysisResult({ result }: { result: AnalyzeResult }) {
  const findings = result.findings;
  const hasFindings = findings.length > 0;
  // The published metrics exist only for a level from the primary model; the
  // reserve model reports a level alone. Everything numeric is skipped when
  // they are absent, so the same block renders both cases honestly.
  const metrics = result.level !== null ? result.metrics : null;
  // A withheld result gets its own marker so the palette stays grey: only a
  // published level, including "none", carries a colour.
  const levelMark = result.level ?? "withheld";

  return (
    <section className="result" data-level={levelMark} aria-live="polite">
      <h2>Результат разбора</h2>
      {result.level !== null ? (
        <p className="level">
          {"Уровень желтизны: "}
          <strong className="level-name">{levelLabel(result.level)}</strong>
          {metrics ? (
            <>
              <span className="level-score">{formatScore(metrics.score)}</span>
              <span className="level-confidence">
                уверенность Jev {Math.round(metrics.confidence * 100)}%
              </span>
            </>
          ) : null}
          {result.classifier ? (
            <span className="classifier-model">Модель: {result.classifier.model}</span>
          ) : null}
          {result.classifier?.fallback ? (
            <span className="fallback-badge">Резервная модель</span>
          ) : null}
        </p>
      ) : (
        <p className="no-level">{noLevelExplanation(result.reason)}</p>
      )}

      {result.level !== null ? <LevelScale level={result.level} metrics={metrics} /> : null}

      {result.level !== null || hasFindings ? <TechniqueSummary findings={findings} /> : null}

      {hasFindings
        ? findings.map((finding, i) => (
            <article className="finding" key={i}>
              <div>
                <span className="tech">{techniqueLabel(finding.type)}</span>
                <span className="src">{finding.source === "title" ? "Заголовок" : "Текст"}</span>
              </div>
              <blockquote>{finding.quote}</blockquote>
              <p>{finding.explanation}</p>
            </article>
          ))
        : null}

      {result.rejectedFindings.length > 0 ? (
        <p className="rejected-note">
          Отсеяно находок без дословной цитаты: {result.rejectedFindings.length}
        </p>
      ) : null}
    </section>
  );
}
