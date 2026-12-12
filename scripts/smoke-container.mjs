/**
 * Дымовые проверки собранного образа в настоящем Docker.
 *
 * Скрипт проверяет не код, а упаковку: один публичный слушатель Fastify,
 * внутренний Next.js только на loopback, постоянный том под счётчики SQLite,
 * корректное завершение и отсутствие секретов в слоях и клиентских артефактах.
 * Всё, что здесь происходит, идёт через настоящие сокеты и настоящий `docker`,
 * поэтому проверки ловят именно те ошибки, которые не видны юнит-тестам:
 * неверные пути в образе, забытые переменные, открытый наружу второй порт.
 *
 * Запуск: `pnpm test:container` (нужен Docker).
 *
 * Требования к провайдеру: сеть и деньги не нужны — вместо провайдера в процесс
 * API подключается `apps/api/test/fixtures/container-provider-preload.mjs`
 * (смонтирован в контейнер только для чтения). Ни один запрос наружу не уходит:
 * подмена отвечает на оба адреса провайдера и падает на любом другом.
 */

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const RUN_ID = randomUUID().slice(0, 8);
const IMAGE = `news-tone-smoke:${RUN_ID}`;
const PRELOAD_HOST = "apps/api/test/fixtures/container-provider-preload.mjs";
const PRELOAD_CONTAINER = "/opt/smoke/provider-preload.mjs";
const CALL_LOG = "/tmp/provider-calls.log";
/** Секрет-маркер: его не должно быть ни в слоях образа, ни в ответах, ни в логах. */
const BUILD_MARKER = `build-marker-${RUN_ID}`;
const RUNTIME_KEY = `runtime-key-${RUN_ID}`;
const TITLE = "ШОК: цены рухнули";
const BODY =
  "Цены рухнули на один процент, и власти срочно бегите покупать запасы, сообщили чиновники.";
const INVALID_INPUT_BODY = {};

const containers = [];
const volumes = [];

// --- инфраструктура проверок -------------------------------------------------

function step(name) {
  process.stdout.write(`\n▸ ${name}\n`);
}

function ok(message) {
  process.stdout.write(`  ✓ ${message}\n`);
}

function fail(message) {
  throw new Error(message);
}

function assert(condition, message) {
  if (!condition) fail(message);
  ok(message);
}

function docker(args, options = {}) {
  const result = spawnSync("docker", args, {
    cwd: ROOT,
    encoding: "utf8",
    timeout: options.timeoutMs ?? 300_000,
    input: options.input,
  });
  if (result.error) fail(`docker ${args.join(" ")}: ${result.error.message}`);
  return result;
}

function dockerOk(args, options = {}) {
  const result = docker(args, options);
  if (result.status !== 0) {
    fail(`docker ${args.join(" ")} exited ${result.status}\n${result.stdout}\n${result.stderr}`);
  }
  return result.stdout;
}

/** Выполняет код внутри контейнера: `node -` читает скрипт из stdin. */
function containerNode(name, code) {
  const result = docker(["exec", "-i", name, "node", "--input-type=commonjs", "-"], {
    input: code,
    timeoutMs: 60_000,
  });
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

function inspectField(name, format) {
  return dockerOk(["inspect", "--format", format, name]).trim();
}

function containerLogs(name) {
  const result = docker(["logs", name]);
  return `${result.stdout}${result.stderr}`;
}

function removeContainer(name) {
  docker(["rm", "-f", name], { timeoutMs: 60_000 });
}

function removeVolume(name) {
  docker(["volume", "rm", "-f", name], { timeoutMs: 60_000 });
}

function newVolume() {
  const name = `news-tone-smoke-${RUN_ID}-${volumes.length}`;
  dockerOk(["volume", "create", name]);
  volumes.push(name);
  return name;
}

/**
 * Запускает контейнер образа. `env` — переменные окружения контейнера,
 * `withProvider` — смонтировать детерминированного провайдера.
 */
function startContainer({ label, env = {}, withProvider = false, volume = null, hostPort = 3000 }) {
  const name = `nt-smoke-${RUN_ID}-${label}`;
  const args = ["run", "-d", "--name", name, "--init", "-p", `127.0.0.1::${hostPort}`];
  if (volume !== null) args.push("-v", `${volume}:/var/lib/news-tone`);
  if (withProvider) {
    args.push(
      "-v",
      `${ROOT}/${PRELOAD_HOST}:${PRELOAD_CONTAINER}:ro`,
      "-e",
      `NODE_OPTIONS=--import=${PRELOAD_CONTAINER}`,
      "-e",
      `CONTAINER_PRELOAD_CALL_LOG=${CALL_LOG}`,
    );
  }
  for (const [key, value] of Object.entries(env)) args.push("-e", `${key}=${value}`);
  args.push(IMAGE);
  const containerId = dockerOk(args).trim();
  containers.push(name);
  const published = dockerOk(["port", name, `${hostPort}/tcp`]).trim();
  const match = /:(\d+)$/.exec(published);
  if (!match) fail(`cannot read published port from "${published}"`);
  return { name, containerId, port: Number(match[1]) };
}

function waitForExit(name, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (inspectField(name, "{{.State.Running}}") === "false") {
      return {
        exitCode: Number(inspectField(name, "{{.State.ExitCode}}")),
        ms: Date.now() - started,
      };
    }
    execFileSync("sleep", ["0.2"]);
  }
  fail(`container ${name} is still running after ${timeoutMs}ms`);
}

