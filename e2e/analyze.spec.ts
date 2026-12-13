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

/** The published level as plain text in the gauge card (KB-019). */
function levelVerdict(page: Page) {
  return page.locator('[data-card="meter"] [data-gauge="verdict"]');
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
  await expect(levelVerdict(page)).toHaveText("Умеренная");
  await expect(page.getByText("Модель: jev-1.14")).toBeVisible();
  // A primary result carries no reserve-model mark of any kind.
  await expect(page.locator('[data-meta="fallback"]')).toHaveCount(0);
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
    // Every confirmed technique is one row of the card, and the findings the
    // server could not quote are counted out loud.
    await expectFindingsList(page);
    await expect(page.locator(".rejected-note")).toContainText("Отсеяно находок");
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
    await expect(levelVerdict(page)).toHaveText("Умеренная");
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
    await expect(levelVerdict(page)).toHaveCount(0);
    await expect(page.locator('section.result [data-card="meter"]')).toHaveCount(0);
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
      await expect(levelVerdict(page)).toHaveText("Умеренная");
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
      await expect(levelVerdict(page)).toHaveText("Не выявлена");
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
      await expect(levelVerdict(page)).toHaveCount(0);
      await expect(page.locator('section.result [data-card="meter"]')).toHaveCount(0);
      await expect(page.getByText("Резервная модель", { exact: true })).toHaveCount(0);
      await expect(page.locator('[aria-label*="Резервная модель"]')).toHaveCount(0);
      await expect(page.locator('[data-meta="fallback"]')).toHaveCount(0);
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
      await expect(levelVerdict(page)).toHaveCount(0);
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
    await expect(levelVerdict(page)).toHaveCount(0);
    // KB-020: a withheld result still lists what it found.
    await expect(
      findingsCard(page).getByRole("heading", { level: 2, name: "Приёмы подачи" }),
    ).toBeVisible();
    await expect(findingsCard(page).locator("[data-findings-count]")).toHaveText("1");
    await expect(findingToggle(page, /Кликбейт/)).toHaveAttribute("aria-expanded", "true");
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
    await expect(levelVerdict(page)).toHaveText("Умеренная");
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

/** The findings card of a rendered result (KB-020). */
function findingsCard(page: Page) {
  return page.locator('section.result [data-card="findings"]');
}

/** One row per confirmed finding, in the order the server returned them. */
function findingRows(page: Page) {
  return findingsCard(page).locator("article.finding");
}

/** The toggle of one finding: a real button inside a level-3 heading. */
function findingToggle(page: Page, name: RegExp) {
  return findingsCard(page).getByRole("button", { name });
}

/**
 * The card names every confirmed technique over its verbatim quote and counts
 * them; the findings the server could not quote stay out of the list and are
 * counted in the footnote instead.
 */
async function expectFindingsList(page: Page) {
  const card = findingsCard(page);
  await expect(card.getByRole("heading", { level: 2, name: "Приёмы подачи" })).toBeVisible();
  await expect(card.locator("[data-findings-count]")).toHaveText("2");
  const rows = findingRows(page);
  await expect(rows).toHaveCount(2);
  // The e2e material yields one clickbait and one fear finding, in that order.
  await expect(rows.nth(0)).toContainText("Кликбейт");
  await expect(rows.nth(0)).toContainText("Заголовок");
  await expect(rows.nth(1)).toContainText("Нагнетание страха");
  await expect(rows.nth(1)).toContainText("Текст");
  // KB-025: the standard material's findings are both light (strength 1).
  for (const index of [0, 1]) {
    const badge = rows.nth(index).locator('[data-strength="1"]');
    await expect(badge).toContainText("Лёгкая формулировка");
    await expect(badge).toBeVisible();
  }
}

/** Analyses the standard e2e material and waits for both findings. */
async function analyzeStandardNews(page: Page) {
  await titleField(page).fill(TITLE);
  await bodyField(page).fill(BODY);
  await page.getByRole("button", { name: "Разобрать" }).click();
  await expectFindingsList(page);
}

/*
 * KB-020: the confirmed findings are disclosures, not a wall of quotes. Each
 * row opens on its own, the first one is open after every analysis, and the
 * whole list can be opened or closed from the card header — with the state
 * exposed to assistive technology rather than drawn only with colour.
 */
test.describe("приёмы подачи", () => {
  test("первая находка открыта, остальные свёрнуты и связаны со своими панелями", async ({
    page,
  }) => {
    await page.goto("/");
    await analyzeStandardNews(page);

    const clickbait = findingToggle(page, /Кликбейт/);
    const fear = findingToggle(page, /Нагнетание страха/);
    // Both toggles are real buttons inside headings, so the list is navigable
    // by heading and operable from the keyboard.
    await expect(page.getByRole("heading", { level: 3, name: /Кликбейт/ })).toBeVisible();
    await expect(page.getByRole("heading", { level: 3, name: /Нагнетание страха/ })).toBeVisible();

    await expect(clickbait).toHaveAttribute("aria-expanded", "true");
    await expect(fear).toHaveAttribute("aria-expanded", "false");
    // The first row carries the whole evidence: quote plus reason.
    await expect(clickbaitFinding(page).locator("blockquote")).toContainText(TITLE);
    await expect(clickbaitFinding(page).getByText(EXPLANATION)).toBeVisible();
    // The closed row keeps its quote out of sight.
    await expect(findingRows(page).nth(1).locator("blockquote")).toBeHidden();

    // `aria-controls` points at the region the toggle owns.
    const controls = await clickbait.getAttribute("aria-controls");
    expect(controls).toBeTruthy();
    const panel = page.locator(`[id="${controls}"]`);
    await expect(panel).toHaveAttribute("role", "region");
    const controlId = await clickbait.getAttribute("id");
    expect(controlId).toBeTruthy();
    await expect(panel).toHaveAttribute("aria-labelledby", controlId!);

    // Each technique has its own icon, and the icon is decoration only.
    await expect(findingRows(page).nth(0).locator("svg.tabler-icon-click")).toHaveCount(1);
    await expect(findingRows(page).nth(1).locator("svg.tabler-icon-alert-triangle")).toHaveCount(1);
    await expect(findingRows(page).nth(0).locator('[aria-hidden="true"] svg')).toHaveCount(1);

    await page.screenshot({ path: "test-results/kb-020-findings-wide.png", fullPage: true });
  });

  test("«Развернуть все» раскрывает и снова сворачивает весь список", async ({ page }) => {
    await page.goto("/");
    await analyzeStandardNews(page);

    const expandAll = findingsCard(page).getByRole("button", { name: "Развернуть все" });
    await expandAll.click();
    await expect(findingToggle(page, /Кликбейт/)).toHaveAttribute("aria-expanded", "true");
    await expect(findingToggle(page, /Нагнетание страха/)).toHaveAttribute("aria-expanded", "true");
    await expect(findingRows(page).nth(1).locator("blockquote")).toBeVisible();

    // The label follows the state it would produce next.
    const collapseAll = findingsCard(page).getByRole("button", { name: "Свернуть все" });
    await collapseAll.click();
    await expect(findingToggle(page, /Кликбейт/)).toHaveAttribute("aria-expanded", "false");
    await expect(findingToggle(page, /Нагнетание страха/)).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await expect(page.locator("blockquote", { hasText: TITLE })).toBeHidden();
    await expect(findingsCard(page).getByRole("button", { name: "Развернуть все" })).toBeVisible();

    // A single row has nothing to expand, so the control is not rendered.
    await page.getByRole("button", { name: "Редактировать новость" }).click();
    await titleField(page).fill(`${TITLE} Нейтрально (e2e)`);
    await bodyField(page).fill("Город опубликовал обычный отчёт о ремонте дорог.");
    await page.getByRole("button", { name: "Разобрать" }).click();
    await expect(page.getByText("Приёмы не выявлены")).toBeVisible();
    await expect(findingsCard(page).getByRole("button", { name: /Развернуть все/ })).toHaveCount(0);
    await page.screenshot({ path: "test-results/kb-020-findings-empty.png", fullPage: true });
  });

  test("клавиатура: Enter и Space переключают находку без мыши", async ({ page }) => {
    await page.goto("/");
    await analyzeStandardNews(page);

    const fear = findingToggle(page, /Нагнетание страха/);
    await fear.focus();
    await page.keyboard.press("Enter");
    await expect(fear).toHaveAttribute("aria-expanded", "true");
    await expect(fear).toBeFocused();
    await page.keyboard.press("Space");
    await expect(fear).toHaveAttribute("aria-expanded", "false");
    await expect(fear).toBeFocused();
  });

  test("узкий экран: находки читаются без горизонтальной прокрутки", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/");
    await analyzeStandardNews(page);
    await expect(findingToggle(page, /Кликбейт/)).toHaveAttribute("aria-expanded", "true");
    await expect(clickbaitFinding(page).locator("blockquote")).toBeVisible();
    // The source badge stays on the row instead of pushing it wider.
    await expect(findingRows(page).nth(0)).toContainText("Заголовок");
    // KB-025: the intensity badge is readable text on the narrow row too.
    const strengthBadge = findingRows(page).nth(0).locator('[data-strength="1"]');
    await expect(strengthBadge).toContainText("Лёгкая формулировка");
    await expect(strengthBadge).toBeVisible();
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth).toBeLessThanOrEqual(375);
    await page.screenshot({ path: "test-results/kb-020-findings-375.png", fullPage: true });
  });

  test("тёмная схема: цитата и счётчик берут цвета из темы", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await page.getByRole("button", { name: "Тёмная тема" }).click();
    await analyzeStandardNews(page);

    // Dark pair of the quote wash (`#222f4a`), not the light one.
    await expect(clickbaitFinding(page).locator("blockquote")).toHaveCSS(
      "background-color",
      "rgb(34, 47, 74)",
    );
    // The name follows the scheme bridge instead of the static body ink.
    await expect(findingToggle(page, /Кликбейт/)).toHaveCSS("color", "rgb(217, 224, 239)");
    // KB-025: intensity is text, so it is present in the dark scheme as well.
    await expect(findingRows(page).nth(0).locator('[data-strength="1"]')).toContainText(
      "Лёгкая формулировка",
    );
    await page.screenshot({ path: "test-results/kb-020-findings-wide-dark.png", fullPage: true });
  });

  test("цитаты дословны и без выдуманной подсветки", async ({ page }) => {
    await page.goto("/");
    const pending = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/analyze",
    );
    await analyzeStandardNews(page);
    const payload = (await (await pending).json()) as {
      findings: { type: string; quote: string }[];
    };

    // The API says nothing about which words to highlight, so the card must
    // not invent any markup: the quote is rendered as plain text.
    await expect(findingsCard(page).locator("mark")).toHaveCount(0);
    const quotes = await findingRows(page).evaluateAll((rows) =>
      rows.map((row) => row.querySelector("blockquote")?.textContent ?? null),
    );
    expect(payload.findings.map((finding) => finding.quote)).toEqual(
      quotes.filter((quote) => quote !== null),
    );
  });

  test("новый разбор снова открывает только первую находку", async ({ page }) => {
    await page.goto("/");
    await analyzeStandardNews(page);
    await findingsCard(page).getByRole("button", { name: "Развернуть все" }).click();
    await expect(findingToggle(page, /Нагнетание страха/)).toHaveAttribute("aria-expanded", "true");

    // A withheld result with findings keeps the card, and the accordion starts
    // over: the open rows belong to the material that was read.
    await page.getByRole("button", { name: "Редактировать новость" }).click();
    await titleField(page).fill(`${TITLE} Расхождение (e2e)`);
    await bodyField(page).fill(BODY);
    await page.getByRole("button", { name: "Разобрать" }).click();
    await expect(page.getByText(/независимые оценки расходятся/)).toBeVisible();
    await expectFindingsList(page);
    await expect(findingToggle(page, /Кликбейт/)).toHaveAttribute("aria-expanded", "true");
    await expect(findingToggle(page, /Нагнетание страха/)).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  test("все шесть приёмов и повторный приём — отдельные строки", async ({ page }) => {
    // Seven findings: one per rubric technique plus a second clickbait. The
    // labels come from the rubric, so a renamed technique cannot drift.
    const mocked = [
      { type: "clickbait", source: "title", quote: "ШОК: цены рухнули", strength: 1 },
      { type: "fear", source: "body", quote: "срочно бегите покупать", strength: 2 },
      { type: "labels", source: "body", quote: "эти бездельники из мэрии", strength: 1 },
      { type: "conspiracy", source: "body", quote: "все всё знали, но молчали", strength: 2 },
      { type: "false_dilemma", source: "body", quote: "или с нами, или против нас", strength: 1 },
      { type: "anonymous_experts", source: "body", quote: "эксперты утверждают", strength: 2 },
      { type: "clickbait", source: "body", quote: "то, о чём молчат", strength: 2 },
    ] as const;
    await page.route("**/api/analyze", async (route) => {
      await route.fulfill({
        status: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          status: "rated",
          level: "medium",
          classifier: { model: "jev-1.14", fallback: false },
          reason: null,
          metrics: { score: 1.5, confidence: 0.8, distribution: [0.05, 0.2, 0.6, 0.15] },
          findings: mocked.map((finding) => ({ ...finding, explanation: "Пояснение приёма." })),
          rejectedFindings: [],
        }),
      });
    });

    await page.goto("/");
    await titleField(page).fill(TITLE);
    await bodyField(page).fill(BODY);
    await page.getByRole("button", { name: "Разобрать" }).click();

    const rows = findingRows(page);
    await expect(rows).toHaveCount(7);
    await expect(findingsCard(page).locator("[data-findings-count]")).toHaveText("7");
    await expect(rows.nth(0)).toContainText("Кликбейт");
    for (const [index, label] of [
      "Нагнетание страха",
      "Навешивание ярлыков",
      "Намёк на заговор без обоснования",
      "Ложная дилемма",
      "Ссылка на неназванных экспертов",
    ].entries()) {
      await expect(rows.nth(index + 1)).toContainText(label);
    }
    // The repeat of a technique is its own row, not a counter on the first one.
    await expect(rows.nth(6)).toContainText("Кликбейт");
    await expect(rows.nth(6)).toContainText("Текст");
    // KB-025: the two clickbait rows differ by intensity text, not only colour.
    await expect(rows.nth(0).locator('[data-strength="1"]')).toContainText("Лёгкая формулировка");
    await expect(rows.nth(6).locator('[data-strength="2"]')).toContainText("Выраженный приём");
    await expect(rows.nth(1).locator('[data-strength="2"]')).toContainText("Выраженный приём");
    await expect(rows.nth(2).locator('[data-strength="1"]')).toContainText("Лёгкая формулировка");
    // Every technique carries its own icon: the row tile, not the quote mark.
    for (const [index, icon] of [
      "click",
      "alert-triangle",
      "tag",
      "eye-off",
      "scale",
      "user-question",
      "click",
    ].entries()) {
      await expect(rows.nth(index).locator(`svg.tabler-icon-${icon}`)).toHaveCount(1);
    }

    await findingsCard(page).getByRole("button", { name: "Развернуть все" }).click();
    for (const index of [0, 3, 6]) {
      await expect(rows.nth(index).locator("blockquote")).toBeVisible();
    }
    await page.screenshot({ path: "test-results/kb-020-findings-expanded.png", fullPage: true });
  });

  // KB-025: a single strong finding end-to-end — the real Jev adapter over
  // the substituted transport agrees at level 2, and the row says «Выраженный
  // приём» in text next to the source badge.
  test("сильная находка: уровень умеренный и бейдж интенсивности 2", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await titleField(page).fill(`${TITLE} Сильная находка (e2e)`);
    await bodyField(page).fill(BODY);
    await page.getByRole("button", { name: "Разобрать" }).click();

    await expect(levelVerdict(page)).toHaveText("Умеренная");
    await expect(page.getByText("Модель: jev-1.14")).toBeVisible();
    await expect(findingsCard(page).locator("[data-findings-count]")).toHaveText("1");
    const row = findingRows(page).nth(0);
    await expect(row).toContainText("Нагнетание страха");
    await expect(row).toContainText("Текст");
    const badge = row.locator('[data-strength="2"]');
    await expect(badge).toContainText("Выраженный приём");
    await expect(badge).toBeVisible();
    await expect(row.locator('[data-strength="1"]')).toHaveCount(0);
    await page.screenshot({ path: "test-results/kb-025-strong-finding.png", fullPage: true });
  });

  test("сильная находка на узком экране: бейдж виден, прокрутки нет", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/");
    await titleField(page).fill(`${TITLE} Сильная находка (e2e)`);
    await bodyField(page).fill(BODY);
    await page.getByRole("button", { name: "Разобрать" }).click();

    await expect(levelVerdict(page)).toBeVisible();
    const badge = findingRows(page).nth(0).locator('[data-strength="2"]');
    await expect(badge).toContainText("Выраженный приём");
    await expect(badge).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      375,
    );
  });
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
