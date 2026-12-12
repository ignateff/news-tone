import type { ModelOperationId, OperationDefinition, OperationDefinitions } from "./opencode-go.js";

/**
 * Billed class of a tariff component. Input-side components are charged per
 * token of the published context limit; the output component per token of the
 * published billable-output limit.
 */
type TariffCategory = "input" | "cache-read" | "cache-write" | "output";

interface TariffRate {
  readonly category: TariffCategory;
  /** Published rate in nano-USD (1e-9 USD) per token, an integer to keep the estimate exact. */
  readonly nanoUsdPerToken: number;
}

/**
 * Published tariff of one provider model. Limits and rates are keyed by the
 * model identifier the adapters put on the wire, so an operation that names a
 * model without an entry here counts as unknown cost, never as free.
 */
interface ModelTariff {
  /** Published hard context limit in tokens (material + instructions + framing). */
  readonly contextLimitTokens: number;
  /** Published upper bound of billable output tokens. */
  readonly maxOutputTokens: number;
  readonly tariffs: readonly TariffRate[];
  readonly source: { readonly url: string; readonly checkedOn: string };
}

interface PublishedTariff extends ModelTariff {
  readonly endpoint: string;
  readonly model: string;
}

/** One paid provider operation together with the tariff that prices it. */
export interface CostedOperation extends OperationDefinition, ModelTariff {}

/**
 * A cost profile must describe every operation the server assembly can invoke.
 * A missing entry means "unknown cost", never "free".
 */
export type OperationCostProfile = {
  readonly [K in ModelOperationId]: CostedOperation | undefined;
};

const OPERATION_IDS: readonly ModelOperationId[] = ["findEvidence", "classify", "classifyFallback"];

const CATALOG_URL = "https://opencode.ai/inference/go/v1/models";
const CHECKED_ON = "2026-12-11";

/**
 * Published OpenCode Go tariffs per model, per million tokens: `qwen3.8-flash`
 * input 0.15, cache read 0.016, cache write 0.20, output 0.47 USD; `jev-1.14`
 * System One input 0.042 USD, output free by the Go documentation.
 */
// Pin published rates to what was checked, not to the current adapter constants.
// A wire-target change must not silently relabel an old tariff.
const QWEN_TARIFF: PublishedTariff = {
  endpoint: "https://opencode.ai/inference/go/openai/v1/chat/completions",
  model: "qwen3.8-flash",
  contextLimitTokens: 1_000_000,
  maxOutputTokens: 131_072,
  tariffs: [
    { category: "input", nanoUsdPerToken: 150 },
    { category: "cache-read", nanoUsdPerToken: 16 },
    { category: "cache-write", nanoUsdPerToken: 200 },
    { category: "output", nanoUsdPerToken: 470 },
  ],
  source: { url: CATALOG_URL, checkedOn: CHECKED_ON },
};

const JEV_TARIFF: PublishedTariff = {
  endpoint: "https://opencode.ai/inference/go/systemone/v1/systemone",
  model: "jev-1.14",
  contextLimitTokens: 64_000,
  maxOutputTokens: 0,
  tariffs: [{ category: "input", nanoUsdPerToken: 42 }],
  source: { url: CATALOG_URL, checkedOn: CHECKED_ON },
};

/**
 * Conservative micro-USD cost of the worst supported analysis.
 *
 * Every reachable paid operation of one analyze request is summed with its
 * maximum number of paid attempts (a timed-out attempt is still billed), the
 * full published context limit as billed input, and the published billable
 * output limit. Input-side components (prompt, cache read, cache write) are
 * summed rather than assumed mutually exclusive, because the provider does not
 * promise that a request hits the cache, and the cache-write rate is the more
 * expensive one. No discounts, no cache-hit assumptions.
 *
 * Reference figures for the rates above: 427_604 µUSD per Qwen chat attempt
 * and 2_688 µUSD for the Jev classification; two evidence attempts (the timeout
 * retry included) plus one fallback and one Jev classification give
 * 1_285_500 µUSD.
 */
