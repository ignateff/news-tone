import Fastify from "fastify";
import { analyze, AnalysisUnavailableError } from "./analyze.js";
import type { ModelAdapters } from "./models/index.js";
import {
  analysisUnavailableErrorSchema,
  analyzeResponseSchema,
  healthResponseSchema,
  internalErrorSchema,
  invalidInputErrorSchema,
  modelsNotConfiguredErrorSchema,
  payloadTooLargeErrorSchema,
  unsupportedMediaTypeErrorSchema,
} from "./http/schemas.js";
import { errorDto, HttpError, validateAnalyzeInput } from "./http/validate.js";

export interface BuildAppOptions {
  models: ModelAdapters | null;
}

export function buildApp(opts: BuildAppOptions) {
  const app = Fastify({ logger: false, bodyLimit: 48_000 });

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
          500: internalErrorSchema,
          502: analysisUnavailableErrorSchema,
          503: modelsNotConfiguredErrorSchema,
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

      if (!opts.models) {
        return reply
          .status(503)
          .header("Cache-Control", "no-store")
          .send(errorDto("models_not_configured", "Модели не настроены.", []));
      }

      try {
        const result = await analyze(sample, opts.models);
        return reply.status(200).header("Cache-Control", "no-store").send(result);
      } catch (e) {
        if (e instanceof AnalysisUnavailableError) {
          return reply
            .status(502)
            .header("Cache-Control", "no-store")
            .send(errorDto("analysis_unavailable", "Анализ недоступен.", []));
        }
        throw e;
      }
    },
  );

  // JSON parse failures: Fastify throws 400 with FST_ERR_CTP_INVALID_JSON before handler.
  // The global error handler maps status 400 to invalid_json DTO above.

  return app;
}
