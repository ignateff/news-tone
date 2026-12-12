import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { analyze } from "./analyze.js";
import { parseAdmissionConfig, type AdmissionConfig } from "./admission/config.js";
import { isTrustedProxyAddress, quotaKeyForIp, resolveClientIp } from "./admission/client-ip.js";
import {
  openSqliteAdmission,
  type AdmissionFailure,
  type SqliteAdmission,
} from "./admission/sqlite-admission.js";
import {
  minimumReserveMicroUsd,
  OPENCODE_GO_COST_PROFILE,
  type OperationCostProfile,
} from "./models/cost-profile.js";
import type { ModelAdapters } from "./models/index.js";
import { OPENCODE_GO_OPERATIONS } from "./models/opencode-go.js";
import {
  analyzeResponseSchema,
  healthResponseSchema,
  internalErrorSchema,
  invalidInputErrorSchema,
  payloadTooLargeErrorSchema,
  quotaExceededErrorSchema,
  serviceUnavailableErrorSchema,
  unsupportedMediaTypeErrorSchema,
} from "./http/schemas.js";
import { errorDto, HttpError, validateAnalyzeInput } from "./http/validate.js";
import { registerWebProxy } from "./http/web-proxy.js";

/** Reads the admission diagnostics decorated onto an app built by `buildApp`. */
export function admissionDiagnosticsOf(app: FastifyInstance): AdmissionDiagnostics {
  return (
    app as FastifyInstance & { admissionDiagnostics: () => AdmissionDiagnostics }
  ).admissionDiagnostics();
}

/** Cancellation handle for one request: one signal plus its listener cleanup. */
interface Cancellation {
  readonly signal: AbortSignal;
  cleanup(): void;
}

/**
 * Builds the cancellation handle for a request. The default derives it from the
 * unfinished response (a client disconnect); tests inject a controlled source to
 * prove both orderings of cancellation against the admission COMMIT.
 */
type CancellationSource = (
  request: Parameters<typeof responseCloseSignal>[0],
  reply: Parameters<typeof responseCloseSignal>[1],
) => Cancellation;

export interface BuildAppOptions {
  models: ModelAdapters | null;
  /** Process environment; defaults to `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Millisecond clock for the admission gate; defaults to `Date.now`. */
  clock?: () => number;
  /** Cost table backing the minimum reserve; defaults to the OpenCode Go profile. */
  costProfile?: OperationCostProfile;
  /** Per-request cancellation source; defaults to the response-close signal. */
  cancellation?: CancellationSource;
  /**
   * Loopback port of the internal Next.js server. Set only by a container run:
   * it turns Fastify into the single public entry point that also serves the
   * website. Left undefined, the API only answers its own routes.
   */
  webProxyPort?: number;
  /**
   * Idle keep-alive timeout of the public socket, in milliseconds. Fastify's
   * 72-second default outlives any sane stop budget: a connection whose response
   * finishes just after the stop signal becomes idle only after the close scan,
   * so nothing reaps it and the stop waits out the default. The container sets a
   * bounded value so a deploy never waits that long.
   */
  keepAliveTimeoutMs?: number;
}

/** Internal admission diagnostics, exposed for tests and operational logging. */
export interface AdmissionDiagnostics {
  readonly mode: AdmissionConfig["mode"];
  readonly configIssue: string | null;
  readonly lastFailure: AdmissionFailure | null;
}

const ADMISSION_UNAVAILABLE_MESSAGE =
  "Разбор временно недоступен. Попробуйте позже или сообщите администратору.";

const QUOTA_MESSAGES = {
  "ip-daily-limit": "Исчерпан дневной лимит разборов для этого адреса.",
  "ip-cooldown": "Слишком частая отправка. Подождите немного и повторите.",
  "daily-budget-exhausted": "Дневной лимит сервиса исчерпан. Попробуйте завтра.",
} as const;

/**
 * The gate cannot decide whether this request may be billed, so it is refused
 * before any model call. The body stays generic on purpose: no environment
 * variables, filesystem paths, SQLite codes or recovery promises.
 */
function sendAdmissionUnavailable(reply: FastifyReply) {
  return reply
    .status(503)
    .header("Cache-Control", "no-store")
    .send(errorDto("analysis-admission-unavailable", ADMISSION_UNAVAILABLE_MESSAGE));
}

/**
 * AbortSignal that fires when the unfinished response closes (client
 * disconnect). `reply.raw` emits `close` on disconnect and after a normal
 * send, so the listener is removed once the handler settles. An already
 * closed/destroyed/writable-ended response yields an already-aborted signal
 * (inject() never gets here with a live socket).
 */
