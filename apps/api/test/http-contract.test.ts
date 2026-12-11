import { readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { buildApp } from "../src/app.js";
import type { ModelAdapters } from "../src/models/index.js";

const openapi = parse(
  readFileSync(new URL("../../../generated/openapi/openapi.yaml", import.meta.url), "utf8"),
);
const schemas = openapi.components.schemas as Record<string, any>;

const rewrittenSchemas = JSON.parse(
  JSON.stringify(schemas).replaceAll("#/components/schemas/", "#/$defs/"),
) as Record<string, unknown>;

function makeValidator(rootName: string): any {
  const doc = { $id: "root", $defs: rewrittenSchemas, $ref: `#/$defs/${rootName}` };
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  return ajv.compile(doc as any);
}

/**
 * Validates an actual Fastify response against the matching OpenAPI operation
 * response: the status must be declared for that operation, the media type must
 * be application/json, and the body must satisfy the referenced component schema.
 * This is the drift guard between TypeSpec/OpenAPI and the live routes — the
 * Fastify response schemas are not used as the reference here.
 */
function expectMatchesOperationResponse(
  res: { statusCode: number; headers: Record<string, unknown>; json(): unknown },
  path: string,
  method: "get" | "post",
) {
  const operation = (openapi.paths as Record<string, any>)[path]?.[method];
  expect(operation, `${method} ${path} declared in OpenAPI`).toBeDefined();
  const declared = operation.responses[String(res.statusCode)];
  expect(
    declared,
    `${method} ${path} declares HTTP ${res.statusCode} (declared: ${Object.keys(operation.responses).join(", ")})`,
  ).toBeDefined();
  const [mediaType = ""] = String(res.headers["content-type"] ?? "").split(";", 1);
  expect(mediaType.trim().toLowerCase()).toBe("application/json");
  const ref: string = declared.content["application/json"].schema.$ref;
  const component = ref.replace("#/components/schemas/", "");
  const body = res.json();
  const validate = makeValidator(component);
  const valid = validate(body);
  expect
    .soft(valid, `body validates against ${component}: ${JSON.stringify(validate.errors)}`)
    .toBe(true);
  return body as any;
}

const TITLE = "ШОК: цены рухнули";
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function runAnalyze(models: ModelAdapters) {
  const app = buildApp({ models });
  const res = await app.inject({
    method: "POST",
    url: "/api/analyze",
    payload: {
      title: "ШОК: цены рухнули",
      body: "Цены рухнули на один процент, и власти срочно бегите покупать запасы, сообщили чиновники.",
    },
  });
  await app.close();
  return res.json();
}
const BODY =
  "Цены рухнули на один процент, и власти срочно бегите покупать запасы, сообщили чиновники.";

function fakeModels(overrides: Partial<ModelAdapters> = {}): ModelAdapters {
  return {
    findEvidence: vi.fn(async () => ({
      genre: "news",
      findings: [
        {
          type: "clickbait",
          source: "title",
          quote: TITLE,
          explanation: "Сенсационная подача заголовка.",
          strength: 1,
          headlineMismatch: false,
        },
        {
          type: "fear",
          source: "body",
          quote: "срочно бегите покупать",
          explanation: "Искусственная срочность.",
          strength: 1,
          headlineMismatch: false,
        },
      ],
    })),
    classify: vi.fn(async () => ({
      level: 2,
      score: 0.5,
      confidence: 0.9,
      distribution: [0.05, 0.15, 0.7, 0.1],
    })),
    ...overrides,
  };
}

describe("GET /api/health", () => {
  it("responds ok without models", async () => {
    const app = buildApp({ models: null });
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(expectMatchesOperationResponse(res, "/api/health", "get")).toEqual({ status: "ok" });
    await app.close();
  });
});

describe("POST /api/analyze — unhappy paths", () => {
  it("empty object -> 400 with title+body required", async () => {
    const models = fakeModels();
    const app = buildApp({ models });
    const res = await app.inject({ method: "POST", url: "/api/analyze", payload: {} });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.code).toBe("invalid_input");
    expect(body.issues.map((i: any) => i.field).toSorted()).toEqual(["body", "title"]);
    expect(body.issues.every((i: any) => i.code === "required")).toBe(true);
    expect(models.findEvidence).not.toHaveBeenCalled();
    expect(expectMatchesOperationResponse(res, "/api/analyze", "post")).toEqual(body);
    expect(res.headers["cache-control"]).toBe("no-store");
    await app.close();
  });

  it("whitespace-only -> 400 required both fields", async () => {
    const app = buildApp({ models: fakeModels() });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: "   ", body: "\n\t " },
    });
    expect(res.statusCode).toBe(400);
    expect(
      expectMatchesOperationResponse(res, "/api/analyze", "post")
        .issues.map((i: any) => i.field)
        .toSorted(),
    ).toEqual(["body", "title"]);
    await app.close();
  });

  it("wrong types -> 400 invalid_type, models not called", async () => {
    const models = fakeModels();
    const app = buildApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: 123, body: "x" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().issues).toContainEqual(
      expect.objectContaining({ field: "title", code: "invalid_type" }),
    );
    expect(models.findEvidence).not.toHaveBeenCalled();
    expectMatchesOperationResponse(res, "/api/analyze", "post");
    await app.close();
  });

  it("null body -> 400 invalid_type", async () => {
    const app = buildApp({ models: fakeModels() });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: "ok", body: null },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().issues).toContainEqual(
      expect.objectContaining({ field: "body", code: "invalid_type" }),
    );
    expectMatchesOperationResponse(res, "/api/analyze", "post");
    await app.close();
  });

  it("array and null top-level -> 400 invalid_shape", async () => {
    const app = buildApp({ models: fakeModels() });
    for (const payload of [[], null]) {
      const res = await app.inject({
        method: "POST",
        url: "/api/analyze",
        headers: { "content-type": "application/json" },
        payload: JSON.stringify(payload),
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe("invalid_input");
      expectMatchesOperationResponse(res, "/api/analyze", "post");
    }
    await app.close();
  });

  it("unknown field -> 400 request/invalid_shape", async () => {
    const app = buildApp({ models: fakeModels() });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: "x", extra: 1 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().issues).toContainEqual(
      expect.objectContaining({ field: "request", code: "invalid_shape" }),
    );
    expectMatchesOperationResponse(res, "/api/analyze", "post");
    await app.close();
  });

  it("invalid JSON -> 400 invalid_json", async () => {
    const app = buildApp({ models: fakeModels() });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      headers: { "content-type": "application/json" },
      payload: "{not json",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().issues).toContainEqual(expect.objectContaining({ code: "invalid_json" }));
    expectMatchesOperationResponse(res, "/api/analyze", "post");
    await app.close();
  });

  it("non-JSON content type -> 415", async () => {
    const app = buildApp({ models: fakeModels() });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      headers: { "content-type": "text/plain" },
      payload: JSON.stringify({ title: "x" }),
    });
    expect(res.statusCode).toBe(415);
    expect(res.json().code).toBe("unsupported_media_type");
    expect(expectMatchesOperationResponse(res, "/api/analyze", "post")).toEqual({
      code: "unsupported_media_type",
      message: "Поддерживается только JSON.",
      issues: [
        {
          field: "request",
          code: "unsupported_media_type",
          message: "Ожидается Content-Type: application/json.",
        },
      ],
    });
    expect(res.headers["cache-control"]).toBe("no-store");
    await app.close();
  });

  it("title 400 ok, 401 too_long (incl non-BMP code points)", async () => {
    const app = buildApp({ models: fakeModels() });
    const ok = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: "а".repeat(400) },
    });
    expect(ok.statusCode).toBe(200);
    const tooLong = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: "а".repeat(401) },
    });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json().issues).toContainEqual(
      expect.objectContaining({ field: "title", code: "too_long" }),
    );
    expectMatchesOperationResponse(tooLong, "/api/analyze", "post");
    // 201 emoji = 402 UTF-16 units but 201 code points -> acceptable for title? limit 400 code points so ok
    const emojiOk = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: "😀".repeat(300) },
    });
    expect(emojiOk.statusCode).toBe(200);
    const emojiLong = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: "😀".repeat(401) },
    });
    expect(emojiLong.statusCode).toBe(400);
    await app.close();
  });

  it("body 6000 ok, 6001 too_long", async () => {
    const app = buildApp({ models: fakeModels() });
    const ok = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { body: "а".repeat(6000) },
    });
    expect(ok.statusCode).toBe(200);
    const tooLong = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { body: "а".repeat(6001) },
    });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json().issues).toContainEqual(
      expect.objectContaining({ field: "body", code: "too_long" }),
    );
    expectMatchesOperationResponse(tooLong, "/api/analyze", "post");
    await app.close();
  });

  it("payload at 48_000 bytes passes, 48_001 -> 413", async () => {
    const models = fakeModels();
    const app = buildApp({ models });
    // Build a valid JSON payload padded with whitespace inside body string? Body limit is 6000 chars,
    // so pad with JSON whitespace between tokens to reach exact byte length while staying valid.
    const core = JSON.stringify({ title: "x", body: "y" });
    const pad = 48_000 - Buffer.byteLength(core);
    const exact = core.slice(0, -1) + " ".repeat(pad) + core.slice(-1);
    expect(Buffer.byteLength(exact)).toBe(48_000);
    const ok = await app.inject({
      method: "POST",
      url: "/api/analyze",
      headers: { "content-type": "application/json" },
      payload: exact,
    });
    expect(ok.statusCode).toBe(200);
    const over = exact + " ";
    expect(Buffer.byteLength(over)).toBe(48_001);
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      headers: { "content-type": "application/json" },
      payload: over,
    });
    expect(res.statusCode).toBe(413);
    expect(res.json().code).toBe("payload_too_large");
    expect(expectMatchesOperationResponse(res, "/api/analyze", "post")).toEqual({
      code: "payload_too_large",
      message: "Запрос слишком большой.",
      issues: [
        {
          field: "request",
          code: "payload_too_large",
          message: "Тело запроса превышает 48 000 байт.",
        },
      ],
    });
    expect(res.headers["cache-control"]).toBe("no-store");
    // Exactly one model call: the valid 48 000-byte request. The 48 001-byte
    // request must not reach the models.
    expect(models.findEvidence).toHaveBeenCalledTimes(1);
    await app.close();
  });
});

