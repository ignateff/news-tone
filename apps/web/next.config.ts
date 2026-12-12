import path from "node:path";
import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

/**
 * Workspace root: `outputFileTracingRoot` makes the standalone bundle carry the
 * workspace package (`@news-tone/shared`) with its real relative layout.
 */
const workspaceRoot = path.resolve(process.cwd(), "../..");

export default function config(phase: string): NextConfig {
  const isDev = phase === PHASE_DEVELOPMENT_SERVER;
  // The local API proxy exists only for `next dev` (which Playwright also
  // uses). The container build must not contain it: there Fastify is the single
  // public entry point and the browser calls `/api/*` on that same origin.
  const fastifyOrigin = isDev ? process.env.NEXT_FASTIFY_ORIGIN?.replace(/\/$/, "") : undefined;

  return {
    outputFileTracingRoot: workspaceRoot,
    ...(isDev
      ? {}
      : {
          // Emitted server bundle for the container; it never uses `next start`.
          output: "standalone" as const,
        }),
    ...(fastifyOrigin
      ? {
          // Allow both 25s Qwen attempts and leave time for Fastify to respond.
          experimental: { proxyTimeout: 55_000 },
          async rewrites() {
            return [
              {
                source: "/api/:path*",
                destination: `${fastifyOrigin}/api/:path*`,
              },
            ];
          },
        }
      : {}),
  };
}
