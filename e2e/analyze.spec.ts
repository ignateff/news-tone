import { readFile } from "node:fs/promises";
import {
  expect,
  test,
  type Locator,
  type Page,
  type Request,
  type Response,
} from "@playwright/test";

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
    await page.getByLabel("Заголовок", { exact: true }).fill(TITLE);
    await page.getByLabel("Текст новости", { exact: true }).fill(BODY);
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
    await page.getByLabel("Заголовок", { exact: true }).fill(`${TITLE} Резерв (e2e)`);
    await page.getByLabel("Текст новости", { exact: true }).fill(BODY);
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
    await page.getByLabel("Заголовок", { exact: true }).fill(`${TITLE} Расхождение (e2e)`);
    await page.getByLabel("Текст новости", { exact: true }).fill(BODY);
    await page.getByRole("button", { name: "Разобрать" }).click();
    await expect(page.locator("blockquote", { hasText: TITLE })).toBeVisible();
    await expect(page.getByText(/независимые оценки расходятся/)).toBeVisible();
    await expect(page.getByText(/Уровень желтизны:/)).toHaveCount(0);
    await expect(page.locator(".result .level")).toHaveCount(0);
    await expect(page.getByText("Резервная модель", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Приёмы не выявлены")).toHaveCount(0);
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
      await page.getByLabel("Текст новости", { exact: true }).fill(BODY);
      const submit = page.getByRole("button", { name: "Разобрать" });

      // 1) Fallback level: badge + model + verbatim quote.
      await page.getByLabel("Заголовок", { exact: true }).fill(`${TITLE} Резерв (e2e)`);
      await submit.click();
      await expect(page.getByText("Уровень желтизны: Умеренная")).toBeVisible();
      await expect(page.getByText("Резервная модель", { exact: true })).toBeVisible();
      await expect(page.getByText("Модель: qwen3.8-flash")).toBeVisible();
      await expect(page.locator("blockquote", { hasText: TITLE })).toBeVisible();
      expect(analyzePosts).toBe(1);

      // 2) Primary `none`: the fallback badge and old level must disappear.
      // KB-018: a successful analysis folds the form into the card, so every
      // further attempt starts at the pencil.
      await page.getByRole("button", { name: "Редактировать новость" }).click();
      await page.getByLabel("Заголовок", { exact: true }).fill(`${TITLE} Нейтрально (e2e)`);
      await page
        .getByLabel("Текст новости", { exact: true })
        .fill("Город опубликовал обычный отчёт о ремонте дорог.");
      await submit.click();
      await expect(page.getByText("Уровень желтизны: Не выявлена")).toBeVisible();
      await expect(page.getByText("Резервная модель", { exact: true })).toHaveCount(0);
      await expect(page.getByText("Приёмы не выявлены")).toBeVisible();
      expect(analyzePosts).toBe(2);

      // 3) Mismatch: no level card, no badge shell/aria-label, findings kept.
      await page.getByRole("button", { name: "Редактировать новость" }).click();
      await page.getByLabel("Заголовок", { exact: true }).fill(`${TITLE} Расхождение (e2e)`);
      await page.getByLabel("Текст новости", { exact: true }).fill(BODY);
      await submit.click();
      await expect(page.getByText(/независимые оценки расходятся/)).toBeVisible();
      await expect(page.locator("blockquote", { hasText: TITLE })).toBeVisible();
      await expect(page.getByText(/Уровень желтизны:/)).toHaveCount(0);
      await expect(page.locator(".result .level")).toHaveCount(0);
      await expect(page.getByText("Резервная модель", { exact: true })).toHaveCount(0);
      await expect(page.locator('[aria-label*="Резервная модель"]')).toHaveCount(0);
      await expect(page.locator(".fallback-badge")).toHaveCount(0);
      await expect(page.getByText("Приёмы не выявлены")).toHaveCount(0);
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
      await page.getByLabel("Заголовок", { exact: true }).fill(`${TITLE} ${marker} (e2e)`);
      await page.getByLabel("Текст новости", { exact: true }).fill(BODY);
      await page.getByRole("button", { name: "Разобрать" }).click();
      await expect(page.getByText(explanation)).toBeVisible();
      if (hasFindings) await expect(page.locator("blockquote", { hasText: TITLE })).toBeVisible();
      else await expect(page.locator("blockquote")).toHaveCount(0);
      await expect(page.getByText(/Уровень желтизны:/)).toHaveCount(0);
      await expect(page.getByText("Приёмы не выявлены")).toHaveCount(0);
    });
  }

  test("мобильный viewport: та же форма и полная находка без горизонтальной прокрутки", async ({
    page,
  }) => {
    const privacy = monitorPrivacy(page);
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/");
    await page.getByLabel("Заголовок", { exact: true }).fill(TITLE);
    await page.getByLabel("Текст новости", { exact: true }).fill(BODY);
    const response = privacy.analyzeResponse();
    await page.getByRole("button", { name: "Разобрать" }).click();
    const received = await expectPrimaryJevResult(page, response);
    await privacy.check(received);

    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth).toBeLessThanOrEqual(375);
    // Visual evidence for KB-011: the same primary level at 375×667.
    await page.screenshot({ path: "test-results/kb-011-primary-mobile.png", fullPage: true });
  });

  test("пустая форма показывает обязательное уведомление и фокус на заголовке", async ({
    page,
  }) => {
    const posts: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/analyze") posts.push(request.url());
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Разобрать" }).click();

    const required = page.locator("#required");
    await expect(required).toBeVisible();
    await expect(required).toHaveAttribute("role", "alert");
    await expect(required).toContainText("Укажите заголовок или текст новости.");
    // Both fields are marked invalid, and the one message is not repeated under
    // each of them.
    await expect(titleField(page)).toHaveAttribute("aria-invalid", "true");
    await expect(bodyField(page)).toHaveAttribute("aria-invalid", "true");
    await expect(page.locator("#title-error")).toHaveCount(0);
    await expect(page.locator("#body-error")).toHaveCount(0);
    await expect(titleField(page)).toBeFocused();
    // An empty form is rejected before any request is made.
    expect(posts).toHaveLength(0);
    // The notice wears the prototype's tinted-mark colour from the theme.
    expect(await required.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
      await themeToken(page, "--mantine-color-red-light", "background-color"),
    );

    // The notice disappears as soon as one field carries content; whitespace
    // only is still an empty form.
    await titleField(page).fill("   ");
    await page.getByRole("button", { name: "Разобрать" }).click();
    await expect(required).toBeVisible();
    await titleField(page).fill(TITLE);
    await expect(required).toHaveCount(0);
    await expect(titleField(page)).not.toHaveAttribute("aria-invalid", "true");
    expect(posts).toHaveLength(0);
  });

  test("превышение лимита заголовка: сообщение, счётчик и блокировка отправки", async ({
    page,
  }) => {
    const posts: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/analyze") posts.push(request.url());
    });
    await page.goto("/");
    // `#title-error` is the id the form gives the Mantine field error, so the
    // message can be located without depending on Mantine's generated ids.
    const error = page.locator("#title-error");

    // At rest the counter only reports the length of the field.
    await expect(titleField(page)).toHaveAccessibleDescription(/0 \/ 400/);

    // One sign over the limit: the message, the counter and aria wiring.
    await titleField(page).fill("а".repeat(401));
    await expect(error).toBeVisible();
    await expect(error).toContainText("Сократите заголовок на 1 знак.");
    await expect(titleField(page)).toHaveAttribute("aria-invalid", "true");
    await expect(titleField(page)).toHaveAccessibleDescription(/401 \/ 400/);
    await expect(titleField(page)).toHaveAccessibleDescription(/Сократите заголовок/);
    // The pasted material is never truncated, and the invalid field is styled.
    await expect(titleField(page)).toHaveValue("а".repeat(401));
    // Mantine transitions border-color over 100ms, so a one-shot read can catch
    // the old border mid-transition; the comparison retries until it settles.
    await expect
      .poll(async () => {
        const [titleBorder, bodyBorder] = await Promise.all(
          [titleField(page), bodyField(page)].map((field) =>
            field.evaluate((element) => getComputedStyle(element).borderTopColor),
          ),
        );
        return titleBorder !== bodyBorder;
      })
      .toBe(true);
    // Nothing reached the network, and the caret sits in the offending field.
    await page.getByRole("button", { name: "Разобрать" }).click();
    await expect(titleField(page)).toBeFocused();
    expect(posts).toHaveLength(0);

    // Russian pluralisation of the amount of signs to remove.
    for (const [length, message] of [
      [402, "Сократите заголовок на 2 знака."],
      [405, "Сократите заголовок на 5 знаков."],
      [422, "Сократите заголовок на 22 знака."],
      [411, "Сократите заголовок на 11 знаков."],
    ] as const) {
      await titleField(page).fill("а".repeat(length));
      await expect(error).toContainText(message);
    }

    // Counters read `1 234 / 400` past the first thousand (the grouping separator
    // is a non-breaking space in ru-RU, so the assertion accepts any space).
    await titleField(page).fill("а".repeat(1234));
    await expect(titleField(page)).toHaveAccessibleDescription(/1\s234 \/ 400/);
    await expect(error).toContainText("Сократите заголовок на 834 знака.");

    // Fixing the field drops the message without a new submission.
    await titleField(page).fill(TITLE);
    await expect(error).toHaveCount(0);
    await expect(titleField(page)).not.toHaveAttribute("aria-invalid", "true");
    expect(posts).toHaveLength(0);
  });

  test("превышение лимита текста новости и подсчёт по code points", async ({ page }) => {
    await page.goto("/");
    await titleField(page).fill(TITLE);

    // Emoji are single code points, so 400 of them are exactly the limit even
    // though they are 800 UTF-16 units long.
    await bodyField(page).fill("😀".repeat(400));
    await expect(bodyField(page)).toHaveAccessibleDescription(/400 \/ 6\s000/);
    await expect(page.locator("#body-error")).toHaveCount(0);

    await bodyField(page).fill("😀".repeat(6001));
    await expect(page.locator("#body-error")).toContainText("Сократите текст новости на 1 знак.");
    await expect(bodyField(page)).toHaveAttribute("aria-invalid", "true");
    await expect(titleField(page)).not.toHaveAttribute("aria-invalid", "true");
    await expect(bodyField(page)).toHaveValue("😀".repeat(6001));
  });

  test("серверный 400 invalid_input показывается в ошибках полей", async ({ page }) => {
    await page.route("**/api/analyze", (route) =>
      route.fulfill({
        status: 400,
        headers: { "content-type": "application/json", "cache-control": "no-store" },
        body: JSON.stringify({
          code: "invalid_input",
          message: "Поля заполнены неверно.",
          issues: [
            { field: "title", message: "Максимум 400 знаков для поля «Заголовок»." },
            { field: "body", message: "Максимум 6000 знаков для поля «Текст новости»." },
            { field: "request", message: "Поля заполнены неверно." },
          ],
        }),
      }),
    );
    await page.goto("/");
    await titleField(page).fill(TITLE);
    await bodyField(page).fill(BODY);
    await page.getByRole("button", { name: "Разобрать" }).click();

    // The server remains authoritative: its issues land in the same field slots
    // as the live limits, plus the request-level notice.
    await expect(page.locator("#title-error")).toContainText("Максимум 400 знаков");
    await expect(page.locator("#body-error")).toContainText("Максимум 6000 знаков");
    const alert = page.locator("[data-tone]");
    await expect(alert).toContainText("Поля заполнены неверно.");
    await expect(alert).toHaveAttribute("data-tone", "error");
    await expect(titleField(page)).toBeFocused();

    // Editing a field drops its own issue and keeps the rest.
    await bodyField(page).fill(`${BODY} Ещё одно предложение.`);
    await expect(page.locator("#body-error")).toHaveCount(0);
    await expect(page.locator("#title-error")).toContainText("Максимум 400 знаков");
    await expect(alert).toContainText("Поля заполнены неверно.");
  });

  test("тёмная схема: форма и ошибки читаются", async ({ page }) => {
    const crashes: string[] = [];
    page.on("pageerror", (error) => crashes.push(error.message));
    await page.goto("/");
    // The scheme is a user preference, and the header toggle is the way a visitor
    // changes it mid-session.
    await page.getByRole("button", { name: "Тёмная тема" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-mantine-color-scheme", "dark");

    // The theme's dark variables reach the form: a dark surface, light ink.
    await expect(titleField(page)).toBeVisible();
    await expect(bodyField(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "Разобрать" })).toBeVisible();
    const [surface, ink] = await Promise.all([
      titleField(page).evaluate((element) => getComputedStyle(element).backgroundColor),
      titleField(page).evaluate((element) => getComputedStyle(element).color),
    ]);
    expect(luminanceOf(surface)).toBeLessThan(0.3);
    expect(luminanceOf(ink)).toBeGreaterThan(0.6);

    // Errors stay visible in the opposite scheme, in that scheme's own token.
    await titleField(page).fill("а".repeat(401));
    const error = page.locator("#title-error");
    await expect(error).toContainText("Сократите заголовок на 1 знак.");
    await expect(error).toBeVisible();
    expect(await error.evaluate((element) => getComputedStyle(element).color)).toBe(
      await themeToken(page, "--mantine-color-error"),
    );

    // One valid submission still works against the real deterministic models.
    await titleField(page).fill(TITLE);
    await bodyField(page).fill(BODY);
    await page.getByRole("button", { name: "Разобрать" }).click();
    await expectClickbaitFinding(page);
    expect(crashes).toEqual([]);
  });

  test("только заголовок показывает цитату без уровня", async ({ page }) => {
    await page.goto("/");
    await page.getByLabel("Заголовок", { exact: true }).fill(TITLE);
    await page.getByRole("button", { name: "Разобрать" }).click();
    await expect(page.locator("blockquote", { hasText: "ШОК: цены рухнули" })).toBeVisible();
    await expect(page.getByText(/нужен текст новости/)).toBeVisible();
    await expect(page.getByText(/Уровень желтизны:/)).toHaveCount(0);
  });

  test("медленный разбор проходит через прокси, блокирует отправку и заменяется новым", async ({
    page,
  }) => {
    await page.goto("/");
    const title = page.getByLabel("Заголовок", { exact: true });
    await title.fill(`${TITLE} (медленный разбор)`);
    await page.getByLabel("Текст новости", { exact: true }).fill(BODY);
    const pendingResponse = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/analyze",
      { timeout: 45_000 },
    );
    const submit = page.getByRole("button", { name: "Разобрать", exact: true });
    await submit.click();
    await expect(page.getByRole("button", { name: "Разбираем…" })).toBeDisabled();
    expect((await pendingResponse).status()).toBe(200);
    await expect(page.locator("blockquote", { hasText: TITLE })).toBeVisible();
    // KB-018: the card replaced the form, so the second attempt starts at the pencil.
    await expect(submit).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Исходная новость" })).toBeVisible();
    await page.getByRole("button", { name: "Редактировать новость" }).click();
    await title.clear();
    await submit.click();
    await expect(page.getByText(/независимые оценки расходятся/)).toBeVisible();
    await expect(page.locator("blockquote", { hasText: TITLE })).toHaveCount(0);
    await expect(page.locator("blockquote", { hasText: "срочно бегите покупать" })).toBeVisible();
    // The second analysis folded the form away again.
    await expect(submit).toHaveCount(0);
  });

  test("клиентская ошибка лимита не мешает следующей валидной отправке", async ({ page }) => {
    await page.goto("/");
    // A title one sign over the limit is refused by the form itself.
    await titleField(page).fill("а".repeat(401));
    await page.getByRole("button", { name: "Разобрать" }).click();
    await expect(page.locator("#title-error")).toContainText("Сократите заголовок на 1 знак.");
    await expect(titleField(page)).toBeFocused();
    // Fixing the field and resubmitting works as if the error never existed.
    await titleField(page).fill(TITLE);
    await expect(page.locator("#title-error")).toHaveCount(0);
    await bodyField(page).fill(BODY);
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
  await page.getByLabel("Заголовок", { exact: true }).fill(QUOTA_TITLE);
  await page.getByLabel("Текст новости", { exact: true }).fill(QUOTA_BODY);
  await page.getByRole("button", { name: "Разобрать" }).click();
}

/** Computed background of a notice: the two tones are told apart by colour. */
function noticeBackground(locator: Locator) {
  return locator.evaluate((element) => getComputedStyle(element).backgroundColor);
}

/** The rendered icon of a notice: the two tones are told apart by their mark. */
function noticeIcon(locator: Locator) {
  return locator.locator(".mantine-Alert-icon").innerHTML();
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

      const alert = page.locator("[data-tone]");
      await expect(alert).toBeVisible();
      await expect(alert).toHaveAttribute("role", "alert");
      for (const text of expected) await expect(alert).toContainText(text);
      // The technical server wording is never shown for a typed refusal.
      await expect(alert).not.toContainText("Сервер не настроен.");
      await expect(page.getByLabel("Заголовок", { exact: true })).toHaveValue(QUOTA_TITLE);
      await expect(page.getByLabel("Текст новости", { exact: true })).toHaveValue(QUOTA_BODY);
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
      const alert = page.locator("[data-tone]");
      const submit = page.getByRole("button", { name: "Разобрать" });

      await page.getByLabel("Заголовок", { exact: true }).fill(QUOTA_TITLE);
      const body = page.getByLabel("Текст новости", { exact: true });
      await body.fill(QUOTA_BODY);
      // The field clear button sits inside the input, the form-wide clear button
      // leads the action row and submit closes it; the keyboard path to submit is
      // two Tabs longer than before KB-015, and none of them may drop input.
      await body.press("Tab");
      await expect(page.getByRole("button", { name: "Очистить текст новости" })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(page.getByRole("button", { name: "Очистить форму" })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(submit).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(alert).toHaveAttribute("role", "alert");
      await expect(alert).toContainText("не больше одного разбора в 20 секунд");
      await expect(alert).toHaveAttribute("data-tone", "error");
      const errorBackground = await noticeBackground(alert);
      const errorIcon = await noticeIcon(alert);

      await submit.click();
      await expect(alert).toContainText("Дневной потолок расходов сервиса исчерпан");

      await submit.click();
      await expect(alert).toContainText("Проверка квот временно недоступна");
      await expect(alert).toHaveAttribute("data-tone", "info");
      // The info tone is not just a label: it reads differently at a glance.
      expect(await noticeBackground(alert)).not.toBe(errorBackground);
      expect(await noticeIcon(alert)).not.toBe(errorIcon);

      await expect(page.getByLabel("Заголовок", { exact: true })).toHaveValue(QUOTA_TITLE);
      await expect(page.getByLabel("Текст новости", { exact: true })).toHaveValue(QUOTA_BODY);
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
    await expect(page.locator("[data-tone]")).toBeVisible();

    await page.getByRole("button", { name: "Разобрать" }).click();
    await expect(page.locator("[data-tone]")).toHaveCount(0);
    await expect(page.locator(".result")).toBeVisible();
    await expect(page.getByText(/поиск находок недоступен/)).toBeVisible();
    // KB-018: the success folds the form into the card of the analysed material;
    // the entered text is still there, one pencil click away.
    await expect(page.getByRole("region", { name: "Исходная новость" })).toContainText(QUOTA_TITLE);
    await expect(page.getByRole("button", { name: "Разобрать" })).toHaveCount(0);
    await page.getByRole("button", { name: "Редактировать новость" }).click();
    await expect(page.getByLabel("Заголовок", { exact: true })).toHaveValue(QUOTA_TITLE);
    await expect(page.getByRole("button", { name: "Разобрать" })).toBeEnabled();
    expect(mocked.calls()).toBe(2);
  });
});

