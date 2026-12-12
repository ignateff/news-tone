import { DatabaseSync } from "node:sqlite";

/** Per-address analyses per UTC day. */
const IP_DAILY_LIMIT = 10;
/** Minimum gap between two admitted analyses of one address. */
const IP_COOLDOWN_MS = 20_000;
const DAY_MS = 86_400_000;

const DAY_KEY = DAY_MS;
const BUSY_TIMEOUT_MS = 100;
const SCHEMA_VERSION = 1;

type AdmissionRejectionCode = "ip-daily-limit" | "ip-cooldown" | "daily-budget-exhausted";

/**
 * Where the counter store failed. `open`/`schema` and a failed rollback require
 * a repair and a restart; `begin`/`read`/`write`/`commit` are transient and the
 * next request may try again on the same connection.
 */
type AdmissionFailurePhase =
  | "open"
  | "schema"
  | "begin"
  | "read"
  | "write"
  | "commit"
  | "rollback"
  | "clock";

export interface AdmissionFailure {
  readonly phase: AdmissionFailurePhase;
  /** Static SQLite code (never the driver message) so diagnostics stay stable. */
  readonly code: string;
}

type AdmissionDecision =
  | { readonly outcome: "admitted" }
  | {
      readonly outcome: "rejected";
      readonly code: AdmissionRejectionCode;
      readonly retryAfterSeconds: number;
    }
  | { readonly outcome: "unavailable"; readonly failure: AdmissionFailure }
  /**
   * The caller went away before COMMIT. Nothing was written and nothing failed:
   * the reserve and the address counters stay exactly as they were, so a client
   * that disconnects cannot consume another client's capacity.
   */
  | { readonly outcome: "cancelled" };

interface AdmissionRequest {
  readonly ipKey: string;
  readonly reserveMicroUsd: number;
  readonly clock: () => number;
  /**
   * Client cancellation, observed at every point where the gate could still
   * avoid charging: before the transaction, before the writes, before COMMIT.
   */
  readonly signal?: AbortSignal | undefined;
}

export interface SqliteAdmission {
  decide(request: AdmissionRequest): AdmissionDecision;
  /** Last recorded failure, or null when the store has been healthy. */
  lastFailure(): AdmissionFailure | null;
  close(): void;
}

type OpenAdmissionResult =
  | { readonly ok: true; readonly admission: SqliteAdmission }
  | { readonly ok: false; readonly failure: AdmissionFailure };

const SQLITE_CODES: Readonly<Record<number, string>> = {
  5: "SQLITE_BUSY",
  6: "SQLITE_LOCKED",
  8: "SQLITE_READONLY",
  10: "SQLITE_IOERR",
  11: "SQLITE_CORRUPT",
  13: "SQLITE_FULL",
  14: "SQLITE_CANTOPEN",
  19: "SQLITE_CONSTRAINT",
  26: "SQLITE_NOTADB",
};

/** Stable diagnostic code: the SQLite primary result code, never a message. */
function staticCode(error: unknown): string {
  const errcode = (error as { errcode?: unknown } | null)?.errcode;
  if (typeof errcode === "number") return SQLITE_CODES[errcode] ?? `SQLITE_ERROR_${errcode}`;
  return "UNKNOWN";
}

