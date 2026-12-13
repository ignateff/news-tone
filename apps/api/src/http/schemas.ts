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

const noLevelReasonEnum = [
  "evidence-unavailable",
  "evidence-unverified",
  "outside-scale-satire",
  "outside-scale-advertisement",
  "outside-scale-opinion",
  "headline-only",
  "classifier-unavailable",
  "level-mismatch",
];

const findingsSchema = {
  type: "array",
  items: {
    type: "object",
    required: ["type", "source", "quote", "explanation", "strength"],
    additionalProperties: false,
    properties: {
      type: { type: "string", enum: techniqueEnum },
      source: { type: "string", enum: ["title", "body"] },
      quote: { type: "string" },
      explanation: { type: "string" },
      strength: { type: "integer", enum: [1, 2] },
    },
  },
} as const;

const rejectedFindingsSchema = {
  type: "array",
  items: {
    type: "object",
    required: ["reason"],
    additionalProperties: false,
    properties: { reason: { const: "invalid_evidence" } },
  },
} as const;

const classifierInfoSchema = {
  type: "object",
  required: ["model", "fallback"],
  additionalProperties: false,
  properties: { model: { type: "string" }, fallback: { type: "boolean" } },
} as const;

const jevMetricsSchema = {
  type: "object",
  required: ["score", "distribution", "confidence"],
  additionalProperties: false,
  properties: {
    score: { type: "number", minimum: 0, maximum: 3 },
    // Per-entry [0, 1] and the sum tolerance (0.02) are enforced by the
    // adapter and documented in the contract; JSON Schema cannot express the
    // sum, so the mirror does not pretend to either.
    distribution: {
      type: "array",
      minItems: 4,
      maxItems: 4,
      items: { type: "number" },
    },
    confidence: { type: "number", minimum: 0, maximum: 1 },
  },
} as const;

/**
 * Two contract branches (mirrors TypeSpec/OpenAPI): a rated result always
 * carries a level, classifier provenance, `reason: null` and the Jev metrics
 * slot (an object for the primary model, null for the reserve); a withheld
 * result always carries `level: null`, `classifier: null` and a reason code
 * and never a metrics field. Contradictory combinations are rejected by the
 * response serializer.
 */
export const analyzeResponseSchema = {
  anyOf: [
    {
      type: "object",
      required: [
        "findings",
        "rejectedFindings",
        "level",
        "status",
        "classifier",
        "reason",
        "metrics",
      ],
      additionalProperties: false,
      properties: {
        findings: findingsSchema,
        rejectedFindings: rejectedFindingsSchema,
        level: { type: "string", enum: ["none", "low", "medium", "high"] },
        status: { const: "rated" },
        classifier: classifierInfoSchema,
        reason: { type: "null" },
        metrics: { anyOf: [jevMetricsSchema, { type: "null" }] },
      },
    },
    {
      type: "object",
      required: ["findings", "rejectedFindings", "level", "status", "classifier", "reason"],
      additionalProperties: false,
      properties: {
        findings: findingsSchema,
        rejectedFindings: rejectedFindingsSchema,
        level: { type: "null" },
        status: {
          type: "string",
          enum: ["headline-only", "excluded", "unverified", "missing-classifier"],
        },
        classifier: { type: "null" },
        reason: { type: "string", enum: noLevelReasonEnum },
      },
    },
  ],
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
/**
 * Both 503 branches share one serialization schema: the serializer needs a
 * single object shape per status, and the OpenAPI drift guard still validates
 * every emitted body against its `anyOf` branch.
 */
export const serviceUnavailableErrorSchema = {
  type: "object",
  required: ["code", "message", "issues"],
  additionalProperties: false,
  properties: {
    code: { type: "string", enum: ["models_not_configured", "analysis-admission-unavailable"] },
    message: { type: "string" },
    issues: emptyIssuesSchema,
  },
} as const;

export const quotaExceededErrorSchema = {
  type: "object",
  required: ["code", "message", "issues"],
  additionalProperties: false,
  properties: {
    code: { type: "string", enum: ["ip-daily-limit", "ip-cooldown", "daily-budget-exhausted"] },
    message: { type: "string" },
    issues: emptyIssuesSchema,
  },
} as const;
