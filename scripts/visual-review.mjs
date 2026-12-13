// One-off visual review harness (not part of e2e): captures the screenshot
// matrix of the implementation and the approved prototype on the same widths,
// and can dump comparable measurements of both for a discrepancy table.
//
// Run: node scripts/visual-review.mjs            # screenshots into test-results/kb-021
//      node scripts/visual-review.mjs --measure  # measurement table on stdout
//
// Both servers are started here (deterministic API on 3101, `next dev` on 3100)
// and torn down in `finally`, following `scripts/screenshot-result.mjs`.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const API_PORT = 3101;
const WEB_PORT = 3100;
const ORIGIN = `http://127.0.0.1:${WEB_PORT}`;
const PROTOTYPE = pathToFileURL("apps/web/news-tone.prototype.html").href;
const OUT_DIR = "test-results/kb-021";

/** Acceptance widths from the redesign contract. */
const WIDTHS = [1440, 1280, 1024, 768, 390, 320];
const THEMES = ["light", "dark"];

/** Desktop gets a 900px viewport, mobile the usual phone height. */
/*
 * Desktop shots are taller than the prototype's `max-height` blocks (930px and
 * 830px): those squeeze the mock into one screen and the implementation does not
 * port them, so a shorter viewport would compare the compact mock against the
 * plain application. Above both breakpoints each side shows its base design.
 */
function viewport(width) {
  return { width, height: width >= 768 ? 1000 : 844 };
}

const args = new Set(process.argv.slice(2));
const MEASURE = args.has("--measure");
const only = [...args].find((arg) => arg.startsWith("--only="))?.slice("--only=".length);
const widths =
  [...args]
    .find((arg) => arg.startsWith("--widths="))
    ?.slice("--widths=".length)
    .split(",")
    .map(Number) ?? WIDTHS;

const TITLE = "ШОК: цены рухнули";
const BODY = "Цены рухнули на один процент. Власти сказали: срочно бегите покупать запасы.";

const children = [];
function start(command, argv, env) {
  const child = spawn(command, argv, { env: { ...process.env, ...env }, stdio: "ignore" });
  children.push(child);
  return child;
}

