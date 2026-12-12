#!/usr/bin/env bash
#
# Запуск контейнера: Fastify — единственный публичный слушатель, Next.js живёт
# на loopback и проксируется через Fastify (ADR 0005). Скрипт владеет обоими
# процессами: он не перезапускает упавший потомок, а останавливает второй и
# выходит ненулевым кодом, чтобы оркестратор принял решение сам.
set -uo pipefail

readonly APP_DIR="/app"
readonly API_ENTRY="${APP_DIR}/apps/api/dist/server.js"
readonly WEB_ENTRY="${APP_DIR}/web/apps/web/server.js"
readonly PUBLIC_HOST="0.0.0.0"
readonly WEB_HOST="127.0.0.1"
readonly DATA_DIR="/var/lib/news-tone"
# Общий предел останова. Внешнее окно должно быть больше (минимум 100 с),
# поэтому `docker stop --time` по умолчанию (10 с) недостаточно.
readonly MAX_STOP_SECONDS=90

log() { printf '[entrypoint] %s\n' "$*" >&2; }
fail() {
  log "error: $*"
  exit 1
}

decimal_port() {
  local raw="$1" value
  [[ "${raw}" =~ ^[0-9]{1,5}$ ]] || return 1
  value=$((10#${raw}))
  ((value >= 1 && value <= 65535)) || return 1
  printf '%s' "${value}"
}

command -v node >/dev/null 2>&1 || fail "node is not installed"
[ -f "${API_ENTRY}" ] || fail "API entry not found: ${API_ENTRY}"
[ -f "${WEB_ENTRY}" ] || fail "web entry not found: ${WEB_ENTRY}"

PUBLIC_PORT="$(decimal_port "${PORT:-3000}")" || fail "PORT must be a decimal port in 1..65535"
[ "${PUBLIC_PORT}" -ne 3001 ] || fail "PORT 3001 is reserved for the internal web server"
WEB_PORT="$(decimal_port "${NEWS_TONE_WEB_PROXY_PORT:-3001}")" \
  || fail "NEWS_TONE_WEB_PROXY_PORT must be a decimal port in 1..65535"
[ "${PUBLIC_PORT}" -ne "${WEB_PORT}" ] \
  || fail "NEWS_TONE_WEB_PROXY_PORT must differ from PORT: the internal web server must not be public"

STOP_SECONDS="${NEWS_TONE_STOP_TIMEOUT_SECONDS:-${MAX_STOP_SECONDS}}"
[[ "${STOP_SECONDS}" =~ ^[0-9]{1,3}$ ]] || fail "NEWS_TONE_STOP_TIMEOUT_SECONDS must be a decimal number"
STOP_SECONDS=$((10#${STOP_SECONDS}))
((STOP_SECONDS >= 1)) || fail "NEWS_TONE_STOP_TIMEOUT_SECONDS must be at least 1"
# Внутренняя настройка для тестов контейнера: продовый останов не длиннее 90 с.
((STOP_SECONDS <= MAX_STOP_SECONDS)) || STOP_SECONDS="${MAX_STOP_SECONDS}"

mkdir -p "${DATA_DIR}" 2>/dev/null || true

# Режим разработки с отключёнными квотами в контейнере недоступен: значение
# NODE_ENV всегда продакшен, независимо от того, что передал вызывающий.
export NODE_ENV=production

api_pid=""
web_pid=""
shutting_down=0

alive() {
  local pid="$1"
  [ -n "${pid}" ] && kill -0 "${pid}" 2>/dev/null
}

on_signal() {
  log "received ${1}; stopping"
  shutting_down=1
}

trap 'on_signal SIGTERM' TERM
trap 'on_signal SIGINT' INT

start_web() {
  log "starting web server on ${WEB_HOST}:${WEB_PORT}"
  # Next.js получает только своё окружение: ключ моделей и настройки квот
  # остаются у Fastify.
  env -i \
    PATH="${PATH}" \
    HOME=/tmp \
    NODE_ENV=production \
    HOSTNAME="${WEB_HOST}" \
    PORT="${WEB_PORT}" \
    node "${WEB_ENTRY}" &
  web_pid=$!
}

start_api() {
  log "starting API on ${PUBLIC_HOST}:${PUBLIC_PORT} (web proxy -> ${WEB_HOST}:${WEB_PORT})"
  HOST="${PUBLIC_HOST}" \
    PORT="${PUBLIC_PORT}" \
    NEWS_TONE_WEB_PROXY_PORT="${WEB_PORT}" \
    node "${API_ENTRY}" &
  api_pid=$!
}

# Ждёт завершения pid и не дольше остатка общего бюджета останова. По истечении
# бюджета потомок получает SIGKILL, чтобы контейнер остановился в заданном окне.
wait_deadline() {
  local pid="$1" deadline="$2" remaining status watchdog
  remaining=$((deadline - SECONDS))
  ((remaining >= 1)) || remaining=1
  (
    trap - INT TERM
    sleep "${remaining}"
    kill -KILL "${pid}" 2>/dev/null
  ) &
  watchdog=$!
  while :; do
    wait "${pid}" 2>/dev/null
    status=$?
    # Завершение подтверждается только реапом: зомби уже не сигнализируется.
    alive "${pid}" || break
    # `wait` прерван сигналом, потомок жив — ждём дальше.
  done
  kill "${watchdog}" 2>/dev/null
  wait "${watchdog}" 2>/dev/null
  return "${status}"
}

# Один идемпотентный путь останова. Fastify останавливается первым и при живом
# Next.js: он прекращает приём, дожидается app.close() (пул прокси и SQLite), и
# только после этого останавливается веб-сервер, чтобы уже принятые веб-запросы
# успели получить ответ. Уже завершённому потомку сигнал не отправляется.
stop_children() {
  local deadline forced=0 status
  deadline=$((SECONDS + STOP_SECONDS))
  shutting_down=1

  if alive "${api_pid}"; then
    log "stopping API first"
    kill -TERM "${api_pid}" 2>/dev/null
    wait_deadline "${api_pid}" "${deadline}"
    status=$?
    if ((status == 137)); then
      forced=1
      log "API did not stop within ${STOP_SECONDS}s; killed"
    else
      log "API stopped (status ${status})"
    fi
  fi

  if alive "${web_pid}"; then
    log "stopping web server"
    kill -TERM "${web_pid}" 2>/dev/null
    wait_deadline "${web_pid}" "${deadline}"
    status=$?
    if ((status == 137)); then
      forced=1
      log "web server did not stop within ${STOP_SECONDS}s; killed"
    else
      log "web server stopped (status ${status})"
    fi
  fi

  return "${forced}"
}

start_web
if ! alive "${web_pid}"; then
  wait "${web_pid}" 2>/dev/null
  status=$?
  fail "web server exited during startup (status ${status})"
fi
if ((shutting_down == 1)); then
  # Сигнал пришёл во время запуска: не начинаем второй потомок.
  stop_children
  exit 0
fi

start_api
if ! alive "${api_pid}"; then
  wait "${api_pid}" 2>/dev/null
  status=$?
  log "API exited during startup (status ${status})"
  stop_children
  exit 1
fi

# Наблюдение за потомками. Завершение любого из них — не повод для перезапуска:
# второй останавливается, контейнер выходит ненулевым кодом.
while :; do
  wait -n "${api_pid}" "${web_pid}"
  status=$?
  if ((shutting_down == 1)); then
    if stop_children; then
      exit 0
    fi
    log "stop required a forced kill"
    exit 3
  fi
  if ! alive "${api_pid}"; then
    log "API exited unexpectedly (status ${status})"
  elif ! alive "${web_pid}"; then
    log "web server exited unexpectedly (status ${status})"
  else
    # `wait` прерван сигналом, оба потомка живы.
    continue
  fi
  stop_children
  exit 1
done
