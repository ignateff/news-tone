import { rubric } from "@news-tone/shared";
import { admissionDiagnosticsOf, buildApp } from "./app.js";
import { createOpenCodeGoModels } from "./models/index.js";

/** Internal container setting: loopback port of the Next.js server to proxy to. */
const WEB_PROXY_PORT_ENV = "NEWS_TONE_WEB_PROXY_PORT";

/**
 * Reads the optional internal web port. A malformed value is a start-up error:
 * silently ignoring it would publish an API-only site in the container.
 */
function parseWebProxyPort(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === "") return undefined;
  if (!/^[0-9]+$/.test(raw)) return Number.NaN;
  const value = Number(raw);
  return value >= 1 && value <= 65535 ? value : Number.NaN;
}

const webProxyPort = parseWebProxyPort(process.env[WEB_PROXY_PORT_ENV]);
if (webProxyPort !== undefined && Number.isNaN(webProxyPort)) {
  console.error(`${WEB_PROXY_PORT_ENV} must be an integer in 1..65535`);
  process.exit(1);
}

const apiKey = process.env.OPENCODE_API_KEY || process.env.JEV_OPENCODE_API_KEY;
const models = apiKey ? createOpenCodeGoModels({ apiKey, rubric }) : null;

const app = buildApp({
  models,
  ...(webProxyPort === undefined ? {} : { webProxyPort }),
  // Bounded idle keep-alive: a response that finishes just after the stop signal
  // must not hold the process open for Fastify's 72-second default, which would
  // eat the whole container stop budget. Five seconds matches the usual proxy
  // idle timeout and keeps a deploy responsive.
  keepAliveTimeoutMs: 5_000,
});

// One static line per start: which admission mode is active and, when it fails
// closed, the fixed reason code (never an address, key or filesystem path).
// Without it a 503 storm is invisible in logs, since requests must not leak
// environment or database details to clients.
const diagnostics = admissionDiagnosticsOf(app);
if (diagnostics.mode === "disabled") {
  console.error("analysis admission: disabled by ANALYSIS_QUOTAS_DISABLED in development");
} else if (diagnostics.configIssue !== null) {
  console.error(`analysis admission: unavailable (${diagnostics.configIssue})`);
}

// Loopback stays the default outside the container; only an explicit HOST
// (the entrypoint sets 0.0.0.0) publishes the socket.
const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT ?? "3001");

/**
 * One idempotent stop path. `app.close()` stops accepting, lets in-flight work
 * finish and releases the SQLite connection and the web-proxy pool; a second
 * signal must not start a second close.
 */
let closing = false;
function shutdown(exitCode: number): void {
  if (closing) return;
  closing = true;
  void app.close().then(
    () => {
      process.exit(exitCode);
    },
    () => {
      process.exit(1);
    },
  );
}

process.on("SIGTERM", () => {
  shutdown(0);
});
process.on("SIGINT", () => {
  shutdown(0);
});

app.listen({ port, host }).catch(async (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(
    typeof code === "string" ? `Fastify failed to listen (${code}).` : "Fastify failed to listen.",
  );
  // Nothing was accepted, but the SQLite handle and the proxy pool (if any)
  // still have to be released before the process ends.
  await app.close().catch(() => undefined);
  process.exit(1);
});
