import { describe, expect, it } from "vitest";
import { publishResult } from "../src/publication.js";

/**
 * Contract invariant for rated results: a published level must always carry
 * classifier provenance. Agreement without provenance (or with an empty
 * model id) withholds the level instead of publishing an unattributed one.
 */
describe("publishResult rated invariant", () => {
  const sample = { title: "Заголовок", body: "Обычный текст новости без приёмов." };
  const evidence = { genre: "news", findings: [] };

  it("agreement with provenance publishes none with the classifier", () => {
    const out = publishResult({
      sample,
      evidence,
      classifierLevel: 0,
      classifierInfo: { model: "qwen3.8-flash", fallback: true },
    });
    expect(out.level).toBe("none");
    expect(out.classifier).toEqual({ model: "qwen3.8-flash", fallback: true });
    expect(out.reason).toBeNull();
    expect(out.status).toBe("rated");
  });

  it("agreement without provenance withholds the level", () => {
    const out = publishResult({
      sample,
      evidence,
      classifierLevel: 0,
      classifierInfo: null,
    });
    expect(out.level).toBeNull();
    expect(out.classifier).toBeNull();
    expect(out.reason).toBe("classifier-unavailable");
    expect(out.status).toBe("missing-classifier");
  });

  it("agreement with an empty model id withholds the level", () => {
    const out = publishResult({
      sample,
      evidence,
      classifierLevel: 0,
      classifierInfo: { model: "", fallback: false },
    });
    expect(out.level).toBeNull();
    expect(out.classifier).toBeNull();
    expect(out.reason).toBe("classifier-unavailable");
  });
});