/**
 * KB-014 colour scale. The palette lives in `globals.css`, so these helpers
 * relate the rendered colours to each other (level accent == active segment ==
 * score == quote border) instead of pinning hex values that the palette is
 * free to change.
 */
function channels(color: string): number[] {
  const match = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  expect(match, `unexpected colour: ${color}`).toBeTruthy();
  return match!.slice(1, 4).map(Number);
}

function isGrey(color: string): boolean {
  const values = channels(color);
  return Math.max(...values) - Math.min(...values) <= 8;
}

async function levelAccent(page: Page): Promise<string> {
  return page.locator(".level-name").evaluate((el) => getComputedStyle(el).color);
}

/** The four segments, their percents and the guarantee that each is distinct. */
async function expectScaleSegments(page: Page, percents: number[] | null) {
  const segments = page.locator(".scale-segment");
  await expect(segments).toHaveCount(4);
  const texts = (await segments.allInnerTexts()).map((text) => text.trim());
  if (percents) {
    expect(texts.map((text) => Number(text.replace("%", "")))).toEqual(percents);
    expect(percents.reduce((sum, value) => sum + value, 0)).toBe(100);
  } else {
    // The reserve model publishes no numbers, so the segments stay empty.
    expect(texts).toEqual(["", "", "", ""]);
  }
  const colours = await segments.evaluateAll((els) =>
    els.map((el) => getComputedStyle(el).backgroundColor),
  );
  expect(new Set(colours).size).toBe(4);
  return { segments, colours };
}

