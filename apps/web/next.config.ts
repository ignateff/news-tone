import type { NextConfig } from "next";

const fastifyOrigin = process.env.NEXT_FASTIFY_ORIGIN?.replace(/\/$/, "");

const config: NextConfig = fastifyOrigin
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
  : {};

export default config;
