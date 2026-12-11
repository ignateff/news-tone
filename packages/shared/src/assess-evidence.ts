export type SourceField = "title" | "body";

export interface Sample {
  title: string;
  body: string;
}

export interface EvidenceAnalysis {
  genre?: unknown;
  findings?: unknown;
}

export interface ClassifierDecision {
  level: number;
}

export interface VerifiedFinding {
  type: string;
  source: SourceField;
  quote: string;
  explanation: string;
  strength: 1 | 2;
  headlineMismatch: boolean;
}

export type AssessmentStatus =
  | "rated"
  | "missing-analysis"
  | "headline-only"
  | "excluded"
  | "unverified"
  | "missing-classifier";

export interface Assessment {
  findings: VerifiedFinding[];
  rejected: unknown[];
  baseline: number | null;
  level: number | null;
  status: AssessmentStatus;
}

export const LEVEL_IDS = ["none", "low", "medium", "high"] as const;
export type LevelId = (typeof LEVEL_IDS)[number];

export const LEVEL_BY_INDEX: Record<number, LevelId> = {
  0: "none",
  1: "low",
  2: "medium",
  3: "high",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Pure evidence check ported from the prototype (`logic.mjs`).
 * A finding is accepted only when its quote occurs verbatim in the field it
 * claims as source. Invalid entries are rejected, never thrown on.
 */
export function assessEvidence(
  sample: Sample,
  analysis: EvidenceAnalysis | null,
  decision: ClassifierDecision | null,
  techniques: Record<string, unknown>,
): Assessment {
  const findings: VerifiedFinding[] = [];
  const rejected: unknown[] = [];
  const seen = new Set<string>();
  const rawFindings = Array.isArray(analysis?.findings) ? analysis.findings : [];
  for (const finding of rawFindings) {
    if (!isRecord(finding)) {
      rejected.push(finding);
      continue;
    }
    const { type, source, quote, explanation, strength, headlineMismatch } = finding;
    const text = source === "title" ? sample.title : source === "body" ? sample.body : undefined;
    if (
      typeof type !== "string" ||
      !Object.hasOwn(techniques, type) ||
      (source !== "title" && source !== "body") ||
      typeof quote !== "string" ||
      !quote.trim() ||
      typeof text !== "string" ||
      !text.includes(quote) ||
      typeof explanation !== "string" ||
      !explanation.trim() ||
      (strength !== 1 && strength !== 2)
    ) {
      rejected.push(finding);
      continue;
    }

    const key = `${source}:${type}:${quote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    findings.push({
      type,
      source,
      quote,
      explanation,
      strength,
      headlineMismatch:
        headlineMismatch === true &&
        type === "clickbait" &&
        source === "title" &&
        Boolean(sample.body.trim()),
    });
  }

  const weightByTechnique = new Map<string, number>();
  for (const finding of findings) {
    const weight = finding.headlineMismatch && finding.strength === 2 ? 3 : finding.strength;
    weightByTechnique.set(finding.type, Math.max(weightByTechnique.get(finding.type) ?? 0, weight));
  }
  const weight = [...weightByTechnique.values()].reduce((sum, value) => sum + value, 0);
  const genreExcluded = analysis !== null && analysis !== undefined && analysis.genre !== "news";
  const baseline =
    analysis && !genreExcluded && sample.body.trim() && (findings.length || !rejected.length)
      ? Math.min(3, weight)
      : null;

  let status: AssessmentStatus = "rated";
  if (!analysis) status = "missing-analysis";
  else if (!sample.body.trim()) status = "headline-only";
  else if (genreExcluded) status = "excluded";
  else if (baseline === null) status = "unverified";
  else if (!decision) status = "missing-classifier";
  else if (decision.level !== baseline) status = "unverified";

  return {
    findings: genreExcluded ? [] : findings,
    rejected,
    baseline,
    level: status === "rated" ? baseline : null,
    status,
  };
}
