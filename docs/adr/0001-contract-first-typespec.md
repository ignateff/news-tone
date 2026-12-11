# Contract-first API via TypeSpec and Orval

The API contract is written in TypeSpec (`contract/main.tsp`) before the server, compiled to OpenAPI (`generated/openapi/openapi.yaml`) and then to a typed client (`generated/sdk/client.ts`) with Orval. `generated/` is never edited by hand; regenerate it instead.

The analysis response is a deeply nested shape (findings, rejected findings, level, status), and a design-first contract forces those names and nullability to be agreed before handlers exist.

## Considered options

- **OpenAPI exported from Fastify schemas** — one source of truth and less tooling, but the contract becomes a consequence of the implementation and the "contract first" property is lost.
- **Hand-written shared TypeScript types** — cheapest to start, drifts from the server silently.

## Consequences

- Fastify request/response schemas are written separately from the TypeSpec source, so contract HTTP tests are the guard against drift.
- Every contract change is a `generate` run plus a regenerated client in the same commit.
- TypeSpec declares closed sets for technique keys and `level` (`none`, `low`, `medium`, `high`). The prototype's `rubric.json` is carried over unchanged as the source of labels and criteria. A test checks that technique keys and the level mapping agree with the contract.
