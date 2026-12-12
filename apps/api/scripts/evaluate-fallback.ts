/**
 * Live evaluation of the fallback classifier candidate (Qwen via the same
 * adapters and prompt as the app) on the 18 synthetic prototype materials.
 * Run: pnpm eval:fallback  (needs OPENCODE_API_KEY / JEV_OPENCODE_API_KEY)
 *
 * Jev unavailability is modeled, not queried: the candidate's level is fed
 * into the shared publication policy as the only classifier outcome, exactly
 * as the handler does after a Jev failure. The isolated candidate call on a
 * headline-only material is a measurement, not a production call.
 * Output contains only synthetic ids, levels and safe outcome codes.
 */
import { readFileSync } from "node:fs";
import { rubric, LEVEL_IDS, type LevelId } from "@news-tone/shared";
import {
  createOpenCodeGoModels,
  FALLBACK_CLASSIFIER_PROMPT_VERSION,
  QWEN_MODEL,
  type ModelAdapters,
} from "../src/models/index.js";
import { publishResult } from "../src/publication.js";

export interface EvalCase {
  id: string;
  pair?: string;
  title: string;
  body: string;
  expected: number | null;
  techniques?: string[];
  note?: string;
}

export interface EvalRow {
  id: string;
  pair: string | null;
  special: "headline-only" | "satire" | "advertisement" | "opinion" | null;
  expected: number | null;
  candidateLevel: number | null;
  candidateOutcome: "answered" | "no-answer";
  baselineLevel: number | null;
  publishedLevel: LevelId | null;
  publishedReason: string | null;
}

export interface EvalSummary {
  total: number;
  scaled: number;
  candidateAnswered: number;
  candidateExact: number;
  neutralTotal: number;
  neutralAnswered: number;
  neutralOverestimated: number;
  pairsTotal: number;
  pairsBothAnswered: number;
  pairsDistinguished: number;
  agreementWithFindings: number;
  agreementEligible: number;
  publishedTotal: number;
  publishedExact: number;
  specialWithExpectedReason: number;
  specialsTotal: number;
}

export const SPECIAL_IDS = ["headline-only", "satire", "advertisement", "opinion"] as const;

export function expectedSpecialReason(id: string): string | null {
  switch (id) {
    case "headline-only":
      return "headline-only";
    case "satire":
      return "outside-scale-satire";
    case "advertisement":
      return "outside-scale-advertisement";
    case "opinion":
      return "outside-scale-opinion";
    default:
      return null;
  }
}

async function settled<T>(promise: Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  try {
    return { ok: true, value: await promise };
  } catch {
    return { ok: false };
  }
}

/**
 * Runs every case through the search adapter and the isolated candidate
 * classifier (sequentially, no retries), then applies the shared
 * publication policy with Jev modeled as unavailable.
 */
export async function runEvaluation(
  cases: EvalCase[],
  models: Pick<ModelAdapters, "findEvidence" | "classifyFallback">,
): Promise<EvalRow[]> {
  const rows: EvalRow[] = [];
  for (const item of cases) {
    const sample = { title: item.title, body: item.body };
    const special = (SPECIAL_IDS as readonly string[]).includes(item.id)
      ? (item.id as EvalRow["special"])
      : null;

    const [evidence, candidate] = await Promise.all([
      settled(models.findEvidence(sample)),
      settled(models.classifyFallback(sample)),
    ]);

    const evidenceValue = evidence.ok ? evidence.value : null;
    const candidateLevel = candidate.ok ? candidate.value.level : null;

    // Baseline is the level the verified findings alone imply — recovered by
    // publishing with a classifier level guaranteed to mismatch is not
    // possible, so compute it via the policy's published level when the
    // candidate agrees, else via a dedicated probe: publish with level -1
    // mismatch keeps findings, but baseline itself is exposed by comparing.
    // Simpler and exact: recompute through publishResult agreement below.
    const published = publishResult({
      sample,
      evidence: evidenceValue,
      classifierLevel: candidateLevel,
      classifierInfo: candidateLevel !== null ? { model: QWEN_MODEL, fallback: true } : null,
    });

    const baselineLevel =
      published.status === "rated" || published.reason === "level-mismatch"
        ? baselineOf(published, candidateLevel, evidenceValue, sample)
        : baselineOf(published, candidateLevel, evidenceValue, sample);

    rows.push({
      id: item.id,
      pair: item.pair ?? null,
      special,
      expected: item.expected,
      candidateLevel,
      candidateOutcome: candidate.ok ? "answered" : "no-answer",
      baselineLevel,
      publishedLevel: published.level,
      publishedReason: published.reason,
    });
  }
  return rows;
}

function baselineOf(
  published: ReturnType<typeof publishResult>,
  candidateLevel: number | null,
  evidence: { genre?: unknown; findings?: unknown } | null,
  sample: { title: string; body: string },
): number | null {
  if (published.status === "rated" && published.level !== null && candidateLevel !== null) {
    return candidateLevel;
  }
  if (!evidence || evidence.genre !== "news" || !sample.body.trim()) return null;
  // Recompute the evidence baseline with assessEvidence through the policy by
  // asking what level would have published: try each level; the agreeing one
  // is the baseline. Only used for reporting.
  for (let level = 0; level <= 3; level++) {
    const probe = publishResult({
      sample,
      evidence,
      classifierLevel: level,
      classifierInfo: { model: "probe", fallback: true },
    });
    if (probe.status === "rated") return level;
  }
  return null;
}

