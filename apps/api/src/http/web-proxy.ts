import type { IncomingHttpHeaders } from "node:http";
import fastifyHttpProxy from "@fastify/http-proxy";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

/**
 * Web branch of the single public entry point (ADR 0005).
 *
 * Fastify owns the public socket and every `/api` route. Everything that is not
 * an API path is forwarded to the internal Next.js server over loopback. The
 * destination is a fixed loopback origin: no request URL, `Host` header or
 * forwarding header can choose it.
 */

/** Methods the web branch forwards. The API branch keeps its own set. */
const WEB_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;

const LOOPBACK = "127.0.0.1";

/** Finite upstream timings; a hung web server must not hold a public request. */
export interface WebProxyTimeouts {
  readonly connectMs: number;
  readonly headersMs: number;
  readonly bodyMs: number;
}

export const DEFAULT_WEB_PROXY_TIMEOUTS: WebProxyTimeouts = {
  connectMs: 5_000,
  headersMs: 20_000,
  bodyMs: 30_000,
};

const GATEWAY_MESSAGES = {
  502: "Веб-страница временно недоступна.",
  504: "Веб-страница не ответила вовремя.",
} as const;

/** Timeout codes Node.js/undici and @fastify/reply-from surface. */
const TIMEOUT_CODES = new Set([
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

export interface WebProxyOptions {
  /** Loopback port of the internal Next.js (standalone) server. */
  readonly port: number;
  /** Upstream timings; only the tests shorten them. */
  readonly timeouts?: Partial<WebProxyTimeouts>;
}

export type ProxyTargetKind = "api" | "web" | "unsafe";

/** The fixed loopback origin of the internal web server. */
export function webProxyUpstream(port: number): string {
  return `http://${LOOPBACK}:${String(port)}`;
}

/**
 * Resolves `.`/`..` segments of an already decoded path. `null` means the path
 * climbs above the root, which no single public route can resolve unambiguously.
 */
function normalizePath(decodedPath: string): string | null {
  const segments: string[] = [];
  for (const segment of decodedPath.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return `/${segments.join("/")}`;
}

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** `/api` and `/api/*` are the API branch; `/apiary` is an ordinary web path. */
function isApiPath(normalizedPath: string): boolean {
  return normalizedPath === "/api" || normalizedPath.startsWith("/api/");
}

/**
 * Classifies one raw request target (`/path?query`) for the web branch.
 *
 * `api` — a reserved API path the web branch must never forward; Fastify owns
 * it and answers its own 404 when no API route matches. `unsafe` — a target
 * that is not a well-formed origin-form path or that normalizes into something
 * other than what it looks like (encoded separators, backslashes, dot segments
 * escaping the root); it is never forwarded either. `web` — a plain page,
 * asset or non-API submission that goes to Next.js.
 */
export function classifyProxyTarget(rawUrl: string | undefined): ProxyTargetKind {
  if (typeof rawUrl !== "string" || rawUrl.length === 0 || rawUrl[0] !== "/") return "unsafe";
  const queryIndex = rawUrl.indexOf("?");
  const path = queryIndex === -1 ? rawUrl : rawUrl.slice(0, queryIndex);
  // `//host/path` is a network-path reference, not a path on this origin.
  if (path.startsWith("//")) return "unsafe";
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return "unsafe";
  }
  // A backslash is a path separator for some clients and never for this one,
  // and control characters have no meaning in a request target.
  if (decoded.includes("\\")) return "unsafe";
  if (hasControlCharacter(decoded)) return "unsafe";
  const normalized = normalizePath(decoded);
  if (normalized === null) return "unsafe";
  return isApiPath(normalized) ? "api" : "web";
}

/**
 * Turns an upstream redirect that points at the internal loopback origin into
 * the equivalent public relative target (path, query and fragment). External
 * redirects and already-relative ones are left untouched. `null` means "keep
 * the original value".
 */
export function publicLocation(location: string, upstream: string): string | null {
  const value = location.trim();
  if (value === "") return null;
  const origin = new URL(upstream).origin;
  let candidate = value;
  // `//127.0.0.1:3001/x` is the same destination written protocol-relative.
  if (candidate.startsWith("//")) candidate = `http:${candidate}`;
  // Anything that is not an absolute http(s) URL is either already relative or
  // a scheme this proxy does not translate.
  if (!/^https?:\/\//i.test(candidate)) return null;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.origin !== origin) return null;
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

/** Client-controlled chain headers never reach the web server. */
function stripForwardingHeaders(headers: IncomingHttpHeaders): IncomingHttpHeaders {
  const cleaned: IncomingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    const lower = name.toLowerCase();
    if (lower === "forwarded" || lower.startsWith("x-forwarded-")) continue;
    cleaned[name] = value;
  }
  return cleaned;
}

function isTimeoutFailure(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && TIMEOUT_CODES.has(code)) return true;
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  if (statusCode === 504) return true;
  const name = (error as { name?: unknown }).name;
  return typeof name === "string" && /timeout/i.test(name);
}

/**
 * The subset of the Fastify reply the failure path uses. Kept structural so the
 * proxied (undici/http2-agnostic) reply type stays assignable to it.
 */
interface FailureReply {
  readonly sent: boolean;
  readonly raw: { readonly headersSent: boolean; destroy: (error?: Error) => void };
  status(code: number): FailureReply;
  type(value: string): FailureReply;
  header(name: string, value: string): FailureReply;
  send(payload: string): unknown;
}

/**
 * Sends the neutral gateway answer for a failure that happened before any
 * upstream byte reached the client. A failure after the headers were sent
 * cannot be described by a DTO any more, so the damaged stream is only
 * terminated instead of being replaced by a partial-looking JSON body.
 */
function sendProxyFailure(reply: FailureReply, error: unknown): void {
  if (reply.raw.headersSent || reply.sent) {
    reply.raw.destroy();
    return;
  }
  const status = isTimeoutFailure(error) ? 504 : 502;
  reply
    .status(status)
    .type("text/plain; charset=utf-8")
    .header("Cache-Control", "no-store")
    .send(GATEWAY_MESSAGES[status]);
}

/**
 * Registers the web branch. It is a no-op unless the caller enables it, so a
 * local API-only run keeps answering its own 404 for non-API paths.
 *
 * The catch-all is guarded in `onRequest`, i.e. before the body is parsed, so a
 * request for a reserved or ambiguous API path is never buffered, re-serialized
 * or forwarded upstream.
 */
export function registerWebProxy(app: FastifyInstance, options: WebProxyOptions): void {
  const { port } = options;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("web proxy port must be an integer in 1..65535");
  }
  const timeouts: WebProxyTimeouts = { ...DEFAULT_WEB_PROXY_TIMEOUTS, ...options.timeouts };
  const upstream = webProxyUpstream(port);

  app.register(async (scope) => {
    scope.addHook("onRequest", (request: FastifyRequest, reply: FastifyReply, done: () => void) => {
      if (classifyProxyTarget(request.raw.url) === "web") {
        done();
        return;
      }
      // Fastify's own not-found answer: the API branch keeps its JSON envelope
      // and a browser never receives a Next.js HTML error page for an API path.
      reply.callNotFound();
    });

    await scope.register(fastifyHttpProxy, {
      upstream,
      prefix: "/",
      rewritePrefix: "/",
      httpMethods: [...WEB_METHODS],
      // No retries of any kind: a repeated request could bill the API branch
      // twice, and a 503 from the web server is a real answer, not a hint.
      retriesCount: 0,
      maxRetriesOn503: 0,
      // The undici pool belongs to this Fastify instance and dies with it.
      destroyAgent: true,
      disableRequestLogging: true,
      websocket: false,
      undici: {
        connections: 8,
        pipelining: 1,
        connectTimeout: timeouts.connectMs,
        headersTimeout: timeouts.headersMs,
        bodyTimeout: timeouts.bodyMs,
      },
      replyOptions: {
        rewriteRequestHeaders: (_request, headers) => stripForwardingHeaders(headers),
        rewriteHeaders: (headers) => {
          const location = headers.location;
          if (typeof location === "string") {
            const rewritten = publicLocation(location, upstream);
            if (rewritten !== null) headers.location = rewritten;
          }
          return headers;
        },
        onError: (reply, { error }) => {
          sendProxyFailure(reply, error);
        },
      },
    });
  });
}