async function waitFor(url, timeoutMs = 180_000) {
  const from = Date.now();
  for (;;) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {}
    if (Date.now() - from > timeoutMs) throw new Error(`timeout waiting for ${url}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/* ------------------------------------------------------------------ states */

async function analyze(page, title, body) {
  await page.getByLabel("Заголовок", { exact: true }).fill(title);
  await page.getByLabel("Текст новости", { exact: true }).fill(body);
  await page.getByRole("button", { name: "Разобрать" }).click();
}

/**
 * Implementation states. Each one leaves the page in a screenshot-ready state
 * and is reused by both the screenshot matrix and the measurement pass.
 */
const IMPLEMENTATION_STATES = {
  /** Fresh form, nothing typed. */
  async empty(page) {
    await page.getByLabel("Заголовок", { exact: true }).waitFor();
  },
  /** Both fields over the client limits: live «Сократите …» messages. */
  async limits(page) {
    await page.getByLabel("Заголовок", { exact: true }).fill("Я".repeat(430));
    await page.getByLabel("Текст новости", { exact: true }).fill("Я".repeat(6300));
    await page.getByText(/Сократите заголовок/).waitFor();
  },
  /** Both fields empty after a submit attempt. */
  async required(page) {
    await page.getByRole("button", { name: "Разобрать" }).click();
    await page.getByText("Укажите заголовок или текст новости.").waitFor();
  },
  /** Ordinary material: Jev level, metrics and findings. */
  async result(page) {
    await analyze(page, TITLE, BODY);
    await page.locator('[data-card="meter"] [data-gauge="score"]').waitFor();
  },
  /** Reserve model: a level without metrics. */
  async fallback(page) {
    await analyze(page, `${TITLE} Резерв (e2e)`, BODY);
    await page.getByText("Резервная модель", { exact: true }).waitFor();
  },
  /** Withheld level: no level, no dial, only the reason. */
  async withheld(page) {
    await analyze(page, `${TITLE} Расхождение (e2e)`, BODY);
    await page.locator('[data-card="withheld"]').waitFor();
  },
  /** Editor unfolded over the previous analysis. */
  async editing(page) {
    await IMPLEMENTATION_STATES.result(page);
    await page.getByRole("button", { name: "Редактировать новость" }).click();
    await page.getByRole("heading", { name: "Предыдущий разбор" }).waitFor();
  },
  /** Pending request: the submit button reports «Разбираем…». */
  async loading(page) {
    await page.route("**/api/analyze", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 15_000));
      await route.continue();
    });
    await page.getByLabel("Заголовок", { exact: true }).fill(TITLE);
    await page.getByLabel("Текст новости", { exact: true }).fill(BODY);
    await page.getByRole("button", { name: "Разобрать" }).click();
    await page.getByRole("button", { name: "Разбираем…" }).waitFor();
  },
};

/**
 * Prototype states. The prototype drives its own demo data; the states are the
 * ones its contract publishes (hash links and the «Примеры» menu).
 */
const PROTOTYPE_STATES = {
  /** Default document: the prepared analysis of the demo material. */
  async result(page) {
    await page.locator(".grid").waitFor();
  },
  /** Editor of the analysed material, previous analysis below it. */
  async editing(page) {
    await page.goto(`${PROTOTYPE}#edit`);
    await page.locator("#editor:not([hidden])").waitFor();
  },
  /** Empty form. */
  async empty(page) {
    await page.goto(`${PROTOTYPE}#new`);
    await page.locator("#editor:not([hidden])").waitFor();
  },
  /** Limits exceeded in both fields. */
  async limits(page) {
    await page.goto(`${PROTOTYPE}#errors`);
    await page.locator("#editor:not([hidden])").waitFor();
    await page.locator("#titleError:not([hidden])").waitFor();
  },
  /** Both fields empty after a submit attempt. */
  async required(page) {
    await page.goto(`${PROTOTYPE}#empty`);
    await page.locator("#editor:not([hidden])").waitFor();
    await page.locator("#required:not([hidden])").waitFor();
  },
  /** Reserve model (Qwen) example, submitted. */
  async fallback(page) {
    await page.goto(`${PROTOTYPE}#new`);
    await page.locator("#editor:not([hidden])").waitFor();
    await page.selectOption("#example", "4");
    await page.locator("#analyze").click();
    await page.locator(".meter .meta", { hasText: "Резервная модель" }).waitFor();
  },
  /** Withheld level (headline only) example, submitted. */
  async withheld(page) {
    await page.goto(`${PROTOTYPE}#new`);
    await page.locator("#editor:not([hidden])").waitFor();
    await page.selectOption("#example", "5");
    await page.locator("#analyze").click();
    await page.locator(".withheld").waitFor();
  },
};

/* ---------------------------------------------------------------- measuring */

/**
 * One comparable metric of one side of the screen. `impl` and `proto` select the
 * same element of the approved design in each document; `states` limits a metric
 * to the screens where that element exists at all; `ignore` drops a property the
 * two documents cannot share (an inline heading is as wide as its text).
 */
const WITH_SOURCE = ["result", "fallback", "withheld", "loading", "editing"];

/** The parts of a `box` metric, in the order they are printed. */
const BOX_PARTS = ["x", "y", "width", "height"];

/**
 * Content below the page title cannot share its absolute top edge: the approved
 * result screen drops the page subtitle while the application keeps it, so every
 * card and row further down starts about one subtitle higher here. Widths,
 * heights and paddings still compare one to one, and the vertical rhythm inside
 * a card is compared through that card's own height, so `y` is dropped for the
 * elements that sit in the page flow.
 */
