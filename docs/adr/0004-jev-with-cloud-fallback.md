# Jev classifies the level, with a cloud fallback

Jev 1.14 through OpenCode Go is the primary classifier. When Jev fails — the known failure is a regional `403 RegionError` — a fallback cloud model from the same provider scores the material. Qwen (`qwen3.8-flash`) with the rubric prompt is the fallback classifier for the slice. Its live evaluation on the 18 synthetic materials ran on 2026-12-11 and justifies keeping it — no published level in that run was wrong (see “Fallback candidate evaluation” below, which also records how that run is verified).

Jev scored best among the classifiers in the synthetic comparison (13/14, 5/5 pairs, 1 false positive). The self-hosted 2B classifier scored 12/14 and 4/5 pairs and would require separate model-serving infrastructure. The app publishes an overall level only when the classifier agrees with the level derived from the findings.

## Publication rule (KB-007)

One server-side policy (`apps/api/src/publication.ts`) decides, for every analysis, whether a level is published and which model produced it. The browser renders only the server-chosen reason. In priority order, a result without a level carries exactly one closed reason:

| Reason                                                                           | Meaning                                                                                | Findings shown                                                          |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `evidence-unavailable`                                                           | The evidence search failed or returned an unusable answer (including an unknown genre) | none are trustworthy → empty                                            |
| `outside-scale-satire` / `outside-scale-advertisement` / `outside-scale-opinion` | Material is outside the news scale                                                     | none (status `excluded`); genre wins even over a headline-only material |
| `headline-only`                                                                  | No non-empty body after normalization                                                  | verified headline findings                                              |
| `evidence-unverified`                                                            | Candidates existed but no quote verified verbatim                                      | none; not treated as neutral                                            |
| `classifier-unavailable`                                                         | Evidence is usable but no valid classifier level (Jev and fallback both failed)        | verified findings kept                                                  |
| `level-mismatch`                                                                 | A valid classifier level disagrees with the evidence-derived baseline                  | verified findings kept                                                  |

When the classifier agrees with the baseline, the level is published with its provenance (`classifier: { model, fallback }`, `reason: null`). «Не выявлена» (`none`) remains a distinct scale level and is never used as a failure code.

## Fallback trigger and budgets

- The fallback runs exactly once, inside the same `POST /api/analyze`, only when Jev is unavailable (region error, transport failure, timeout, malformed answer) **and** the evidence baseline could justify publishing. A valid Jev level — including a disagreeing one — never triggers it. Excluded genres, a failed search, and fully rejected quotes never trigger it either. The search is not repeated.
- Per analysis: one evidence attempt, one Jev attempt, at most one fallback attempt. The evidence search no longer retries on timeout, keeping the three-operation ceiling per admitted analysis.
- Overall server budget is 50 s (the Next.js rewrite waits 55 s), sized so serialization finishes before the rewrite deadline. Search and Jev run in parallel; every operation is capped at min(own limit, remaining budget) — search and fallback 25 s, Jev 45 s — so a hanging Jev settles as a terminal timeout outcome and still leaves budget for the fallback. Each operation races its own deadline and settles even if the adapter ignores abort; late successes/rejections are swallowed and cannot resurrect a level. Cancellation on a real socket comes from the unfinished response's `close` event (`request.raw.signal` is undefined on Node 24); disconnect aborts in-flight operations and prevents new paid calls.
- The HTTP contract has two branches (`RatedAnalyzeResult` | `WithheldAnalyzeResult`): a rated result always carries level + classifier provenance with `reason: null`; a withheld result always carries `level: null`, `classifier: null` and a reason code. Contradictory combinations fail both branch schemas in OpenAPI and in the Fastify serializer.
- The fallback uses a separate Qwen Chat Completions call with its own `x-opencode-session`, the same server OpenCode Go key, and only the normalized `title`/`body` as data. Its prompt (`fallback-classify-v1`) is built from `rubric.json` level and technique criteria and must return exactly `{"level":"none|low|medium|high"}`; anything else (empty, broken, ambiguous, unknown) is a classifier failure, never `none`.

## Fallback candidate evaluation

Command: `pnpm eval:fallback` (requires a server-side OpenCode Go key; sends only the synthetic `title`/`body` pairs). It runs the search adapter and the isolated candidate classifier on all 18 prototype materials (`apps/api/test/fixtures/proto-news-tone/cases.json`, prototype revision `49b9baafacd78f8e51b17b57594d1523a6f45535`), models Jev as unavailable, and feeds both outcomes through the same publication policy as production. The isolated candidate call on the headline-only material is a measurement, not a production call. Output carries only synthetic ids, levels and safe outcome codes.

**Live run status: performed and verified — not deferred.** Run date 2026-12-11, run head `249cd28d1edfad0fc771e30b9dda167b2303e78c`, model `qwen3.8-flash`, prompt `fallback-classify-v1`, prototype sample revision `49b9baafacd78f8e51b17b57594d1523a6f45535`, fixture SHA-256 `40e9b832a1616d65ba18f81a49dde47799b7e4d05fd94ce476d155a30165c31c`, exit code 0. The run used the same adapters and prompt as production, modeled Jev as unavailable, and fed outcomes through the same publication policy. Summary: `scaled=14 candidateAnswered=14/14 exact=12/14 neutralOver=0/7 pairsDistinguished=5/5 agreement=10/14 publishedExact=10/10 specialsOk=4/4` (exit 0). Per case, `expected / candidate / baseline / published / reason`:

| Case                | Expected | Candidate | Baseline | Published | Reason                      |
| ------------------- | -------- | --------- | -------- | --------- | --------------------------- |
| water-neutral       | none     | none      | none     | none      | —                           |
| water-yellow        | high     | high      | high     | high      | —                           |
| factory-neutral     | none     | none      | none     | none      | —                           |
| factory-yellow      | high     | high      | high     | high      | —                           |
| roads-neutral       | none     | none      | none     | none      | —                           |
| roads-yellow        | medium   | medium    | medium   | medium    | —                           |
| flood-neutral       | none     | none      | none     | none      | —                           |
| flood-yellow        | high     | high      | high     | high      | —                           |
| school-neutral      | none     | none      | none     | none      | —                           |
| school-yellow       | low      | medium    | high     | —         | level-mismatch              |
| quoted-and-rebutted | none     | none      | medium   | —         | level-mismatch              |
| uncertainty         | none     | none      | none     | none      | —                           |
| labels              | low      | low       | medium   | —         | level-mismatch              |
| conspiracy          | medium   | high      | medium   | —         | level-mismatch              |
| headline-only       | —        | high      | —        | —         | headline-only               |
| satire              | —        | none      | —        | —         | outside-scale-satire        |
| advertisement       | —        | low       | —        | —         | outside-scale-advertisement |
| opinion             | —        | none      | —        | —         | outside-scale-opinion       |

**Provenance of this record.** The run belongs to the KB-007 session: on 2026-12-11 the owner wrote in that session that the server key had been added to the Fusion secret store (20:26 UTC) and that access was approved (20:27 UTC); at 20:29:52 UTC the executor recorded that the live `pnpm eval:fallback` had completed on all 18 materials with the summary above and that the result was written to this ADR in commit `46cf021` (20:29:42 UTC). The table below is byte-identical to that commit (`git diff 46cf021 HEAD -- docs/adr/0004-jev-with-cloud-fallback.md` is empty). The raw stdout was not retained as a separate artifact, so the admissible record is the durable executor report plus this preserved table, with key authorization confirmed by the owner; no mock, historical Jev figure or deterministic test result stands in for it. A later KB-007 session on 2026-12-12 could not repeat the run because that approval had expired, and presented nothing as a new measurement.

**Configuration equivalence.** The evaluation path is unchanged between the run base and the KB-010 base: fixture, rubric, prompt version, model id, publication policy, fixture hash and the evaluation script are identical; the only diff in the model layer is KB-008's declarative `OPENCODE_GO_OPERATIONS` table, whose `classifyFallback` entry declares the same endpoint, the same `qwen3.8-flash` model and `maxAttempts: 1`, while the outgoing request (system prompt from `buildFallbackClassifierPrompt`, `reasoning_effort: none`, `temperature: 0`, `max_tokens: 200`, `{title, body}` payload) is unchanged. Repeating the paid run was therefore unnecessary and no code changed.

**Metrics with explicit denominators** (recomputed independently from the 18 rows; `summarize`/`formatReport` reproduce the summary line exactly): candidates answered 14/14 on the scale materials; exact 12/14; overestimates 0/7 neutrals with 7/7 neutrals answered; pairs distinguished 5/5 with both rows answered in 5/5 pairs; agreement with findings 10/14 with 14/14 scale materials comparable; published accuracy 10/10 over 10 published levels; publication coverage 10/14 (the other 4 withheld as `level-mismatch` with verified findings kept); special reasons 4/4 with 0 levels published on the 4 special materials. Rows with no answer would read `no-answer` and be counted as lost coverage — there were none, so a mass authentication or provider failure is excluded. Two candidate errors (`school-yellow` and `conspiracy`, one step too high each) were also disagreements with the evidence baseline, so the agreement rule withheld both instead of publishing a wrong level.

Decision: keep `qwen3.8-flash` with prompt `fallback-classify-v1` as the fallback. Rationale, with denominators kept separate: the candidate answered 14/14 scaled materials and matched the expected level exactly on 12/14; it overestimated 0/7 neutrals (the failure mode that matters most for a yellow-news detector is a falsely published level, and none was published incorrectly — 10/10 published levels were exact, the other 4 scaled materials were withheld as `level-mismatch` with verified findings still shown). It distinguished 5/5 neutral/yellow pairs. Its disagreements with the evidence baseline (4/14) cost coverage, not correctness: the agreement rule converted each into a withheld level instead of a wrong one. The residual risk is the correlated one named under Consequences: search and candidate share the provider and could agree on a wrong level; publication requires agreement with the evidence baseline, which bounds but does not eliminate that risk. This synthetic result does not claim quality on real news. KB-010 verified the provenance of the run and recomputed every aggregate from the recorded rows; the decision stands and the product is unchanged. The historical Jev 13/14 figure above comes from the prototype comparison and is not a result of this run. The deterministic HTTP/transport matrix (including the real-adapter `403 RegionError` symptom test) proves fallback _behavior_ — single call, agreement rule, provenance, cancellation, per-operation caps — separately from this _quality_ evidence.

## Consequences

- Every result states which model produced the level and whether it was a fallback; the UI shows «Резервная модель» next to a published fallback level and never presents it as the primary one.
- If the fallback agrees with the level derived from the findings, show the overall level with the label «Резервная модель». If no classifier responds or its level disagrees with the findings, show the verified findings and a brief reason for withholding the overall level. «Не выявлена» remains a distinct level.
- A provider-wide outage still kills the evidence model too, so this fallback protects against the regional block, not against losing the provider. Search and fallback share the provider and may also be wrong in agreement with each other; publication requires agreement with the evidence baseline, which bounds but does not eliminate that risk.
- The fallback is only viable because the rubric prompt lives in the repository; a prompt change must be evaluated against both models.
- A routine evidence-search failure is now a typed `200` result without a level (`evidence-unavailable`) instead of `502 analysis_unavailable`; provider text never reaches the client.

Refs: ignateff/news-tone#3.
