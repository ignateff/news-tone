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
    await expectClickbaitFinding(page);
    await expect(page.getByText("Уровень желтизны: Умеренная")).toBeVisible();
    await privacy.check(await response);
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
    await expectClickbaitFinding(page);
    await expect(page.getByText("Уровень желтизны: Умеренная")).toBeVisible();
    await privacy.check(await response);

    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth).toBeLessThanOrEqual(375);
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
