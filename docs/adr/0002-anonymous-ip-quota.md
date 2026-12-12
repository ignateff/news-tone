# Anonymous use with a per-IP quota and a daily spend ceiling

There are no accounts: a visitor pastes a headline and text and gets a review. In production the service admits at most 10 analyses per day per IP address with at least 20 seconds between admitted requests, and the sum of charged reserves may not exceed a daily spend ceiling configured in the environment. Days are UTC days (`00:00 UTC`), not local days and not sliding windows.

A full analysis normally makes two model calls and may make a third for the fallback. Accounts (email magic link) were rejected for the first release: they add sessions, mailing and registration abuse before anyone has proven they need history.

Input limits apply in every environment: 400 characters for the headline, 6,000 for the article body, and 48,000 bytes for the HTTP request body. They are checked before the quota, so invalid input never consumes an attempt or starts the 20-second interval.

## Local mode is explicit

Development is the only mode without quotas, and one variable is not enough to reach it: the gate treats quotas as disabled only when `NODE_ENV=development` **and** `ANALYSIS_QUOTAS_DISABLED=1`. Outside development the same flag closes the gate instead of opening it, so a copied environment cannot silently turn the limits off in production. Every other combination — a missing budget, a reserve below the verified minimum, an unknown cost profile, an unusable counter path or an invalid proxy list — refuses paid analyses with a typed `503` rather than running unlimited.

## One irreversible reserve per admission

Each admission reserves, in the same SQLite transaction, one attempt plus a conservative upper bound of the cost of the most expensive supported analysis: every reachable paid operation, its maximum number of paid attempts (a timed-out attempt is still billed), the full published context limit as billed input and the published billable-output limit. A reserve smaller than that verified minimum, a profile in which any enabled operation has no confirmed cost, or a profile that prices an endpoint, model or attempt cap the adapters do not actually use closes the gate. A larger reserve is allowed but is charged in full, so over-reserving only reduces the number of analyses per day. The reserve is not refunded on a provider error, a timeout, an incomplete result or a client disconnect once it has been committed: the paid attempt happened. A disconnect observed before that commit rolls the transaction back instead, so a visitor who leaves early never spends another visitor's quota.

## Refusal policy

- The IP counter, the 20-second interval and the spend ceiling are evaluated inside one `BEGIN IMMEDIATE` transaction, after taking the clock once under the write lock. The transaction commits before the first model call; if `COMMIT` cannot be confirmed, both counters roll back and the request is refused, so a failed admission never leaves a partial charge.
- `429` carries `Retry-After` rounded up to whole seconds: until the next UTC midnight for the daily limits, until the end of the interval for the cooldown, and the later of the two when an address has exhausted its day but its interval also extends past midnight.
- A load failure, an unreadable or foreign counter file, a blocked write or an unconfirmed `COMMIT` produce `503 analysis-admission-unavailable` before any model call. `/api/health` still answers `200`: it means a live process, not a ready paid analysis.
- If the stored calendar is ahead of the clock, the gate refuses instead of zeroing the ceiling; moving the clock backwards inside a day does not lift the interval.

## Counter lifetime

Only two kinds of rows exist: per-address counters for the current and the previous UTC day (the previous day is kept solely so the interval survives midnight) and a single row with the day and the charged amount. Older address rows are deleted on the first admission of a new day. Nothing about the article or the visitor is stored: the address is replaced by an HMAC-SHA-256 of its canonical form under a server-side key that never reaches the browser.

## Consequences

- The quota counter must live outside process memory, so the storage choice must support atomic increments and survive a restart on a mounted volume.
- The counter store is designed for a single Fastify instance; more than one instance needs a shared store such as Postgres (see ADR 0006).
- Client IP must come from a trusted proxy configuration; an untrusted `X-Forwarded-For` turns the quota either into a no-op (every client spoofs a fresh address) or into one shared bucket (everyone behind the proxy looks identical), which is why only explicitly listed proxies are trusted and an invalid list closes the gate. Addresses are parsed strictly: a socket, forwarded hop or trusted-proxy entry must be an IP literal, so legacy inet spellings and zone suffixes are refused instead of collapsing onto someone else's address.
- The application ceiling is not the bill: subscription terms, other clients of the same key, provider-side time-based billing and future price changes all remain the operator's responsibility, and the operator must keep a separate limit at the provider.