/** The marker sits at score / 3 across the track. */
async function expectMarkerAtScore(page: Page, score: number) {
  const marker = page.locator(".scale-marker");
  await expect(marker).toHaveCount(1);
  const trackBox = await page.locator(".scale-track").boundingBox();
  const markerBox = await marker.boundingBox();
  expect(trackBox && markerBox).toBeTruthy();
  const expected = trackBox!.x + (trackBox!.width * score) / 3;
  expect(Math.abs(markerBox!.x + markerBox!.width / 2 - expected)).toBeLessThanOrEqual(3);
}

/** Full captions on a wide screen, short captions on a narrow one. */
async function expectCaptionSet(page: Page, isNarrow: boolean) {
  expect((await page.locator(".scale-caption-full").allInnerTexts()).map((t) => t.trim())).toEqual([
    "Не выявлена",
    "Низкая",
    "Умеренная",
    "Высокая",
  ]);
  expect((await page.locator(".scale-caption-short").allInnerTexts()).map((t) => t.trim())).toEqual(
    ["Не выявл.", "Низкая", "Умерен.", "Высокая"],
  );
  expect(await page.locator(".scale-caption-full").first().isVisible()).toBe(!isNarrow);
  expect(await page.locator(".scale-caption-short").first().isVisible()).toBe(isNarrow);
  await expect(page.locator(".scale-caption.is-active")).toHaveCount(1);
  expect(await page.locator(".scale-caption.is-active").textContent()).toContain("Умеренная");
}