async function waitForHealth(container, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${container.port}/api/health`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (response.status === 200) return;
    } catch {
      // сервер ещё поднимается
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  fail(`health check timed out for ${container.name}\n${containerLogs(container.name)}`);
}

async function http(container, path, init = {}) {
  const { timeoutMs = 30_000, ...options } = init;
  const response = await fetch(`http://127.0.0.1:${container.port}${path}`, {
    ...options,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await response.text();
  return { status: response.status, headers: response.headers, body };
}

function contentType(response) {
  return response.headers.get("content-type") ?? "";
}

function stopArgs(name, timeoutSeconds) {
  return ["stop", "-t", String(timeoutSeconds), name];
}

async function stopAndInspect(name, timeoutSeconds = 120) {
  const started = Date.now();
  docker(stopArgs(name, timeoutSeconds), { timeoutMs: (timeoutSeconds + 60) * 1000 });
  const exitCode = Number(inspectField(name, "{{.State.ExitCode}}"));
  return { exitCode, ms: Date.now() - started };
}

// --- сценарии ----------------------------------------------------------------

function buildImage() {
  step("Сборка образа из корня рабочей области");
  const started = Date.now();
  dockerOk(["build", "-t", IMAGE, "."], { timeoutMs: 900_000 });
  ok(`образ собран за ${((Date.now() - started) / 1000).toFixed(1)} с`);
}

function requireDocker() {
  step("Проверка окружения");
  const version = docker(["--version"], { timeoutMs: 30_000 });
  if (version.status !== 0) fail("docker недоступен: дымовые проверки контейнера требуют Docker");
  ok(version.stdout.trim());
}

