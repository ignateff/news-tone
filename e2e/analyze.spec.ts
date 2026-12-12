import { readFile } from "node:fs/promises";
import { expect, test, type Page, type Request, type Response } from "@playwright/test";

const TITLE = "ШОК: цены рухнули";
const BODY = "Цены рухнули на один процент. Власти сказали: срочно бегите покупать запасы.";
const EXPLANATION = "Сенсационное слово «ШОК» преувеличивает обычную новость.";
const KEY_MARKER = "e2e-synthetic-key-marker-do-not-leak";

// The clickbait finding rendered from the deterministic e2e models. Scoping
// assertions to this article avoids matching the form label "Заголовок"
// (which also appears as the finding source) anywhere else on the page.
function clickbaitFinding(page: Page) {
  return page.locator("article.finding", { has: page.locator("blockquote", { hasText: TITLE }) });
}

async function expectClickbaitFinding(page: Page) {
  const finding = clickbaitFinding(page);
  await expect(finding).toBeVisible();
  await expect(finding.locator("blockquote")).toContainText(TITLE);
  await expect(finding.getByText("Кликбейт", { exact: true })).toBeVisible();
  await expect(finding.getByText("Заголовок", { exact: true })).toBeVisible();
  await expect(finding.getByText(EXPLANATION)).toBeVisible();
}

/**
 * KB-011: the ordinary material is classified by the real Jev adapter over the
 * e2e server's substituted transport, which answers with the indexed
 * probabilities object live Jev 1.14 sent. The published level must therefore
 * carry primary provenance and render without the reserve badge.
 *
 * The level card is awaited first so the absence assertions below mean "not
 * rendered" rather than "not rendered yet".
 *
 * @returns the analyze response, already checked for its provenance
 */
async function expectPrimaryJevResult(page: Page, response: Response) {
  await expectClickbaitFinding(page);
  await expect(page.getByText("Уровень желтизны: Умеренная")).toBeVisible();
  await expect(page.getByText("Модель: jev-1.14")).toBeVisible();
  // Leftover shell of the badge must not survive on a primary result.
  await expect(page.locator(".fallback-badge")).toHaveCount(0);
  await expect(page.getByText("Резервная модель", { exact: true })).toHaveCount(0);
  await expect(page.locator('[aria-label*="Резервная модель"]')).toHaveCount(0);

  const received = await response;
  expect(received.status()).toBe(200);
  expect(await received.json()).toMatchObject({
    status: "rated",
    level: "medium",
    reason: null,
    classifier: { model: "jev-1.14", fallback: false },
  });
  return received;
}

// Material must stay inside the intended boundary: same-origin /api/analyze
// only, never in browser storage, console, or page errors, and the synthetic
// server key marker must never reach the browser at all.
function monitorPrivacy(page: Page) {
  const requests: Request[] = [];
  const browserResponses: Response[] = [];
  const consoleTexts: string[] = [];
  page.on("request", (request) => requests.push(request));
  page.on("response", (response) => {
    const kind = response.request().resourceType();
    if (response.ok() && (kind === "script" || kind === "document")) {
      browserResponses.push(response);
    }
  });
  page.on("console", (msg) => consoleTexts.push(msg.text()));
  page.on("pageerror", (err) => consoleTexts.push(err.message));

  const analyzeResponse = () =>
    page.waitForResponse(
      (r) =>
        r.url() === new URL("/api/analyze", page.url()).href && r.request().method() === "POST",
    );

  return {
    analyzeResponse,
    async check(response: Response) {
      expect(response.status()).toBe(200);
      expect(response.headers()["cache-control"]).toBe("no-store");
      expect(response.request().postDataJSON()).toEqual({ title: TITLE, body: BODY });
      for (const request of requests) {
        const metadata = JSON.stringify([request.url(), await request.allHeaders()]);
        const payload = request.postData() ?? "";
        expect(metadata + payload).not.toContain(KEY_MARKER);
        for (const article of [TITLE, BODY]) {
          expect(metadata).not.toContain(article);
          expect(metadata).not.toContain(encodeURIComponent(article));
          if (request.url() !== response.url() || request.method() !== "POST") {
            expect(payload).not.toContain(article);
            expect(payload).not.toContain(encodeURIComponent(article));
          }
        }
      }
      expect(browserResponses.some((r) => r.request().resourceType() === "script")).toBe(true);
      for (const received of [...browserResponses, response]) {
        expect(await received.text()).not.toContain(KEY_MARKER);
        expect(JSON.stringify(await received.allHeaders())).not.toContain(KEY_MARKER);
      }
      const storage = await page.evaluate(() =>
        JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
      );
      const apiLog = await readFile("test-results/e2e-api.log", "utf8");
      const webLog = await readFile("test-results/e2e-web.log", "utf8");
      for (const channel of [storage, consoleTexts.join("\n"), apiLog, webLog]) {
        for (const marker of [TITLE, BODY, KEY_MARKER]) expect(channel).not.toContain(marker);
      }
    },
  };
}

