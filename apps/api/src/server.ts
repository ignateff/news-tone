import { rubric } from "@news-tone/shared";
import { buildApp } from "./app.js";
import { createOpenCodeGoModels } from "./models/index.js";

const apiKey = process.env.OPENCODE_API_KEY || process.env.JEV_OPENCODE_API_KEY;
const models = apiKey ? createOpenCodeGoModels({ apiKey, rubric }) : null;

const app = buildApp({ models });
const port = Number(process.env.PORT ?? "3001");

app.listen({ port, host: "127.0.0.1" }).catch(() => {
  console.error("Fastify failed to listen on loopback.");
  process.exit(1);
});
