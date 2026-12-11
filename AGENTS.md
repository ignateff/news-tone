# news-tone

Оценка подачи русскоязычных новостей: приёмы манипуляции с цитатами и уровень «желтизны». Монорепо: `apps/api` (Fastify), `apps/web` (Next.js), `packages/shared` (рубрика и проверка цитат).

Проект вырос из прототипа `ignateff/proto-news-tone`; артефакты `rubric.json` и `logic.mjs` оттуда переносятся в `packages/shared`.

## Команды

Скаффолд ещё не собран, команды появятся в первом вертикальном срезе.

## Agent skills

### Issue tracker

Issues and specs live as GitHub issues, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical triage roles use their default label strings. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
