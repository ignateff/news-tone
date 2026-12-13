import "@typespec/http";
import "@typespec/openapi3";

using Http;

@service(#{ title: "News Tone API" })
namespace NewsToneApi;

enum Technique {
  clickbait: "clickbait",
  fear: "fear",
  labels: "labels",
  conspiracy: "conspiracy",
  false_dilemma: "false_dilemma",
  anonymous_experts: "anonymous_experts",
}

enum Level {
  none: "none",
  low: "low",
  medium: "medium",
  high: "high",
}

enum SourceField {
  title: "title",
  body: "body",
}

model Finding {
  type: Technique;
  source: SourceField;
  quote: string;
  explanation: string;
  @doc("Сила отдельной находки: 1 — локальная формулировка; 2 — выраженный приём, заметно меняющий восприятие. Это не уровень желтизны и не вес по рубрике.")
  strength: 1 | 2;
}

model RejectedFinding {
  reason: "invalid_evidence";
}

enum ResultStatus {
  rated: "rated",
  headlineOnly: "headline-only",
  excluded: "excluded",
  unverified: "unverified",
  missingClassifier: "missing-classifier",
}

/** Статус ветки без опубликованного уровня. */
alias WithheldStatus = "headline-only" | "excluded" | "unverified" | "missing-classifier";

@doc("Причина, по которой общий уровень не опубликован. При опубликованном уровне — null.")
enum NoLevelReason {
  evidenceUnavailable: "evidence-unavailable",
  evidenceUnverified: "evidence-unverified",
  outsideScaleSatire: "outside-scale-satire",
  outsideScaleAdvertisement: "outside-scale-advertisement",
  outsideScaleOpinion: "outside-scale-opinion",
  headlineOnly: "headline-only",
  classifierUnavailable: "classifier-unavailable",
  levelMismatch: "level-mismatch",
}

model ClassifierInfo {
  @doc("Модель классификатора, напр. jev-1.14")
  @encodedName("application/json", "model")
  classifierModel: string;
  fallback: boolean;
}

model AnalyzeResultBase {
  findings: Finding[];
  rejectedFindings: RejectedFinding[];
}

@doc("Метрики основного классификатора Jev: уже вычисляются адаптером и публикуются только вместе с уровнем.")
model JevMetrics {
  @doc("Взвешенная оценка подачи по рубрике, от 0 до 3.")
  @minValue(0)
  @maxValue(3)
  score: float64;

  @doc("Вероятности четырёх уровней рубрики по порядку (none, low, medium, high). Каждое значение от 0 до 1, сумма равна 1 с допуском 0.02 — сумму JSON Schema не выражает, её проверяет адаптер.")
  @minItems(4)
  @maxItems(4)
  distribution: float64[];

  @doc("Уверенность классификатора в своей оценке, от 0 до 1.")
  @minValue(0)
  @maxValue(1)
  confidence: float64;
}

@doc("Опубликованный уровень: классификатор и модель обязательны, причины отсутствия уровня нет.")
model RatedAnalyzeResult extends AnalyzeResultBase {
  level: Level;
  status: "rated";
  classifier: ClassifierInfo;
  reason: null;
  @doc("Метрики основного классификатора Jev; null при резервной оценке (fallback: true).")
  metrics: JevMetrics | null;
}

@doc("Уровень не опубликован: уровень и классификатор отсутствуют, причина обязательна.")
model WithheldAnalyzeResult extends AnalyzeResultBase {
  level: null;
  status: WithheldStatus;
  classifier: null;
  reason: NoLevelReason;
}

alias AnalyzeResult = RatedAnalyzeResult | WithheldAnalyzeResult;

model HealthResponse {
  status: "ok";
}

enum IssueField {
  title: "title",
  body: "body",
  request: "request",
}

enum InvalidInputIssueCode {
  required: "required",
  tooLong: "too_long",
  invalidType: "invalid_type",
  invalidJson: "invalid_json",
  invalidShape: "invalid_shape",
}

model InvalidInputIssue {
  field: IssueField;
  code: InvalidInputIssueCode;
  message: string;
}

@doc("400: некорректный ввод полей или формы JSON")
model InvalidInputError {
  @statusCode
  _: 400;
  code: "invalid_input";
  message: string;
  issues: InvalidInputIssue[];
}

model PayloadTooLargeIssue {
  field: "request";
  code: "payload_too_large";
  message: string;
}

@doc("413: сырое тело запроса превышает 48 000 байт")
model PayloadTooLargeError {
  @statusCode
  _: 413;
  code: "payload_too_large";
  message: string;
  issues: PayloadTooLargeIssue[];
}

model UnsupportedMediaTypeIssue {
  field: "request";
  code: "unsupported_media_type";
  message: string;
}

@doc("415: требуется Content-Type application/json")
model UnsupportedMediaTypeError {
  @statusCode
  _: 415;
  code: "unsupported_media_type";
  message: string;
  issues: UnsupportedMediaTypeIssue[];
}

@doc("500: внутренняя ошибка")
model InternalError {
  @statusCode
  _: 500;
  code: "internal_error";
  message: string;
  @maxItems(0)
  issues: InvalidInputIssue[];
}

@doc("503: модели не настроены на сервере")
model ModelsNotConfiguredError {
  @statusCode
  _: 503;
  code: "models_not_configured";
  message: string;
  @maxItems(0)
  issues: InvalidInputIssue[];
}

@doc("503: допуск платных разборов недоступен — конфигурация квот или хранилище счётчиков не годятся. Срок восстановления не обещается.")
model AnalysisAdmissionUnavailableError {
  @statusCode
  _: 503;
  code: "analysis-admission-unavailable";
  message: string;
  @maxItems(0)
  issues: InvalidInputIssue[];
}

@doc("Причина отказа допуска по квоте или дневному потолку расходов.")
enum QuotaErrorCode {
  ipDailyLimit: "ip-daily-limit",
  ipCooldown: "ip-cooldown",
  dailyBudgetExhausted: "daily-budget-exhausted",
}

@doc("429: исчерпана квота IP или дневной потолок расходов. Модели не вызывались.")
model QuotaExceededError {
  @statusCode
  _: 429;
  @doc("Целое положительное число секунд до следующей допустимой попытки (не дата).")
  @header("Retry-After")
  @pattern("^[1-9][0-9]*$")
  retryAfter: string;
  code: QuotaErrorCode;
  message: string;
  @maxItems(0)
  issues: InvalidInputIssue[];
}

@doc("Запрос с обязательным заголовком: хотя бы одна непробельная строка. Сырое тело ≤ 48 000 байт.")
model AnalyzeRequestTitleRequired {
  @maxLength(400)
  @pattern("\\S")
  title: string;
  @maxLength(6000)
  body?: string;
}

@doc("Запрос с обязательным текстом: хотя бы одна непробельная строка. Сырое тело ≤ 48 000 байт.")
model AnalyzeRequestBodyRequired {
  @maxLength(400)
  title?: string;
  @maxLength(6000)
  @pattern("\\S")
  body: string;
}

alias AnalyzeRequest = AnalyzeRequestTitleRequired | AnalyzeRequestBodyRequired;

@route("/api")
interface Api {
  @get
  @route("/health")
  getHealth(): HealthResponse;

  @post
  @route("/analyze")
  analyze(
    @body body: AnalyzeRequest,
  ): AnalyzeResult | InvalidInputError | PayloadTooLargeError | UnsupportedMediaTypeError | QuotaExceededError | InternalError | ModelsNotConfiguredError | AnalysisAdmissionUnavailableError;
}
