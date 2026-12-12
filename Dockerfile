# syntax=docker/dockerfile:1
#
# Один образ и один публичный слушатель — Fastify (ADR 0005). Fastify
# обслуживает `/api/*` и проксирует остальные пути на Next.js по loopback,
# поэтому публично опубликован ровно один порт.
#
# Сборка воспроизводима и не содержит секретов: входы сборки перечислены явно,
# а `.dockerignore` не пускает в контекст локальные env-файлы. Ключ моделей
# передаётся только при запуске контейнера.

ARG NODE_IMAGE=node:24.12.0-bookworm-slim@sha256:7326fb2dbdce998edd72140946851be64ef4a643e8715e138ca467e8e9d92c99
ARG PNPM_VERSION=10.19.0

FROM ${NODE_IMAGE} AS base
# pnpm ставится той же версии, что закреплена в `packageManager`.
ENV PNPM_HOME=/pnpm \
    PNPM_STORE_DIR=/pnpm/store \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    NEXT_TELEMETRY_DISABLED=1
RUN corepack enable pnpm \
    && corepack install --global "pnpm@${PNPM_VERSION}" \
    && pnpm --version
WORKDIR /repo

# --- Полное дерево зависимостей и сборка -------------------------------------
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY packages/shared/package.json ./packages/shared/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile

FROM deps AS build
COPY tsconfig.json tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY apps/api ./apps/api
COPY apps/web ./apps/web
COPY generated ./generated
RUN pnpm build

# --- Только продакшен-зависимости API ---------------------------------------
FROM base AS prod-deps
ENV NODE_ENV=production
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/
COPY packages/shared/package.json ./packages/shared/
# `--ignore-scripts`: в продовом дереве нет dev-зависимостей, поэтому husky из
# `prepare` не установлен; сами пакеты API скриптов сборки не требуют.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter @news-tone/api... install --prod --frozen-lockfile --ignore-scripts

# --- Рантайм ----------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
# NODE_ENV=production фиксирован образом: режим разработки с отключёнными
# квотами в контейнере недоступен, даже если его передать при запуске.
# Публичный порт — только 3000; веб-сервер слушает loopback на 3001.
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOST=0.0.0.0 \
    PORT=3000 \
    NEWS_TONE_WEB_PROXY_PORT=3001 \
    ANALYSIS_SQLITE_PATH=/var/lib/news-tone/quota.sqlite
WORKDIR /app

# Дерево API и shared: манифесты, продакшен-зависимости и относительные
# symlink'и pnpm сохраняют свою раскладку, поэтому копируется целиком.
COPY --from=prod-deps --chown=node:node /repo/ /app/
COPY --from=build --chown=node:node /repo/apps/api/dist ./apps/api/dist
COPY --from=build --chown=node:node /repo/packages/shared/dist ./packages/shared/dist
COPY --from=build --chown=node:node /repo/packages/shared/rubric.json ./packages/shared/rubric.json

# Standalone-сборка Next.js лежит отдельным деревом: свой `node_modules`
# не смешивается с деревом API.
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./web
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./web/apps/web/.next/static

COPY --chmod=0755 scripts/container-entrypoint.sh /usr/local/bin/container-entrypoint.sh
RUN mkdir -p /var/lib/news-tone && chown node:node /var/lib/news-tone

# Тома под счётчики квот: без них лимиты теряются при пересоздании контейнера.
VOLUME ["/var/lib/news-tone"]
USER 1000:1000
EXPOSE 3000

# Проверка идёт через публичный порт Fastify, а не напрямую в Next.js.
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||'3000')+'/api/health').then(r=>{process.exit(r.ok?0:1)},()=>{process.exit(1)})"]

ENTRYPOINT ["/usr/local/bin/container-entrypoint.sh"]
