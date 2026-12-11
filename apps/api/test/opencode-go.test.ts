import { describe, expect, it, vi } from "vitest";
import { createOpenCodeGoModels } from "../src/models/index.js";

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

  it("Qwen: retries once on read timeout with same session", async () => {
    const sessions: string[] = [];
    let attempt = 0;
    const fetchImpl = vi.fn(async (_url: any, init: any) => {
      sessions.push(init.headers["x-opencode-session"]);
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
        choices: [{ message: { content: JSON.stringify({ genre: "news", findings: [] }) } }],
      });
    });
    const models = createOpenCodeGoModels({ apiKey: "k", rubric, fetchImpl: fetchImpl as any });
    const out = await models.findEvidence({ title: "T", body: "" });
    expect(out.findings).toEqual([]);
    expect(attempt).toBe(2);
    expect(sessions[0]).toBe(sessions[1]);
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
});
