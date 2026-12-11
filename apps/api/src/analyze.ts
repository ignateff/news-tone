import { assessEvidence, LEVEL_BY_INDEX, rubric, type AssessmentStatus } from "@news-tone/shared";
import type { ModelAdapters } from "./models/index.js";
import { JEV_MODEL } from "./models/index.js";

export interface AnalyzeInput {
  title: string;
  body: string;
}

export interface AnalyzeOutput {
  findings: { type: string; source: "title" | "body"; quote: string; explanation: string }[];
  rejectedFindings: { reason: "invalid_evidence" }[];
  level: "none" | "low" | "medium" | "high" | null;
  status: "rated" | "headline-only" | "excluded" | "unverified" | "missing-classifier";
  classifier: { model: string; fallback: boolean } | null;
}

export class AnalysisUnavailableError extends Error {
  constructor() {
    super("analysis unavailable");
    this.name = "AnalysisUnavailableError";
  }
}

const STATUS_MAP: Record<Exclude<AssessmentStatus, "missing-analysis">, AnalyzeOutput["status"]> = {
  rated: "rated",
  "headline-only": "headline-only",
  excluded: "excluded",
  unverified: "unverified",
  "missing-classifier": "missing-classifier",
};

/**
 * Runs Qwen (evidence) and Jev (classifier) independently and in parallel
 * when a body is present. Publishes a level only when the evidence-derived
 * baseline agrees with the independent classifier.
 */
export async function analyze(sample: AnalyzeInput, models: ModelAdapters): Promise<AnalyzeOutput> {
  const hasBody = sample.body.trim().length > 0;

  // Start both independently; collect via allSettled semantics.
  const evidenceSettled = models.findEvidence(sample).then(
    (v) => ({ ok: true as const, value: v }),
    () => ({ ok: false as const }),
  );
  const classifierSettled = hasBody
    ? models.classify(sample).then(
        (v) => ({ ok: true as const, value: v }),
        () => ({ ok: false as const }),
      )
    : Promise.resolve({ ok: false as const });

  const [evidence, classifier] = await Promise.all([evidenceSettled, classifierSettled]);

  if (!evidence.ok) throw new AnalysisUnavailableError();

  const analysis = evidence.value;
  const decision = hasBody && classifier.ok ? { level: classifier.value.level } : null;

  const outcome = assessEvidence(sample, analysis, decision, rubric.techniques);

  // assessEvidence statuses include missing-analysis which cannot happen here
  // because analysis is non-null. Map defensively to unverified.
  const status: AnalyzeOutput["status"] =
    outcome.status === "missing-analysis" ? "unverified" : STATUS_MAP[outcome.status];

  const rejectedFindings = outcome.rejected.map(() => ({ reason: "invalid_evidence" as const }));

  return {
    findings: outcome.findings.map((f) => ({
      type: f.type,
      source: f.source,
      quote: f.quote,
      explanation: f.explanation,
    })),
    rejectedFindings,
    level:
      status === "rated" && outcome.level !== null ? (LEVEL_BY_INDEX[outcome.level] ?? null) : null,
    status,
    classifier: status === "rated" ? { model: JEV_MODEL, fallback: false } : null,
  };
}