const FLOW = ["y"];
const METRICS = [
  {
    name: "body paint",
    impl: "body",
    proto: "body",
    css: ["backgroundColor", "color", "fontSize"],
  },
  {
    name: "page wrap",
    impl: ".mantine-Container-root",
    proto: ".wrap",
    box: true,
    css: ["width", "maxWidth", "paddingInline"],
  },
  {
    name: "page title font",
    impl: "main h1",
    proto: "main h1",
    css: ["fontSize", "fontWeight", "letterSpacing", "lineHeight"],
  },
  {
    name: "page title box",
    impl: "main h1",
    proto: "main h1",
    box: true,
    ignore: ["width", ...FLOW],
    states: ["result", "editing"],
  },
  {
    name: "lead / instructions",
    impl: ".lead",
    proto: "#instructions",
    css: ["fontSize", "color", "marginTop"],
    states: ["empty", "editing"],
  },
  {
    name: "header bar",
    impl: "header",
    proto: "header",
    box: true,
    css: ["backgroundColor", "borderBottomColor", "paddingInline"],
  },
  {
    name: "brand font",
    impl: 'header [class*="brand"]',
    proto: ".brand",
    css: ["fontSize", "fontWeight", "letterSpacing", "gap"],
  },
  {
    name: "theme toggle",
    impl: 'header button[aria-label*="тема"]',
    proto: "#theme",
    box: true,
    css: ["width", "height", "borderRadius", "backgroundColor"],
  },
  {
    name: "result grid",
    impl: ".result",
    proto: ".grid",
    css: ["gridTemplateColumns", "columnGap", "rowGap"],
    states: ["result", "fallback", "withheld", "loading"],
  },
  {
    name: "paper card",
    impl: '[data-card="meter"], [data-card="withheld"]',
    proto: ".meter.panel",
    box: true,
    ignore: FLOW,
    css: ["backgroundColor", "borderRadius", "borderColor", "padding", "position"],
    states: ["result", "fallback", "withheld", "loading"],
  },
  {
    name: "findings card",
    impl: '[data-card="findings"]',
    proto: ".findings",
    box: true,
    ignore: FLOW,
    css: ["backgroundColor", "padding"],
    states: ["result", "fallback", "loading"],
  },
  {
    name: "gauge box",
    impl: '[data-card="meter"] [class*="gauge"]',
    proto: ".gauge",
    box: true,
    ignore: FLOW,
    states: ["result", "fallback"],
  },
  {
    name: "dial box",
    impl: '[data-gauge="dial"]',
    proto: ".dial",
    box: true,
    ignore: FLOW,
    states: ["result", "fallback"],
  },
  {
    name: "gauge margins",
    impl: '[data-card="meter"] [class*="gauge"]',
    proto: ".gauge",
    css: ["marginTop", "marginBottom", "marginLeft", "marginRight"],
    states: ["result", "fallback"],
  },
  {
    name: "score font",
    impl: '[data-gauge="score"]',
    proto: ".score",
    css: ["fontSize", "fontWeight", "letterSpacing"],
    states: ["result"],
  },
  {
    name: "verdict",
    impl: '[data-gauge="verdict"]',
    proto: ".verdict",
    css: ["fontSize", "fontWeight", "padding", "borderRadius", "color", "backgroundColor"],
    states: ["result", "fallback"],
  },
  {
    name: "legend",
    impl: "[data-legend]",
    proto: ".legend",
    css: ["fontSize", "rowGap", "marginBottom", "gridTemplateColumns"],
    states: ["result"],
  },
  {
    name: "legend box",
    impl: "[data-legend]",
    proto: ".legend",
    box: true,
    ignore: FLOW,
    css: ["marginTop"],
    states: ["result"],
  },
  {
    name: "legend row",
    impl: '[data-legend-item="none"]',
    proto: ".legend-line",
    css: ["fontSize", "minHeight", "color"],
    states: ["result"],
  },
  {
    name: "meta row",
    impl: '[data-card="meter"] div[class*="__meta"]',
    proto: ".meter .meta",
    box: true,
    css: ["fontSize", "color", "paddingTop", "borderTopWidth", "borderTopColor"],
    states: ["result", "fallback"],
  },
  {
    name: "withheld body",
    impl: '[data-card="withheld"] [class*="__withheld"]',
    proto: ".withheld",
    css: ["fontSize", "padding", "color"],
    states: ["withheld"],
  },
  {
    name: "findings heading",
    impl: '[data-card="findings"] h2',
    proto: ".findings h2",
    css: ["fontSize", "fontWeight", "letterSpacing"],
    states: ["result", "fallback"],
  },
  {
    name: "findings count",
    impl: "[data-findings-count]",
    proto: ".findings .count",
    css: ["fontSize", "padding", "borderRadius", "backgroundColor", "color"],
    states: ["result", "fallback"],
  },
  {
    name: "finding row",
    impl: "[data-findings-card] button[aria-expanded]",
    proto: ".finding .toggle",
    box: true,
    ignore: FLOW,
    css: ["fontSize", "fontWeight", "padding", "minHeight"],
    states: ["result", "fallback"],
  },
  {
    name: "finding tile",
    impl: '[data-findings-card] [class*="__tile"]',
    proto: ".finding .tile",
    box: true,
    ignore: FLOW,
    css: ["borderRadius", "backgroundColor"],
    states: ["result", "fallback"],
  },
  {
    name: "finding tag",
    impl: "[data-findings-card] .mantine-Badge-root",
    proto: ".finding .tag",
    css: ["fontSize", "padding", "borderRadius", "backgroundColor", "color"],
    states: ["result", "fallback"],
  },
  {
    name: "quote",
    impl: '[data-card="findings"] blockquote',
    proto: ".finding blockquote",
    css: ["fontSize", "padding", "borderRadius", "backgroundColor", "lineHeight"],
    states: ["result", "fallback"],
  },
  {
    name: "explanation",
    impl: '[data-findings-card] [role="region"] [class*="__content"]',
    proto: ".finding .explanation",
    css: ["marginLeft", "paddingBottom"],
    states: ["result", "fallback"],
  },
  {
    name: "source card",
    impl: '[aria-label="Исходная новость"]',
    proto: ".source",
    box: true,
    ignore: FLOW,
    css: ["padding", "borderRadius", "marginBottom"],
    states: WITH_SOURCE,
  },
  {
    name: "source tile",
    impl: '[aria-label="Исходная новость"] [class*="tile"]',
    proto: ".source .tile",
    box: true,
    ignore: FLOW,
    states: WITH_SOURCE,
  },
  {
    name: "source title",
    impl: '[aria-label="Исходная новость"] h2',
    proto: ".source-copy h2",
    css: ["fontSize", "fontWeight", "letterSpacing", "lineHeight"],
    states: WITH_SOURCE,
  },
  {
    name: "source text",
    impl: '[aria-label="Исходная новость"] p',
    proto: ".source-copy p",
    css: ["fontSize", "color", "whiteSpace"],
    states: WITH_SOURCE,
  },
  {
    name: "field label",
    impl: 'label[for="title"]',
    proto: 'label[for="headline"]',
    css: ["fontSize", "fontWeight", "marginBottom"],
    states: ["empty"],
  },
  {
    name: "textarea",
    impl: "#title",
    proto: "#headline",
    box: true,
    css: ["fontSize", "paddingBlock", "borderRadius", "lineHeight"],
    states: ["empty"],
  },
  {
    name: "submit button",
    impl: 'main button[type="submit"]',
    proto: "#analyze",
    box: true,
    css: ["fontSize", "fontWeight", "padding", "borderRadius", "backgroundColor", "color"],
    states: ["empty"],
  },
];

