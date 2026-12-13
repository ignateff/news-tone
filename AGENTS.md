# news-tone

Оценка подачи русскоязычных новостей: приёмы манипуляции с цитатами и уровень «желтизны». Монорепо: `apps/api` (Fastify), `apps/web` (Next.js), `packages/shared` (рубрика и проверка цитат).

Проект вырос из прототипа `ignateff/proto-news-tone`; артефакты `rubric.json` и логика `assessEvidence` оттуда перенесены в `packages/shared` (рубрика побайтно неизменна).

## Команды

Требования: Node.js 24, pnpm 10.19.0.

- Установка: `pnpm install --frozen-lockfile`
- Локальный запуск (Next.js :3000 + Fastify :3001 на loopback): `pnpm dev`
- Контракт: `pnpm generate` (TypeSpec → OpenAPI → Orval в `generated/`, не править руками), `pnpm generate:check`
- Проверки: `pnpm lint` (oxlint), `pnpm format:check` (oxfmt), `pnpm knip`, `pnpm typecheck`
- Тесты: `pnpm test:unit` (shared), `pnpm test:contract` (Fastify HTTP + транспортные адаптеры), `pnpm e2e` (Playwright/Chromium с детерминированными моделями), `pnpm e2e:production` (production-сборка web + `next start`, smoke сохранённой тёмной схемы без hydration mismatch; standalone-контейнер не заменяет)
- Сборка: `pnpm build` (shared → api → web)
- Секреты: `pnpm secrets:check` (gitleaks); коммиты — conventional-формат `type(KB-NNN): …`, scope обязателен и соответствует ровно трёхзначному идентификатору Fusion-задачи (`KB-` + три цифры, например `KB-024`); новый номер вручную регистрировать не требуется (commitlint)
- Точки входа: `contract/main.tsp`, `apps/api/src/server.ts`, `apps/api/src/app.ts` (`buildApp`), допуск — `apps/api/src/admission/*`, профиль стоимости — `apps/api/src/models/cost-profile.ts`, `apps/web/src/app/page.tsx`, тема Mantine — `apps/web/src/app/theme.ts`, форма — `apps/web/src/app/_components/AnalyzeForm.tsx`, индикатор желтизны — `apps/web/src/app/_components/YellowToneGauge.tsx` (вычисления и проценты — чистый `gaugeScale.ts` рядом), приёмы подачи — `apps/web/src/app/_components/FindingCard.tsx` (иконки и подписи приёмов — чистый `technique-icons.ts` рядом), сверка вёрстки с макетом — `scripts/visual-review.mjs` (`--measure`) вместе с `e2e/visual.spec.ts`
- Ключ моделей (`OPENCODE_API_KEY`, fallback `JEV_OPENCODE_API_KEY`) используют только Fastify и `pnpm eval:fallback` (живой прогон на синтетике); в браузер он не попадает. Пример: `.env.example`.
- Квоты: `pnpm dev` — явный локальный режим (`NODE_ENV=development` + `ANALYSIS_QUOTAS_DISABLED=1`), без SQLite и лимитов. Любой другой режим закрыт, пока не заданы `ANALYSIS_DAILY_BUDGET_MICROUSD`, `ANALYSIS_MAX_COST_MICROUSD`, `ANALYSIS_SQLITE_PATH`, `ANALYSIS_IP_HASH_KEY` (и при необходимости `ANALYSIS_TRUSTED_PROXIES`); подробности и расчёт резерва — в `README.md`, ADR 0002 и ADR 0006.

Границы среза: есть резервный классификатор, квоты (10 разборов на IP за сутки UTC, интервал 20 с), дневной потолок расходов и счётчики SQLite на постоянном томе одного экземпляра. Нет аккаунтов, истории разборов, продакшен-прокси и контейнера (KB-009).

## Agent skills

### Issue tracker

Issues and specs live as GitHub issues, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical triage roles use their default label strings. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
