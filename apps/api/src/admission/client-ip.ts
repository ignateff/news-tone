import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";

/**
 * One trusted proxy hop: a concrete address or a CIDR network. Only
 * pre-validated entries reach the Fastify `trustProxy` predicate, so the
 * predicate itself cannot be steered by a request header.
 */
export interface TrustedProxy {
  readonly network: ipaddr.IPv4 | ipaddr.IPv6;
  readonly prefix: number;
}

type TrustedProxyParse =
  | { readonly ok: true; readonly proxies: readonly TrustedProxy[] }
  | { readonly ok: false };

const TRUSTED_PROXY_INVALID: TrustedProxyParse = { ok: false };

const HOP_COUNT = /^\d+$/;
/** Range aliases accepted by some proxy-addr shorthands, never by this parser. */
const RANGE_ALIAS = /^[a-z][a-z-]*$/i;
const HEX_KEY = /^[0-9a-f]{64}$/i;
const CIDR_PREFIX = /^\d{1,3}$/;

/**
 * Strict address syntax check, shared with the Node net stack: dotted-quad IPv4
 * and RFC 4291 IPv6 only. It exists because `ipaddr.js` also accepts legacy
 * inet forms — `010.1.1.1`, `0x7f.0.0.1`, `0177.0.0.1`, the three-part
 * `1.2.3` — which would let one host present several quota keys, or land on
 * another host's key.
 */
function isStrictAddress(raw: string): boolean {
  return isIP(raw) !== 0;
}

/**
 * Parses `ANALYSIS_TRUSTED_PROXIES`: comma-separated concrete IPv4/IPv6
 * addresses or CIDR networks. An absent or empty value means "trust no proxy".
 * Anything ambiguous — booleans, hop counts, range aliases, empty elements,
 * malformed addresses or wide-open `/0` networks (including the IPv4-mapped
 * equivalent) — is rejected as a whole, because a partially trusted list is a
 * quota bypass rather than a degraded configuration.
 */
export function parseTrustedProxies(raw: string | undefined): TrustedProxyParse {
  if (raw === undefined || raw.trim() === "") return { ok: true, proxies: [] };
  const items = raw.split(",");
  const proxies: TrustedProxy[] = [];
  for (const rawItem of items) {
    const item = rawItem.trim();
    if (!item) return TRUSTED_PROXY_INVALID;
    if (HOP_COUNT.test(item) || RANGE_ALIAS.test(item)) return TRUSTED_PROXY_INVALID;
    if (/\s/.test(item)) return TRUSTED_PROXY_INVALID;
    // A zone id describes a local interface, never a peer network.
    if (item.includes("%")) return TRUSTED_PROXY_INVALID;
    const [addressPart, prefixPart, ...rest] = item.split("/");
    if (rest.length > 0 || addressPart === undefined || !isStrictAddress(addressPart)) {
      return TRUSTED_PROXY_INVALID;
    }
    if (prefixPart !== undefined && !CIDR_PREFIX.test(prefixPart)) return TRUSTED_PROXY_INVALID;
    let network: ipaddr.IPv4 | ipaddr.IPv6;
    let prefix: number;
    try {
      if (prefixPart !== undefined) {
        [network, prefix] = ipaddr.parseCIDR(item);
      } else {
        network = ipaddr.parse(item);
        prefix = network.kind() === "ipv4" ? 32 : 128;
      }
    } catch {
      return TRUSTED_PROXY_INVALID;
    }
    if (network instanceof ipaddr.IPv6 && network.isIPv4MappedAddress()) {
      // `::ffff:a.b.c.d/120` is the same set as the IPv4 network `a.b.c.d/24`.
      network = network.toIPv4Address();
      prefix -= 96;
      if (prefix < 0) return TRUSTED_PROXY_INVALID;
    }
    if (prefix === 0) return TRUSTED_PROXY_INVALID;
    if (!Number.isInteger(prefix) || prefix > (network.kind() === "ipv4" ? 32 : 128)) {
      return TRUSTED_PROXY_INVALID;
    }
    proxies.push({ network, prefix });
  }
  return { ok: true, proxies };
}

/**
 * Canonical text form of an address: IPv4-mapped IPv6 collapses to IPv4 and
 * IPv6 is normalized so every equivalent spelling produces one key. Zone ids
 * (link-local sockets such as `fe80::1%en0`) are dropped when `allowZone` is
 * set, since they describe the local interface rather than the peer; forwarded
 * hops are rejected with a zone instead of being merged into one key. Returns
 * null for anything that is not a strictly written IP address.
 */
function canonicalIp(raw: string | null | undefined, allowZone: boolean): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!isStrictAddress(trimmed)) return null;
  const bare = trimmed.split("%", 1)[0] ?? "";
  if (bare !== trimmed) {
    if (!allowZone || !isStrictAddress(bare)) return null;
  }
  if (!bare) return null;
  try {
    return ipaddr.process(bare).toString();
  } catch {
    return null;
  }
}

/** True when the canonical address falls into one of the configured networks. */
export function isTrustedProxyAddress(
  address: string | null | undefined,
  proxies: readonly TrustedProxy[],
): boolean {
  if (proxies.length === 0) return false;
  const canonical = canonicalIp(address, true);
  if (canonical === null) return false;
  const parsed = ipaddr.parse(canonical);
  return proxies.some(
    (proxy) => proxy.network.kind() === parsed.kind() && parsed.match(proxy.network, proxy.prefix),
  );
}

type ClientIp =
  | { readonly ok: true; readonly ip: string }
  | { readonly ok: false; readonly code: "no-client-ip" | "trusted-chain-without-client" };

/**
 * Client address for the quota key.
 *
 * An untrusted socket is the client: Fastify's `request.ip` equals the socket
 * address there, so forwarded headers cannot influence the result. For a
 * trusted socket Fastify walks `X-Forwarded-For` right to left and stops at the
 * first untrusted hop; if that resolver yields nothing usable (missing chain, a
 * malformed entry, or every hop trusted) the request is refused instead of
 * falling back to whichever address happens to be left over.
 */
export function resolveClientIp(
  addresses: {
    readonly socket: string | null | undefined;
    readonly request: string | null | undefined;
  },
  proxies: readonly TrustedProxy[],
): ClientIp {
  const socket = canonicalIp(addresses.socket, true);
  if (socket === null) return { ok: false, code: "no-client-ip" };
  if (!isTrustedProxyAddress(socket, proxies)) return { ok: true, ip: socket };
  const forwarded = canonicalIp(addresses.request, false);
  if (forwarded === null || forwarded === socket) {
    return { ok: false, code: "trusted-chain-without-client" };
  }
  if (isTrustedProxyAddress(forwarded, proxies)) {
    return { ok: false, code: "trusted-chain-without-client" };
  }
  return { ok: true, ip: forwarded };
}

/** Validates `ANALYSIS_IP_HASH_KEY`: exactly 32 bytes of hex. */
export function parseIpHashKey(raw: string | undefined): Buffer | null {
  if (typeof raw !== "string" || !HEX_KEY.test(raw)) return null;
  return Buffer.from(raw, "hex");
}

/**
 * Stable server-side quota key: HMAC-SHA-256 of the canonical address under the
 * server key. The raw address never leaves this function, and the key itself
 * never leaves the server.
 */
export function quotaKeyForIp(ip: string, key: Buffer): string {
  return createHmac("sha256", key).update(ip, "utf8").digest("hex");
}
