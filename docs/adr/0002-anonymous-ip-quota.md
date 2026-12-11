# Anonymous use with an IP quota, unlimited in development

There are no accounts: a visitor pastes a headline and text and gets a review. Quotas are per IP address, with a global daily spend ceiling; when the app runs in development the quota is disabled entirely.

A full analysis normally makes two model calls and may make a third for the fallback. Accounts (email magic link) were rejected for the first release: they add sessions, mailing and registration abuse before anyone has proven they need history.

Production allows up to 10 analyses per day per IP, with at least 20 seconds between requests that start an analysis. The global daily spend ceiling is set in the environment. Input limits apply in every environment: 400 characters for the headline, 6,000 for the article body, and 48,000 bytes for the HTTP request body.

## Consequences

- The quota counter must live outside process memory once more than one instance serves traffic, so the storage choice must support atomic increments.
- Client IP must come from a trusted proxy configuration; an untrusted `X-Forwarded-For` turns the quota into a no-op.
- The development launch mode disables both the IP quota and the app-wide spend ceiling. A missing production configuration must never enable unlimited use.