/** Metrics that exist on this screen. */
function metricsFor(stateName) {
  return METRICS.filter((metric) => !metric.states || metric.states.includes(stateName));
}

/** Measurements of one side of the screen; `side` is "impl" or "proto". */
async function probe(page, metric, side) {
  const locator = page.locator(metric[side]).first();
  if ((await locator.count()) === 0) return null;
  return locator.evaluate(
    (element, { props, box, ignore, parts }) => {
      const style = getComputedStyle(element);
      const result = {};
      if (box) {
        const rect = element.getBoundingClientRect();
        result.box = [rect.x, rect.y, rect.width, rect.height]
          .filter((_, index) => !ignore.includes(parts[index]))
          .map(Math.round)
          .join(" ");
      }
      for (const prop of props) result[prop] = String(style[prop]);
      return result;
    },
    {
      props: metric.css ?? [],
      box: Boolean(metric.box),
      ignore: metric.ignore ?? [],
      parts: BOX_PARTS,
    },
  );
}

/** Implementation and prototype measurements of one state at one size. */
async function measure(browser, width, theme, stateName) {
  const metrics = metricsFor(stateName);
  const impl = {};
  const proto = {};

  const context = await browser.newContext({ viewport: viewport(width) });
  const page = await context.newPage();
  await page.goto(ORIGIN);
  if (theme === "dark") await page.getByRole("button", { name: "Тёмная тема" }).click();
  await IMPLEMENTATION_STATES[stateName](page);
  // A click leaves the pointer on the control it hit, and `:hover` styles are
  // not what the state is about: park the pointer before measuring either side.
  await page.mouse.move(0, 0);
  for (const metric of metrics) impl[metric.name] = await probe(page, metric, "impl");
  await context.close();

  const protoContext = await browser.newContext({ viewport: viewport(width) });
  const protoPage = await protoContext.newPage();
  await protoPage.goto(PROTOTYPE);
  if (theme === "dark") await protoPage.locator("#theme").click();
  await PROTOTYPE_STATES[stateName](protoPage);
  await protoPage.mouse.move(0, 0);
  for (const metric of metrics) proto[metric.name] = await probe(protoPage, metric, "proto");
  await protoContext.close();

  return { impl, proto, metrics };
}

/* ------------------------------------------------------------ screenshotting */

async function shoot(page, path) {
  await page.screenshot({ path, fullPage: true, animations: "disabled" });
}

