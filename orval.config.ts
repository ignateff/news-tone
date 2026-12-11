import { defineConfig } from "orval";

export default defineConfig({
  newsTone: {
    input: {
      target: "./generated/openapi/openapi.yaml",
    },
    output: {
      target: "./generated/sdk/client.ts",
      client: "fetch",
      mode: "single",
      override: {
        fetch: {
          includeHttpResponseReturnType: true,
        },
      },
    },
  },
});