function responseCloseSignal(
  request: { raw: NodeJS.ReadableStream & { complete?: boolean } },
  reply: { raw: NodeJS.WritableStream & { writableEnded?: boolean; destroyed?: boolean } },
): { signal: AbortSignal; cleanup: () => void } {
  const raw = reply.raw;
  const controller = new AbortController();
  // `request.raw.complete` only means the request body was read, not that the
  // socket is gone; only response-side state proves a disconnect.
  if (raw.writableEnded === true || raw.destroyed === true) {
    controller.abort();
    return { signal: controller.signal, cleanup: () => {} };
  }
  const onClose = () => controller.abort();
  raw.once?.("close", onClose);
  return {
    signal: controller.signal,
    cleanup: () => raw.removeListener?.("close", onClose),
  };
}

export function buildApp(opts: BuildAppOptions) {
  const env = opts.env ?? process.env;
  const clock = opts.clock ?? Date.now;
  const costProfile = opts.costProfile ?? OPENCODE_GO_COST_PROFILE;
  // The adapter set declares the paid operations it can run on the wire; the
  // reserve is only usable when the cost profile prices exactly that set, so a
  // drifted endpoint, model or attempt cap closes the gate instead of
  // under-reserving. The production default is the full OpenCode Go set.
  const operations = opts.models === null ? OPENCODE_GO_OPERATIONS : opts.models.operations;
  const minimumReserve = minimumReserveMicroUsd(costProfile, operations);
  const config = parseAdmissionConfig(env, minimumReserve);
  const trustedProxies = config.mode === "enabled" ? config.trustedProxies : [];
  const opened =
    config.mode === "enabled"
      ? openSqliteAdmission({
          path: config.sqlitePath,
          dailyBudgetMicroUsd: config.dailyBudgetMicroUsd,
        })
      : null;
  const admission: SqliteAdmission | null = opened !== null && opened.ok ? opened.admission : null;
  const openFailure: AdmissionFailure | null =
    opened !== null && !opened.ok ? opened.failure : null;
  const configIssue =
    config.mode === "unavailable"
      ? config.issue
      : openFailure !== null
        ? `${openFailure.phase}:${openFailure.code}`
        : null;

  const app = Fastify({
    logger: false,
    bodyLimit: 48_000,
    ...(opts.keepAliveTimeoutMs === undefined ? {} : { keepAliveTimeout: opts.keepAliveTimeoutMs }),
    // Forwarded headers are resolved by Fastify's own right-to-left walk, and
    // only for hops this deployment declared as trusted proxies.
    trustProxy:
      trustedProxies.length > 0
        ? (address: string) => isTrustedProxyAddress(address, trustedProxies)
        : false,
  });

  app.decorate("admissionDiagnostics", (): AdmissionDiagnostics => ({
    mode: config.mode,
    configIssue,
    lastFailure: admission?.lastFailure() ?? openFailure,
  }));

  // One connection per process, closed with the app: reopening per request
  // would defeat the counters and hide a broken volume.
  app.addHook("onClose", async () => {
    admission?.close();
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof HttpError) {
      return reply.status(error.status).header("Cache-Control", "no-store").send(error.dto);
    }
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status === 413) {
      return reply
        .status(413)
        .header("Cache-Control", "no-store")
        .send(
          errorDto("payload_too_large", "Запрос слишком большой.", [
            {
              field: "request",
              code: "payload_too_large",
              message: "Тело запроса превышает 48 000 байт.",
            },
          ]),
        );
    }
    if (status === 415) {
      return reply
        .status(415)
        .header("Cache-Control", "no-store")
        .send(
          errorDto("unsupported_media_type", "Поддерживается только JSON.", [
            {
              field: "request",
              code: "unsupported_media_type",
              message: "Ожидается Content-Type: application/json.",
            },
          ]),
        );
    }
    if (status === 400) {
      // JSON parse errors (FST_ERR_CTP_INVALID_MEDIA_TYPE handled above; SyntaxError here)
      return reply
        .status(400)
        .header("Cache-Control", "no-store")
        .send(
          errorDto("invalid_input", "Некорректный ввод.", [
            { field: "request", code: "invalid_json", message: "Некорректный JSON." },
          ]),
        );
    }
    app.log.error({ err: error }, "unhandled error");
    return reply
      .status(500)
      .header("Cache-Control", "no-store")
      .send(errorDto("internal_error", "Внутренняя ошибка.", []));
  });

  app.get("/api/health", { schema: { response: { 200: healthResponseSchema } } }, async () => {
    return { status: "ok" };
  });

  app.post(
    "/api/analyze",
    {
      schema: {
        response: {
          200: analyzeResponseSchema,
          400: invalidInputErrorSchema,
          413: payloadTooLargeErrorSchema,
          415: unsupportedMediaTypeErrorSchema,
          429: quotaExceededErrorSchema,
          500: internalErrorSchema,
          503: serviceUnavailableErrorSchema,
        },
      },
      // Fastify default JSON parser already enforces bodyLimit 48_000 and throws 413.
      // We validate the parsed value ourselves so error issues are typed per-field.
    },
    async (request, reply) => {
      // Content-Type check: must be application/json (parameters allowed).
      const ct = request.headers["content-type"] ?? "";
      const media = ct.split(";")[0]?.trim().toLowerCase();
      if (media !== "application/json") {
        const err = new HttpError(
          415,
          errorDto("unsupported_media_type", "Поддерживается только JSON.", [
            {
              field: "request",
              code: "unsupported_media_type",
              message: "Ожидается Content-Type: application/json.",
            },
          ]),
        );
        return reply.status(415).header("Cache-Control", "no-store").send(err.dto);
      }

      let sample;
      try {
        sample = validateAnalyzeInput(request.body);
      } catch (e) {
        if (e instanceof HttpError) {
          // validateAnalyzeInput only throws 400 invalid_input; the cast keeps
          // Fastify's closed response-status union (from the route schema) happy.
          return reply
            .status(e.status as 400)
            .header("Cache-Control", "no-store")
            .send(e.dto);
        }
        throw e;
      }

      // Cancellation is observed before the gate decides, so a client that is
      // already gone cannot charge another client's quota. Cancellation inside
      // the gate rolls its transaction back, so the reserve is only ever spent
      // on work this server will actually attempt.
      const cancellation = (opts.cancellation ?? responseCloseSignal)(request, reply);
      try {
        if (cancellation.signal.aborted) {
          // Nothing was written and nothing is billed; the client is gone, so
          // the body is never delivered.
          return sendAdmissionUnavailable(reply);
        }

        // Report an unavailable gate before missing models; do not charge when
        // the gate is usable but there are no models to call.
        if (config.mode === "unavailable" || (config.mode === "enabled" && admission === null)) {
          return sendAdmissionUnavailable(reply);
        }
        if (!opts.models) {
          return reply
            .status(503)
            .header("Cache-Control", "no-store")
            .send(errorDto("models_not_configured", "Модели не настроены.", []));
        }

        // Single admission gate: runs after validation (a malformed request is
        // never billed against a quota) and strictly before any paid model call.
        // A disabled gate exists only in development; every other state either
        // admits, refuses with a typed 429, or fails closed with a typed 503.
        if (config.mode === "enabled" && admission !== null) {
          const client = resolveClientIp(
            { socket: request.socket.remoteAddress, request: request.ip },
            trustedProxies,
          );
          if (!client.ok) return sendAdmissionUnavailable(reply);
          const decision = admission.decide({
            ipKey: quotaKeyForIp(client.ip, config.ipHashKey),
            reserveMicroUsd: config.reserveMicroUsd,
            clock,
            signal: cancellation.signal,
          });
          // A cancellation is not a failure and not a refusal: the gate rolled
          // back, so this request consumed nothing and the address keeps its
          // quota and cooldown state.
          if (decision.outcome === "cancelled") return sendAdmissionUnavailable(reply);
          if (decision.outcome === "unavailable") return sendAdmissionUnavailable(reply);
          if (decision.outcome === "rejected") {
            return reply
              .status(429)
              .header("Cache-Control", "no-store")
              .header("Retry-After", String(decision.retryAfterSeconds))
              .send(errorDto(decision.code, QUOTA_MESSAGES[decision.code], []));
          }
        }

        // Past a commit the reserve is irreversible, so a cancellation seen here
        // must not start the paid work it was meant to pay for.
        if (cancellation.signal.aborted) return sendAdmissionUnavailable(reply);

        // Model failures inside analyze() become a typed 200 without a level;
        // only unexpected pipeline failures reach the 500 handler. The same
        // signal aborts in-flight model operations, so a disconnected client
        // never triggers paid fallback work.
        const result = await analyze(sample, opts.models, { signal: cancellation.signal });
        return reply.status(200).header("Cache-Control", "no-store").send(result);
      } finally {
        cancellation.cleanup();
      }
    },
  );

  // JSON parse failures: Fastify throws 400 with FST_ERR_CTP_INVALID_JSON before handler.
  // The global error handler maps status 400 to invalid_json DTO above.

  // The website branch is opt-in: the same build also runs as an API-only
  // process in development and in the tests, where non-API paths stay 404.
  if (opts.webProxyPort !== undefined) {
    registerWebProxy(app, { port: opts.webProxyPort });
  }

  return app;
}