test.describe("форма разбора", () => {
  test("отправка новости показывает разбор с цитатой и согласованным уровнем (wide)", async ({
    page,
  }) => {
    const privacy = monitorPrivacy(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await page.getByLabel("Заголовок").fill(TITLE);
    await page.getByLabel("Текст новости").fill(BODY);
    const response = privacy.analyzeResponse();
    await page.getByRole("button", { name: "Разобрать" }).click();
    const received = await expectPrimaryJevResult(page, response);
    await privacy.check(received);
    // Visual evidence for KB-011: the primary level without a reserve badge.
    await page.screenshot({ path: "test-results/kb-011-primary-wide.png", fullPage: true });
  });

  test("отказ Jev включает резерв: уровень с пометкой «Резервная модель» (wide)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await page.getByLabel("Заголовок").fill(`${TITLE} Резерв (e2e)`);
    await page.getByLabel("Текст новости").fill(BODY);
    let analyzePosts = 0;
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/analyze" && r.method() === "POST") analyzePosts++;
    });
    await page.getByRole("button", { name: "Разобрать" }).click();
    await expect(page.locator("blockquote", { hasText: TITLE })).toBeVisible();
    await expect(page.getByText("Уровень желтизны: Умеренная")).toBeVisible();
    await expect(page.getByText("Резервная модель", { exact: true })).toBeVisible();
    await expect(page.getByText("Модель: qwen3.8-flash")).toBeVisible();
    expect(analyzePosts).toBe(1);
  });

  test("расхождение оценок: находка и пояснение без карточки уровня и метки", async ({ page }) => {
    await page.goto("/");
    await page.getByLabel("Заголовок").fill(`${TITLE} Расхождение (e2e)`);
    await page.getByLabel("Текст новости").fill(BODY);
    await page.getByRole("button", { name: "Разобрать" }).click();
    await expect(page.locator("blockquote", { hasText: TITLE })).toBeVisible();
    await expect(page.getByText(/независимые оценки расходятся/)).toBeVisible();
    await expect(page.getByText(/Уровень желтизны:/)).toHaveCount(0);
    await expect(page.locator(".result .level")).toHaveCount(0);
    await expect(page.getByText("Резервная модель", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Приёмов не выявлено.")).toHaveCount(0);
    const labelled = page.locator('[aria-label*="Резервная модель"]');
    await expect(labelled).toHaveCount(0);
  });

  for (const [name, viewport] of [
    ["wide", { width: 1280, height: 900 }],
    ["narrow", { width: 375, height: 667 }],
  ] as const) {
    test(`последовательность резерв → основная none → расхождение на одном экране (${name})`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto("/");
      let analyzePosts = 0;
      page.on("request", (r) => {
        if (new URL(r.url()).pathname === "/api/analyze" && r.method() === "POST") analyzePosts++;
      });
      await page.getByLabel("Текст новости").fill(BODY);
      const submit = page.getByRole("button", { name: "Разобрать" });

      // 1) Fallback level: badge + model + verbatim quote.
      await page.getByLabel("Заголовок").fill(`${TITLE} Резерв (e2e)`);
      await submit.click();
      await expect(page.getByText("Уровень желтизны: Умеренная")).toBeVisible();
      await expect(page.getByText("Резервная модель", { exact: true })).toBeVisible();
      await expect(page.getByText("Модель: qwen3.8-flash")).toBeVisible();
      await expect(page.locator("blockquote", { hasText: TITLE })).toBeVisible();
      expect(analyzePosts).toBe(1);

      // 2) Primary `none`: the fallback badge and old level must disappear.
      await page.getByLabel("Заголовок").fill(`${TITLE} Нейтрально (e2e)`);
      await page
        .getByLabel("Текст новости")
        .fill("Город опубликовал обычный отчёт о ремонте дорог.");
      await submit.click();
      await expect(page.getByText("Уровень желтизны: Не выявлена")).toBeVisible();
      await expect(page.getByText("Резервная модель", { exact: true })).toHaveCount(0);
      await expect(page.getByText("Приёмов не выявлено.")).toBeVisible();
      expect(analyzePosts).toBe(2);

      // 3) Mismatch: no level card, no badge shell/aria-label, findings kept.
      await page.getByLabel("Заголовок").fill(`${TITLE} Расхождение (e2e)`);
      await page.getByLabel("Текст новости").fill(BODY);
      await submit.click();
      await expect(page.getByText(/независимые оценки расходятся/)).toBeVisible();
      await expect(page.locator("blockquote", { hasText: TITLE })).toBeVisible();
      await expect(page.getByText(/Уровень желтизны:/)).toHaveCount(0);
      await expect(page.locator(".result .level")).toHaveCount(0);
      await expect(page.getByText("Резервная модель", { exact: true })).toHaveCount(0);
      await expect(page.locator('[aria-label*="Резервная модель"]')).toHaveCount(0);
      await expect(page.locator(".fallback-badge")).toHaveCount(0);
      await expect(page.getByText("Приёмов не выявлено.")).toHaveCount(0);
      expect(analyzePosts).toBe(3);
      if (viewport.width <= 375) {
        const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(scrollWidth).toBeLessThanOrEqual(375);
      }
    });
  }

  for (const [marker, explanation, hasFindings] of [
    ["Классификаторы", /классификаторы недоступны/, true],
    ["Поиск", /поиск находок недоступен/, false],
    ["Цитаты", /ни одна цитата не подтвердилась дословно/, false],
    ["Сатира", /Материал вне шкалы: это сатира, поэтому шкала новостей.*не применима/, false],
    ["Реклама", /Материал вне шкалы: это реклама, поэтому шкала новостей.*не применима/, false],
    [
      "Мнение",
      /Материал вне шкалы: это личное мнение, поэтому шкала новостей.*не применима/,
      false,
    ],
  ] as const) {
    test(`разбор без уровня показывает своё пояснение: ${marker}`, async ({ page }) => {
      await page.goto("/");
      await page.getByLabel("Заголовок").fill(`${TITLE} ${marker} (e2e)`);
      await page.getByLabel("Текст новости").fill(BODY);
      await page.getByRole("button", { name: "Разобрать" }).click();
      await expect(page.getByText(explanation)).toBeVisible();
      if (hasFindings) await expect(page.locator("blockquote", { hasText: TITLE })).toBeVisible();
      else await expect(page.locator("blockquote")).toHaveCount(0);
      await expect(page.getByText(/Уровень желтизны:/)).toHaveCount(0);
      await expect(page.getByText("Приёмов не выявлено.")).toHaveCount(0);
    });
  }

  test("мобильный viewport: та же форма и полная находка без горизонтальной прокрутки", async ({
    page,
  }) => {
    const privacy = monitorPrivacy(page);
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/");
    await page.getByLabel("Заголовок").fill(TITLE);
    await page.getByLabel("Текст новости").fill(BODY);
    const response = privacy.analyzeResponse();
    await page.getByRole("button", { name: "Разобрать" }).click();
    const received = await expectPrimaryJevResult(page, response);
    await privacy.check(received);

    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth).toBeLessThanOrEqual(375);
    // Visual evidence for KB-011: the same primary level at 375×667.
    await page.screenshot({ path: "test-results/kb-011-primary-mobile.png", fullPage: true });
  });

  test("пустая форма показывает ошибки полей и фокус на заголовке", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Разобрать" }).click();
    await expect(page.locator("#title-error")).toContainText("Укажите заголовок");
    await expect(page.locator("#body-error")).toContainText("Укажите заголовок");
    await expect(page.getByLabel("Заголовок")).toBeFocused();
    // The local required check also handles whitespace-only input.
    await page.getByLabel("Заголовок").fill("   ");
    await page.getByRole("button", { name: "Разобрать" }).click();
    await expect(page.locator("#title-error")).toBeVisible();
  });

  test("только заголовок показывает цитату без уровня", async ({ page }) => {
    await page.goto("/");
    await page.getByLabel("Заголовок").fill(TITLE);
    await page.getByRole("button", { name: "Разобрать" }).click();
    await expect(page.locator("blockquote", { hasText: "ШОК: цены рухнули" })).toBeVisible();
    await expect(page.getByText(/нужен текст новости/)).toBeVisible();
    await expect(page.getByText(/Уровень желтизны:/)).toHaveCount(0);
  });

  test("медленный разбор проходит через прокси, блокирует отправку и заменяется новым", async ({
    page,
  }) => {
    await page.goto("/");
    const title = page.getByLabel("Заголовок");
    await title.fill(`${TITLE} (медленный разбор)`);
    await page.getByLabel("Текст новости").fill(BODY);
    const pendingResponse = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/analyze",
      { timeout: 45_000 },
    );
    const submit = page.getByRole("button", { name: "Разобрать", exact: true });
    await submit.click();
    await expect(page.getByRole("button", { name: "Разбираем…" })).toBeDisabled();
    expect((await pendingResponse).status()).toBe(200);
    await expect(page.locator("blockquote", { hasText: TITLE })).toBeVisible();
    await expect(submit).toBeEnabled();

    await title.clear();
    await submit.click();
    await expect(page.getByText(/независимые оценки расходятся/)).toBeVisible();
    await expect(page.locator("blockquote", { hasText: TITLE })).toHaveCount(0);
    await expect(page.locator("blockquote", { hasText: "срочно бегите покупать" })).toBeVisible();
    await expect(submit).toBeEnabled();
  });

  test("ошибка API не ломает следующую валидную отправку", async ({ page }) => {
    await page.goto("/");
    // Too-long title triggers server too_long issue
    await page.getByLabel("Заголовок").fill("а".repeat(401));
    await page.getByRole("button", { name: "Разобрать" }).click();
    await expect(page.locator("#title-error")).toContainText("Максимум 400");
    await expect(page.getByLabel("Заголовок")).toBeFocused();
    // Fix and resubmit
    await page.getByLabel("Заголовок").fill(TITLE);
    await page.getByLabel("Текст новости").fill(BODY);
    await page.getByRole("button", { name: "Разобрать" }).click();
    await expect(page.locator("blockquote", { hasText: "ШОК: цены рухнули" })).toBeVisible();
    await expect(page.getByText("Уровень желтизны: Умеренная")).toBeVisible();
  });
});