describe("POST /api/analyze — happy paths & status logic", () => {
  it("both fields rated with findings, level medium, classifier info, Cache-Control no-store", async () => {
    const app = buildApp({ models: fakeModels() });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(body.status).toBe("rated");
    expect(body.level).toBe("medium");
    expect(body.classifier).toEqual({ model: "jev-1.14", fallback: false });
    expect(body.findings).toHaveLength(2);
    expect(body.findings[0]).toEqual(
      expect.objectContaining({ type: "clickbait", source: "title", quote: TITLE }),
    );
    await app.close();
  });

  it("only body rated", async () => {
    const models = fakeModels({
      findEvidence: vi.fn(async () => ({
        genre: "news",
        findings: [
          {
            type: "fear",
            source: "body",
            quote: "срочно бегите покупать",
            explanation: "x",
            strength: 1,
            headlineMismatch: false,
          },
          {
            type: "labels",
            source: "body",
            quote: "Цены рухнули",
            explanation: "y",
            strength: 1,
            headlineMismatch: false,
          },
        ],
      })),
    });
    const app = buildApp({ models });
    const res = await app.inject({ method: "POST", url: "/api/analyze", payload: { body: BODY } });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("rated");
    expectMatchesOperationResponse(res, "/api/analyze", "post");
    await app.close();
  });

  it("only title -> headline-only, Jev not called, no level", async () => {
    const models = fakeModels();
    const app = buildApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe("headline-only");
    expect(body.level).toBeNull();
    expect(body.classifier).toBeNull();
    expect(body.findings.length).toBeGreaterThan(0);
    expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(models.classify).not.toHaveBeenCalled();
    await app.close();
  });

  it("title + whitespace body -> headline-only", async () => {
    const models = fakeModels();
    const app = buildApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: "   " },
    });
    expect(res.json().status).toBe("headline-only");
    expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(models.classify).not.toHaveBeenCalled();
    await app.close();
  });

  it("none with no findings when classifier agrees 0", async () => {
    const models = fakeModels({
      findEvidence: vi.fn(async () => ({ genre: "news", findings: [] })),
      classify: vi.fn(async () => ({
        level: 0,
        score: 0.1,
        confidence: 0.9,
        distribution: [0.9, 0.05, 0.03, 0.02],
      })),
    });
    const app = buildApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: "Спокойно", body: "Обычный текст новости без приёмов." },
    });
    const body = res.json();
    expect(body.status).toBe("rated");
    expect(body.level).toBe("none");
    expectMatchesOperationResponse(res, "/api/analyze", "post");
    await app.close();
  });

  it("non-verbatim quote rejected next to valid one", async () => {
    const models = fakeModels({
      findEvidence: vi.fn(async () => ({
        genre: "news",
        findings: [
          {
            type: "clickbait",
            source: "title",
            quote: TITLE,
            explanation: "ок",
            strength: 1,
            headlineMismatch: false,
          },
          {
            type: "fear",
            source: "body",
            quote: "этой цитаты нет",
            explanation: "плохо",
            strength: 2,
            headlineMismatch: false,
          },
        ],
      })),
      classify: vi.fn(async () => ({
        level: 1,
        score: 0.4,
        confidence: 0.8,
        distribution: [0.1, 0.8, 0.05, 0.05],
      })),
    });
    const app = buildApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    const body = res.json();
    expect(body.findings).toHaveLength(1);
    expect(body.rejectedFindings).toEqual([{ reason: "invalid_evidence" }]);
    expect(body.status).toBe("rated");
    expect(body.level).toBe("low");
    expectMatchesOperationResponse(res, "/api/analyze", "post");
    await app.close();
  });

  it("all rejected -> unverified without level", async () => {
    const models = fakeModels({
      findEvidence: vi.fn(async () => ({
        genre: "news",
        findings: [
          {
            type: "fear",
            source: "body",
            quote: "нет такой цитаты",
            explanation: "x",
            strength: 2,
            headlineMismatch: false,
          },
        ],
      })),
      classify: vi.fn(async () => ({
        level: 0,
        score: 0.1,
        confidence: 0.9,
        distribution: [0.9, 0.05, 0.03, 0.02],
      })),
    });
    const app = buildApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    const body = res.json();
    expect(body.status).toBe("unverified");
    expect(body.level).toBeNull();
    expect(body.findings).toHaveLength(0);
    expect(body.rejectedFindings).toHaveLength(1);
    expectMatchesOperationResponse(res, "/api/analyze", "post");
    await app.close();
  });

  it("classifier disagreement -> unverified without level", async () => {
    const models = fakeModels({
      classify: vi.fn(async () => ({
        level: 3,
        score: 0.9,
        confidence: 0.9,
        distribution: [0.02, 0.03, 0.05, 0.9],
      })),
    });
    const app = buildApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    const body = res.json();
    expect(body.status).toBe("unverified");
    expect(body.level).toBeNull();
    expect(body.findings.length).toBeGreaterThan(0);
    expectMatchesOperationResponse(res, "/api/analyze", "post");
    await app.close();
  });

  it("Jev failure with good Qwen -> findings with missing-classifier, no level", async () => {
    const models = fakeModels({
      classify: vi.fn(async () => {
        throw new Error("provider down secret-token-xyz");
      }),
    });
    const app = buildApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe("missing-classifier");
    expect(body.level).toBeNull();
    expect(body.findings.length).toBeGreaterThan(0);
    expect(JSON.stringify(body)).not.toContain("secret-token-xyz");
    expectMatchesOperationResponse(res, "/api/analyze", "post");
    await app.close();
  });

  it("Qwen failure even when Jev succeeds -> 502 without provider text", async () => {
    const models = fakeModels({
      findEvidence: vi.fn(async () => {
        throw new Error("Qwen exploded with key abc");
      }),
    });
    const app = buildApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    expect(res.statusCode).toBe(502);
    expect(expectMatchesOperationResponse(res, "/api/analyze", "post")).toEqual({
      code: "analysis_unavailable",
      message: "Анализ недоступен.",
      issues: [],
    });
    expect(JSON.stringify(res.json())).not.toContain("abc");
    await app.close();
  });

  it("unexpected pipeline failure -> 500 internal_error without internals", async () => {
    // assessEvidence treats a hostile `findings` iterable as an internal
    // failure (Array.isArray is false, but iterating throws on access via a
    // crafted getter is not possible here) — instead classification with a
    // throwing level getter drives the 500 path through analyze().
    const models = fakeModels({
      classify: vi.fn(async () => {
        return Object.defineProperty({}, "level", {
          enumerable: true,
          get() {
            throw new Error("level getter exploded with key hidden-500");
          },
        }) as never;
      }),
    });
    const app = buildApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    expect(res.statusCode).toBe(500);
    expect(expectMatchesOperationResponse(res, "/api/analyze", "post")).toEqual({
      code: "internal_error",
      message: "Внутренняя ошибка.",
      issues: [],
    });
    expect(JSON.stringify(res.json())).not.toContain("hidden-500");
    expect(res.headers["cache-control"]).toBe("no-store");
    await app.close();
  });

  it("same result regardless of adapter completion order", async () => {
    const mk = (evidenceDelay: number, classifyDelay: number) =>
      fakeModels({
        findEvidence: vi.fn(async () => {
          await delay(evidenceDelay);
          return (await fakeModels().findEvidence({ title: TITLE, body: BODY })) as any;
        }),
        classify: vi.fn(async () => {
          await delay(classifyDelay);
          return {
            level: 2,
            score: 0.5,
            confidence: 0.9,
            distribution: [0.05, 0.15, 0.7, 0.1] as number[],
          };
        }),
      });
    const a = await runAnalyze(mk(60, 5));
    const b = await runAnalyze(mk(5, 60));
    expect(a).toEqual(b);
  });

  it("no key configured -> 503 for valid input, health still ok", async () => {
    const app = buildApp({ models: null });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    expect(res.statusCode).toBe(503);
    expect(expectMatchesOperationResponse(res, "/api/analyze", "post").code).toBe(
      "models_not_configured",
    );
    const health = await app.inject({ method: "GET", url: "/api/health" });
    expect(health.statusCode).toBe(200);
    expectMatchesOperationResponse(health, "/api/health", "get");
    await app.close();
  });

  it("invalid input does not call models even when configured", async () => {
    const models = fakeModels();
    const app = buildApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: "x".repeat(401) },
    });
    expect(res.statusCode).toBe(400);
    expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(models.findEvidence).not.toHaveBeenCalled();
    expect(models.classify).not.toHaveBeenCalled();
    await app.close();
  });
});

describe("OpenAPI request schema (Ajv 2020)", () => {
  const validateTitle = makeValidator("AnalyzeRequestTitleRequired");
  const validateBody = makeValidator("AnalyzeRequestBodyRequired");
  it("accepts title-only and body-only and both", () => {
    expect(validateTitle({ title: "x" })).toBe(true);
    expect(validateBody({ body: "y" })).toBe(true);
    expect(validateTitle({ title: "x", body: "y" })).toBe(true);
  });
  it("rejects {}, whitespace, over-limit", () => {
    expect(validateTitle({})).toBe(false);
    expect(validateTitle({ title: "   " })).toBe(false);
    expect(validateBody({ body: "  " })).toBe(false);
    expect(validateTitle({ title: "а".repeat(401) })).toBe(false);
    expect(validateBody({ body: "а".repeat(6001) })).toBe(false);
  });
});