async function singleOriginScenario() {
  step("Один публичный вход: статика, /api, отсутствие CORS");
  const volume = newVolume();
  const container = startContainer({
    label: "origin",
    volume,
    withProvider: true,
    env: {
      OPENCODE_API_KEY: RUNTIME_KEY,
      ANALYSIS_DAILY_BUDGET_MICROUSD: "10000000",
      ANALYSIS_MAX_COST_MICROUSD: "1285500",
      ANALYSIS_IP_HASH_KEY: "a".repeat(64),
    },
  });
  await waitForHealth(container);

  const page = await http(container, "/");
  assert(page.status === 200, "GET / отдаёт 200");
  assert(contentType(page).startsWith("text/html"), "GET / отдаёт HTML");
  assert(page.body.includes("<form"), "в HTML есть форма разбора");
  const assetHref = /\/_next\/static\/[^"']+\.css/.exec(page.body)?.[0];
  assert(typeof assetHref === "string", "HTML ссылается на статический ресурс Next.js");
  const asset = await http(container, assetHref);
  assert(
    asset.status === 200 && asset.body.length > 0,
    "статический ресурс отдаётся тем же origin",
  );
  assert(contentType(asset).startsWith("text/css"), "статический ресурс отдаётся с верным типом");
  assert(asset.headers.get("access-control-allow-origin") === null, "CORS-заголовков нет");

  const health = await http(container, "/api/health");
  assert(
    health.status === 200 && health.body.trim() === '{"status":"ok"}',
    "GET /api/health отвечает ok",
  );
  assert(contentType(health).startsWith("application/json"), "/api отвечает JSON");

  const unknown = await http(container, "/api/unknown");
  assert(unknown.status === 404, "неизвестный /api-путь отдаёт 404");
  assert(
    contentType(unknown).startsWith("application/json") && !unknown.body.includes("<form"),
    "404 на /api — это JSON Fastify, а не HTML Next.js",
  );

  const invalid = await http(container, "/api/analyze", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(INVALID_INPUT_BODY),
  });
  const invalidBody = JSON.parse(invalid.body);
  assert(
    invalid.status === 400 && invalidBody.code === "invalid_input",
    "POST /api/analyze {} → 400 invalid_input",
  );
  assert(
    invalidBody.issues
      .map((issue) => issue.field)
      .toSorted()
      .join(",") === "body,title",
    "400 перечисляет обязательные поля",
  );
  assert(invalid.headers.get("cache-control") === "no-store", "ответ разбора не кешируется");

  const publishedPorts = dockerOk(["port", container.name]).trim().split("\n");
  assert(
    publishedPorts.length === 1 && publishedPorts[0].includes("3000/tcp"),
    "наружу опубликован только публичный порт",
  );
  const uid = containerNode(container.name, "process.stdout.write(String(process.getuid()))");
  assert(uid.stdout === "1000", "процессы работают не от root");
  return container;
}

async function isolationScenario() {
  step("Внутренний Next.js слушает только loopback");
  const container = startContainer({ label: "isolation", withProvider: true });
  await waitForHealth(container);
  const code = `
const net = require("node:net");
const os = require("node:os");
const internal = 3001;
function probe(host) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port: internal });
    socket.setTimeout(2000);
    socket.once("connect", () => { socket.destroy(); resolve("open"); });
    socket.once("timeout", () => { socket.destroy(); resolve("timeout"); });
    socket.once("error", (error) => resolve(error.code || "error"));
  });
}
const external = [];
for (const entries of Object.values(os.networkInterfaces())) {
  for (const entry of entries || []) {
    if (!entry.internal && entry.family === "IPv4") external.push(entry.address);
  }
}
(async () => {
  const loopback = await probe("127.0.0.1");
  const results = [];
  for (const address of external) results.push(address + "=" + (await probe(address)));
  process.stdout.write(JSON.stringify({ loopback, external: results }));
})();
`;
  const probe = containerNode(container.name, code);
  assert(probe.status === 0, "внутренний зонд выполнился");
  const result = JSON.parse(probe.stdout);
  assert(result.loopback === "open", "внутри контейнера Next.js отвечает на loopback");
  assert(result.external.length > 0, "у контейнера есть интерфейсный адрес");
  assert(
    result.external.every((entry) => entry.endsWith("=ECONNREFUSED")),
    `Next.js не принимает соединения на интерфейсном адресе (${result.external.join(", ")})`,
  );
  await stopAndInspect(container.name);
}

