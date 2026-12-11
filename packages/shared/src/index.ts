import rubricJson from "../rubric.json" with { type: "json" };

export {
  assessEvidence,
  LEVEL_BY_INDEX,
  LEVEL_IDS,
  type Assessment,
  type AssessmentStatus,
  type ClassifierDecision,
  type EvidenceAnalysis,
  type LevelId,
  type Sample,
  type SourceField,
  type VerifiedFinding,
} from "./assess-evidence.js";

export interface RubricTechnique {
  label: string;
  criterion: string;
}

export interface RubricLevel {
  label: string;
  criterion: string;
}

export interface Rubric {
  levels: RubricLevel[];
  techniques: Record<string, RubricTechnique>;
}

export const rubric = rubricJson as unknown as Rubric;
export const techniques: Record<string, RubricTechnique> = rubric.techniques;
export const levels: RubricLevel[] = rubric.levels;