export function summarize(rows: EvalRow[]): EvalSummary {
  const scaled = rows.filter((r) => r.expected !== null);
  const candidateAnswered = scaled.filter((r) => r.candidateLevel !== null);
  const neutral = scaled.filter((r) => r.expected === 0);
  const neutralAnswered = neutral.filter((r) => r.candidateLevel !== null);
  const publishedRows = rows.filter((r) => r.publishedLevel !== null);

  const pairs = new Map<string, EvalRow[]>();
  for (const row of scaled) {
    if (row.pair) pairs.set(row.pair, [...(pairs.get(row.pair) ?? []), row]);
  }
  let pairsBothAnswered = 0;
  let pairsDistinguished = 0;
  for (const members of pairs.values()) {
    if (members.length === 2 && members.every((m) => m.candidateLevel !== null)) {
      pairsBothAnswered++;
      const [a, b] = members as [EvalRow, EvalRow];
      const low = a.expected! < b.expected! ? a : b;
      const high = low === a ? b : a;
      if ((high.candidateLevel ?? -1) > (low.candidateLevel ?? -1)) pairsDistinguished++;
    }
  }

  const eligible = rows.filter((r) => r.baselineLevel !== null && r.candidateLevel !== null);
  const specials = rows.filter((r) => r.special !== null);

  return {
    total: rows.length,
    scaled: scaled.length,
    candidateAnswered: candidateAnswered.length,
    candidateExact: candidateAnswered.filter((r) => r.candidateLevel === r.expected).length,
    neutralTotal: neutral.length,
    neutralAnswered: neutralAnswered.length,
    neutralOverestimated: neutralAnswered.filter((r) => (r.candidateLevel ?? 0) > 0).length,
    pairsTotal: pairs.size,
    pairsBothAnswered,
    pairsDistinguished,
    agreementWithFindings: eligible.filter((r) => r.candidateLevel === r.baselineLevel).length,
    agreementEligible: eligible.length,
    publishedTotal: publishedRows.length,
    publishedExact: publishedRows.filter(
      (r) => r.publishedLevel !== null && LEVEL_IDS.indexOf(r.publishedLevel) === r.expected,
    ).length,
    specialWithExpectedReason: specials.filter(
      (r) => r.publishedReason === expectedSpecialReason(r.id),
    ).length,
    specialsTotal: specials.length,
  };
}

export function formatReport(rows: EvalRow[], summary: EvalSummary): string {
  const lines: string[] = [];
  lines.push(
    `fallback-candidate: ${QWEN_MODEL} prompt=${FALLBACK_CLASSIFIER_PROMPT_VERSION} cases=${summary.total} date=${new Date().toISOString().slice(0, 10)}`,
  );
  for (const row of rows) {
    lines.push(
      [
        row.id,
        `expected=${row.expected ?? "-"}`,
        `candidate=${row.candidateLevel === null ? "no-answer" : LEVEL_IDS[row.candidateLevel]}`,
        `baseline=${row.baselineLevel === null ? "-" : LEVEL_IDS[row.baselineLevel]}`,
        `published=${row.publishedLevel ?? "-"}`,
        `reason=${row.publishedReason ?? "-"}`,
      ].join(" "),
    );
  }
  lines.push(
    `summary scaled=${summary.scaled} candidateAnswered=${summary.candidateAnswered}/${summary.scaled} exact=${summary.candidateExact}/${summary.candidateAnswered} neutralOver=${summary.neutralOverestimated}/${summary.neutralAnswered} pairsDistinguished=${summary.pairsDistinguished}/${summary.pairsBothAnswered} (total pairs ${summary.pairsTotal}) agreement=${summary.agreementWithFindings}/${summary.agreementEligible} publishedExact=${summary.publishedExact}/${summary.publishedTotal} specialsOk=${summary.specialWithExpectedReason}/${summary.specialsTotal}`,
  );
  return lines.join("\n");
}

async function main(): Promise<void> {
  const apiKey = process.env.OPENCODE_API_KEY || process.env.JEV_OPENCODE_API_KEY;
  if (!apiKey) {
    console.error(
      "eval:fallback requires OPENCODE_API_KEY (or JEV_OPENCODE_API_KEY) in the server environment.",
    );
    process.exit(2);
  }
  const casesUrl = new URL("../test/fixtures/proto-news-tone/cases.json", import.meta.url);
  const cases = JSON.parse(readFileSync(casesUrl, "utf8")) as EvalCase[];
  const models = createOpenCodeGoModels({ apiKey, rubric });
  const rows = await runEvaluation(cases, models);
  console.log(formatReport(rows, summarize(rows)));
}

const isMain =
  process.argv[1] !== undefined &&
  new URL(import.meta.url).pathname.endsWith(
    process.argv[1].replaceAll("\\", "/").split("/").pop() ?? "",
  );

if (isMain) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : "eval failed");
    process.exit(1);
  });
}