async function captureState(browser, width, theme, stateName) {
  const context = await browser.newContext({ viewport: viewport(width) });
  const page = await context.newPage();
  await page.goto(ORIGIN);
  // The scheme is switched the way a reader switches it: the header button.
  if (theme === "dark") await page.getByRole("button", { name: "Тёмная тема" }).click();
  await IMPLEMENTATION_STATES[stateName](page);
  await shoot(page, `${OUT_DIR}/impl-${width}-${theme}-${stateName}.png`);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  await context.close();

  // `loading` exists on the implementation only: the prototype's analyse is a
  // mock with a fixed answer, so it never shows a pending state.
  if (!(stateName in PROTOTYPE_STATES)) return { overflow, protoOverflow: null, shots: 1 };

  const protoContext = await browser.newContext({ viewport: viewport(width) });
  const protoPage = await protoContext.newPage();
  await protoPage.goto(PROTOTYPE);
  if (theme === "dark") await protoPage.locator("#theme").click();
  await PROTOTYPE_STATES[stateName](protoPage);
  await shoot(protoPage, `${OUT_DIR}/proto-${width}-${theme}-${stateName}.png`);
  const protoOverflow = await protoPage.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  await protoContext.close();
  return { overflow, protoOverflow, shots: 2 };
}

/* --------------------------------------------------------------------- main */

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** `padding=0px 19px borderColor=rgb(…)`; a missing element prints as a dash. */
function show(value) {
  return value === null
    ? "—"
    : Object.entries(value)
        .map(([key, measured]) => `${key}=${measured}`)
        .join(" ");
}

try {
  start("pnpm", ["--filter", "@news-tone/api", "exec", "tsx", "test/e2e-server.ts"], {
    PORT: String(API_PORT),
  });
  await waitFor(`http://127.0.0.1:${API_PORT}/api/health`);
  start(
    "pnpm",
    [
      "--filter",
      "@news-tone/web",
      "exec",
      "next",
      "dev",
      "-p",
      String(WEB_PORT),
      "-H",
      "127.0.0.1",
    ],
    { NEXT_FASTIFY_ORIGIN: `http://127.0.0.1:${API_PORT}` },
  );
  await waitFor(`${ORIGIN}/`);

  const browser = await chromium.launch();
  const states = Object.keys(IMPLEMENTATION_STATES).filter((name) => !only || name === only);
  // Measuring needs the same state on both sides; the prototype has no loading
  // state, because its analyse is a mock with a fixed answer.
  const measured = states.filter((name) => name in PROTOTYPE_STATES);
  const unmeasured = states.filter((name) => !(name in PROTOTYPE_STATES));
  if (MEASURE && unmeasured.length > 0) {
    console.log(`measured on the implementation only: ${unmeasured.join(", ")}`);
  }
  const report = {};

  if (MEASURE) {
    mkdirSync(OUT_DIR, { recursive: true });
    for (const stateName of measured) {
      for (const width of widths) {
        for (const theme of THEMES) {
          report[`${stateName} ${width} ${theme}`] = await measure(
            browser,
            width,
            theme,
            stateName,
          );
        }
      }
    }
    writeFileSync(`${OUT_DIR}/measure.json`, JSON.stringify(report, null, 2));
    for (const [key, { impl, proto, metrics }] of Object.entries(report)) {
      console.log(`\n=== ${key} ===`);
      for (const metric of metrics) {
        const a = impl[metric.name];
        const b = proto[metric.name];
        if (a === null && b === null) continue;
        console.log(`${a && b && same(a, b) ? "  " : "≠ "}${metric.name}: ${show(a)} | ${show(b)}`);
      }
    }
  } else {
    mkdirSync(OUT_DIR, { recursive: true });
    let shots = 0;
    for (const stateName of states) {
      console.log(`capturing ${stateName} …`);
      for (const width of widths) {
        for (const theme of THEMES) {
          const captured = await captureState(browser, width, theme, stateName);
          shots += captured.shots;
          if (captured.overflow > 0)
            console.log(`overflow impl ${width} ${theme} ${stateName}: ${captured.overflow}`);
          if (captured.protoOverflow !== null && captured.protoOverflow > 0)
            console.log(`overflow proto ${width} ${theme} ${stateName}: ${captured.protoOverflow}`);
        }
      }
    }
    console.log(`captured ${shots} screenshots in ${OUT_DIR}`);
  }

  await browser.close();
} finally {
  for (const child of children) child.kill("SIGTERM");
}
