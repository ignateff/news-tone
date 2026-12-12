import { buildApp, type BuildAppOptions } from "../src/app.js";

/**
 * Tests that do not exercise the admission gate run with quotas explicitly
 * switched off, which the server only allows in development. Spelled out as a
 * constant so no fixture can inherit a host's production environment by
 * accident: an inherited `NODE_ENV` would otherwise fail every request closed.
 */
const DEV_QUOTAS_DISABLED_ENV = Object.freeze({
  NODE_ENV: "development",
  ANALYSIS_QUOTAS_DISABLED: "1",
});

/** `buildApp` with the development (quotas off) environment by default. */
export function buildTestApp(
  opts: Omit<BuildAppOptions, "env"> & Partial<Pick<BuildAppOptions, "env">>,
) {
  return buildApp({ ...opts, env: opts.env ?? DEV_QUOTAS_DISABLED_ENV });
}
