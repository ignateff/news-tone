import { statSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import type { MinimumReserve } from "../models/cost-profile.js";
import { parseIpHashKey, parseTrustedProxies, type TrustedProxy } from "./client-ip.js";

const ADMISSION_ENV = {
  quotasDisabled: "ANALYSIS_QUOTAS_DISABLED",
  dailyBudgetMicroUsd: "ANALYSIS_DAILY_BUDGET_MICROUSD",
  maxCostMicroUsd: "ANALYSIS_MAX_COST_MICROUSD",
  sqlitePath: "ANALYSIS_SQLITE_PATH",
  ipHashKey: "ANALYSIS_IP_HASH_KEY",
  trustedProxies: "ANALYSIS_TRUSTED_PROXIES",
} as const;

type AdmissionEnv = Readonly<Record<string, string | undefined>>;

/**
 * Static reason a config is unusable. It is never sent to a client: the HTTP
 * answer is always the generic `analysis-admission-unavailable` refusal, and
 * the code is only surfaced to the operator (startup diagnostic) and tests.
 */
type AdmissionConfigIssue =
  | "quota-flag-invalid"
  | "cost-profile-incomplete"
  | "cost-profile-mismatch"
  | "cost-profile-overflow"
  | "daily-budget-invalid"
  | "max-cost-invalid"
  | "reserve-below-minimum"
  | "sqlite-path-invalid"
  | "ip-hash-key-invalid"
  | "trusted-proxies-invalid";

export type AdmissionConfig =
  | { readonly mode: "disabled" }
  | { readonly mode: "unavailable"; readonly issue: AdmissionConfigIssue }
  | {
      readonly mode: "enabled";
      readonly sqlitePath: string;
      readonly ipHashKey: Buffer;
      readonly dailyBudgetMicroUsd: number;
      readonly reserveMicroUsd: number;
      readonly trustedProxies: readonly TrustedProxy[];
    };

const POSITIVE_DECIMAL = /^[0-9]+$/;

function parsePositiveDecimal(raw: string | undefined): number | null {
  if (typeof raw !== "string" || !POSITIVE_DECIMAL.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) return null;
  return value;
}

/**
 * An absolute path to a regular file whose directory already exists. Missing
 * file is fine (the store creates it); `:memory:`, URIs, directories, special
 * files and relative paths are not, because the counters must survive a restart
 * on a mounted volume.
 */
function isUsableSqlitePath(raw: string | undefined): raw is string {
  if (typeof raw !== "string" || raw.trim() === "" || raw !== raw.trim()) return false;
  if (!isAbsolute(raw)) return false;
  if (raw.startsWith("file:") || raw.includes("mode=")) return false;
  try {
    const stats = statSync(raw);
    return stats.isFile();
  } catch {
    try {
      return statSync(dirname(raw)).isDirectory();
    } catch {
      return false;
    }
  }
}

/**
 * Admission configuration, closed by default.
 *
 * Quotas may only be switched off by the combination `NODE_ENV=development` and
 * `ANALYSIS_QUOTAS_DISABLED=1`; in that mode SQLite is not opened and no
 * production parameter is read. Every other mode requires a usable configuration:
 * a valid cost profile, a daily budget, a max-cost ceiling that covers the worst
 * supported analysis, a persistent SQLite path, a 32-byte IP hash key and an
 * unambiguous trusted-proxy list. Any deviation yields the typed refusal instead
 * of silently running unlimited.
 */
export function parseAdmissionConfig(
  env: AdmissionEnv,
  minimumReserve: MinimumReserve,
): AdmissionConfig {
  const flag = env[ADMISSION_ENV.quotasDisabled];
  if (flag === "1") {
    // Only an explicit development mode may skip quotas; elsewhere "disabled"
    // is exactly the fail-open state this gate exists to prevent.
    return env.NODE_ENV === "development"
      ? { mode: "disabled" }
      : { mode: "unavailable", issue: "quota-flag-invalid" };
  }
  if (flag !== undefined && flag !== "0") {
    return { mode: "unavailable", issue: "quota-flag-invalid" };
  }
  if (!minimumReserve.ok) return { mode: "unavailable", issue: minimumReserve.code };

  const dailyBudgetMicroUsd = parsePositiveDecimal(env[ADMISSION_ENV.dailyBudgetMicroUsd]);
  if (dailyBudgetMicroUsd === null) return { mode: "unavailable", issue: "daily-budget-invalid" };

  const maxCostMicroUsd = parsePositiveDecimal(env[ADMISSION_ENV.maxCostMicroUsd]);
  if (maxCostMicroUsd === null) return { mode: "unavailable", issue: "max-cost-invalid" };
  if (maxCostMicroUsd < minimumReserve.microUsd) {
    return { mode: "unavailable", issue: "reserve-below-minimum" };
  }

  const sqlitePath = env[ADMISSION_ENV.sqlitePath];
  if (!isUsableSqlitePath(sqlitePath)) return { mode: "unavailable", issue: "sqlite-path-invalid" };

  const ipHashKey = parseIpHashKey(env[ADMISSION_ENV.ipHashKey]);
  if (ipHashKey === null) return { mode: "unavailable", issue: "ip-hash-key-invalid" };

  const trustedProxies = parseTrustedProxies(env[ADMISSION_ENV.trustedProxies]);
  if (!trustedProxies.ok) return { mode: "unavailable", issue: "trusted-proxies-invalid" };

  return {
    mode: "enabled",
    sqlitePath,
    ipHashKey,
    dailyBudgetMicroUsd,
    reserveMicroUsd: maxCostMicroUsd,
    trustedProxies: trustedProxies.proxies,
  };
}
