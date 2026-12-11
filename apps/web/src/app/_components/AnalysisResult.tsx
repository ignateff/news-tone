import { rubric, levels } from "@news-tone/shared";
import type { AnalyzeResult, Level } from "../../../../../generated/sdk/client";

const LEVEL_INDEX: Record<Level, number> = { none: 0, low: 1, medium: 2, high: 3 };

function techniqueLabel(type: string): string {
  return rubric.techniques[type]?.label ?? type;
}

function levelLabel(level: Level): string {
  return levels[LEVEL_INDEX[level]]?.label ?? level;
}

function noLevelExplanation(result: AnalyzeResult): string {
  switch (result.status) {
    case "headline-only":
      return "Показан разбор только заголовка. Чтобы показать общий уровень, нужен текст новости.";
    case "unverified":
      return "Общий уровень не показан: недостаточно подтверждённых находок или независимые оценки не совпали.";
    case "missing-classifier":
      return "Общий уровень не показан: классификатор недоступен.";
    case "excluded":
      return "Материал не отнесён к новостям, поэтому общий уровень не показан.";
    default:
      return "Общий уровень не показан.";
  }
}

export function AnalysisResult({ result }: { result: AnalyzeResult }) {
  return (
    <section className="result" aria-live="polite">
      <h2>Результат разбора</h2>
      {result.level !== null ? (
        <p className="level">Уровень желтизны: {levelLabel(result.level)}</p>
      ) : (
        <p className="level no-level">{noLevelExplanation(result)}</p>
      )}

      {result.findings.length === 0 ? (
        <p>Приёмов не выявлено.</p>
      ) : (
        result.findings.map((finding, i) => (
          <article className="finding" key={i}>
            <div>
              <span className="tech">{techniqueLabel(finding.type)}</span>
              <span className="src">{finding.source === "title" ? "Заголовок" : "Текст"}</span>
            </div>
            <blockquote>{finding.quote}</blockquote>
            <p>{finding.explanation}</p>
          </article>
        ))
      )}

      {result.rejectedFindings.length > 0 ? (
        <p className="rejected-note">
          Отсеяно находок без дословной цитаты: {result.rejectedFindings.length}
        </p>
      ) : null}
    </section>
  );
}
