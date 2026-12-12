import { createServer, request as httpRequest, type Server } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import {
  classifyProxyTarget,
  DEFAULT_WEB_PROXY_TIMEOUTS,
  publicLocation,
  registerWebProxy,
  webProxyUpstream,
} from "../src/http/web-proxy.js";

/** One request as the internal web server actually saw it. */
interface Observed {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

interface Upstream {
  port: number;
  origin: string;
  observed: Observed[];
  paths: () => string[];
  close: () => Promise<void>;
}

/**
 * The internal web server stand-in: a real loopback HTTP server with a journal
 * of everything it received. Nothing about the proxy is mocked — the tests
 * speak TCP to a real Fastify and to this server.
 */
async function startUpstream(): Promise<Upstream> {
  const observed: Observed[] = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      observed.push({
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body,
      });
      const respond = (
        status: number,
        payload: string,
        headers: Record<string, string> = {},
      ): void => {
        res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", ...headers });
        res.end(req.method === "HEAD" ? undefined : payload);
      };
      switch (url.pathname) {
        case "/asset.js":
          respond(200, "console.log(1)", {
            "Content-Type": "application/javascript; charset=utf-8",
            "Cache-Control": "public, max-age=60",
            Vary: "Accept-Encoding",
          });
          return;
        case "/submit":
          respond(201, `accepted:${body}`, { "Content-Type": "text/plain; charset=utf-8" });
          return;
        case "/missing":
          respond(404, "<h1>web not found</h1>", { "X-Upstream": "web" });
          return;
        case "/redirect-absolute":
          respond(302, "", { Location: `${upstreamOrigin}${"/target?a=b#frag"}` });
          return;
        case "/redirect-relative":
          respond(302, "", { Location: "/target?x=1#frag" });
          return;
        case "/redirect-external":
          respond(302, "", { Location: "https://example.com/away" });
          return;
        case "/flaky":
          respond(503, "upstream unavailable", { "Retry-After": "7" });
          return;
        case "/hang":
          // Never answers: the proxy has to give up on its own.
          return;
        default:
          respond(200, `<html><body>${req.method} ${req.url}</body></html>`);
      }
    });
  });
  let upstreamOrigin = "";
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  upstreamOrigin = `http://127.0.0.1:${String(port)}`;
  return {
    port,
    origin: upstreamOrigin,
    observed,
    paths: () => observed.map((entry) => entry.url),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

interface RawResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

/** Raw HTTP conversation: hop-by-hop headers and duplicate names stay observable. */
function send(
  origin: string,
  options: {
    method?: string;
    path: string;
    headers?: Record<string, string>;
    body?: string;
  },
): Promise<RawResponse> {
  const url = new URL(origin);
  return new Promise<RawResponse>((resolve, reject) => {
    const req = httpRequest(
      {
        host: url.hostname,
        port: url.port,
        // The raw target is sent unchanged on purpose: the proxy, not the test
        // client, has to make the decision about ambiguous spellings.
        path: options.path,
        method: options.method ?? "GET",
        headers: options.headers ?? {},
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

describe("classifyProxyTarget", () => {
  it("treats /api and /api/* as the API branch", () => {
    expect(classifyProxyTarget("/api")).toBe("api");
    expect(classifyProxyTarget("/api/health?x=1")).toBe("api");
    expect(classifyProxyTarget("/api/analyze")).toBe("api");
    // Percent-encoded and dot-segment spellings normalize into the same prefix.
    expect(classifyProxyTarget("/%61pi/health")).toBe("api");
    expect(classifyProxyTarget("/foo/../api/health")).toBe("api");
    expect(classifyProxyTarget("/api%2Fhealth")).toBe("api");
  });

  it("keeps similar-looking web paths on the web branch", () => {
    expect(classifyProxyTarget("/apiary")).toBe("web");
    expect(classifyProxyTarget("/")).toBe("web");
    expect(classifyProxyTarget("/api-x")).toBe("web");
    expect(classifyProxyTarget("/_next/static/chunk.js?v=1")).toBe("web");
    expect(classifyProxyTarget("/API/health")).toBe("web");
  });

  it("refuses malformed and ambiguous targets", () => {
    expect(classifyProxyTarget(undefined)).toBe("unsafe");
    expect(classifyProxyTarget("")).toBe("unsafe");
    expect(classifyProxyTarget("http://evil.example/api/health")).toBe("unsafe");
    expect(classifyProxyTarget("//evil.example/api")).toBe("unsafe");
    expect(classifyProxyTarget("/%zz")).toBe("unsafe");
    expect(classifyProxyTarget("/api\\health")).toBe("unsafe");
    expect(classifyProxyTarget("/../api/health")).toBe("unsafe");
    expect(classifyProxyTarget("/page%00.html")).toBe("unsafe");
  });
});

describe("publicLocation", () => {
  const upstream = "http://127.0.0.1:3001";

  it("turns an internal redirect into a public relative target", () => {
    expect(publicLocation("http://127.0.0.1:3001/next?x=1#frag", upstream)).toBe("/next?x=1#frag");
    expect(publicLocation("//127.0.0.1:3001/next", upstream)).toBe("/next");
  });

  it("leaves relative and external redirects untouched", () => {
    expect(publicLocation("/next?x=1", upstream)).toBeNull();
    expect(publicLocation("next", upstream)).toBeNull();
    expect(publicLocation("https://example.com/away", upstream)).toBeNull();
    expect(publicLocation("http://127.0.0.1:9999/elsewhere", upstream)).toBeNull();
    expect(publicLocation("   ", upstream)).toBeNull();
  });
});

describe("web proxy on a real socket", () => {
  let upstream: Upstream;
  let proxied: ReturnType<typeof buildApp>;
  let origin: string;

  beforeAll(async () => {
    upstream = await startUpstream();
    proxied = buildApp({ models: null, webProxyPort: upstream.port });
    origin = await proxied.listen({ port: 0, host: "127.0.0.1" });
  });

  afterAll(async () => {
    await proxied.close();
    await upstream.close();
  });

  it("forwards a page with its method, path and query", async () => {
    const res = await send(origin, { path: "/some/page?a=1&b=two%20words" });
    expect(res.status).toBe(200);
    expect(res.body).toContain("GET /some/page?a=1&b=two%20words");
    expect(upstream.paths()).toContain("/some/page?a=1&b=two%20words");
  });

  it("forwards HEAD for an asset and keeps its headers", async () => {
    const res = await send(origin, { method: "HEAD", path: "/asset.js" });
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("application/javascript; charset=utf-8");
    expect(res.headers["cache-control"]).toBe("public, max-age=60");
    expect(res.headers.vary).toBe("Accept-Encoding");
    expect(res.body).toBe("");
    expect(upstream.observed.at(-1)?.method).toBe("HEAD");
  });

  it("forwards a non-API request body", async () => {
    const res = await send(origin, {
      method: "POST",
      path: "/submit",
      headers: { "Content-Type": "text/plain" },
      body: "hello body",
    });
    expect(res.status).toBe(201);
    expect(res.body).toBe("accepted:hello body");
    expect(upstream.observed.at(-1)?.body).toBe("hello body");
  });

  it("keeps /apiary on the web branch", async () => {
    const res = await send(origin, { path: "/apiary" });
    expect(res.status).toBe(200);
    expect(res.body).toContain("GET /apiary");
  });

  it("keeps the status, headers and body of a web 404", async () => {
    const res = await send(origin, { path: "/missing" });
    expect(res.status).toBe(404);
    expect(res.body).toContain("web not found");
    expect(res.headers["x-upstream"]).toBe("web");
  });

  it("rewrites an internal redirect into a relative location", async () => {
    const internal = await send(origin, { path: "/redirect-absolute" });
    expect(internal.status).toBe(302);
    expect(internal.headers.location).toBe("/target?a=b#frag");

    const relative = await send(origin, { path: "/redirect-relative" });
    expect(relative.headers.location).toBe("/target?x=1#frag");

    const external = await send(origin, { path: "/redirect-external" });
    expect(external.headers.location).toBe("https://example.com/away");
  });

  it("answers API routes from Fastify and never sends them upstream", async () => {
    const before = upstream.observed.length;

    const health = await send(origin, { path: "/api/health" });
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body)).toEqual({ status: "ok" });

    const invalid = await send(origin, {
      method: "POST",
      path: "/api/analyze",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(invalid.status).toBe(400);
    expect(JSON.parse(invalid.body).code).toBe("invalid_input");
    expect(invalid.headers["access-control-allow-origin"]).toBeUndefined();

    for (const path of ["/api", "/api/unknown", "/api/health/extra"]) {
      const res = await send(origin, { path });
      expect(res.status, path).toBe(404);
      // Fastify's own not-found envelope, not a Next.js HTML page.
      expect(res.headers["content-type"]).toContain("application/json");
      expect(JSON.parse(res.body).statusCode).toBe(404);
    }

    // An unsupported method on a real API path is Fastify's 404 as well.
    const wrongMethod = await send(origin, { method: "POST", path: "/api/health" });
    expect(wrongMethod.status).toBe(404);
    expect(JSON.parse(wrongMethod.body).statusCode).toBe(404);

    expect(upstream.observed.length).toBe(before);
  });

  it("never forwards ambiguous paths that normalize into the API prefix", async () => {
    const before = upstream.observed.length;
    for (const path of ["/%61pi/health", "/api%2Fhealth", "/x/../api/health", "/../api/health"]) {
      const res = await send(origin, { path });
      // Every one of them is answered by Fastify: an encoded spelling its
      // router resolves keeps the API answer, everything else is its 404. What
      // matters is that none of them is a Next.js HTML answer from upstream.
      expect(res.headers["content-type"], path).toContain("application/json");
      expect(res.body, path).not.toContain("GET /");
    }
    const encoded = await send(origin, { path: "/%61pi/health" });
    expect(encoded.status).toBe(200);
    expect(JSON.parse(encoded.body)).toEqual({ status: "ok" });
    for (const path of ["/api%2Fhealth", "/x/../api/health", "/../api/health"]) {
      expect((await send(origin, { path })).status, path).toBe(404);
    }

    expect(upstream.observed.length).toBe(before);
    expect(upstream.paths().some((path) => path.startsWith("/api/"))).toBe(false);
  });

  it("neither lets client headers pick the destination nor forwards their chain", async () => {
    const res = await send(origin, {
      path: "/headers",
      headers: {
        Host: "evil.example",
        "X-Forwarded-For": "203.0.113.7",
        "X-Forwarded-Host": "evil.example",
        Forwarded: "for=203.0.113.7",
        Connection: "x-secret",
        "X-Secret": "leak",
        "X-Kept": "yes",
      },
    });
    expect(res.status).toBe(200);
    const seen = upstream.observed.at(-1);
    expect(seen?.headers.host).toBe(new URL(webProxyUpstream(upstream.port)).host);
    expect(seen?.headers["x-forwarded-for"]).toBeUndefined();
    expect(seen?.headers["x-forwarded-host"]).toBeUndefined();
    expect(seen?.headers.forwarded).toBeUndefined();
    // A header named in the client's Connection header is hop-by-hop.
    expect(seen?.headers["x-secret"]).toBeUndefined();
    expect(seen?.headers["x-kept"]).toBe("yes");
    expect(upstream.paths()).toContain("/headers");
  });

  it("does not repeat an upstream 503", async () => {
    const before = upstream.paths().filter((path) => path === "/flaky").length;
    const res = await send(origin, { path: "/flaky" });
    expect(res.status).toBe(503);
    expect(res.body).toBe("upstream unavailable");
    expect(res.headers["retry-after"]).toBe("7");
    expect(upstream.paths().filter((path) => path === "/flaky").length).toBe(before + 1);
  });

  it("keeps health working when the internal web server is not reachable", async () => {
    const closed = await startUpstream();
    await closed.close();
    const isolated = buildApp({ models: null, webProxyPort: closed.port });
    const isolatedOrigin = await isolated.listen({ port: 0, host: "127.0.0.1" });
    try {
      const page = await send(isolatedOrigin, { path: "/" });
      expect(page.status).toBe(502);
      expect(page.body).not.toContain("127.0.0.1");
      expect(page.body).not.toContain("ECONNREFUSED");

      const health = await send(isolatedOrigin, { path: "/api/health" });
      expect(health.status).toBe(200);
      expect(JSON.parse(health.body)).toEqual({ status: "ok" });
    } finally {
      await isolated.close();
    }
  });

  it("does not forward a web path when the proxy is not configured", async () => {
    const apiOnly = buildApp({ models: null });
    const apiOnlyOrigin = await apiOnly.listen({ port: 0, host: "127.0.0.1" });
    const before = upstream.observed.length;
    try {
      const page = await send(apiOnlyOrigin, { path: "/" });
      expect(page.status).toBe(404);
      expect(upstream.observed.length).toBe(before);
    } finally {
      await apiOnly.close();
    }
  });

  it("gives up on an unresponsive web server with a bounded 504", async () => {
    const hanging = await startUpstream();
    const app = Fastify({ logger: false });
    registerWebProxy(app, {
      port: hanging.port,
      timeouts: { connectMs: 500, headersMs: 700, bodyMs: 700 },
    });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address() as AddressInfo;
    const hangingOrigin = `http://127.0.0.1:${String(address.port)}`;
    const started = Date.now();
    try {
      const res = await send(hangingOrigin, { path: "/hang" });
      expect(res.status).toBe(504);
      expect(res.body).not.toContain("127.0.0.1");
      // The default timings are minutes, not seconds; this proves the bounded
      // upstream window is what stopped the request.
      expect(Date.now() - started).toBeLessThan(DEFAULT_WEB_PROXY_TIMEOUTS.headersMs);
    } finally {
      await app.close();
      await hanging.close();
    }
  });
});

describe("public socket options", () => {
  it("bounds the idle keep-alive so a stop never waits out Fastify's default", async () => {
    // Fastify defaults keepAliveTimeout to 72s; a response that finishes just
    // after the stop signal would keep the process alive that long, which is
    // longer than the container's whole stop budget.
    const app = buildApp({ models: null, keepAliveTimeoutMs: 5_000 });
    try {
      expect(app.server.keepAliveTimeout).toBe(5_000);
      expect(app.server.keepAliveTimeout).toBeLessThan(90_000);
    } finally {
      await app.close();
    }
  });
});