// Quota refusals are rendered by the same form; the API is mocked here (the
// real statuses and payloads are covered by the Fastify tests). What matters in
// the browser: a distinct, announced message per reason, the entered text kept,
// no result card, no automatic resubmission.
const QUOTA_TITLE = "Квота: заголовок остаётся в форме";
const QUOTA_BODY = "Текст новости остаётся в форме после отказа по квоте.";
const RETRY_DETAIL = "Следующая попытка возможна через";

/** A minimal valid result, so a mocked success renders like the real one. */
const QUOTA_WITHHELD = {
  status: "withheld",
  level: null,
  classifier: null,
  reason: "evidence-unavailable",
  findings: [],
  rejectedFindings: [],
};

interface QuotaRefusal {
  status: number;
  code: string;
  message: string;
  retryAfter?: string;
}

function quotaRefusal(code: string, retryAfter?: string): QuotaRefusal {
  return {
    status: 429,
    code,
    message: `Серверное сообщение для ${code}.`,
    ...(retryAfter === undefined ? {} : { retryAfter }),
  };
}

/** Serves the given steps in order, then repeats the last one (null = 200). */
async function mockQuota(page: Page, steps: readonly (QuotaRefusal | null)[]) {
  let calls = 0;
  await page.route("**/api/analyze", async (route) => {
    const step = calls < steps.length ? steps[calls] : (steps.at(-1) ?? null);
    calls += 1;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (step !== null && step.retryAfter !== undefined) headers["retry-after"] = step.retryAfter;
    await route.fulfill({
      status: step?.status ?? 200,
      headers,
      body: JSON.stringify(
        step === null ? QUOTA_WITHHELD : { code: step.code, message: step.message, issues: [] },
      ),
    });
  });
  return { calls: () => calls };
}

