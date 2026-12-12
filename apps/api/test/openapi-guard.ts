import { readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";
import { expect } from "vitest";
import { parse } from "yaml";

const openapi = parse(
  readFileSync(new URL("../../../generated/openapi/openapi.yaml", import.meta.url), "utf8"),
);
const schemas = openapi.components.schemas as Record<string, any>;

const rewrittenSchemas = JSON.parse(
  JSON.stringify(schemas).replaceAll("#/components/schemas/", "#/$defs/"),
) as Record<string, unknown>;

/**
 * TypeSpec emits `format: double` for its `float64` scalar. JSON Schema formats
 * are annotations, not assertions, and Ajv validates them only when it knows
 * the name, so declare both numeric formats as unconstrained rather than
 * letting every compile log an "unknown format" warning.
 */
const NUMERIC_FORMAT_OPTIONS = { formats: { double: true, float: true } };

export function makeValidator(rootName: string): any {
  const doc = { $id: "root", $defs: rewrittenSchemas, $ref: `#/$defs/${rootName}` };
  const ajv = new Ajv2020({ strict: false, allErrors: true, ...NUMERIC_FORMAT_OPTIONS });
  return ajv.compile(doc as any);
}

/**
 * Validates an actual Fastify response against the matching OpenAPI operation
 * response: the status must be declared for that operation, the media type must
 * be application/json, and the body must satisfy the referenced component schema.
 * This is the drift guard between TypeSpec/OpenAPI and the live routes — the
 * Fastify response schemas are not used as the reference here.
 */
export function expectMatchesOperationResponse(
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
  for (const [name, header] of Object.entries(declared.headers ?? {}) as [
    string,
    { required?: boolean; schema?: object },
  ][]) {
    const value = res.headers[name.toLowerCase()];
    if (header.required) expect(value, `${name} is required by OpenAPI`).toBeDefined();
    if (header.schema !== undefined && value !== undefined) {
      const validate = new Ajv2020(NUMERIC_FORMAT_OPTIONS).compile(header.schema);
      expect(validate(value), `${name} must match its OpenAPI schema`).toBe(true);
    }
  }
  const [mediaType = ""] = String(res.headers["content-type"] ?? "").split(";", 1);
  expect(mediaType.trim().toLowerCase()).toBe("application/json");
  const schema = declared.content["application/json"].schema;
  const body = res.json();
  if (typeof schema.$ref === "string") {
    const component = schema.$ref.replace("#/components/schemas/", "");
    const validate = makeValidator(component);
    const valid = validate(body);
    expect
      .soft(valid, `body validates against ${component}: ${JSON.stringify(validate.errors)}`)
      .toBe(true);
  } else if (Array.isArray(schema.anyOf)) {
    // Union responses (rated | withheld, models-not-configured | admission
    // unavailable): the body must satisfy exactly one branch — this is also the
    // negative guard against contradictory states.
    const matching = schema.anyOf.filter((branch: any) => {
      const component = String(branch.$ref).replace("#/components/schemas/", "");
      return makeValidator(component)(body);
    });
    expect(
      matching,
      `body matches exactly one response branch: ${JSON.stringify(body)}`,
    ).toHaveLength(1);
  } else {
    throw new Error("unsupported OpenAPI response schema shape");
  }
  return body as any;
}