async function providerScenario() {
  step("Разбор через детерминированного провайдера и счётчики на томе");
  const volume = newVolume();
  const env = {
    OPENCODE_API_KEY: RUNTIME_KEY,
    ANALYSIS_DAILY_BUDGET_MICROUSD: "10000000",
    ANALYSIS_MAX_COST_MICROUSD: "1285500",
    ANALYSIS_IP_HASH_KEY: "b".repeat(64),
  };
  const first = startContainer({ label: "provider-1", volume, withProvider: true, env });
  await waitForHealth(first);
  const analyzed = await http(first, "/api/analyze", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: TITLE, body: BODY }),
  });
  const payload = JSON.parse(analyzed.body);
  assert(
    analyzed.status === 200 && payload.status === "rated",
    "валидный разбор оценивается (rated)",
  );
  assert(payload.level === "medium", "уровень пришёл от классификатора");
  assert(payload.findings.length === 2, "оба приёма из провайдера попали в ответ");
  assert(
    payload.classifier.model === "jev-1.14" && payload.classifier.fallback === false,
    "указан классификатор",
  );
  const calls = containerNode(
    first.name,
    `process.stdout.write(require("node:fs").readFileSync(${JSON.stringify(CALL_LOG)}, "utf8"))`,
  );
  assert(
    calls.stdout.split("\n").filter(Boolean).join(",") === "findEvidence,classify",
    "провайдер вызывался ровно дважды (доказательства и классификатор)",
  );

  const cooled = await http(first, "/api/analyze", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.7" },
    body: JSON.stringify({ title: TITLE, body: BODY }),
  });
  assert(
    cooled.status === 429 && JSON.parse(cooled.body).code === "ip-cooldown",
    "повторный разбор ограничен, поддельный X-Forwarded-For новых квот не создаёт",
  );

  const stopped = await stopAndInspect(first.name);
  assert(stopped.exitCode === 0, "остановка после разбора завершилась кодом 0");

  const second = startContainer({ label: "provider-2", volume, withProvider: true, env });
  await waitForHealth(second);
  const afterRestart = await http(second, "/api/analyze", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: TITLE, body: BODY }),
  });
  assert(
    afterRestart.status === 429 && JSON.parse(afterRestart.body).code === "ip-cooldown",
    "после перезапуска счётчики с тома сохранились",
  );
  await stopAndInspect(second.name);

  // Тот же путь с пустым томом: отказ выше дал именно том, а не образ.
  const fresh = startContainer({
    label: "provider-fresh",
    volume: newVolume(),
    withProvider: true,
    env,
  });
  await waitForHealth(fresh);
  const freshResponse = await http(fresh, "/api/analyze", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: TITLE, body: BODY }),
  });
  assert(freshResponse.status === 200, "на пустом томе тот же запрос снова оценивается");
  await stopAndInspect(fresh.name);

  // Израсходованный дневной бюджет виден новой попытке на том же томе.
  const exhausted = startContainer({
    label: "provider-budget",
    volume,
    withProvider: true,
    env: { ...env, ANALYSIS_DAILY_BUDGET_MICROUSD: "1285500" },
  });
  await waitForHealth(exhausted);
  const refused = await waitForBudgetRefusal(exhausted);
  assert(
    refused.code === "daily-budget-exhausted",
    "интервал между разборами выждали и бюджет проверен",
  );
  const budget = await http(exhausted, "/api/analyze", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: TITLE, body: BODY }),
  });
  const budgetBody = JSON.parse(budget.body);
  assert(
    budget.status === 429 && budgetBody.code === "daily-budget-exhausted",
    "израсходованный бюджет сохранился на томе и закрывает разбор",
  );
  await stopAndInspect(exhausted.name);
}

/**
 * Ждёт, пока истечёт интервал между разборами, и возвращает первый отказ,
 * который уже не является кулдауном. Валидация выполняется до квот, поэтому
 * зондировать приходится настоящим запросом: отказ по кулдауну не сдвигает
 * счётчики, так что опрос безопасен.
 */
async function waitForBudgetRefusal(container, timeoutMs = 40_000) {
  const deadline = Date.now() + timeoutMs;
  let last = { status: 0, code: "none" };
  while (Date.now() < deadline) {
    const probe = await http(container, "/api/analyze", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: TITLE, body: BODY }),
    });
    const code = probe.status === 200 ? "rated" : JSON.parse(probe.body).code;
    last = { status: probe.status, code };
    if (code !== "ip-cooldown") return last;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  fail(`кулдаун не истёк за ${timeoutMs} мс, последний ответ: ${last.status} ${last.code}`);
}

async function admissionFailureScenario() {
  step("Закрытый допуск не доходит до провайдера");
  const container = startContainer({
    label: "no-db",
    withProvider: true,
    env: {
      OPENCODE_API_KEY: RUNTIME_KEY,
      ANALYSIS_DAILY_BUDGET_MICROUSD: "10000000",
      ANALYSIS_MAX_COST_MICROUSD: "1285500",
      ANALYSIS_IP_HASH_KEY: "c".repeat(64),
      ANALYSIS_SQLITE_PATH: "/var/lib/news-tone/missing/quota.sqlite",
    },
  });
  await waitForHealth(container);
  const response = await http(container, "/api/analyze", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: TITLE, body: BODY }),
  });
  const body = JSON.parse(response.body);
  assert(
    response.status === 503 && body.code === "analysis-admission-unavailable",
    "без доступного хранилища квот разбор отвечает 503",
  );
  const calls = containerNode(
    container.name,
    `try { process.stdout.write(require("node:fs").readFileSync(${JSON.stringify(CALL_LOG)}, "utf8")); } catch { process.stdout.write(""); }`,
  );
  assert(calls.stdout === "", "при закрытом допуске провайдер не вызывался");
  assert(
    containerLogs(container.name).includes("admission: unavailable"),
    "причина закрытия попала в лог старта",
  );
  await stopAndInspect(container.name);
}

