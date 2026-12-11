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

model ClassifierInfo {
  @doc("Модель классификатора, напр. jev-1.14")
  @encodedName("application/json", "model")
  classifierModel: string;
  fallback: boolean;
}

model AnalyzeResult {
  findings: Finding[];
  rejectedFindings: RejectedFinding[];
  level: Level | null;
  status: ResultStatus;
  classifier: ClassifierInfo | null;
}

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

@doc("502: анализ недоступен (отказ или битый ответ модели)")
model AnalysisUnavailableError {
  @statusCode
  _: 502;
  code: "analysis_unavailable";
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
  ): AnalyzeResult | InvalidInputError | PayloadTooLargeError | UnsupportedMediaTypeError | InternalError | AnalysisUnavailableError | ModelsNotConfiguredError;
}
