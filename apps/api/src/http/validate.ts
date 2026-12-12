type InvalidInputIssueCode =
  | "required"
  | "too_long"
  | "invalid_type"
  | "invalid_json"
  | "invalid_shape";

interface Issue {
  field: "title" | "body" | "request";
  code: InvalidInputIssueCode;
  message: string;
}

export type ErrorCode =
  | "invalid_input"
  | "payload_too_large"
  | "unsupported_media_type"
  | "internal_error"
  | "models_not_configured"
  | "analysis-admission-unavailable"
  | "ip-daily-limit"
  | "ip-cooldown"
  | "daily-budget-exhausted";

export type ErrorIssue =
  | Issue
  | { field: "request"; code: "payload_too_large"; message: string }
  | { field: "request"; code: "unsupported_media_type"; message: string };

export interface ErrorDto {
  code: ErrorCode;
  message: string;
  issues: ErrorIssue[];
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly dto: ErrorDto,
  ) {
    super(dto.code);
    this.name = "HttpError";
  }
}

export function errorDto(code: ErrorCode, message: string, issues: ErrorIssue[] = []): ErrorDto {
  return { code, message, issues };
}

const LIMITS = { title: 400, body: 6000 } as const;

function codePoints(s: string): number {
  return [...s].length;
}

export interface ValidatedInput {
  title: string;
  body: string;
}

/**
 * Validates the parsed JSON value against the contract. Returns either the
 * normalized sample (missing/whitespace-only fields become "") or throws an
 * HttpError with typed issues. Length is checked on the raw string in Unicode
 * code points, before any normalization.
 */
export function validateAnalyzeInput(value: unknown): ValidatedInput {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new HttpError(
      400,
      errorDto("invalid_input", "Некорректный ввод.", [
        {
          field: "request",
          code: "invalid_shape",
          message: "Ожидается объект с полями title и/или body.",
        },
      ]),
    );
  }
  const obj = value as Record<string, unknown>;
  const issues: Issue[] = [];

  for (const key of Object.keys(obj)) {
    if (key !== "title" && key !== "body") {
      issues.push({
        field: "request",
        code: "invalid_shape",
        message: `Неизвестное поле: ${key}.`,
      });
    }
  }

  for (const field of ["title", "body"] as const) {
    const v = obj[field];
    if (v === undefined) continue;
    if (typeof v !== "string") {
      issues.push({ field, code: "invalid_type", message: "Поле должно быть строкой." });
      continue;
    }
    if (codePoints(v) > LIMITS[field]) {
      issues.push({
        field,
        code: "too_long",
        message: `Максимум ${LIMITS[field]} знаков для поля «${field === "title" ? "Заголовок" : "Текст новости"}».`,
      });
    }
  }

  const titleRaw = typeof obj.title === "string" ? obj.title : "";
  const bodyRaw = typeof obj.body === "string" ? obj.body : "";
  const hasTitle = titleRaw.trim().length > 0;
  const hasBody = bodyRaw.trim().length > 0;

  if (!hasTitle && !hasBody && issues.length === 0) {
    issues.push({
      field: "title",
      code: "required",
      message: "Укажите заголовок или текст новости.",
    });
    issues.push({
      field: "body",
      code: "required",
      message: "Укажите заголовок или текст новости.",
    });
  } else if (!hasTitle && !hasBody) {
    // input already has issues (type/length/unknown); still ensure required semantics for absent non-blank?
    // If both effectively empty due to wrong types, type issues already reported.
    if (typeof obj.title !== "string" && typeof obj.title !== "undefined") {
      // already invalid_type
    }
  }

  // Both fields present but whitespace-only -> required on both
  if (!hasTitle && !hasBody && issues.length === 0) {
    // handled above
  }

  if (issues.length) {
    throw new HttpError(400, errorDto("invalid_input", "Некорректный ввод.", issues));
  }

  return {
    title: hasTitle ? titleRaw : "",
    body: hasBody ? bodyRaw : "",
  };
}
