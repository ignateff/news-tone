import { describe, expect, it, vi } from "vitest";
import { buildTestApp } from "./app-fixture.js";
import { expectMatchesOperationResponse, makeValidator } from "./openapi-guard.js";
import type { ModelAdapters } from "../src/models/index.js";

const TITLE = "ШОК: цены рухнули";
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function runAnalyze(models: ModelAdapters) {
  const app = buildTestApp({ models });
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

/** The metrics fakeModels().classify reports, in rubric order. */
const PRIMARY_METRICS = { score: 0.5, distribution: [0.05, 0.15, 0.7, 0.1], confidence: 0.9 };

/**
 * KB-014: a withheld result answers exactly as before — the metrics field is
 * absent, not null, because the withheld contract branch forbids extra keys.
 */
function expectWithheldWithoutMetrics(body: any) {
  expect(body.status).not.toBe("rated");
  expect(body.level).toBeNull();
  expect(body).not.toHaveProperty("metrics");
}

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
    classifyFallback: vi.fn(async () => ({ level: 2 })),
    ...overrides,
  };
}

function delayedModels(evidenceDelay: number, classifyDelay: number): ModelAdapters {
  return fakeModels({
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
}

describe("GET /api/health", () => {
  it("responds ok without models", async () => {
    const app = buildTestApp({ models: null });
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(expectMatchesOperationResponse(res, "/api/health", "get")).toEqual({ status: "ok" });
    await app.close();
  });
});

describe("POST /api/analyze — unhappy paths", () => {
  it("empty object -> 400 with title+body required", async () => {
    const models = fakeModels();
    const app = buildTestApp({ models });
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
    const app = buildTestApp({ models: fakeModels() });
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
    const app = buildTestApp({ models });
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
    const app = buildTestApp({ models: fakeModels() });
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
    const app = buildTestApp({ models: fakeModels() });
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
    const app = buildTestApp({ models: fakeModels() });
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
    const app = buildTestApp({ models: fakeModels() });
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
    const app = buildTestApp({ models: fakeModels() });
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
    const app = buildTestApp({ models: fakeModels() });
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
    const app = buildTestApp({ models: fakeModels() });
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
    const app = buildTestApp({ models });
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
    const app = buildTestApp({ models: fakeModels() });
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
    expect(body.reason).toBeNull();
    // KB-014: the already computed Jev metrics now travel in the response.
    expect(body.metrics).toEqual(PRIMARY_METRICS);
    expect(body.findings).toHaveLength(2);
    expect(body.findings[0]).toEqual(
      expect.objectContaining({ type: "clickbait", source: "title", quote: TITLE, strength: 1 }),
    );
    expect(body.findings[1]).toEqual(
      expect.objectContaining({ type: "fear", source: "body", strength: 1 }),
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
    const app = buildTestApp({ models });
    const res = await app.inject({ method: "POST", url: "/api/analyze", payload: { body: BODY } });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("rated");
    expectMatchesOperationResponse(res, "/api/analyze", "post");
    await app.close();
  });

  it.each([{ title: TITLE }, { title: TITLE, body: "   " }])(
    "missing or whitespace-only body -> headline-only with a verified quote (%j)",
    async (payload) => {
      const models = fakeModels();
      const app = buildTestApp({ models });
      const res = await app.inject({
        method: "POST",
        url: "/api/analyze",
        payload,
      });
      expect(res.statusCode).toBe(200);
      const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
      expect(body).toMatchObject({
        status: "headline-only",
        reason: "headline-only",
        level: null,
        classifier: null,
      });
      expect(body.findings).toEqual([
        expect.objectContaining({ source: "title", quote: TITLE, strength: 1 }),
      ]);
      expect(models.classify).not.toHaveBeenCalled();
      expect(models.classifyFallback).not.toHaveBeenCalled();
      await app.close();
    },
  );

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
    const app = buildTestApp({ models });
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
    const app = buildTestApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    const body = res.json();
    expect(body.findings).toHaveLength(1);
    expect(body.findings[0]).toEqual(expect.objectContaining({ strength: 1 }));
    expect(body.rejectedFindings).toEqual([{ reason: "invalid_evidence" }]);
    expect(body.status).toBe("rated");
    expect(body.level).toBe("low");
    expect(body.metrics).toEqual({
      score: 0.4,
      distribution: [0.1, 0.8, 0.05, 0.05],
      confidence: 0.8,
    });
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
    const app = buildTestApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    const body = res.json();
    expect(body.status).toBe("unverified");
    expect(body.reason).toBe("evidence-unverified");
    expect(body.level).toBeNull();
    expect(body.classifier).toBeNull();
    expectWithheldWithoutMetrics(body);
    expect(models.classifyFallback).not.toHaveBeenCalled();
    expect(body.findings).toHaveLength(0);
    expect(body.rejectedFindings).toEqual([{ reason: "invalid_evidence" }]);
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
    const app = buildTestApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    const body = res.json();
    expect(body.status).toBe("unverified");
    expect(body.reason).toBe("level-mismatch");
    expect(body.level).toBeNull();
    expect(body.classifier).toBeNull();
    expectWithheldWithoutMetrics(body);
    expect(models.classifyFallback).not.toHaveBeenCalled();
    expect(body.findings.length).toBeGreaterThan(0);
    expectMatchesOperationResponse(res, "/api/analyze", "post");
    await app.close();
  });

  it("Jev failure + fallback failure -> classifier-unavailable, findings kept, no level", async () => {
    const models = fakeModels({
      classify: vi.fn(async () => {
        throw new Error("provider down secret-token-xyz");
      }),
      classifyFallback: vi.fn(async () => {
        throw new Error("fallback down secret-token-xyz");
      }),
    });
    const app = buildTestApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe("missing-classifier");
    expect(body.reason).toBe("classifier-unavailable");
    expect(body.level).toBeNull();
    expect(body.classifier).toBeNull();
    expectWithheldWithoutMetrics(body);
    expect(models.classifyFallback).toHaveBeenCalledTimes(1);
    expect(models.findEvidence).toHaveBeenCalledTimes(1);
    expect(body.findings.length).toBeGreaterThan(0);
    expect(JSON.stringify(body)).not.toContain("secret-token-xyz");
    expectMatchesOperationResponse(res, "/api/analyze", "post");
    await app.close();
  });

  it("Qwen failure even when Jev succeeds -> typed 200 evidence-unavailable, no provider text, no fallback", async () => {
    const models = fakeModels({
      findEvidence: vi.fn(async () => {
        throw new Error("Qwen exploded with key abc");
      }),
    });
    const app = buildTestApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    expect(res.statusCode).toBe(200);
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(body).toMatchObject({
      status: "unverified",
      level: null,
      classifier: null,
      reason: "evidence-unavailable",
      findings: [],
      rejectedFindings: [],
    });
    expect(JSON.stringify(body)).not.toContain("abc");
    expect(models.classifyFallback).not.toHaveBeenCalled();
    await app.close();
  });

  it("Jev failure -> fallback agrees: rated with fallback provenance, single search", async () => {
    const models = fakeModels({
      classify: vi.fn(async () => {
        throw new Error("region blocked");
      }),
      classifyFallback: vi.fn(async () => ({ level: 2 })),
    });
    const app = buildTestApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    expect(res.statusCode).toBe(200);
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(body.status).toBe("rated");
    expect(body.level).toBe("medium");
    expect(body.reason).toBeNull();
    expect(body.classifier).toEqual({ model: "qwen3.8-flash", fallback: true });
    // KB-014: the reserve model reports no numbers, so the slot is null.
    expect(body.metrics).toBeNull();
    expect(models.classifyFallback).toHaveBeenCalledTimes(1);
    expect(models.findEvidence).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("Jev failure -> fallback valid but disagrees: level-mismatch, no level, findings kept", async () => {
    const models = fakeModels({
      classify: vi.fn(async () => {
        throw new Error("region blocked");
      }),
      classifyFallback: vi.fn(async () => ({ level: 0 })),
    });
    const app = buildTestApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(body.status).toBe("unverified");
    expect(body.reason).toBe("level-mismatch");
    expect(body.level).toBeNull();
    expect(body.classifier).toBeNull();
    expect(body.findings.length).toBeGreaterThan(0);
    await app.close();
  });

  it.each([
    ["satire", "outside-scale-satire"],
    ["advertisement", "outside-scale-advertisement"],
    ["opinion", "outside-scale-opinion"],
  ] as const)(
    "excluded genre %s -> excluded with reason %s, no fallback",
    async (genre, reason) => {
      const models = fakeModels({
        findEvidence: vi.fn(async () => ({
          genre,
          findings: [
            {
              type: "clickbait",
              source: "title",
              quote: TITLE,
              explanation: "x",
              strength: 1,
              headlineMismatch: false,
            },
          ],
        })),
        classify: vi.fn(async () => {
          throw new Error("jev down");
        }),
      });
      const app = buildTestApp({ models });
      const res = await app.inject({
        method: "POST",
        url: "/api/analyze",
        payload: { title: TITLE, body: BODY },
      });
      const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
      expect(body.status).toBe("excluded");
      expect(body.reason).toBe(reason);
      expectWithheldWithoutMetrics(body);
      expect(body.classifier).toBeNull();
      expect(body.findings).toEqual([]);
      expect(models.classifyFallback).not.toHaveBeenCalled();
      await app.close();
    },
  );

  it("excluded genre takes priority over headline-only", async () => {
    const models = fakeModels({
      findEvidence: vi.fn(async () => ({ genre: "satire", findings: [] })),
    });
    const app = buildTestApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE },
    });
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(body.status).toBe("excluded");
    expect(body.reason).toBe("outside-scale-satire");
    expect(models.classify).not.toHaveBeenCalled();
    expect(models.classifyFallback).not.toHaveBeenCalled();
    await app.close();
  });

  it("unknown genre from search -> evidence-unavailable", async () => {
    const models = fakeModels({
      findEvidence: vi.fn(async () => ({ genre: "weird", findings: [] })),
    });
    const app = buildTestApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(body.reason).toBe("evidence-unavailable");
    expectWithheldWithoutMetrics(body);
    expect(models.classifyFallback).not.toHaveBeenCalled();
    await app.close();
  });

  it("the baseline combines techniques without counting duplicate findings twice", async () => {
    // fear 1 + labels 1 = 2. A global maximum gives 1; counting the
    // repeated fear finding separately gives 3.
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
          {
            type: "fear",
            source: "body",
            quote: "срочно бегите покупать",
            explanation: "z",
            strength: 1,
            headlineMismatch: false,
          },
        ],
      })),
      classify: vi.fn(async () => ({
        level: 2,
        score: 0.6,
        confidence: 0.9,
        distribution: [0.02, 0.03, 0.9, 0.05],
      })),
    });
    const app = buildTestApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(body.status).toBe("rated");
    expect(body.level).toBe("medium");
    expect(body.findings).toEqual([
      expect.objectContaining({ type: "fear", quote: "срочно бегите покупать", strength: 1 }),
      expect.objectContaining({ type: "labels", quote: "Цены рухнули", strength: 1 }),
    ]);
    await app.close();
  });

  it("mixed valid + false quote with classifier failure keeps only the true quote", async () => {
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
            quote: "этой цитаты нет в тексте",
            explanation: "плохо",
            strength: 1,
            headlineMismatch: false,
          },
        ],
      })),
      classify: vi.fn(async () => {
        throw new Error("jev down");
      }),
      classifyFallback: vi.fn(async () => {
        throw new Error("fallback down");
      }),
    });
    const app = buildTestApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(body.reason).toBe("classifier-unavailable");
    expectWithheldWithoutMetrics(body);
    expect(body.findings).toHaveLength(1);
    expect(body.findings[0].quote).toBe(TITLE);
    await app.close();
  });

  it("malformed Jev answer -> fallback valid but disagrees: level-mismatch, exact true quote survives", async () => {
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
            quote: "этой недословной цитаты точно нет",
            explanation: "плохо",
            strength: 2,
            headlineMismatch: false,
          },
        ],
      })),
      // Malformed Jev distribution (not a thrown error): the analyze layer
      // treats any primary failure as fallback-eligible.
      classify: vi.fn(async () => {
        throw new Error("unexpected classifier format");
      }),
      classifyFallback: vi.fn(async () => ({ level: 0 })), // valid, disagrees with baseline 2
    });
    const app = buildTestApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(body.status).toBe("unverified");
    expect(body.reason).toBe("level-mismatch");
    expect(body.level).toBeNull();
    expect(body.classifier).toBeNull();
    expectWithheldWithoutMetrics(body);
    expect(body.findings.map((f: any) => f.quote)).toEqual([TITLE]);
    expect(body.findings).toHaveLength(1);
    expect(body.rejectedFindings).toEqual([{ reason: "invalid_evidence" }]);
    expect(models.classifyFallback).toHaveBeenCalledTimes(1);
    expect(models.findEvidence).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("search and Jev both fail -> evidence-unavailable, no fallback, no level", async () => {
    const models = fakeModels({
      findEvidence: vi.fn(async () => {
        throw new Error("search down");
      }),
      classify: vi.fn(async () => {
        throw new Error("jev down");
      }),
    });
    const app = buildTestApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(body).toMatchObject({
      status: "unverified",
      level: null,
      classifier: null,
      reason: "evidence-unavailable",
      findings: [],
      rejectedFindings: [],
    });
    expect(models.classifyFallback).not.toHaveBeenCalled();
    await app.close();
  });

  it("valid Jev mismatch with a false quote beside a true one keeps only the true quote", async () => {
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
            quote: "выдуманной цитаты здесь нет",
            explanation: "плохо",
            strength: 1,
            headlineMismatch: false,
          },
        ],
      })),
      classify: vi.fn(async () => ({
        level: 3,
        score: 0.9,
        confidence: 0.9,
        distribution: [0.02, 0.03, 0.05, 0.9],
      })),
    });
    const app = buildTestApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(body.reason).toBe("level-mismatch");
    expectWithheldWithoutMetrics(body);
    expect(body.classifier).toBeNull();
    expect(body.findings.map((f: any) => f.quote)).toEqual([TITLE]);
    expect(body.findings[0]).toEqual(expect.objectContaining({ strength: 1 }));
    expect(models.classifyFallback).not.toHaveBeenCalled();
    await app.close();
  });

  it("contract branches reject contradictory states (rated without classifier, withheld without reason)", async () => {
    // Negative assertions against the OpenAPI branches themselves: each
    // contradiction must fail BOTH branch schemas.
    const rated = makeValidator("RatedAnalyzeResult");
    const withheld = makeValidator("WithheldAnalyzeResult");
    const base = { findings: [], rejectedFindings: [] };
    const contradictions: unknown[] = [
      { ...base, level: "low", status: "rated", classifier: null, reason: null },
      {
        ...base,
        level: "low",
        status: "rated",
        classifier: { model: "jev-1.14", fallback: false },
        reason: "level-mismatch",
      },
      { ...base, level: null, status: "unverified", classifier: null, reason: null },
      {
        ...base,
        level: null,
        status: "unverified",
        classifier: { model: "x", fallback: false },
        reason: "level-mismatch",
      },
      {
        ...base,
        level: "none",
        status: "unverified",
        classifier: null,
        reason: "evidence-unverified",
      },
      // KB-014: a withheld result must never carry classifier metrics.
      {
        ...base,
        level: null,
        status: "unverified",
        classifier: null,
        reason: "level-mismatch",
        metrics: { score: 0.5, distribution: [0.05, 0.15, 0.7, 0.1], confidence: 0.9 },
      },
    ];
    for (const bad of contradictions) {
      expect(rated(bad), JSON.stringify(bad)).toBe(false);
      expect(withheld(bad), JSON.stringify(bad)).toBe(false);
    }
    // A rated result always states its metrics slot: the primary model's
    // numbers, or null when the level came from the reserve model.
    expect(
      rated({
        ...base,
        level: "none",
        status: "rated",
        classifier: { model: "jev-1.14", fallback: false },
        reason: null,
        metrics: { score: 0.1, distribution: [0.9, 0.05, 0.03, 0.02], confidence: 0.9 },
      }),
    ).toBe(true);
    expect(
      rated({
        ...base,
        level: "none",
        status: "rated",
        classifier: { model: "qwen3.8-flash", fallback: true },
        reason: null,
        metrics: null,
      }),
    ).toBe(true);
    // The metrics slot is mandatory: a rated body without it is not the contract.
    expect(
      rated({
        ...base,
        level: "none",
        status: "rated",
        classifier: { model: "jev-1.14", fallback: false },
        reason: null,
      }),
    ).toBe(false);
    // Out-of-range metrics are rejected by the contract where it can express
    // them; the per-entry [0, 1] range and the sum tolerance stay the
    // adapter's job (JSON Schema has no sum), so those are covered by the
    // opencode-go tests instead.
    for (const metrics of [
      { score: 3.5, distribution: [0.9, 0.05, 0.03, 0.02], confidence: 0.9 },
      { score: 0.1, distribution: [0.9, 0.05], confidence: 0.9 },
      { score: 0.1, distribution: [0.9, 0.05, 0.03, 0.02], confidence: 1.5 },
      { score: 0.1, distribution: [0.9, 0.05, 0.03, 0.02], confidence: -0.1 },
    ]) {
      expect(
        rated({
          ...base,
          level: "none",
          status: "rated",
          classifier: { model: "jev-1.14", fallback: false },
          reason: null,
          metrics,
        }),
        JSON.stringify(metrics),
      ).toBe(false);
    }
    expect(
      withheld({
        ...base,
        level: null,
        status: "unverified",
        classifier: null,
        reason: "level-mismatch",
      }),
    ).toBe(true);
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
    const app = buildTestApp({ models });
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
    const a = await runAnalyze(delayedModels(60, 5));
    const b = await runAnalyze(delayedModels(5, 60));
    expect(a).toEqual(b);
    expect(a.status).toBe("rated");
    expect(a.level).toBe("medium");
  });

  it("no key configured -> 503 for valid input, health still ok", async () => {
    const app = buildTestApp({ models: null });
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
    const app = buildTestApp({ models });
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

  // KB-025: the verified strength of a single finding is published, and the
  // level/status of the same response are exactly what they were without it.
  it("strong finding strength 2 reaches the rated body unchanged level", async () => {
    const models = fakeModels({
      findEvidence: vi.fn(async () => ({
        genre: "news",
        findings: [
          {
            type: "fear",
            source: "body",
            quote: "срочно бегите покупать",
            explanation: "Искусственная срочность.",
            strength: 2,
            headlineMismatch: false,
          },
        ],
      })),
    });
    const app = buildTestApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(body.status).toBe("rated");
    expect(body.level).toBe("medium");
    expect(body.findings).toEqual([expect.objectContaining({ type: "fear", strength: 2 })]);
    expect(body.findings[0]).not.toHaveProperty("headlineMismatch");
    await app.close();
  });

  it("finding with invalid strength 3 is rejected, never published", async () => {
    const models = fakeModels({
      findEvidence: vi.fn(async () => ({
        genre: "news",
        findings: [
          {
            type: "fear",
            source: "body",
            quote: "срочно бегите покупать",
            explanation: "Искусственная срочность.",
            strength: 3,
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
    const app = buildTestApp({ models });
    const res = await app.inject({
      method: "POST",
      url: "/api/analyze",
      payload: { title: TITLE, body: BODY },
    });
    const body = expectMatchesOperationResponse(res, "/api/analyze", "post");
    expect(body.findings).toEqual([]);
    expect(body.rejectedFindings).toEqual([{ reason: "invalid_evidence" }]);
    await app.close();
  });

  it("a finding without strength or with strength outside 1|2 fails the Finding contract", () => {
    const validateFinding = makeValidator("Finding");
    const base = {
      type: "fear",
      source: "body",
      quote: "срочно бегите покупать",
      explanation: "x",
    };
    expect(validateFinding({ ...base, strength: 1 })).toBe(true);
    expect(validateFinding({ ...base, strength: 2 })).toBe(true);
    expect(validateFinding(base)).toBe(false);
    expect(validateFinding({ ...base, strength: 3 })).toBe(false);
    expect(validateFinding({ ...base, strength: "2" })).toBe(false);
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
