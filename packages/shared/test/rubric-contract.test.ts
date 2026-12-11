import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { LEVEL_BY_INDEX, rubric } from "../src/index.js";

const openapi = parse(
  readFileSync(new URL("../../../generated/openapi/openapi.yaml", import.meta.url), "utf8"),
);

function resolve(node: unknown): unknown {
  if (node && typeof node === "object" && "$ref" in node) {
    const ref = String((node as Record<string, unknown>).$ref);
    const name = ref.replace("#/components/schemas/", "");
    return openapi.components.schemas[name];
  }
  return node;
}

describe("rubric ↔ OpenAPI contract", () => {
  it("technique enum matches rubric techniques exactly", () => {
    const schema = resolve({ $ref: "#/components/schemas/Technique" }) as { enum: string[] };
    expect([...schema.enum].toSorted()).toEqual(Object.keys(rubric.techniques).toSorted());
  });

  it("level enum matches none/low/medium/high in order", () => {
    const schema = resolve({ $ref: "#/components/schemas/Level" }) as { enum: string[] };
    expect(schema.enum).toEqual(["none", "low", "medium", "high"]);
    expect(rubric.levels.map((_, index) => LEVEL_BY_INDEX[index])).toEqual(schema.enum);
  });

  it("level labels are the canonical rubric labels", () => {
    expect(rubric.levels.map((l) => l.label)).toEqual([
      "Не выявлена",
      "Низкая",
      "Умеренная",
      "Высокая",
    ]);
  });

  it("rubric shape: 6 techniques, 4 levels, labels and criteria present", () => {
    expect(Object.keys(rubric.techniques)).toHaveLength(6);
    expect(rubric.levels).toHaveLength(4);
    for (const entry of Object.values(rubric.techniques)) {
      expect(entry.label.length).toBeGreaterThan(0);
      expect(entry.criterion.length).toBeGreaterThan(0);
    }
  });
});
