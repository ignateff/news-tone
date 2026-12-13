import {
  assessEvidence,
  LEVEL_BY_INDEX,
  rubric,
  type LevelId,
  type VerifiedFinding,
} from "@news-tone/shared";

/**
 * Single server-side publication policy (KB-007): decides whether an overall
 * level is published and, when it is not, which closed reason explains why.
 * Both the live analyze handler and the `pnpm eval:fallback` run feed their
 * outcomes through this module, so the candidate evaluation measures exactly
 * the behavior users see. The evidence math itself stays in `assessEvidence`.
 */

type NoLevelReason =
  | "evidence-unavailable"
  | "evidence-unverified"
  | "outside-scale-satire"
  | "outside-scale-advertisement"
  | "outside-scale-opinion"
  | "headline-only"
  | "classifier-unavailable"
  | "level-mismatch";

type ResultStatus = "rated" | "headline-only" | "excluded" | "unverified" | "missing-classifier";

interface PublishedFinding {
  type: string;
  source: "title" | "body";
  quote: string;
  explanation: string;
  strength: 1 | 2;
}

/**
 * Metrics the primary classifier produced alongside its level. Callers that
 * only have a level (the reserve classifier, the eval script) simply omit
 * them; a rated result then still carries `metrics: null`.
 */
interface ClassifierMetrics {
  score: number;
  distribution: number[];
  confidence: number;
}

export interface Publication {
  findings: PublishedFinding[];
  rejectedFindings: { reason: "invalid_evidence" }[];
  level: LevelId | null;
  status: ResultStatus;
  classifier: { model: string; fallback: boolean } | null;
  reason: NoLevelReason | null;
  /**
   * Present only on a rated result: the primary classifier's metrics, or null
   * when the level came from the reserve model. Withheld results must not
   * carry the property at all (the withheld contract branch forbids it).
   */
  metrics?: ClassifierMetrics | null;
}

export interface EvidenceLike {
  genre?: unknown;
  findings?: unknown;
}

export interface PublicationInput {
  sample: { title: string; body: string };
  /** Null (or an unusable shape / unknown genre) means the search failed. */
  evidence: EvidenceLike | null;
  classifierLevel: number | null;
  classifierInfo: { model: string; fallback: boolean } | null;
  /**
   * Metrics of the classifier that supplied `classifierLevel`. Only the
   * primary classifier has them; the reserve and every abandoned path leave
   * this undefined, which publishes `metrics: null`.
   */
  classifierMetrics?: ClassifierMetrics | null;
}

const SEARCH_GENRES = ["news", "satire", "advertisement", "opinion"] as const;
type SearchGenre = (typeof SEARCH_GENRES)[number];

const EXCLUDED_REASONS: Record<Exclude<SearchGenre, "news">, NoLevelReason> = {
  satire: "outside-scale-satire",
  advertisement: "outside-scale-advertisement",
  opinion: "outside-scale-opinion",
};

function usableEvidence(evidence: EvidenceLike | null): evidence is Required<EvidenceLike> {
  return (
    evidence !== null &&
    typeof evidence.genre === "string" &&
    (SEARCH_GENRES as readonly string[]).includes(evidence.genre) &&
    Array.isArray(evidence.findings)
  );
}

function rejectedOf(outcome: ReturnType<typeof assessEvidence>): Publication["rejectedFindings"] {
  return outcome.rejected.map(() => ({ reason: "invalid_evidence" as const }));
}

function toPublished(findings: VerifiedFinding[]): PublishedFinding[] {
  return findings.map((f) => ({
    type: f.type,
    source: f.source,
    quote: f.quote,
    explanation: f.explanation,
    strength: f.strength,
  }));
}

/**
 * Whether the evidence-derived baseline can justify publishing a level at all
 * (valid news search, non-empty body, and at least the empty-findings case).
 * This single criterion gates both the fallback call and publication.
 */
export function canEvaluateBaseline(
  sample: { title: string; body: string },
  evidence: EvidenceLike | null,
): boolean {
  if (!usableEvidence(evidence) || evidence.genre !== "news") return false;
  if (!sample.body.trim()) return false;
  const outcome = assessEvidence(sample, evidence, null, rubric.techniques);
  return outcome.baseline !== null;
}

export function publishResult(input: PublicationInput): Publication {
  const { sample, evidence, classifierLevel, classifierInfo, classifierMetrics } = input;

  // 1. Search failed or returned an unusable answer (incl. unknown genre).
  if (!usableEvidence(evidence)) {
    return {
      findings: [],
      rejectedFindings: [],
      level: null,
      status: "unverified",
      classifier: null,
      reason: "evidence-unavailable",
    };
  }

  const genre = evidence.genre as SearchGenre;
  const outcome = assessEvidence(sample, evidence, null, rubric.techniques);

  // 2. Material outside the news scale. Takes priority over headline-only:
  //    even a satirical headline with no body is outside the scale.
  if (genre !== "news") {
    return {
      findings: [],
      rejectedFindings: rejectedOf(outcome),
      level: null,
      status: "excluded",
      classifier: null,
      reason: EXCLUDED_REASONS[genre],
    };
  }

  // 3. Headline only: show verified findings, never a level.
  if (!sample.body.trim()) {
    return {
      findings: toPublished(outcome.findings),
      rejectedFindings: rejectedOf(outcome),
      level: null,
      status: "headline-only",
      classifier: null,
      reason: "headline-only",
    };
  }

  // 4. Candidates existed but none verified verbatim. A valid empty list is
  //    different: it yields baseline 0 below, not this branch.
  const rawFindings = evidence.findings as unknown[];
  if (rawFindings.length > 0 && outcome.findings.length === 0) {
    return {
      findings: [],
      rejectedFindings: rejectedOf(outcome),
      level: null,
      status: "unverified",
      classifier: null,
      reason: "evidence-unverified",
    };
  }

  // 5. Evidence is usable but no valid classifier level (primary and any
  //    fallback both failed, or no classifier was consulted).
  if (classifierLevel === null) {
    return {
      findings: toPublished(outcome.findings),
      rejectedFindings: rejectedOf(outcome),
      level: null,
      status: "missing-classifier",
      classifier: null,
      reason: "classifier-unavailable",
    };
  }

  // 6. Classifier disagrees with the evidence-derived baseline.
  if (classifierLevel !== outcome.baseline) {
    return {
      findings: toPublished(outcome.findings),
      rejectedFindings: rejectedOf(outcome),
      level: null,
      status: "unverified",
      classifier: null,
      reason: "level-mismatch",
    };
  }

  // 7. Agreement: publish the level with its provenance. A rated result
  // must always carry both a level and classifier provenance (contract
  // invariant); agreement without provenance withholds instead of
  // publishing an unattributed level.
  const baseline = outcome.baseline;
  const level = baseline === null ? undefined : LEVEL_BY_INDEX[baseline];
  if (level === undefined || classifierInfo === null || !classifierInfo.model) {
    return {
      findings: toPublished(outcome.findings),
      rejectedFindings: rejectedOf(outcome),
      level: null,
      status: "missing-classifier",
      classifier: null,
      reason: "classifier-unavailable",
    };
  }
  return {
    findings: toPublished(outcome.findings),
    rejectedFindings: rejectedOf(outcome),
    level,
    status: "rated",
    classifier: classifierInfo,
    reason: null,
    // Metrics describe the level that was actually published: when the level
    // came from the reserve classifier there are none to publish.
    metrics: classifierInfo.fallback ? null : (classifierMetrics ?? null),
  };
}
