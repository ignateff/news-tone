# Analyses are stateless; only counters are persisted

A finished review is returned once and not stored. Persistent application state is limited to quota and spending counters; the app does not retain headlines, article bodies, or findings.

Storing third-party articles means storing other people's text and the model's characterisations of it, which brings retention, deletion and moderation obligations that the product has not asked for. The prototype deliberately kept the same line, and the privacy claim is part of what the app promises.

## Considered options

- **History for signed-in users** — needs accounts and a retention policy.
- **Shareable read-only links** — leaks article text to anyone with the link and needs deletion and moderation.

## Consequences

- There is no "my reviews" screen, no permalinks, no retry of a past review; a user who loses the result re-runs the analysis and pays with quota.
- Adding history later is additive (`POST /analyze` stays), but it requires a new retention decision, not just a table.
