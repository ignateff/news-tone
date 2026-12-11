/** Fastify schemas, written separately per ADR-0001. The OpenAPI contract test is the drift guard. */

export const healthResponseSchema = {
  type: "object",
  required: ["status"],
  additionalProperties: false,
  properties: { status: { const: "ok" } },
} as const;

const techniqueEnum = [
  "clickbait",
  "fear",
  "labels",
  "conspiracy",
  "false_dilemma",
  "anonymous_experts",
];

export const analyzeResponseSchema = {
  type: "object",
  required: ["findings", "rejectedFindings", "level", "status", "classifier"],
  additionalProperties: false,
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        required: ["type", "source", "quote", "explanation"],
        additionalProperties: false,
        properties: {
          type: { type: "string", enum: techniqueEnum },
          source: { type: "string", enum: ["title", "body"] },
          quote: { type: "string" },
          explanation: { type: "string" },
        },
      },
    },
    rejectedFindings: {
      type: "array",
      items: {
        type: "object",
        required: ["reason"],
        additionalProperties: false,
        properties: { reason: { const: "invalid_evidence" } },
      },
    },
    level: {
      anyOf: [{ type: "string", enum: ["none", "low", "medium", "high"] }, { type: "null" }],
    },
    status: {
      type: "string",
      enum: ["rated", "headline-only", "excluded", "unverified", "missing-classifier"],
    },
    classifier: {
      anyOf: [
        {
          type: "object",
          required: ["model", "fallback"],
          additionalProperties: false,
          properties: { model: { type: "string" }, fallback: { type: "boolean" } },
        },
        { type: "null" },
      ],
    },
  },
} as const;

const errorIssueSchema = {
  type: "object",
  required: ["field", "code", "message"],
  additionalProperties: false,
  properties: {
    field: { type: "string", enum: ["title", "body", "request"] },
    code: {
      type: "string",
      enum: ["required", "too_long", "invalid_type", "invalid_json", "invalid_shape"],
    },
    message: { type: "string" },
  },
} as const;

function errorSchema(code: string, issues: unknown) {
  return {
    type: "object",
    required: ["code", "message", "issues"],
    additionalProperties: false,
    properties: {
      code: { type: "string", const: code },
      message: { type: "string" },
      issues,
    },
  } as const;
}

export const invalidInputErrorSchema = errorSchema("invalid_input", {
  type: "array",
  items: errorIssueSchema,
});
export const payloadTooLargeErrorSchema = errorSchema("payload_too_large", {
  type: "array",
  items: {
    type: "object",
    required: ["field", "code", "message"],
    additionalProperties: false,
    properties: {
      field: { type: "string", const: "request" },
      code: { type: "string", const: "payload_too_large" },
      message: { type: "string" },
    },
  },
});
export const unsupportedMediaTypeErrorSchema = errorSchema("unsupported_media_type", {
  type: "array",
  items: {
    type: "object",
    required: ["field", "code", "message"],
    additionalProperties: false,
    properties: {
      field: { type: "string", const: "request" },
      code: { type: "string", const: "unsupported_media_type" },
      message: { type: "string" },
    },
  },
});
const emptyIssuesSchema = { type: "array", minItems: 0, maxItems: 0 } as const;
export const internalErrorSchema = errorSchema("internal_error", emptyIssuesSchema);
export const analysisUnavailableErrorSchema = errorSchema(
  "analysis_unavailable",
  emptyIssuesSchema,
);
export const modelsNotConfiguredErrorSchema = errorSchema(
  "models_not_configured",
  emptyIssuesSchema,
);