/** Chips precede the findings, name each technique and count its findings. */
async function expectTechniqueChips(page: Page) {
  const chips = page.locator(".chip");
  // The e2e material yields one clickbait and one fear finding; equal counts
  // fall back to rubric order, so clickbait comes first.
  await expect(chips).toHaveCount(2);
  await expect(chips.nth(0)).toContainText("Кликбейт");
  await expect(chips.nth(1)).toContainText("Нагнетание страха");
  for (const index of [0, 1]) {
    await expect(chips.nth(index).locator(".chip-count")).toHaveText("1");
  }
  const chipsBox = await page.locator(".chips").boundingBox();
  const findingBox = await clickbaitFinding(page).boundingBox();
  expect(chipsBox!.y).toBeLessThan(findingBox!.y);
}

test.describe("визуализация уровня (KB-014)", () => {
  for (const [name, viewport] of [
    ["wide", { width: 1280, height: 900 }],
    ["narrow", { width: 375, height: 667 }],
  ] as const) {
    test(`основная модель: score, уверенность и сегменты с процентами (${name})`, async ({
      page,
    }) => {
      const isNarrow = viewport.width <= 375;
      await page.setViewportSize(viewport);
      await page.goto("/");
      await page.getByLabel("Заголовок").fill(TITLE);
      await page.getByLabel("Текст новости").fill(BODY);
      const response = page.waitForResponse(
        (r) => new URL(r.url()).pathname === "/api/analyze" && r.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Разобрать" }).click();
      await expectClickbaitFinding(page);

      // The response carries the numbers the block renders.
      expect((await (await response).json()).metrics).toEqual({
        score: 2.1,
        distribution: [0.05, 0.15, 0.7, 0.1],
        confidence: 0.9,
      });

      // Level, score and confidence are readable text, not colour alone.
      await expect(page.getByText("Уровень желтизны: Умеренная")).toBeVisible();
      await expect(page.locator(".level-score")).toHaveText("70");
      await expect(page.locator(".level-confidence")).toHaveText("уверенность Jev 90%");
      await expect(page.locator(".classifier-model")).toHaveText("Модель: jev-1.14");
      await expect(page.locator(".fallback-badge")).toHaveCount(0);

      // 5 + 15 + 70 + 10 exactly, the active segment is the orange one.
      const { segments, colours } = await expectScaleSegments(page, [5, 15, 70, 10]);
      const accent = await levelAccent(page);
      await expect(segments.nth(2)).toHaveClass(/is-active/);
      expect(colours[2]).toBe(accent);
      expect(await page.locator(".level-score").evaluate((el) => getComputedStyle(el).color)).toBe(
        accent,
      );
      expect(
        await page
          .locator(".finding blockquote")
          .first()
          .evaluate((el) => getComputedStyle(el).borderLeftColor),
      ).toBe(accent);
      const opacities = await segments.evaluateAll((els) =>
        els.map((el) => Number(getComputedStyle(el).opacity)),
      );
      expect(opacities[2]).toBe(1);
      expect(opacities.filter((value) => value < 1)).toHaveLength(3);
      await expectMarkerAtScore(page, 2.1);
      await expectCaptionSet(page, isNarrow);

      // The scale is decorative; the same numbers are still announced.
      await expect(page.locator(".sr-only")).toContainText("Умеренная — 70%");
      await expect(page.locator(".scale")).toHaveAttribute("aria-hidden", "true");

      await expectTechniqueChips(page);
      await expect(page.locator(".rejected-note")).toContainText("Отсеяно находок");

      if (isNarrow) {
        const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(scrollWidth).toBeLessThanOrEqual(375);
      }
      await page.screenshot({
        path: `test-results/kb-014-primary-${name}.png`,
        fullPage: true,
      });
    });
  }

  for (const [name, viewport] of [
    ["wide", { width: 1280, height: 900 }],
    ["narrow", { width: 375, height: 667 }],
  ] as const) {
    test(`резервная модель: та же шкала без чисел и отдельный бейдж (${name})`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto("/");
      await page.getByLabel("Заголовок").fill(`${TITLE} Резерв (e2e)`);
      await page.getByLabel("Текст новости").fill(BODY);
      const response = page.waitForResponse(
        (r) => new URL(r.url()).pathname === "/api/analyze" && r.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Разобрать" }).click();
      await expectClickbaitFinding(page);

      expect((await (await response).json()).metrics).toBeNull();

      await expect(page.getByText("Уровень желтизны: Умеренная")).toBeVisible();
      await expect(page.getByText("Резервная модель", { exact: true })).toBeVisible();
      await expect(page.locator(".fallback-badge")).toBeVisible();
      await expect(page.locator(".classifier-model")).toHaveText("Модель: qwen3.8-flash");
      // No score, no confidence, no percents: the reserve reports a level only.
      await expect(page.locator(".level-score")).toHaveCount(0);
      await expect(page.locator(".level-confidence")).toHaveCount(0);
      await expect(page.locator(".scale-marker")).toHaveCount(0);
      const { segments, colours } = await expectScaleSegments(page, null);
      await expect(segments.nth(2)).toHaveClass(/is-active/);
      expect(colours[2]).toBe(await levelAccent(page));
      await expect(page.locator(".sr-only")).toHaveCount(0);
      await expectTechniqueChips(page);
      if (viewport.width <= 375) {
        const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(scrollWidth).toBeLessThanOrEqual(375);
      }
      await page.screenshot({ path: `test-results/kb-014-fallback-${name}.png`, fullPage: true });
    });
  }

  test("уровень none: зелёный акцент и строка об отсутствии приёмов", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/");
    await page.getByLabel("Заголовок").fill(`${TITLE} Нейтрально (e2e)`);
    await page.getByLabel("Текст новости").fill("Город опубликовал обычный отчёт о ремонте дорог.");
    await page.getByRole("button", { name: "Разобрать" }).click();

    await expect(page.getByText("Уровень желтизны: Не выявлена")).toBeVisible();
    await expect(page.locator(".level-score")).toHaveText("3");
    await expect(page.locator(".no-findings")).toHaveText("Приёмы не выявлены");
    await expect(page.locator(".chip")).toHaveCount(0);
    const { segments, colours } = await expectScaleSegments(page, [90, 5, 3, 2]);
    await expect(segments.nth(0)).toHaveClass(/is-active/);
    expect(colours[0]).toBe(await levelAccent(page));
    await expectMarkerAtScore(page, 0.1);
    await expect(page.locator(".scale-caption-short").first()).toBeVisible();
  });

  for (const [name, viewport] of [
    ["wide", { width: 1280, height: 900 }],
    ["narrow", { width: 375, height: 667 }],
  ] as const) {
    test(`непредставленный уровень: серый блок без шкалы, score и модели (${name})`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto("/");
      await page.getByLabel("Заголовок").fill(`${TITLE} Расхождение (e2e)`);
      await page.getByLabel("Текст новости").fill(BODY);
      await page.getByRole("button", { name: "Разобрать" }).click();

      await expect(page.getByText(/независимые оценки расходятся/)).toBeVisible();
      const result = page.locator(".result");
      await expect(result).toHaveAttribute("data-level", "withheld");
      await expect(page.locator(".level")).toHaveCount(0);
      await expect(page.locator(".scale")).toHaveCount(0);
      await expect(page.locator(".level-score")).toHaveCount(0);
      await expect(page.locator(".classifier-model")).toHaveCount(0);
      await expect(page.locator(".fallback-badge")).toHaveCount(0);
      await expect(page.locator(".scale-caption")).toHaveCount(0);

      // Neutral grey, never the green of a rated "none".
      const noteColor = await page
        .locator(".no-level")
        .evaluate((el) => getComputedStyle(el).color);
      const borderColor = await page
        .locator(".no-level")
        .evaluate((el) => getComputedStyle(el).borderLeftColor);
      expect(isGrey(noteColor)).toBe(true);
      expect(isGrey(borderColor)).toBe(true);
      expect(
        await page
          .locator(".finding blockquote")
          .first()
          .evaluate((el) => getComputedStyle(el).borderLeftColor),
      ).toBe(borderColor);
      // Findings and their summary survive a withheld level.
      await expectTechniqueChips(page);
      if (viewport.width <= 375) {
        const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(scrollWidth).toBeLessThanOrEqual(375);
      }
      await page.screenshot({ path: `test-results/kb-014-withheld-${name}.png`, fullPage: true });
    });
  }
});

