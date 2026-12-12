import { describe, expect, it, vi } from "vitest";
import { createOpenCodeGoModels } from "../src/models/index.js";
import { OPENCODE_GO_OPERATIONS } from "../src/models/opencode-go.js";

const rubric = {
  levels: [
    { label: "Не выявлена", criterion: "c0" },
    { label: "Низкая", criterion: "c1" },
    { label: "Умеренная", criterion: "c2" },
    { label: "Высокая", criterion: "c3" },
  ],
  techniques: {
    clickbait: { label: "Кликбейт", criterion: "k" },
    fear: { label: "Нагнетание страха", criterion: "f" },
    labels: { label: "Ярлыки", criterion: "l" },
    conspiracy: { label: "Заговор", criterion: "c" },
    false_dilemma: { label: "Дилемма", criterion: "d" },
    anonymous_experts: { label: "Эксперты", criterion: "e" },
  },
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

// KB-011 symptom: a real Jev 1.14 answered 200 with the four probabilities as
// an object keyed "0"-"3". Both shapes are the same provider-internal
// distribution, read strictly by index on the object path.
const JEV_ARRAY_RAW =
  '{"answers":{"tone":{"probabilities":[0.1,0.7,0.15,0.05],"score":1.7,"confidence":0.8}}}';
// Written by hand: `JSON.stringify` always emits integer-like keys in
// ascending order, and the point is that the wire order carries no meaning.
const JEV_UNSORTED_OBJECT_RAW =
  '{"answers":{"tone":{"score":1.7,"confidence":0.8,"probabilities":{"3":0.05,"1":0.7,"0":0.1,"2":0.15}}}}';
const JEV_SORTED_OBJECT_RAW =
  '{"answers":{"tone":{"probabilities":{"0":0.1,"1":0.7,"2":0.15,"3":0.05},"score":1.7,"confidence":0.8}}}';

/** Classifies through the real adapter over a raw Jev response body. */
async function classifyRaw(raw: string, testRubric = rubric) {
  const models = createOpenCodeGoModels({
    apiKey: "k",
    rubric: testRubric,
    fetchImpl: async () =>
      new Response(raw, { status: 200, headers: { "content-type": "application/json" } }),
  });
  return models.classify({ title: "T", body: "B" });
}

/** Classifies through the real adapter with the given `answers.tone` object. */
async function classifyTone(tone: Record<string, unknown>, testRubric = rubric) {
  return classifyRaw(JSON.stringify({ answers: { tone } }), testRubric);
}

describe("OpenCodeGo adapters (transport mocked)", () => {
  it("Qwen: posts to chat completions with model, reasoning_effort none, session header; parses JSON content", async () => {
    const calls: any[] = [];
    const fetchImpl = vi.fn(async (url: any, init: any) => {
      calls.push({ url: String(url), init });
      return jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                genre: "news",
                findings: [
                  { type: "fear", source: "body", quote: "страшно", explanation: "x", strength: 1 },
                ],
              }),
            },
          },
        ],
      });
    });
    const models = createOpenCodeGoModels({
      apiKey: "test-key",
      rubric,
      fetchImpl: fetchImpl as any,
    });
    const out = await models.findEvidence({ title: "T", body: "страшно" });
    expect(out.genre).toBe("news");
    expect(out.findings).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://opencode.ai/inference/go/openai/v1/chat/completions");
    const body = JSON.parse(calls[0].init.body);
    expect(body.model).toBe("qwen3.8-flash");
    expect(body.reasoning_effort).toBe("none");
    expect(calls[0].init.headers.Authorization).toBe("Bearer test-key");
    expect(calls[0].init.headers["x-opencode-session"]).toMatch(/^ses_/);
    expect(calls[0].init.redirect).toBe("error");
    // system prompt separated from user material
    expect(body.messages[0].role).toBe("system");
    expect(body.messages[1].content).toContain("страшно");
  });

  it("Qwen: retries the evidence search exactly once on timeout (two paid attempts)", async () => {
    let attempt = 0;
    const fetchImpl = vi.fn(async () => {
      attempt++;
      return {
        ok: true,
        status: 200,
        json: async () => {
          throw new DOMException("Deadline expired", "TimeoutError");
        },
      } as any;
    });
    const models = createOpenCodeGoModels({ apiKey: "k", rubric, fetchImpl: fetchImpl as any });
    await expect(models.findEvidence({ title: "T", body: "" })).rejects.toThrow();
    // A timed-out attempt is still billed, so the cost profile prices two.
    expect(attempt).toBe(2);
  });

  it("Qwen: a retried evidence attempt can still succeed", async () => {
    let attempt = 0;
    const fetchImpl = vi.fn(async () => {
      attempt++;
      if (attempt === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => {
            throw new DOMException("Deadline expired", "TimeoutError");
          },
        } as any;
      }
      return jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                genre: "news",
                findings: [
                  { type: "fear", source: "body", quote: "страшно", explanation: "x", strength: 1 },
                ],
              }),
            },
          },
        ],
      });
    });
    const models = createOpenCodeGoModels({ apiKey: "k", rubric, fetchImpl: fetchImpl as any });
    const out = await models.findEvidence({ title: "T", body: "страшно" });
    expect(out.genre).toBe("news");
    expect(attempt).toBe(2);
  });

  it("Qwen: a hung first attempt leaves budget for the retry without exceeding the deadline", async () => {
    // Both attempts hang until their own timeout fires, so the operation only
    // ends when its deadline does. A first attempt that is allowed to consume
    // the whole budget would make the documented retry unreachable.
    let attempt = 0;
    const fetchImpl = vi.fn(
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          attempt++;
          init.signal.addEventListener("abort", () =>
            reject(new DOMException("Deadline expired", "TimeoutError")),
          );
        }),
    );
    const models = createOpenCodeGoModels({ apiKey: "k", rubric, fetchImpl: fetchImpl as any });
    const startedAt = performance.now();
    await expect(
      models.findEvidence({ title: "T", body: "" }, { timeoutMs: 40 }),
    ).rejects.toThrow();
    const elapsed = performance.now() - startedAt;
    expect(attempt).toBe(2);
    // The deadline is shared between the attempts, not extended by the retry.
    expect(elapsed).toBeLessThan(140);
  });

  it("Qwen: does not retry on 401", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls++;
      return jsonResponse({}, 401);
    });
    const models = createOpenCodeGoModels({ apiKey: "k", rubric, fetchImpl: fetchImpl as any });
    await expect(models.findEvidence({ title: "T", body: "" })).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it("Qwen: does not retry on 403 RegionError", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls++;
      return jsonResponse({ error: { type: "RegionError" } }, 403);
    });
    const models = createOpenCodeGoModels({ apiKey: "k", rubric, fetchImpl: fetchImpl as any });
    await expect(models.findEvidence({ title: "T", body: "" })).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it.each([["weird"], [["news"]], [null]])("Qwen: rejects invalid genre %j", async (genre) => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        choices: [{ message: { content: JSON.stringify({ genre, findings: [] }) } }],
      }),
    );
    const models = createOpenCodeGoModels({ apiKey: "k", rubric, fetchImpl: fetchImpl as any });
    await expect(models.findEvidence({ title: "T", body: "" })).rejects.toThrow(
      "unexpected evidence format",
    );
  });

  it("Qwen: accepts fenced JSON content", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        choices: [{ message: { content: '```json\n{"genre":"news","findings":[]}\n```' } }],
      }),
    );
    const models = createOpenCodeGoModels({ apiKey: "k", rubric, fetchImpl: fetchImpl as any });
    await expect(models.findEvidence({ title: "T", body: "" })).resolves.toEqual({
      genre: "news",
      findings: [],
    });
  });

  it("Jev: posts to systemone with jev-1.14, questions.tone score with 4 criteria in order; picks argmax, no rounding", async () => {
    const calls: any[] = [];
    const fetchImpl = vi.fn(async (url: any, init: any) => {
      calls.push({ url: String(url), init });
      return jsonResponse({
        answers: { tone: { probabilities: [0.1, 0.2, 0.65, 0.05], score: 1.7, confidence: 0.8 } },
      });
    });
    const models = createOpenCodeGoModels({
      apiKey: "test-key",
      rubric,
      fetchImpl: fetchImpl as any,
    });
    const out = await models.classify({ title: "T", body: "B" });
    expect(out.level).toBe(2);
    expect(out.score).toBe(1.7);
    expect(calls[0].url).toBe("https://opencode.ai/inference/go/systemone/v1/systemone");
    const body = JSON.parse(calls[0].init.body);
    expect(body.model).toBe("jev-1.14");
    expect(body.questions.tone.type).toBe("score");
    expect(body.questions.tone.criteria).toEqual(["c0", "c1", "c2", "c3"]);
    expect(JSON.parse(body.state)).toEqual({ title: "T", body: "B" });
  });

  it("Jev: rejects invalid distribution (sum !=1, out of range, non-finite)", async () => {
    for (const probs of [
      [0.5, 0.5, 0.5, 0.5],
      [1.2, -0.2, 0, 0],
      ["x", 0, 0, 1],
    ]) {
      const fetchImpl = vi.fn(async () =>
        jsonResponse({ answers: { tone: { probabilities: probs, score: 1, confidence: 0.5 } } }),
      );
      const models = createOpenCodeGoModels({ apiKey: "k", rubric, fetchImpl: fetchImpl as any });
      await expect(models.classify({ title: "T", body: "B" })).rejects.toThrow();
    }
  });

  it("Jev: an indexed probabilities object equals the array, whatever the key order", async () => {
    const array = await classifyRaw(JEV_ARRAY_RAW);
    const unsorted = await classifyRaw(JEV_UNSORTED_OBJECT_RAW);
    const sorted = await classifyRaw(JEV_SORTED_OBJECT_RAW);
    // The level is the argmax index, not the rounded score: score 1.7 and the
    // maximum on index 1 give level 1.
    expect(array).toEqual({
      level: 1,
      score: 1.7,
      confidence: 0.8,
      distribution: [0.1, 0.7, 0.15, 0.05],
    });
    expect(unsorted).toEqual(array);
    expect(sorted).toEqual(array);
    expect(unsorted.distribution).not.toBe(array.distribution);
  });

  it("Jev: equal maxima keep the first index in both shapes", async () => {
    expect(
      await classifyTone({ probabilities: [0.5, 0.5, 0, 0], score: 1, confidence: 0.5 }),
    ).toEqual({ level: 0, score: 1, confidence: 0.5, distribution: [0.5, 0.5, 0, 0] });
    expect(
      await classifyTone({
        probabilities: { 2: 0, 3: 0, 1: 0.5, 0: 0.5 },
        score: 1,
        confidence: 0.5,
      }),
    ).toEqual({ level: 0, score: 1, confidence: 0.5, distribution: [0.5, 0.5, 0, 0] });
  });

  it.each([
    ["short array", { probabilities: [0.1, 0.9, 0], score: 1, confidence: 0.5 }],
    ["long array", { probabilities: [0, 0, 0, 1, 0], score: 1, confidence: 0.5 }],
    ["empty object", { probabilities: {}, score: 1, confidence: 0.5 }],
    ["null distribution", { probabilities: null, score: 1, confidence: 0.5 }],
    ["missing distribution", { score: 1, confidence: 0.5 }],
    [
      "object without a required index",
      { probabilities: { 0: 0.1, 1: 0.7, 2: 0.2 }, score: 1, confidence: 0.5 },
    ],
    [
      "object with an extra index",
      { probabilities: { 0: 0.1, 1: 0.6, 2: 0.2, 3: 0.1, 4: 0 }, score: 1, confidence: 0.5 },
    ],
    [
      "object with a substituted key name and four keys",
      { probabilities: { 0: 0.1, "01": 0.7, 2: 0.15, 3: 0.05 }, score: 1, confidence: 0.5 },
    ],
  ])("Jev: rejects an unusable distribution shape (%s)", async (_name, tone) => {
    await expect(classifyTone(tone as Record<string, unknown>)).rejects.toThrow(
      "unexpected classifier distribution shape",
    );
  });

  it.each([
    ["array with a string value", { probabilities: ["0.1", 0.7, 0.15, 0.05] }],
    ["object with a string value", { probabilities: { 0: "0.1", 1: 0.7, 2: 0.15, 3: 0.05 } }],
    ["array out of range", { probabilities: [1.2, -0.2, 0, 0] }],
    ["object out of range", { probabilities: { 0: 1.2, 1: -0.2, 2: 0, 3: 0 } }],
    ["array sum beyond tolerance", { probabilities: [0.5, 0.5, 0.5, 0.5] }],
    ["object sum beyond tolerance", { probabilities: { 0: 0.5, 1: 0.5, 2: 0.5, 3: 0.5 } }],
  ])("Jev: rejects invalid distribution numbers (%s)", async (_name, tone) => {
    await expect(
      classifyTone({ ...(tone as Record<string, unknown>), score: 1, confidence: 0.5 }),
    ).rejects.toThrow("unexpected classifier format");
  });

  it("Jev: a repeated index cannot replace a required index", async () => {
    await expect(
      classifyRaw(
        '{"answers":{"tone":{"probabilities":{"0":0.1,"1":0.6,"1":0.7,"2":0.2},"score":1,"confidence":0.8}}}',
      ),
    ).rejects.toThrow("unexpected classifier distribution shape");
  });

  describe.each([
    ["array", "[0.1,0.7,0.15,0.05]"],
    ["indexed object", '{"0":0.1,"1":0.7,"2":0.15,"3":0.05}'],
  ])("Jev with an %s", (_shape, probabilities) => {
    // Use raw JSON for 1e309: JSON.stringify(Infinity) would emit null.
    it.each([
      ["missing score", '"confidence":0.8'],
      ["string score", '"score":"1.7","confidence":0.8'],
      ["non-finite score", '"score":1e309,"confidence":0.8'],
      ["missing confidence", '"score":1.7'],
      ["string confidence", '"score":1.7,"confidence":"0.8"'],
      ["non-finite confidence", '"score":1.7,"confidence":1e309'],
    ])("rejects %s independently of the other field", async (_name, fields) => {
      const raw = `{"answers":{"tone":{"probabilities":${probabilities},${fields}}}}`;
      await expect(classifyRaw(raw)).rejects.toThrow("unexpected classifier format");
    });
  });

  it.each(["[1e309,0,0,0]", '{"0":1e309,"1":0,"2":0,"3":0}'])(
    "Jev: rejects a non-finite probability in %s",
    async (probabilities) => {
      const raw = `{"answers":{"tone":{"probabilities":${probabilities},"score":1,"confidence":0.5}}}`;
      await expect(classifyRaw(raw)).rejects.toThrow("unexpected classifier format");
    },
  );

  it("Jev: requires all four object indices even when the array follows a shorter rubric", async () => {
    const shortRubric = { ...rubric, levels: rubric.levels.slice(0, 3) };
    await expect(
      classifyTone({ probabilities: [0.1, 0.7, 0.2], score: 1, confidence: 0.8 }, shortRubric),
    ).resolves.toMatchObject({ level: 1, distribution: [0.1, 0.7, 0.2] });
    await expect(
      classifyTone(
        { probabilities: { 0: 0.1, 1: 0.7, 2: 0.2 }, score: 1, confidence: 0.8 },
        shortRubric,
      ),
    ).rejects.toThrow("unexpected classifier distribution shape");
  });

  it("Jev: rejects an array that does not hold one entry per level", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        answers: { tone: { probabilities: [1, 0, 0, 0, 1], score: 0, confidence: 1 } },
      }),
    );
    const models = createOpenCodeGoModels({ apiKey: "k", rubric, fetchImpl: fetchImpl as any });
    await expect(models.classify({ title: "T", body: "B" })).rejects.toThrow(
      "unexpected classifier distribution shape",
    );
  });

  it("Qwen fallback: separate session/prompt, same material, parses closed-set level", async () => {
    const calls: any[] = [];
    const fetchImpl = vi.fn(async (url: any, init: any) => {
      calls.push({ url: String(url), init });
      const body = JSON.parse(init.body);
      if (body.messages?.[0]?.content?.includes("evidence-unavailable") || calls.length === 1) {
        // distinguish by prompt below via classifyFallback-specific marker
      }
      return jsonResponse({
        choices: [{ message: { content: JSON.stringify({ level: "low" }) } }],
      });
    });
    const models = createOpenCodeGoModels({ apiKey: "k", rubric, fetchImpl: fetchImpl as any });
    const sample = {
      title: "Новость о парке",
      body: "Город закрыл вход в парк на ремонт. Это провал.",
    };
    const out = await models.classifyFallback(sample);
    expect(out).toEqual({ level: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://opencode.ai/inference/go/openai/v1/chat/completions");
    const body = JSON.parse(calls[0].init.body);
    expect(body.model).toBe("qwen3.8-flash");
    expect(body.messages[0].role).toBe("system");
    expect(body.messages[0].content).toContain('{\"level\":\"none|low|medium|high\"}');
    expect(body.messages[0].content).toContain("c0");
    expect(JSON.parse(body.messages[1].content)).toEqual(sample);
    expect(calls[0].init.headers["x-opencode-session"]).toMatch(/^ses_/);
  });

  it("Qwen fallback: distinct session from evidence search, different prompt", async () => {
    const calls: any[] = [];
    const fetchImpl = vi.fn(async (url: any, init: any) => {
      calls.push({ url: String(url), init });
      const parsed = JSON.parse(init.body);
      if (parsed.messages[0].content.includes("genre")) {
        return jsonResponse({
          choices: [{ message: { content: JSON.stringify({ genre: "news", findings: [] }) } }],
        });
      }
      return jsonResponse({
        choices: [{ message: { content: JSON.stringify({ level: "none" }) } }],
      });
    });
    const models = createOpenCodeGoModels({ apiKey: "k", rubric, fetchImpl: fetchImpl as any });
    await models.findEvidence({ title: "T", body: "B" });
    const fb = await models.classifyFallback({ title: "T", body: "B" });
    expect(fb).toEqual({ level: 0 });
    expect(calls).toHaveLength(2);
    const [searchBody, fallbackBody] = calls.map((c) => JSON.parse(c.init.body));
    expect(searchBody.messages[1].content).toBe(fallbackBody.messages[1].content);
    expect(searchBody.messages[0].content).not.toBe(fallbackBody.messages[0].content);
    expect(calls[0].init.headers["x-opencode-session"]).not.toBe(
      calls[1].init.headers["x-opencode-session"],
    );
  });

  it.each([
    [JSON.stringify({ level: "extreme" })],
    ["{}"],
    ["not json"],
    [JSON.stringify({ level: "low", extra: 1 })],
    [JSON.stringify({ level: "LOW" })],
    ['{"level":"high","level":"none"}'],
    [""],
  ])("Qwen fallback: rejects invalid level content %j (never none)", async (content) => {
    const fetchImpl = vi.fn(async () => jsonResponse({ choices: [{ message: { content } }] }));
    const models = createOpenCodeGoModels({ apiKey: "k", rubric, fetchImpl: fetchImpl as any });
    await expect(models.classifyFallback({ title: "T", body: "B" })).rejects.toThrow();
  });

  it("Qwen fallback: rejects multiple classifier choices", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        choices: [
          { message: { content: '{"level":"none"}' } },
          { message: { content: '{"level":"high"}' } },
        ],
      }),
    );
    const models = createOpenCodeGoModels({ apiKey: "k", rubric, fetchImpl: fetchImpl as any });
    await expect(models.classifyFallback({ title: "T", body: "B" })).rejects.toThrow();
  });

  it("Qwen fallback: accepts fenced JSON level", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        choices: [{ message: { content: '```json\n{"level":"high"}\n```' } }],
      }),
    );
    const models = createOpenCodeGoModels({ apiKey: "k", rubric, fetchImpl: fetchImpl as any });
    await expect(models.classifyFallback({ title: "T", body: "B" })).resolves.toEqual({ level: 3 });
  });

  it("Qwen fallback: single attempt on timeout (no automatic retry)", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls++;
      throw new DOMException("timed out", "TimeoutError");
    });
    const models = createOpenCodeGoModels({ apiKey: "k", rubric, fetchImpl: fetchImpl as any });
    await expect(models.classifyFallback({ title: "T", body: "B" })).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it("Jev: does not retry (single call on timeout)", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls++;
      throw new DOMException("timed out", "TimeoutError");
    });
    const models = createOpenCodeGoModels({ apiKey: "k", rubric, fetchImpl: fetchImpl as any });
    await expect(models.classify({ title: "T", body: "B" })).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it("every adapter sends the endpoint and model its operation definition declares", async () => {
    const calls: { url: string; body: { model?: unknown } }[] = [];
    const fetchImpl = vi.fn(async (url: any, init: any) => {
      calls.push({ url: String(url), body: JSON.parse(init.body) });
      const body = JSON.parse(init.body);
      if (body.state !== undefined) {
        return jsonResponse({
          answers: { tone: { probabilities: [0.1, 0.6, 0.2, 0.1], score: 1, confidence: 0.8 } },
        });
      }
      const prompt = String(body.messages?.[0]?.content ?? "");
      if (prompt.includes('"level"')) {
        return jsonResponse({
          choices: [{ message: { content: JSON.stringify({ level: "medium" }) } }],
        });
      }
      return jsonResponse({
        choices: [{ message: { content: JSON.stringify({ genre: "news", findings: [] }) } }],
      });
    });
    const models = createOpenCodeGoModels({ apiKey: "k", rubric, fetchImpl: fetchImpl as any });
    await models.findEvidence({ title: "T", body: "B" });
    await models.classify({ title: "T", body: "B" });
    await models.classifyFallback({ title: "T", body: "B" });

    // The adapter set is the source the cost profile is built from, so a call
    // that drifts from its definition would also drift from its price.
    expect(models.operations).toBe(OPENCODE_GO_OPERATIONS);
    const wire = calls.map((call) => ({ url: call.url, model: call.body.model }));
    expect(wire).toEqual([
      {
        url: OPENCODE_GO_OPERATIONS.findEvidence.endpoint,
        model: OPENCODE_GO_OPERATIONS.findEvidence.model,
      },
      {
        url: OPENCODE_GO_OPERATIONS.classify.endpoint,
        model: OPENCODE_GO_OPERATIONS.classify.model,
      },
      {
        url: OPENCODE_GO_OPERATIONS.classifyFallback.endpoint,
        model: OPENCODE_GO_OPERATIONS.classifyFallback.model,
      },
    ]);
  });
});