const CREATE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS ip_quota (
    ip_key TEXT NOT NULL PRIMARY KEY,
    day INTEGER NOT NULL,
    admitted INTEGER NOT NULL,
    last_admitted_ms INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS daily_spend (
    id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
    day INTEGER NOT NULL,
    spent_micro_usd INTEGER NOT NULL
  ) STRICT;
`;

function schemaVersion(db: DatabaseSync) {
  return db.prepare("PRAGMA user_version").get()?.user_version;
}

function normalizeDdl(sql: string): string {
  // The supported definitions contain no quoted identifiers or string literals.
  return sql.replace(/\s+/g, "").toLowerCase();
}

/** Refuse unfamiliar schemas even if the quota statements could be prepared. */
function isSupportedSchema(db: DatabaseSync): boolean {
  if (schemaVersion(db) !== SCHEMA_VERSION) return false;

  // A dedicated counters file may not contain auxiliary tables, indexes, views
  // or triggers. SQLite's automatically generated primary-key index has no DDL.
  const declarations = db.prepare("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL").all();
  const expected = new Set(
    CREATE_SCHEMA.trim()
      .split(";")
      .filter((sql) => sql.trim() !== "")
      .map((sql) => normalizeDdl(sql.replace("IF NOT EXISTS ", ""))),
  );
  return (
    declarations.length === expected.size &&
    declarations.every(({ sql }) => typeof sql === "string" && expected.delete(normalizeDdl(sql)))
  );
}

interface IpRow {
  readonly day: number;
  readonly admitted: number;
  readonly last_admitted_ms: number;
}

interface SpendRow {
  readonly day: number;
  readonly spent_micro_usd: number;
}

function secondsUntil(targetMs: number, nowMs: number): number {
  return Math.max(1, Math.ceil((targetMs - nowMs) / 1000));
}

/**
 * Opens the counters database once per process and keeps it for the app's whole
 * lifetime. A file that is unreadable, corrupt or of a foreign schema is
 * reported as unusable instead of being deleted or recreated: dropping the file
 * would hand every address a fresh quota.
 */
export function openSqliteAdmission(options: {
  readonly path: string;
  readonly dailyBudgetMicroUsd: number;
}): OpenAdmissionResult {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(options.path);
    // Rollback journal and a full sync: a committed admission must survive a
    // crash, and the counters must stay readable by other connections.
    db.exec("PRAGMA journal_mode = DELETE");
    db.exec("PRAGMA synchronous = FULL");
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  } catch (error) {
    closeQuietly(db);
    return { ok: false, failure: { phase: "open", code: staticCode(error) } };
  }

  try {
    const fresh = db.prepare("SELECT count(*) AS tables FROM sqlite_master").get() as {
      tables: number;
    };
    if (fresh.tables === 0 && schemaVersion(db) === 0) {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.exec(CREATE_SCHEMA);
        db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
        db.exec("COMMIT");
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // The transaction never became usable; dropping the connection is enough.
        }
        throw error;
      }
    }
    if (!isSupportedSchema(db)) {
      closeQuietly(db);
      return { ok: false, failure: { phase: "schema", code: "UNKNOWN_SCHEMA" } };
    }
    return { ok: true, admission: bindAdmission(db, options.dailyBudgetMicroUsd) };
  } catch (error) {
    closeQuietly(db);
    return { ok: false, failure: { phase: "schema", code: staticCode(error) } };
  }
}

function closeQuietly(db: DatabaseSync | undefined): void {
  try {
    db?.close();
  } catch {
    // Do not leak driver details or fail shutdown over an unusable handle.
  }
}

/**
 * True when the caller has already gone away. The gate uses it to skip work it
 * could never bill for, and to roll back a half-written transaction.
 */
function isCancelled(request: AdmissionRequest): boolean {
  return request.signal?.aborted === true;
}

function bindAdmission(db: DatabaseSync, dailyBudgetMicroUsd: number): SqliteAdmission {
  const selectSpend = db.prepare("SELECT day, spent_micro_usd FROM daily_spend WHERE id = 1");
  const selectIp = db.prepare(
    "SELECT day, admitted, last_admitted_ms FROM ip_quota WHERE ip_key = ?",
  );
  const upsertIp = db.prepare(`
    INSERT INTO ip_quota (ip_key, day, admitted, last_admitted_ms)
    VALUES (?, ?, 1, ?)
    ON CONFLICT (ip_key) DO UPDATE SET
      day = excluded.day,
      admitted = CASE WHEN ip_quota.day = excluded.day THEN ip_quota.admitted + 1 ELSE 1 END,
      last_admitted_ms = excluded.last_admitted_ms
  `);
  const upsertSpend = db.prepare(`
    INSERT INTO daily_spend (id, day, spent_micro_usd)
    VALUES (1, ?, ?)
    ON CONFLICT (id) DO UPDATE SET
      day = excluded.day,
      spent_micro_usd = CASE
        WHEN daily_spend.day = excluded.day
          THEN daily_spend.spent_micro_usd + excluded.spent_micro_usd
        ELSE excluded.spent_micro_usd
      END
  `);
  const deleteStaleIps = db.prepare("DELETE FROM ip_quota WHERE day < ?");

  let fatalFailure: AdmissionFailure | null = null;
  let lastFailure: AdmissionFailure | null = null;

  function fail(phase: AdmissionFailurePhase, error?: unknown): AdmissionDecision {
    const failure: AdmissionFailure = {
      phase,
      code: error === undefined ? phase.toUpperCase() : staticCode(error),
    };
    lastFailure = failure;
    return { outcome: "unavailable", failure };
  }

  /** Rolls back after a failure inside an open transaction. */
  function abort(phase: AdmissionFailurePhase, error?: unknown): AdmissionDecision {
    const failure: AdmissionFailure = {
      phase,
      code: error === undefined ? phase.toUpperCase() : staticCode(error),
    };
    lastFailure = failure;
    try {
      db.exec("ROLLBACK");
    } catch {
      // An unusable connection cannot prove the counters are intact, so it stays
      // closed until the process is restarted after a repair.
      fatalFailure = { phase: "rollback", code: "ROLLBACK_FAILED" };
    }
    return { outcome: "unavailable", failure };
  }

  /** Rejections still roll back, because the read half of the transaction is open. */
  function reject(
    decision: Extract<AdmissionDecision, { outcome: "rejected" }>,
  ): AdmissionDecision {
    try {
      db.exec("ROLLBACK");
    } catch (error) {
      return abort("rollback", error);
    }
    return decision;
  }

  /**
   * Cancellation observed inside the open transaction. The read half is still
   * open, so roll it back; the caller gets a distinct outcome that is not a
   * failure and not a rejection, and no counter changed.
   */
  function cancelled(): AdmissionDecision {
    try {
      db.exec("ROLLBACK");
    } catch (error) {
      return abort("rollback", error);
    }
    return { outcome: "cancelled" };
  }

  /**
   * Single admission gate: one write transaction reads the clock once, applies
   * the IP quota, then the cooldown, then the global day ceiling against the
   * configured reserve, and only then writes both counters. Any failure before
   * COMMIT rolls back, so a rejected or failed attempt never consumes quota.
   */
  function decide(request: AdmissionRequest): AdmissionDecision {
    if (fatalFailure !== null) return { outcome: "unavailable", failure: fatalFailure };
    // Observed before the transaction opens: no lock is held and nothing changed.
    if (isCancelled(request)) return { outcome: "cancelled" };
    try {
      db.exec("BEGIN IMMEDIATE");
    } catch (error) {
      // No transaction is open here, so there is nothing to roll back.
      return fail("begin", error);
    }

    try {
      if (isCancelled(request)) return cancelled();
      const nowMs = request.clock();
      if (!Number.isSafeInteger(nowMs)) return abort("clock");
      const day = Math.floor(nowMs / DAY_KEY);
      const spend = selectSpend.get() as SpendRow | undefined;
      if (spend !== undefined && spend.day > day) {
        // The stored calendar is ahead of the clock: refusing is safer than
        // zeroing the ceiling or double-counting yesterday's spend.
        return abort("clock");
      }
      const ipRow = selectIp.get(request.ipKey) as IpRow | undefined;
      const dayEndMs = (day + 1) * DAY_KEY;

      const admittedToday = ipRow !== undefined && ipRow.day === day ? ipRow.admitted : 0;
      if (admittedToday >= IP_DAILY_LIMIT) {
        const cooldownRetry =
          ipRow === undefined ? 0 : secondsUntil(ipRow.last_admitted_ms + IP_COOLDOWN_MS, nowMs);
        return reject({
          outcome: "rejected",
          code: "ip-daily-limit",
          retryAfterSeconds: Math.max(cooldownRetry, secondsUntil(dayEndMs, nowMs)),
        });
      }
      if (ipRow !== undefined) {
        const elapsed = nowMs - ipRow.last_admitted_ms;
        if (elapsed < IP_COOLDOWN_MS) {
          return reject({
            outcome: "rejected",
            code: "ip-cooldown",
            retryAfterSeconds: secondsUntil(ipRow.last_admitted_ms + IP_COOLDOWN_MS, nowMs),
          });
        }
      }

      const spentToday = spend !== undefined && spend.day === day ? spend.spent_micro_usd : 0;
      if (request.reserveMicroUsd > dailyBudgetMicroUsd - spentToday) {
        return reject({
          outcome: "rejected",
          code: "daily-budget-exhausted",
          retryAfterSeconds: secondsUntil(dayEndMs, nowMs),
        });
      }

      // Last look before the counters move: the reads above can run caller
      // code (the clock), so a client can disappear while the gate decides.
      if (isCancelled(request)) return cancelled();
      if (upsertIp.run(request.ipKey, day, nowMs).changes !== 1) return abort("write");
      if (upsertSpend.run(day, request.reserveMicroUsd).changes !== 1) return abort("write");
      deleteStaleIps.run(day - 1);
    } catch (error) {
      return abort("write", error);
    }

    // Nothing is durable until COMMIT, so a cancellation seen here can still
    // roll back and leave the address with its quota and the day with its budget.
    if (isCancelled(request)) return cancelled();
    try {
      db.exec("COMMIT");
    } catch (error) {
      // A commit blocked by a concurrent reader left the transaction open; the
      // rolled-back attempt must not consume quota, so the next request may
      // retry on this same connection.
      const decision = abort("commit", error);
      return fatalFailure !== null ? { outcome: "unavailable", failure: fatalFailure } : decision;
    }
    return { outcome: "admitted" };
  }

  return {
    decide,
    lastFailure: () => lastFailure,
    close: () => closeQuietly(db),
  };
}