export const OPENCODE_GO_COST_PROFILE: OperationCostProfile = {
  findEvidence: { ...QWEN_TARIFF, id: "findEvidence", maxAttempts: 2 },
  classify: { ...JEV_TARIFF, id: "classify", maxAttempts: 1 },
  classifyFallback: { ...QWEN_TARIFF, id: "classifyFallback", maxAttempts: 1 },
};

export type MinimumReserve =
  | { readonly ok: true; readonly microUsd: number }
  | {
      readonly ok: false;
      readonly code: "cost-profile-incomplete" | "cost-profile-mismatch" | "cost-profile-overflow";
    };

const NANO_USD_PER_MICRO_USD = 1_000n;

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Ceiling of one paid attempt in micro-USD. Rounding happens per attempt, after
 * summing its components, so fractional micro-USD never rounds down.
 */
function attemptCostMicroUsd(operation: CostedOperation): bigint | null {
  if (!isCount(operation.maxAttempts) || operation.maxAttempts < 1) return null;
  if (!isCount(operation.contextLimitTokens) || operation.contextLimitTokens < 1) return null;
  if (!isCount(operation.maxOutputTokens)) return null;
  if (!Array.isArray(operation.tariffs) || operation.tariffs.length === 0) return null;
  let total = 0n;
  for (const tariff of operation.tariffs) {
    if (!isCount(tariff.nanoUsdPerToken)) return null;
    const tokens =
      tariff.category === "output" ? operation.maxOutputTokens : operation.contextLimitTokens;
    total += BigInt(tariff.nanoUsdPerToken) * BigInt(tokens);
  }
  if (total <= 0n) return null;
  return (total + NANO_USD_PER_MICRO_USD - 1n) / NANO_USD_PER_MICRO_USD;
}

/**
 * True when the profile prices exactly the operation the assembly will run. A
 * drifted endpoint, model or attempt cap means the estimate is about a
 * different call than the one that gets billed, so the reserve cannot be
 * trusted in either direction.
 */
function pricesSameOperation(
  costed: CostedOperation,
  declared: OperationDefinition | undefined,
): boolean {
  return (
    declared !== undefined &&
    costed.id === declared.id &&
    costed.endpoint === declared.endpoint &&
    costed.model === declared.model &&
    costed.maxAttempts === declared.maxAttempts
  );
}

/**
 * Minimum reserve (micro-USD) that covers the worst supported analysis over all
 * operations of the profile, verified against the operations the assembly can
 * actually run. A profile with any unknown operation, or one that prices a
 * different endpoint/model/attempt count than the adapters use, yields no
 * partial sum: the whole estimate is unusable, so paid analysis must stay
 * closed instead of under-reserving.
 */
export function minimumReserveMicroUsd(
  profile: Readonly<Partial<Record<ModelOperationId, CostedOperation | undefined>>>,
  operations: OperationDefinitions | undefined,
): MinimumReserve {
  if (operations === undefined) return { ok: false, code: "cost-profile-incomplete" };
  // An entry that is not an operation of this assembly is drift as well: it
  // means the profile was built from a different operation set.
  for (const id of Object.keys(profile) as ModelOperationId[]) {
    if (!OPERATION_IDS.includes(id)) return { ok: false, code: "cost-profile-mismatch" };
  }
  let total = 0n;
  for (const id of OPERATION_IDS) {
    const operation = profile[id];
    if (!operation) return { ok: false, code: "cost-profile-incomplete" };
    if (!pricesSameOperation(operation, operations[id])) {
      return { ok: false, code: "cost-profile-mismatch" };
    }
    const attempt = attemptCostMicroUsd(operation);
    if (attempt === null) return { ok: false, code: "cost-profile-incomplete" };
    total += attempt * BigInt(operation.maxAttempts);
  }
  if (total <= 0n) return { ok: false, code: "cost-profile-incomplete" };
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) return { ok: false, code: "cost-profile-overflow" };
  return { ok: true, microUsd: Number(total) };
}
