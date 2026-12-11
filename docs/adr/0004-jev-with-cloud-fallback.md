# Jev classifies the level, with a cloud fallback

Jev 1.14 through OpenCode Go is the primary classifier. When Jev fails — the known failure is a regional `403 RegionError` — a fallback cloud model from the same provider scores the material. Qwen with the rubric prompt is the candidate; its output as a fallback classifier still needs evaluation.

Jev scored best among the classifiers in the synthetic comparison (13/14, 5/5 pairs, 1 false positive). The self-hosted 2B classifier scored 12/14 and 4/5 pairs and would require separate model-serving infrastructure. The app publishes an overall level only when the classifier agrees with the level derived from the findings.

## Consequences

- Every result states which model produced the level and whether it was a fallback; the UI must not present a fallback result as if it were the primary one.
- If the fallback agrees with the level derived from the findings, show the overall level with the label «Резервная модель». If no classifier responds or its level disagrees with the findings, show the verified findings and a brief reason for withholding the overall level. «Не выявлена» remains a distinct level.
- A provider-wide outage still kills the evidence model too, so this fallback protects against the regional block, not against losing the provider.
- The fallback is only viable because the rubric prompt lives in the repository; a prompt change must be evaluated against both models.
