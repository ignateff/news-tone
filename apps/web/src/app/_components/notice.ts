/** A ref-level rejection the user can act on, kept apart from field issues. */
export interface Notice {
  /** `error` for a refusal of this request, `info` for a temporary outage. */
  tone: "error" | "info";
  message: string;
  detail?: string;
}

const QUOTA_RULES = {
  "ip-cooldown": "С одного адреса — не больше одного разбора в 20 секунд.",
  "ip-daily-limit": "На один адрес — не больше 10 разборов в сутки (обновляется в 00:00 UTC).",
  "daily-budget-exhausted": "Дневной потолок расходов сервиса исчерпан.",
} as const;

export type QuotaCode = keyof typeof QUOTA_RULES;

const QUOTA_CODES = new Set<string>(Object.keys(QUOTA_RULES));

export function isQuotaCode(code: unknown): code is QuotaCode {
  return typeof code === "string" && QUOTA_CODES.has(code);
}

/** Compact human reading of `Retry-After` seconds: 20 с, 15 мин, 2 ч 5 мин. */
function formatRetryAfter(seconds: number): string {
  if (seconds < 90) return `${String(Math.max(1, Math.round(seconds)))} с`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${String(minutes)} мин`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${String(hours)} ч` : `${String(hours)} ч ${String(rest)} мин`;
}

/** `Retry-After` is seconds by contract; anything else is treated as absent. */
export function parseRetryAfter(raw: string | null): number | null {
  if (raw === null || !/^[0-9]+$/.test(raw)) return null;
  const seconds = Number(raw);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}

export function quotaNotice(code: QuotaCode, retryAfter: number | null): Notice {
  return {
    tone: "error",
    message: QUOTA_RULES[code],
    detail:
      retryAfter === null
        ? "Повторите попытку позже."
        : `Следующая попытка возможна через ${formatRetryAfter(retryAfter)}.`,
  };
}

/** Shown when no request reached the models at all: nothing was analysed. */
export function admissionUnavailableNotice(): Notice {
  return {
    tone: "info",
    message: "Проверка квот временно недоступна, поэтому разбор не выполнялся.",
    detail: "Введённый текст сохранён — попробуйте позже. Квота за этот запрос не израсходована.",
  };
}