async function startupValidationScenario() {
  step("Проверка переменных на старте");
  const cases = [
    { label: "bad-port", env: { PORT: "abc" }, expect: /PORT must be a decimal port/ },
    { label: "zero-port", env: { PORT: "0" }, expect: /PORT must be a decimal port/ },
    { label: "reserved-port", env: { PORT: "3001" }, expect: /PORT 3001 is reserved/ },
    {
      label: "reserved-port-custom-web",
      env: { PORT: "3001", NEWS_TONE_WEB_PROXY_PORT: "3002" },
      expect: /PORT 3001 is reserved/,
    },
    {
      label: "same-web-port",
      env: { NEWS_TONE_WEB_PROXY_PORT: "3000" },
      expect: /must differ from PORT/,
    },
  ];
  for (const testCase of cases) {
    const name = `nt-smoke-${RUN_ID}-${testCase.label}`;
    dockerOk([
      "run",
      "-d",
      "--name",
      name,
      ...Object.entries(testCase.env).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
      IMAGE,
    ]);
    containers.push(name);
    const exited = waitForExit(name, 60_000);
    const logs = containerLogs(name);
    assert(exited.exitCode !== 0, `${testCase.label}: контейнер завершился с ошибкой`);
    assert(testCase.expect.test(logs), `${testCase.label}: в логе объяснена причина`);
  }

  const custom = startContainer({
    label: "custom-port",
    hostPort: 8080,
    withProvider: true,
    env: { PORT: "8080" },
  });
  await waitForHealth(custom);
  const health = await http(custom, "/api/health");
  assert(health.status === 200, "публичный порт настраивается через PORT");
  const stopped = await stopAndInspect(custom.name);
  assert(stopped.exitCode === 0, "контейнер с другим портом штатно останавливается");
}

async function shutdownScenario() {
  step("Завершение: порядок, простой и принудительный случай");
  const graceful = startContainer({ label: "graceful", withProvider: true });
  await waitForHealth(graceful);
  const stopped = await stopAndInspect(graceful.name, 120);
  const logs = containerLogs(graceful.name);
  assert(stopped.exitCode === 0, "docker stop завершает контейнер кодом 0");
  assert(stopped.ms < 20_000, `остановка уложилась в бюджет (${stopped.ms} мс)`);
  const apiIndex = logs.indexOf("stopping API first");
  const webIndex = logs.indexOf("web server stopped");
  assert(apiIndex >= 0 && webIndex > apiIndex, "Fastify закрывается раньше Next.js");
  assert(logs.includes("API stopped (status 0)"), "Fastify закрылся сам, без сигнала");
  assert(!logs.includes("killed"), "принудительное завершение не понадобилось");

  const hanging = startContainer({
    label: "hanging",
    withProvider: true,
    env: { NEWS_TONE_STOP_TIMEOUT_SECONDS: "5" },
  });
  await waitForHealth(hanging);
  signalContainerProcess(hanging.name, "apps/api/dist/server.js", "SIGSTOP");
  const forced = await stopAndInspect(hanging.name, 120);
  const forcedLogs = containerLogs(hanging.name);
  assert(forced.exitCode === 3, "зависший процесс приводит к принудительной остановке с кодом 3");
  assert(forced.ms < 30_000, `принудительная остановка уложилась в бюджет (${forced.ms} мс)`);
  assert(
    forcedLogs.includes("stop required a forced kill"),
    "в логе отмечено принудительное завершение",
  );

  const orphan = startContainer({ label: "orphan", withProvider: true });
  await waitForHealth(orphan);
  signalContainerProcess(orphan.name, "next-server", "SIGKILL");
  const orphanExit = waitForExit(orphan.name, 60_000);
  const orphanLogs = containerLogs(orphan.name);
  assert(orphanExit.exitCode !== 0, "падение дочернего процесса завершает контейнер с ошибкой");
  assert(orphanLogs.includes("web server exited unexpectedly"), "причина падения попала в лог");
  assert(orphanLogs.includes("API stopped"), "второй процесс остановлен, а не оставлен сиротой");

  await inflightScenario();
}