async function submitQuotaForm(page: Page) {
  await page.getByLabel("Заголовок").fill(QUOTA_TITLE);
  await page.getByLabel("Текст новости").fill(QUOTA_BODY);
  await page.getByRole("button", { name: "Разобрать" }).click();
}

test.describe("сообщения о квоте", () => {
  for (const [reason, refusal, expected] of [
    [
      "пауза между разборами",
      quotaRefusal("ip-cooldown", "19"),
      ["не больше одного разбора в 20 секунд", `${RETRY_DETAIL} 19 с.`],
    ],
    [
      "суточный лимит адреса",
      quotaRefusal("ip-daily-limit", "43200"),
      ["не больше 10 разборов в сутки", "00:00 UTC", `${RETRY_DETAIL} 12 ч.`],
    ],
    [
      "дневной потолок расходов",
      quotaRefusal("daily-budget-exhausted", "3600"),
      ["Дневной потолок расходов сервиса исчерпан", `${RETRY_DETAIL} 1 ч.`],
    ],
    [
      "отказ без Retry-After",
      quotaRefusal("ip-cooldown"),
      ["не больше одного разбора в 20 секунд", "Повторите попытку позже."],
    ],
    [
      "отказ с некорректным Retry-After",
      quotaRefusal("ip-cooldown", "1.5"),
      ["не больше одного разбора в 20 секунд", "Повторите попытку позже."],
    ],
    [
      "недоступная проверка квот",
      {
        status: 503,
        code: "analysis-admission-unavailable",
        message: "Сервер не настроен.",
      },
      ["Проверка квот временно недоступна", "Введённый текст сохранён"],
    ],
  ] as const) {
    test(`отказ: ${reason}`, async ({ page }) => {
      const mocked = await mockQuota(page, [refusal]);
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto("/");
      await submitQuotaForm(page);

      const alert = page.locator(".alert");
      await expect(alert).toBeVisible();
      await expect(alert).toHaveAttribute("role", "alert");
      for (const text of expected) await expect(alert).toContainText(text);
      // The technical server wording is never shown for a typed refusal.
      await expect(alert).not.toContainText("Сервер не настроен.");
      await expect(page.getByLabel("Заголовок")).toHaveValue(QUOTA_TITLE);
      await expect(page.getByLabel("Текст новости")).toHaveValue(QUOTA_BODY);
      await expect(page.getByRole("button", { name: "Разобрать" })).toBeEnabled();
      await expect(page.locator(".result")).toHaveCount(0);
      // No automatic resubmission: the refusal is final until the user retries.
      await page.waitForTimeout(500);
      expect(mocked.calls()).toBe(1);
    });
  }

  for (const [name, viewport] of [
    ["wide", { width: 1280, height: 900 }],
    ["narrow", { width: 375, height: 667 }],
  ] as const) {
    test(`различимые сообщения о квоте без потери ввода (${name})`, async ({ page }) => {
      const mocked = await mockQuota(page, [
        quotaRefusal("ip-cooldown", "19"),
        quotaRefusal("daily-budget-exhausted", "3600"),
        {
          status: 503,
          code: "analysis-admission-unavailable",
          message: "Сервер не настроен.",
        },
      ]);
      await page.setViewportSize(viewport);
      await page.goto("/");
      const alert = page.locator(".alert");
      const submit = page.getByRole("button", { name: "Разобрать" });

      await page.getByLabel("Заголовок").fill(QUOTA_TITLE);
      const body = page.getByLabel("Текст новости");
      await body.fill(QUOTA_BODY);
      await body.press("Tab");
      await expect(submit).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(alert).toHaveAttribute("role", "alert");
      await expect(alert).toContainText("не больше одного разбора в 20 секунд");
      await expect(alert).toHaveAttribute("data-tone", "error");

      await submit.click();
      await expect(alert).toContainText("Дневной потолок расходов сервиса исчерпан");

      await submit.click();
      await expect(alert).toContainText("Проверка квот временно недоступна");
      await expect(alert).toHaveAttribute("data-tone", "info");
      await expect(alert).toHaveClass(/alert-info/);

      await expect(page.getByLabel("Заголовок")).toHaveValue(QUOTA_TITLE);
      await expect(page.getByLabel("Текст новости")).toHaveValue(QUOTA_BODY);
      await expect(page.locator(".result")).toHaveCount(0);
      expect(mocked.calls()).toBe(3);
      if (viewport.width <= 375) {
        const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(scrollWidth).toBeLessThanOrEqual(375);
      }
    });
  }

  test("после отказа форма снова работает и показывает результат", async ({ page }) => {
    const mocked = await mockQuota(page, [quotaRefusal("ip-cooldown", "20"), null]);
    await page.goto("/");
    await submitQuotaForm(page);
    await expect(page.locator(".alert")).toBeVisible();

    await page.getByRole("button", { name: "Разобрать" }).click();
    await expect(page.locator(".alert")).toHaveCount(0);
    await expect(page.locator(".result")).toBeVisible();
    await expect(page.getByText(/поиск находок недоступен/)).toBeVisible();
    await expect(page.getByLabel("Заголовок")).toHaveValue(QUOTA_TITLE);
    await expect(page.getByRole("button", { name: "Разобрать" })).toBeEnabled();
    expect(mocked.calls()).toBe(2);
  });
});
