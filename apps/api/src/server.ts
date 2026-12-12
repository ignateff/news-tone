import { rubric } from "@news-tone/shared";
import { admissionDiagnosticsOf, buildApp } from "./app.js";
import { createOpenCodeGoModels } from "./models/index.js";

const apiKey = process.env.OPENCODE_API_KEY || process.env.JEV_OPENCODE_API_KEY;
const models = apiKey ? createOpenCodeGoModels({ apiKey, rubric }) : null;

const app = buildApp({ models });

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

const port = Number(process.env.PORT ?? "3001");

app.listen({ port, host: "127.0.0.1" }).catch(() => {
  console.error("Fastify failed to listen on loopback.");
  process.exit(1);
});