/**
 * Начатый веб-запрос должен получить ответ, а не обрыв: Fastify закрывается
 * первым, но сначала дожидается своих запросов, а Next.js к этому моменту ещё
 * работает — именно поэтому прокси успевает ответить. Тело запроса отправляется
 * двумя частями: пока вторая не ушла, запрос висит внутри Fastify.
 */
/**
 * Начатый запрос должен получить ответ, а не обрыв: Fastify закрывается первым
 * и сначала дожидается своих запросов, а Next.js к этому моменту ещё работает —
 * поэтому прокси успевает ответить. Провайдер отвечает с задержкой, так что
 * разбор гарантированно в работе в момент сигнала.
 */
async function inflightScenario() {
  const container = startContainer({
    label: "inflight",
    volume: newVolume(),
    withProvider: true,
    env: {
      OPENCODE_API_KEY: RUNTIME_KEY,
      ANALYSIS_DAILY_BUDGET_MICROUSD: "10000000",
      ANALYSIS_MAX_COST_MICROUSD: "1285500",
      ANALYSIS_IP_HASH_KEY: "e".repeat(64),
      CONTAINER_PRELOAD_DELAY_MS: "1500",
    },
  });
  await waitForHealth(container);
  const analyze = http(container, "/api/analyze", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: TITLE, body: BODY }),
    timeoutMs: 60_000,
  });
  await new Promise((resolve) => setTimeout(resolve, 700));
  const stopStarted = Date.now();
  const stopCode = await new Promise((resolve) => {
    const stop = spawn("docker", stopArgs(container.name, 120), { cwd: ROOT });
    stop.once("exit", resolve);
  });
  const stopMs = Date.now() - stopStarted;
  const response = await analyze;
  assert(stopCode === 0, "остановка во время разбора завершилась кодом 0");
  assert(stopMs < 20_000, `остановка уложилась в бюджет (${stopMs} мс)`);
  assert(response.status === 200, "начатый до сигнала разбор получил ответ, а не обрыв");
  const payload = JSON.parse(response.body);
  assert(payload.status === "rated", "разбор завершился обычным результатом");
  const logs = containerLogs(container.name);
  assert(
    logs.indexOf("API stopped") < logs.indexOf("stopping web server"),
    "Fastify дождался своего запроса и закрылся раньше Next.js",
  );
}

function signalContainerProcess(name, match, signal) {
  const code = `
const fs = require("node:fs");
const dir = String.fromCharCode(47) + "proc";
for (const entry of fs.readdirSync(dir)) {
  if (!/^[0-9]+$/.test(entry)) continue;
  let cmdline = "";
  try { cmdline = fs.readFileSync(dir + "/" + entry + "/cmdline", "utf8"); } catch { continue; }
  if (!cmdline.includes(${JSON.stringify(match)})) continue;
  process.kill(Number(entry), ${JSON.stringify(signal)});
  process.stdout.write(entry);
  process.exit(0);
}
process.exit(1);
`;
  const result = containerNode(name, code);
  if (result.status !== 0) fail(`не нашёл процесс ${match} в контейнере ${name}`);
}

function secretHygieneScenario() {
  step("Секреты: слой сборки, переменные и клиентские артефакты");
  const markerFile = `.env.smoke-${RUN_ID}`;
  writeFileSync(`${ROOT}/${markerFile}`, `OPENCODE_API_KEY=${BUILD_MARKER}\n`);
  try {
    dockerOk(["build", "-t", IMAGE, "."], { timeoutMs: 900_000 });
  } finally {
    rmSync(`${ROOT}/${markerFile}`, { force: true });
  }
  const imageLog = dockerOk(["history", "--no-trunc", "--format", "{{.CreatedBy}}", IMAGE]);
  assert(
    !imageLog.includes(BUILD_MARKER),
    "секрет-маркер из контекста сборки не попал в историю образа",
  );
  const inLayers = docker([
    "run",
    "--rm",
    "--entrypoint",
    "sh",
    IMAGE,
    "-c",
    `grep -rl ${BUILD_MARKER} /app /usr/local/bin 2>/dev/null || true`,
  ]);
  assert(
    inLayers.stdout.trim() === "",
    "секрет-маркер из контекста сборки не попал в файлы образа",
  );
}

