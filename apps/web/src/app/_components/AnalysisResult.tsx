import { rubric, levels } from "@news-tone/shared";
import type {
  RatedAnalyzeResult,
  WithheldAnalyzeResult,
  Level,
  NoLevelReason,
} from "../../../../../generated/sdk/client";

/** Published level with provenance, or a withheld level with its reason. */
export type AnalyzeResult = RatedAnalyzeResult | WithheldAnalyzeResult;

const LEVEL_INDEX: Record<Level, number> = { none: 0, low: 1, medium: 2, high: 3 };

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

export function AnalysisResult({ result }: { result: AnalyzeResult }) {
  const hasFindings = result.findings.length > 0;
  return (
    <section className="result" aria-live="polite">
      <h2>Результат разбора</h2>
      {result.level !== null ? (
        <p className="level">
          Уровень желтизны: {levelLabel(result.level)}
          {result.classifier?.fallback ? (
            <span className="fallback-badge">Резервная модель</span>
          ) : null}
          {result.classifier ? (
            <span className="classifier-model">Модель: {result.classifier.model}</span>
          ) : null}
        </p>
      ) : (
        <p className="no-level">{noLevelExplanation(result.reason)}</p>
      )}

      {hasFindings ? (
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
      ) : result.level === "none" ? (
        <p>Приёмов не выявлено.</p>
      ) : null}

      {result.rejectedFindings.length > 0 ? (
        <p className="rejected-note">
          Отсеяно находок без дословной цитаты: {result.rejectedFindings.length}
        </p>
      ) : null}
    </section>
  );
}
