/**
 * Детерминированный провайдер для дымового прогона контейнера.
 *
 * Подключается к процессу API через `NODE_OPTIONS=--import=...` и подменяет
 * `globalThis.fetch` ДО того, как `server.ts` создаст адаптеры моделей: адаптеры
 * захватывают ссылку на `fetch` при сборке (`opencode-go.ts`), поэтому подмена
 * обязана произойти раньше.
 *
 * Зачем: дымовой прогон обязан проверять настоящий путь «запрос → резерв
 * бюджета → провайдер → публикация → счётчики SQLite», но не имеет права
 * тратить деньги и зависеть от сети. Поэтому ответы провайдера синтетические,
 * а любой неожиданный адрес приводит к явной ошибке, а не к реальному вызову.
 *
 * Ответы повторяют счастливый путь из контрактных тестов: приём `clickbait` в
 * заголовке, `fear` в теле, классификатор возвращает уровень `medium`.
 *
 * Переменные окружения:
 * - `CONTAINER_PRELOAD_CALL_LOG` — файл, в который дописывается строка на каждый
 *   перехваченный вызов (имя операции), чтобы тест мог проверить отсутствие
 *   транспортных вызовов. Необязателен.
 * - `CONTAINER_PRELOAD_DELAY_MS` — задержка ответа провайдера. Нужна, чтобы
 *   запрос гарантированно оставался в работе в момент остановки контейнера.
 *   Необязательна.
 */

import { appendFileSync } from "node:fs";

const CHAT_PATH = "/openai/v1/chat/completions";
const SYSTEM_PATH = "/systemone/v1/systemone";
/** Уровень `medium`: индекс в `LEVEL_IDS` адаптера. */
const DISTRIBUTION = [0.05, 0.15, 0.7, 0.1];
const REAL_FETCH = globalThis.fetch;

function record(operation) {
  const target = process.env.CONTAINER_PRELOAD_CALL_LOG;
  if (!target) return;
  try {
    appendFileSync(target, `${operation}\n`);
  } catch {
    // Журнал — вспомогательный: его недоступность не должна менять ответ.
  }
}

function upstreamInput(body) {
  const userContent = body?.messages?.[1]?.content;
  if (typeof userContent !== "string") return { title: "", body: "" };
  try {
    const parsed = JSON.parse(userContent);
    return {
      title: typeof parsed?.title === "string" ? parsed.title : "",
      body: typeof parsed?.body === "string" ? parsed.body : "",
    };
  } catch {
    return { title: "", body: "" };
  }
}

/** Находки строятся из присланного текста: цитаты обязаны быть дословными. */
function evidenceContent(input) {
  const findings = [];
  if (input.title !== "") {
    findings.push({
      type: "clickbait",
      source: "title",
      quote: input.title,
      explanation: "Сенсационная подача заголовка.",
      strength: 1,
      headlineMismatch: false,
    });
  }
  if (input.body !== "") {
    findings.push({
      type: "fear",
      source: "body",
      quote: input.body,
      explanation: "Искусственная срочность в тексте.",
      strength: 1,
      headlineMismatch: false,
    });
  }
  return JSON.stringify({ genre: "news", findings });
}

function jsonResponse(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

/** Отвечает с настраиваемой задержкой: тест удерживает запрос в работе. */
async function delayedResponse(payload) {
  const delayMs = Number(process.env.CONTAINER_PRELOAD_DELAY_MS ?? "0");
  if (Number.isFinite(delayMs) && delayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return jsonResponse(payload);
}

globalThis.fetch = async (resource, init) => {
  const url = typeof resource === "string" ? resource : (resource?.url ?? "");
  const rawBody = typeof init?.body === "string" ? init.body : "";
  let parsed;
  try {
    parsed = rawBody === "" ? null : JSON.parse(rawBody);
  } catch {
    parsed = null;
  }

  if (url.endsWith(SYSTEM_PATH)) {
    record("classify");
    return delayedResponse({
      answers: { tone: { score: 0.5, confidence: 0.9, probabilities: DISTRIBUTION } },
    });
  }

  if (url.endsWith(CHAT_PATH)) {
    // Резервный классификатор и поиск доказательств идут на один адрес и
    // различаются только пределом вывода: у резервного он 200 токенов.
    if (typeof parsed?.max_tokens === "number" && parsed.max_tokens <= 200) {
      record("classifyFallback");
      return delayedResponse({ choices: [{ message: { content: '{"level":"medium"}' } }] });
    }
    record("findEvidence");
    return delayedResponse({
      choices: [{ message: { content: evidenceContent(upstreamInput(parsed)) } }],
    });
  }

  throw new Error(`container preload: unexpected provider address`);
};

// Явная проверка на старте: подмена должна быть видна до создания адаптеров.
if (globalThis.fetch === REAL_FETCH) {
  throw new Error("container preload: fetch was not replaced");
}
