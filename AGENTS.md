# news-tone

Оценка подачи русскоязычных новостей: приёмы манипуляции с цитатами и уровень «желтизны». Монорепо: `apps/api` (Fastify), `apps/web` (Next.js), `packages/shared` (рубрика и проверка цитат).

Проект вырос из прототипа `ignateff/proto-news-tone`; артефакты `rubric.json` и логика `assessEvidence` оттуда перенесены в `packages/shared` (рубрика побайтно неизменна).

## Команды

Требования: Node.js 24, pnpm 10.19.0.

- Установка: `pnpm install --frozen-lockfile`
- Локальный запуск (Next.js :3000 + Fastify :3001 на loopback): `pnpm dev`
- Контракт: `pnpm generate` (TypeSpec → OpenAPI → Orval в `generated/`, не править руками), `pnpm generate:check`
- Проверки: `pnpm lint` (oxlint), `pnpm format:check` (oxfmt), `pnpm knip`, `pnpm typecheck`
- Тесты: `pnpm test:unit` (shared), `pnpm test:contract` (Fastify HTTP + транспортные адаптеры), `pnpm e2e` (Playwright/Chromium с детерминированными моделями)
- Сборка: `pnpm build` (shared → api → web)
- Секреты: `pnpm secrets:check` (gitleaks); коммиты — только scope `KB-006` или `KB-007` (commitlint)
- Точки входа: `contract/main.tsp`, `apps/api/src/server.ts`, `apps/api/src/app.ts` (`buildApp`), `apps/web/src/app/page.tsx`, форма — `apps/web/src/app/_components/AnalyzeForm.tsx`
- Ключ моделей (`OPENCODE_API_KEY`, fallback `JEV_OPENCODE_API_KEY`) используют только Fastify и `pnpm eval:fallback` (живой прогон на синтетике); в браузер он не попадает. Пример: `.env.example`.

Границы среза: резервный классификатор уже подключён; аккаунтов, истории, квот, SQLite и продакшен-прокси нет (KB-008–KB-009).

## Agent skills

### Issue tracker

Issues and specs live as GitHub issues, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical triage roles use their default label strings. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