async function runtimeSecretScenario() {
  const container = startContainer({
    label: "secrets",
    withProvider: true,
    env: {
      OPENCODE_API_KEY: RUNTIME_KEY,
      ANALYSIS_DAILY_BUDGET_MICROUSD: "10000000",
      ANALYSIS_MAX_COST_MICROUSD: "1285500",
      ANALYSIS_IP_HASH_KEY: "d".repeat(64),
    },
  });
  await waitForHealth(container);
  const page = await http(container, "/");
  assert(!page.body.includes(RUNTIME_KEY), "ключ провайдера не попадает в HTML");
  const scripts = [...page.body.matchAll(/\/_next\/static\/[^"']+\.js/g)].map((match) => match[0]);
  assert(scripts.length > 0, "страница подключает клиентские бандлы");
  for (const script of scripts.slice(0, 5)) {
    const bundle = await http(container, script);
    if (bundle.body.includes(RUNTIME_KEY)) fail(`ключ провайдера найден в ${script}`);
  }
  ok("ключ провайдера отсутствует в клиентских бандлах");

  const webEnv = containerNode(
    container.name,
    `const fs = require("node:fs");
const dir = String.fromCharCode(47) + "proc";
const found = [];
for (const entry of fs.readdirSync(dir)) {
  if (!/^[0-9]+$/.test(entry)) continue;
  let cmdline = "";
  try { cmdline = fs.readFileSync(dir + "/" + entry + "/cmdline", "utf8"); } catch { continue; }
  if (!cmdline.includes("next-server")) continue;
  try {
    const environ = fs.readFileSync(dir + "/" + entry + "/environ", "utf8");
    found.push(environ);
  } catch {}
}
process.stdout.write(JSON.stringify(found));`,
  );
  assert(webEnv.status === 0, "окружение процесса Next.js прочитано");
  const environments = JSON.parse(webEnv.stdout);
  assert(environments.length > 0, "процесс Next.js найден");
  assert(
    environments.every((entry) => !entry.includes(RUNTIME_KEY)),
    "ключ провайдера не передаётся процессу Next.js",
  );
  assert(
    environments.every((entry) => !entry.includes("ANALYSIS_")),
    "настройки квот не передаются процессу Next.js",
  );
  assert(
    !containerLogs(container.name).includes(RUNTIME_KEY),
    "ключ провайдера не попадает в лог контейнера",
  );
  const analyzed = await http(container, "/api/analyze", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: TITLE, body: BODY }),
  });
  assert(analyzed.status === 200, "при этом Fastify ключ получает и разбор работает");
  assert(
    !containerLogs(container.name).includes(RUNTIME_KEY),
    "после разбора ключ всё ещё не в логе",
  );
  await stopAndInspect(container.name);
}

function cleanup() {
  for (const name of containers) removeContainer(name);
  for (const volume of volumes) removeVolume(volume);
  docker(["image", "rm", "-f", IMAGE], { timeoutMs: 120_000 });
}

async function main() {
  if (!existsSync(`${ROOT}/${PRELOAD_HOST}`)) fail(`нет файла ${PRELOAD_HOST}`);
  const started = Date.now();
  try {
    requireDocker();
    buildImage();
    await singleOriginScenario();
    await isolationScenario();
    await providerScenario();
    await admissionFailureScenario();
    await startupValidationScenario();
    await shutdownScenario();
    secretHygieneScenario();
    await runtimeSecretScenario();
  } finally {
    cleanup();
  }
  process.stdout.write(
    `\nВсе проверки контейнера пройдены за ${((Date.now() - started) / 1000).toFixed(1)} с\n`,
  );
}

main().catch((error) => {
  cleanup();
  process.stderr.write(`\n✗ ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
