# news-tone

Оценка подачи русскоязычных новостей: приёмы манипуляции с дословными цитатами и уровень «желтизны». Монорепозиторий: `apps/api` (Fastify), `apps/web` (Next.js), `packages/shared` (рубрика и проверка находок).

Проект вырос из прототипа `ignateff/proto-news-tone`; файлы `rubric.json` и логика `assessEvidence` перенесены оттуда (рубрика скопирована побайтно и не изменяется).

## Быстрый старт

Требования: Node.js 24, pnpm 10.19.0 (см. `engines` и `packageManager`).

```bash
pnpm install --frozen-lockfile
cp .env.example .env.local   # опционально: ключ для живого прогона (см. ниже)
pnpm dev                      # поднимает Next.js (http://127.0.0.1:3000) и Fastify (http://127.0.0.1:3001)
```

Откройте http://127.0.0.1:3000, вставьте заголовок и/или текст новости и нажмите «Разобрать». Приложение ничего не хранит: ни аккаунтов, ни истории, ни квот в этом срезе нет. Введённый материал уходит провайдеру моделей (OpenCode Go) только сервером Fastify; браузер обращается только к относительному `/api/analyze` того же origin. Разбор объясняет подачу, но не проверяет достоверность новости.

Без ключа `pnpm dev` открывает форму, но валидный запрос получает `503 models_not_configured`. Чтобы проверить весь путь без ключа, запустите `pnpm e2e` с детерминированными моделями.

## API

- `GET /api/health` → `{ "status": "ok" }` (не требует ключа и не зависит от моделей).
- `POST /api/analyze` — JSON с необязательными полями `title` (≤ 400 знаков) и `body` (≤ 6 000 знаков), минимум одно непробельное поле. Длина считается в кодовых точках Unicode. Сырое тело запроса — не более 48 000 байт. Неизвестные поля, `null` и нестроковые значения недопустимы.

Пример:

```bash
curl -s -X POST http://127.0.0.1:3001/api/analyze \
  -H 'Content-Type: application/json' \
  -d '{"title":"ШОК: цены рухнули","body":"Цены рухнули на один процент."}'
```

Ответ `200` содержит `findings` (приём, источник `title`/`body`, дословная цитата, объяснение), `rejectedFindings`, `level` (`none`/`low`/`medium`/`high` или `null`), `status` (`rated`, `headline-only`, `excluded`, `unverified`, `missing-classifier`) и `classifier` (`{ model: "jev-1.14", fallback: false }` или `null`). Один заголовок без текста возвращает находки без общего уровня. Уровень публикуется только при согласии независимого классификатора Jev с уровнем, вычисленным по находкам.

Ошибки — единый DTO `{ code, message, issues }`: `400 invalid_input` с указанием полей, `413 payload_too_large`, `415 unsupported_media_type`, `502 analysis_unavailable`, `503 models_not_configured`, `500 internal_error`.

## Модели

- Qwen 3.8 Flash (`qwen3.8-flash`, chat completions, `reasoning_effort: "none"`, 25 с на попытку, один повтор при таймауте чтения с тем же session ID) находит приёмы и цитаты.
- Jev 1.14 (`jev-1.14`, systemone `score` с четырьмя критериями рубрики, 45 с, без повтора) независимо классифицирует уровень; берётся индекс максимальной вероятности без округления.

Обе модели вызываются параллельно при наличии текста и независимо; чистая проверка `assessEvidence` требует дословного вхождения цитаты именно в указанное поле. Порядок веса: максимум по каждому приёму, сумма максимумов ограничена 3; сильный кликбейт в заголовке при наличии текста может дать вес 3.

## Окружение

Скопируйте `.env.example` в `.env.local` и при необходимости впишите ключ. Пример намеренно пустой:

```
OPENCODE_API_KEY=
```

Ключ читает только Fastify (`OPENCODE_API_KEY`, с fallback на прежнее имя `JEV_OPENCODE_API_KEY`). Ключ никогда не попадает в клиентский код и не логируется. Для локального прокси Next.js→Fastify используется только серверная переменная окружения формы запуска (`NEXT_FASTIFY_ORIGIN` выставляется скриптом `pnpm dev` и Playwright); она не является `NEXT_PUBLIC_*` и браузеру не видна как ключ.

## Команды

| Команда                          | Что делает                                                              |
| -------------------------------- | ----------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile` | чистая установка по lockfile                                            |
| `pnpm dev`                       | Next.js + Fastify на loopback (3000/3001), собирает shared              |
| `pnpm generate`                  | TypeSpec → OpenAPI 3.1 → Orval-клиент (`generated/`, не править руками) |
| `pnpm generate:check`            | регенерация без расхождений с закоммиченным `generated/`                |
| `pnpm lint`                      | oxlint                                                                  |
| `pnpm format:check`              | oxfmt --check                                                           |
| `pnpm knip`                      | проверка мёртвого кода и зависимостей                                   |
| `pnpm typecheck`                 | `tsc --build` по проекту                                                |
| `pnpm test:unit`                 | unit-тесты shared (рубрика, `assessEvidence`)                           |
| `pnpm test:contract`             | HTTP-контрактные и транспортные тесты API                               |
| `pnpm build`                     | shared → api → web                                                      |
| `pnpm e2e`                       | Playwright в Chromium (детерминированные модели, тестовые порты)        |
| `pnpm secrets:check`             | gitleaks по рабочему дереву (в CI — также по коммитам)                  |

Коммиты требуют scope `KB-006` (commitlint) и проходят проверку секретов в pre-commit (husky).

CI (`.github/workflows/ci.yml`) повторяет эти гейты после frozen install с Node 24, pnpm 10.19.0 и Go, без ключей и без обращения к моделям.

## Живой прогон (необязательная диагностика)

При наличии ключа и доступа к обеим моделям:

```bash
OPENCODE_API_KEY=... pnpm --filter @news-tone/api exec tsx src/server.ts &
curl -s http://127.0.0.1:3001/api/health
curl -s -X POST http://127.0.0.1:3001/api/analyze -H 'Content-Type: application/json' -d '{"title":"…","body":"…"}'
```

Запишите, какие адаптеры ответили, статус и факт проверки цитат. Известный провайдерный риск — `403 RegionError` у Jev; в этом случае находки показываются без уровня. Не обходите региональные ограничения.

## Структура

- `contract/main.tsp` — TypeSpec-контракт (источник истины API).
- `generated/` — сгенерированные OpenAPI и Orval-клиент; не редактировать вручную, перегенерировать `pnpm generate`.
- `packages/shared` — неизменная `rubric.json`, `assessEvidence`, подписи уровней.
- `apps/api` — Fastify (`buildApp`), валидация, адаптеры моделей, точка входа только на `127.0.0.1`.
- `apps/web` — форма Next.js App Router (`lang="ru"`), локальный rewrite `/api/*` на Fastify только в dev/e2e.

## Ограничения среза

Нет аккаунтов, истории, квот, SQLite, резервного классификатора, продакшен-прокси и контейнера — это следующие задачи (KB-007–KB-009). Вход не обрезается молча: превышение лимитов возвращает типизированные ошибки по полям.