// The field-clear × buttons come from KB-015; the form-wide clear still asks
// first, now in a Mantine `Modal`, and then resets everything.
function clearTitleButton(page: Page) {
  return page.getByRole("button", { name: "Очистить заголовок", exact: true });
}

function clearBodyButton(page: Page) {
  return page.getByRole("button", { name: "Очистить текст новости", exact: true });
}

function titleField(page: Page) {
  return page.getByLabel("Заголовок", { exact: true });
}

function bodyField(page: Page) {
  return page.getByLabel("Текст новости", { exact: true });
}

/** Computed right padding of a textarea, in CSS pixels. */
function rightPadding(locator: Locator) {
  return locator.evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingRight));
}

/**
 * The value a theme token resolves to in the current colour scheme, read from a
 * throwaway element so the assertion compares against the theme, not a literal.
 */
function themeToken(page: Page, token: string, property: "color" | "background-color" = "color") {
  return page.evaluate(
    ([name, key]) => {
      const probe = document.createElement("div");
      probe.style.setProperty(key, `var(${name})`);
      document.body.append(probe);
      const value = getComputedStyle(probe).getPropertyValue(key);
      probe.remove();
      return value;
    },
    [token, property] as const,
  );
}

/** Relative luminance of a computed colour, 0 (black) … 1 (white). */
function luminanceOf(color: string): number {
  const parts = (color.match(/[\d.]+/g) ?? []).map(Number);
  // `color(srgb …)` reports 0…1, `rgb()` reports 0…255.
  const scale = color.startsWith("color(") ? 1 : 255;
  const [red = 0, green = 0, blue = 0] = parts
    .slice(0, 3)
    .map((channel) => channel / scale)
    .map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

test.describe("быстрая очистка формы", () => {
  test("крестик очищает одно поле и не трогает второе и результат", async ({ page }) => {
    await page.goto("/");
    await titleField(page).fill(TITLE);
    await bodyField(page).fill(BODY);
    await page.getByRole("button", { name: "Разобрать" }).click();
    await expect(page.locator(".result")).toBeVisible();
    // KB-018: the field clears live in the editor the pencil opens, and the
    // result of the analysed material stays under it as «Предыдущий разбор».
    await page.getByRole("button", { name: "Редактировать новость" }).click();
    const previous = page.getByRole("heading", { name: "Предыдущий разбор" });
    await expect(previous).toBeVisible();

    await clearTitleButton(page).click();

    await expect(titleField(page)).toHaveValue("");
    await expect(bodyField(page)).toHaveValue(BODY);
    // The last result is untouched: clearing is not a new analysis.
    await expect(page.locator(".result")).toBeVisible();
    await expect(page.locator("blockquote", { hasText: TITLE })).toBeVisible();
    // The caret returns to the cleared field so a new text can be pasted at once.
    await expect(titleField(page)).toBeFocused();
    await expect(clearTitleButton(page)).toHaveCount(0);
    await expect(clearBodyButton(page)).toBeVisible();
  });

  test("крестик убирает ошибку только своего поля", async ({ page }) => {
    const longTitle = "а".repeat(401);
    const longBody = "б".repeat(6001);
    await page.goto("/");
    await titleField(page).fill(longTitle);
    await bodyField(page).fill(longBody);
    await page.getByRole("button", { name: "Разобрать" }).click();
    await expect(page.locator("#title-error")).toContainText("Сократите заголовок на 1 знак.");
    await expect(page.locator("#body-error")).toContainText("Сократите текст новости на 1 знак.");

    await clearTitleButton(page).click();

    await expect(page.locator("#title-error")).toHaveCount(0);
    await expect(page.locator("#body-error")).toContainText("Сократите текст новости на 1 знак.");
    await expect(bodyField(page)).toHaveValue(longBody);
    // The other field still has an issue; the focus guard keeps the caret in the
    // field the user just cleared instead of moving it to that remaining error.
    await expect(titleField(page)).toBeFocused();
  });

  test("крестики видны только у непустых полей и освобождают место тексту", async ({ page }) => {
    await page.goto("/");
    await expect(clearTitleButton(page)).toHaveCount(0);
    await expect(clearBodyButton(page)).toHaveCount(0);
    const basePadding = await rightPadding(titleField(page));

    await titleField(page).fill("Заголовок без текста");
    await expect(clearTitleButton(page)).toBeVisible();
    await expect(clearBodyButton(page)).toHaveCount(0);
    // Visual evidence for KB-017: the × inside the Mantine textarea.
    await page.screenshot({ path: "test-results/kb-017-field-clear.png" });
    // Text never runs under the button: the reserved padding beats its width.
    const buttonWidth = await clearTitleButton(page).evaluate(
      (element) => element.getBoundingClientRect().width,
    );
    expect(buttonWidth).toBeGreaterThanOrEqual(24);
    expect(await rightPadding(titleField(page))).toBeGreaterThan(buttonWidth);

    // A whitespace-only field is still raw content the user can clear.
    await titleField(page).fill("   ");
    await expect(clearTitleButton(page)).toBeVisible();

    await clearTitleButton(page).click();
    await expect(titleField(page)).toHaveValue("");
    await expect(clearTitleButton(page)).toHaveCount(0);
    await expect.poll(() => rightPadding(titleField(page))).toBe(basePadding);
  });

  // The form-wide clear always asks first: three cancel exits must keep every
  // byte of input, the confirmation must drop the fields, the last result, the
  // issues and the notices in one go.
  for (const [name, viewport] of [
    ["wide", { width: 1280, height: 900 }],
    ["narrow", { width: 375, height: 667 }],
  ] as const) {
    test(`общая очистка проходит через модалку (${name})`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto("/");
      const dialog = page.getByRole("dialog");
      const confirm = dialog.getByRole("button", { name: "Очистить", exact: true });
      const cancel = dialog.getByRole("button", { name: "Отменить", exact: true });
      const opener = page.getByRole("button", { name: "Очистить форму", exact: true });

      // Nothing to clear on the pristine form, so the button does not exist.
      await expect(opener).toHaveCount(0);
      await titleField(page).fill(TITLE);
      await bodyField(page).fill(BODY);
      await page.getByRole("button", { name: "Разобрать" }).click();
      await expect(page.locator(".result")).toBeVisible();
      // KB-018: the form lives in the editor, its result underneath as «Предыдущий
      // разбор» — that is where the form-wide clear is offered after an analysis.
      await page.getByRole("button", { name: "Редактировать новость" }).click();
      await expect(page.getByRole("heading", { name: "Предыдущий разбор" })).toBeVisible();
      await expect(opener).toBeVisible();

      // 1) Escape cancels and returns the focus to the button that opened it.
      await opener.click();
      await expect(dialog).toBeVisible();
      for (const listed of [
        "Заголовок",
        "Текст новости",
        "ошибки",
        "уведомления",
        "Предыдущий разбор останется",
      ]) {
        await expect(dialog).toContainText(listed);
      }
      await expect(cancel).toBeFocused();
      // A real modal: announced as one, and the Tab cycle stays inside it.
      await expect(dialog).toHaveAttribute("aria-modal", "true");
      await expect(dialog).toHaveAccessibleName("Очистить форму?");
      await page.keyboard.press("Tab");
      await expect(confirm).toBeFocused();
      await page.keyboard.press("Tab");
      expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(
        true,
      );
      await expect(cancel).toBeFocused();
      // The confirmation is destructive: it wears the theme's red token, not the
      // primary blue of «Разобрать» (the prototype's `#confirmClear .primary`).
      const [confirmColor, submitColor, redToken] = await Promise.all([
        confirm.evaluate((element) => getComputedStyle(element).backgroundColor),
        page
          .getByRole("button", { name: "Разобрать" })
          .evaluate((element) => getComputedStyle(element).backgroundColor),
        themeToken(page, "--mantine-color-red-filled", "background-color"),
      ]);
      expect(confirmColor).toBe(redToken);
      expect(confirmColor).not.toBe(submitColor);
      if (viewport.width <= 375) {
        // The dialog itself must fit the narrow screen, not just scroll on it.
        const box = await dialog.boundingBox();
        expect(box).not.toBeNull();
        if (box) {
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(375);
          expect(box.y + box.height).toBeLessThanOrEqual(667);
        }
        const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(scrollWidth).toBeLessThanOrEqual(375);
      } else {
        // Visual evidence for KB-017: the Mantine confirmation modal.
        await page.screenshot({ path: "test-results/kb-017-clear-modal.png" });
      }
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(titleField(page)).toHaveValue(TITLE);
      await expect(bodyField(page)).toHaveValue(BODY);
      await expect(page.locator(".result")).toBeVisible();
      await expect(opener).toBeFocused();

      // 2) A backdrop click is a cancellation too.
      await opener.click();
      await expect(dialog).toBeVisible();
      await page.mouse.click(2, 2);
      await expect(dialog).toBeHidden();
      await expect(titleField(page)).toHaveValue(TITLE);
      await expect(bodyField(page)).toHaveValue(BODY);
      await expect(page.locator(".result")).toBeVisible();
      await expect(opener).toBeFocused();

      // 3) So is the explicit «Отменить».
      await opener.click();
      await expect(dialog).toBeVisible();
      await cancel.click();
      await expect(dialog).toBeHidden();
      await expect(titleField(page)).toHaveValue(TITLE);
      await expect(bodyField(page)).toHaveValue(BODY);
      await expect(opener).toBeFocused();

      // 4) Confirming drops the fields and the button itself — but not the
      // analysis of the material being edited: it is «Предыдущий разбор».
      await opener.click();
      await expect(dialog).toBeVisible();
      await confirm.click();
      await expect(dialog).toBeHidden();
      await expect(titleField(page)).toHaveValue("");
      await expect(bodyField(page)).toHaveValue("");
      await expect(page.getByRole("heading", { name: "Предыдущий разбор" })).toBeVisible();
      await expect(page.locator(".result")).toBeVisible();
      await expect(clearTitleButton(page)).toHaveCount(0);
      await expect(clearBodyButton(page)).toHaveCount(0);
      // The opener unmounts with the content it cleared.
      await expect(opener).toHaveCount(0);
      await expect(titleField(page)).toBeFocused();
    });
  }

  test("общая очистка сбрасывает ошибки и уведомления", async ({ page }) => {
    await page.goto("/");
    const dialog = page.getByRole("dialog");
    const confirm = dialog.getByRole("button", { name: "Очистить", exact: true });
    const opener = page.getByRole("button", { name: "Очистить форму", exact: true });

    // (a) The required notice on both fields.
    await page.getByRole("button", { name: "Разобрать" }).click();
    await expect(page.locator("#required")).toBeVisible();
    await expect(titleField(page)).toHaveAttribute("aria-invalid", "true");
    await expect(opener).toBeVisible();
    await opener.click();
    await confirm.click();
    await expect(page.locator("#required")).toHaveCount(0);
    await expect(titleField(page)).not.toHaveAttribute("aria-invalid", "true");
    await expect(opener).toHaveCount(0);
    await expect(titleField(page)).toBeFocused();

    // (b) A quota refusal notice with the entered text still in place.
    await mockQuota(page, [quotaRefusal("ip-cooldown", "19")]);
    await submitQuotaForm(page);
    const alert = page.locator("[data-tone]");
    await expect(alert).toContainText("не больше одного разбора в 20 секунд");
    await expect(opener).toBeVisible();
    await opener.click();
    await expect(dialog).toBeVisible();
    await confirm.click();
    await expect(alert).toHaveCount(0);
    await expect(titleField(page)).toHaveValue("");
    await expect(bodyField(page)).toHaveValue("");
    await expect(opener).toHaveCount(0);
  });

  test("во время разбора кнопки очистки недоступны", async ({ page }) => {
    // A held response keeps the form pending long enough to inspect it; the
    // modeled 503 is the admission refusal the form already knows how to show.
    await page.route("**/api/analyze", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.fulfill({
        status: 503,
        headers: { "content-type": "application/json", "cache-control": "no-store" },
        body: JSON.stringify({
          code: "analysis-admission-unavailable",
          message: "Сервер не настроен.",
          issues: [],
        }),
      });
    });
    await page.goto("/");
    const opener = page.getByRole("button", { name: "Очистить форму", exact: true });
    await titleField(page).fill(TITLE);
    await bodyField(page).fill(BODY);
    await page.getByRole("button", { name: "Разобрать" }).click();

    // Running analysis: the button carries the Mantine loader, and no clearing
    // control exists at all — not even disabled ones.
    const busy = page.getByRole("button", { name: "Разбираем…" });
    await expect(busy).toBeDisabled();
    await expect(busy.locator(".mantine-Button-loader")).toBeVisible();
    await expect(clearTitleButton(page)).toHaveCount(0);
    await expect(clearBodyButton(page)).toHaveCount(0);
    await expect(opener).toHaveCount(0);

    // Once it settles the fields still hold the text, so the controls come back.
    await expect(page.locator("[data-tone]")).toContainText("Проверка квот временно недоступна");
    await expect(page.getByRole("button", { name: "Разобрать" })).toBeEnabled();
    await expect(titleField(page)).toHaveValue(TITLE);
    await expect(bodyField(page)).toHaveValue(BODY);
    await expect(clearTitleButton(page)).toBeVisible();
    await expect(clearBodyButton(page)).toBeVisible();
    await expect(opener).toBeVisible();
  });
});
