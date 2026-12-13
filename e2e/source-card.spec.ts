import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * KB-018: after a successful analysis the form folds into the prototype's source
 * card; the pencil unfolds it again with the assessed material and keeps the
 * result underneath as «Предыдущий разбор»; «Отмена» folds it back without a
 * single request. The deterministic models of `apps/api/test/e2e-server.ts`
 * answer the ordinary material through the real Jev adapter, so every analysis
 * here is a real `POST /api/analyze` round trip.
 */

const TITLE = "ШОК: цены рухнули";
const BODY = "Цены рухнули на один процент. Власти сказали: срочно бегите покупать запасы.";
const NEUTRAL_TITLE = "Нейтрально (e2e): отчёт о ремонте дорог";
const NEUTRAL_BODY = "Город опубликовал обычный отчёт о ремонте дорог.";

/** Longer than any preview: the cut must happen in CSS, never in the data. */
const LONG_BODY = `${BODY} `.repeat(50).trim();

function titleField(page: Page) {
  return page.getByLabel("Заголовок", { exact: true });
}

function bodyField(page: Page) {
  return page.getByLabel("Текст новости", { exact: true });
}

function submitButton(page: Page) {
  return page.getByRole("button", { name: "Разобрать" });
}

function editButton(page: Page) {
  return page.getByRole("button", { name: "Редактировать новость" });
}

/** Matches «Показать текст новости» and «Свернуть текст новости» alike. */
function expandButton(page: Page) {
  return page.getByRole("button", { name: /текст новости/ });
}

/** The source card is a labelled region, whatever its text looks like. */
function sourceCard(page: Page) {
  return page.getByRole("region", { name: "Исходная новость" });
}

function previousResultHeading(page: Page) {
  return page.getByRole("heading", { name: "Предыдущий разбор" });
}

/** KB-026: the page heading follows the form state, as in the prototype. */
const NEW_HEADING = "Новый разбор";
const EDIT_HEADING = "Редактирование новости";
const RESULT_HEADING = "Разбор новости";

function pageHeading(page: Page, name: string) {
  return page.getByRole("heading", { name, level: 1 });
}

/** Exactly one h1 in main, and it is the one the current state asks for. */
async function expectSinglePageHeading(page: Page, name: string) {
  await expect(pageHeading(page, name)).toBeVisible();
  await expect(page.locator("main h1")).toHaveCount(1);
  await expect(page.locator("main h1")).toHaveText(name);
}

/** Counts the real analyses the browser sends, so "no request" can be proven. */
function countAnalyzePosts(page: Page) {
  const counter = { posts: 0 };
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/analyze" && request.method() === "POST") {
      counter.posts += 1;
    }
  });
  return counter;
}

/** Fills the form, submits it and waits for the analysis to be rendered. */
async function analyze(page: Page, title: string, body: string) {
  if (title) await titleField(page).fill(title);
  if (body) await bodyField(page).fill(body);
  const response = page.waitForResponse(
    (received) =>
      new URL(received.url()).pathname === "/api/analyze" && received.request().method() === "POST",
  );
  await submitButton(page).click();
  expect((await response).status()).toBe(200);
  await expect(page.locator(".result")).toBeVisible();
}

/** Geometry and CSS of the preview: the card cuts it by style, not by content. */
function previewMetrics(preview: Locator) {
  return preview.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      whiteSpace: style.whiteSpace,
      textOverflow: style.textOverflow,
      overflow: style.overflow,
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      height: element.getBoundingClientRect().height,
      text: element.textContent,
    };
  });
}

/** Geometry and typography the prototype pins to literal pixels. */
function cardStyle(locator: Locator) {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      padding: style.padding,
      gap: style.gap,
      marginBottom: style.marginBottom,
      alignItems: style.alignItems,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      borderRadius: style.borderRadius,
    };
  });
}

/** Every colour the card paints, read from the live computed styles. */
function schemeColors(card: Locator) {
  return card.evaluate((element) => {
    const headingElement = element.querySelector("h2")!;
    const previewElement = element.querySelector("p")!;
    const pencilElement = element.querySelector("button")!;
    const tileElement = element.firstElementChild as Element;
    const icon = pencilElement.querySelector("svg")!;
    return {
      cardBackground: getComputedStyle(element).backgroundColor,
      cardColor: getComputedStyle(element).color,
      heading: getComputedStyle(headingElement).color,
      preview: getComputedStyle(previewElement).color,
      pencilBackground: getComputedStyle(pencilElement).backgroundColor,
      pencilBorder: getComputedStyle(pencilElement).borderTopColor,
      pencilBorderWidth: getComputedStyle(pencilElement).borderTopWidth,
      icon: getComputedStyle(icon).color,
      tileBackground: getComputedStyle(tileElement).backgroundColor,
      tileColor: getComputedStyle(tileElement).color,
    };
  });
}

test.describe("заголовок страницы по состояниям формы (KB-026)", () => {
  test("полный цикл: Новый разбор → Разбор новости → Редактирование → обратно", async ({
    page,
  }) => {
    const posts = countAnalyzePosts(page);
    await page.goto("/");

    // Fresh form: one h1, the prototype's form title; no result heading anywhere.
    await expectSinglePageHeading(page, NEW_HEADING);
    await expect(pageHeading(page, RESULT_HEADING)).toHaveCount(0);
    await expect(pageHeading(page, EDIT_HEADING)).toHaveCount(0);
    await expect(pageHeading(page, "Оценка подачи новости")).toHaveCount(0);
    // The lead paragraph stays with the form.
    await expect(page.locator(".lead")).toBeVisible();

    await analyze(page, TITLE, BODY);
    expect(posts.posts).toBe(1);

    // After one successful analysis the form folds and only the result title is left;
    // the lead paragraph does not hang over the result.
    await expectSinglePageHeading(page, RESULT_HEADING);
    await expect(pageHeading(page, NEW_HEADING)).toHaveCount(0);
    await expect(page.locator(".lead")).toHaveCount(0);
    await expect(sourceCard(page)).toBeVisible();
    // The result-title air is the prototype's `.page-title` step below the heading.
    await expect(pageHeading(page, RESULT_HEADING)).toHaveCSS("margin-bottom", "22px");
    const headingBox = await pageHeading(page, RESULT_HEADING).boundingBox();
    const cardBox = await sourceCard(page).boundingBox();
    expect(headingBox && cardBox).toBeTruthy();
    expect(Math.round(cardBox!.y - (headingBox!.y + headingBox!.height))).toBe(22);

    // The pencil swaps back to the editing title, the previous analysis below.
    await editButton(page).click();
    await expectSinglePageHeading(page, EDIT_HEADING);
    await expect(pageHeading(page, RESULT_HEADING)).toHaveCount(0);
    await expect(previousResultHeading(page)).toBeVisible();
    expect(posts.posts).toBe(1);

    // «Отмена» folds back to the result title without a new POST.
    await page.getByRole("button", { name: "Отмена", exact: true }).click();
    await expectSinglePageHeading(page, RESULT_HEADING);
    await expect(pageHeading(page, EDIT_HEADING)).toHaveCount(0);
    expect(posts.posts).toBe(1);

    // A second editing round that succeeds lands on the result title again.
    await editButton(page).click();
    await expectSinglePageHeading(page, EDIT_HEADING);
    await analyze(page, NEUTRAL_TITLE, NEUTRAL_BODY);
    expect(posts.posts).toBe(2);
    await expectSinglePageHeading(page, RESULT_HEADING);
    await expect(sourceCard(page).getByRole("heading", { name: NEUTRAL_TITLE })).toBeVisible();
  });

  test("очистка целой формы на свежей форме заголовок не переключает", async ({ page }) => {
    await page.goto("/");
    await titleField(page).fill(TITLE);
    await bodyField(page).fill(BODY);

    const dialog = page.getByRole("dialog");
    await page.getByRole("button", { name: "Очистить форму", exact: true }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Очистить", exact: true }).click();
    await expect(dialog).toBeHidden();

    await expectSinglePageHeading(page, NEW_HEADING);
    await expect(pageHeading(page, RESULT_HEADING)).toHaveCount(0);
    await expect(titleField(page)).toHaveValue("");
    await expect(bodyField(page)).toHaveValue("");
  });

  test("очистка внутри редактора сохраняет заголовок редактирования и предыдущий разбор", async ({
    page,
  }) => {
    await page.goto("/");
    await analyze(page, TITLE, BODY);
    await editButton(page).click();
    await expectSinglePageHeading(page, EDIT_HEADING);

    const dialog = page.getByRole("dialog");
    await page.getByRole("button", { name: "Очистить форму", exact: true }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Очистить", exact: true }).click();
    await expect(dialog).toBeHidden();

    await expectSinglePageHeading(page, EDIT_HEADING);
    await expect(pageHeading(page, RESULT_HEADING)).toHaveCount(0);
    await expect(titleField(page)).toHaveValue("");
    await expect(bodyField(page)).toHaveValue("");
    await expect(previousResultHeading(page)).toBeVisible();
    await expect(page.locator(".result")).toBeVisible();
  });

  test("узкий viewport: текущий заголовок виден без горизонтальной прокрутки", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/");
    await expectSinglePageHeading(page, NEW_HEADING);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      375,
    );

    await analyze(page, TITLE, BODY);
    await expectSinglePageHeading(page, RESULT_HEADING);
    await expect(pageHeading(page, RESULT_HEADING)).toHaveCSS("margin-bottom", "16px");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      375,
    );

    await editButton(page).click();
    await expectSinglePageHeading(page, EDIT_HEADING);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      375,
    );
  });
});

test.describe("карточка исходной новости", () => {
  test("после успешного разбора форма сворачивается в карточку с результатом под ней", async ({
    page,
  }) => {
    const posts = countAnalyzePosts(page);
    const leaks: string[] = [];
    page.on("console", (message) => leaks.push(message.text()));
    page.on("pageerror", (error) => leaks.push(error.message));

    await page.goto("/");
    await expect(sourceCard(page)).toHaveCount(0);
    await analyze(page, TITLE, BODY);

    const card = sourceCard(page);
    await expect(card).toBeVisible();
    await expect(card.getByRole("heading", { name: TITLE })).toBeVisible();
    const preview = card.locator("p");
    await expect(preview).toHaveText(BODY);
    await expect(editButton(page)).toBeVisible();
    await expect(expandButton(page)).toHaveAttribute("aria-expanded", "false");
    // Document tile, pencil and chevron: the card's three icons on a wide screen.
    await expect(card.locator("svg:visible")).toHaveCount(3);

    // The form is unmounted, not hidden: no orphaned field, submit or clear button.
    await expect(submitButton(page)).toHaveCount(0);
    await expect(titleField(page)).toHaveCount(0);
    await expect(bodyField(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Очистить форму" })).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // The result of that same analysis is rendered under the card.
    const cardBox = await card.boundingBox();
    const resultBox = await page.locator(".result").boundingBox();
    expect(cardBox && resultBox).toBeTruthy();
    expect(cardBox!.y + cardBox!.height).toBeLessThanOrEqual(resultBox!.y + 1);
    await expect(page.getByRole("heading", { name: "Предыдущий разбор" })).toHaveCount(0);

    // Folding is a browser-side operation: exactly one analysis was sent, and the
    // material never reaches storage, the console or the page errors.
    expect(posts.posts).toBe(1);
    const storage = await page.evaluate(() =>
      JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
    );
    for (const channel of [storage, leaks.join("\n")]) {
      expect(channel).not.toContain(TITLE);
      expect(channel).not.toContain(BODY);
    }
  });

  test("новость без заголовка: карточка показывает только текст", async ({ page }) => {
    await page.goto("/");
    await analyze(page, "", BODY);

    const card = sourceCard(page);
    await expect(card).toBeVisible();
    await expect(card.getByRole("heading")).toHaveCount(0);
    await expect(card.locator("p")).toHaveText(BODY);
    // There is still text to expand, so the toggle exists.
    await expect(expandButton(page)).toBeVisible();
    await expect(editButton(page)).toBeVisible();
  });

  test("новость без текста: карточка показывает только заголовок", async ({ page }) => {
    await page.goto("/");
    await analyze(page, TITLE, "");

    const card = sourceCard(page);
    await expect(card).toBeVisible();
    await expect(card.getByRole("heading", { name: TITLE })).toBeVisible();
    // Nothing to preview and nothing to expand: both are absent, not empty.
    await expect(card.locator("p")).toHaveCount(0);
    await expect(expandButton(page)).toHaveCount(0);
    await expect(editButton(page)).toBeVisible();
  });

  test("длинный текст обрезан в превью и целиком раскрывается на месте", async ({ page }) => {
    await page.goto("/");
    await analyze(page, TITLE, LONG_BODY);

    const card = sourceCard(page);
    const preview = card.locator("p");
    const expand = expandButton(page);
    const collapsed = await previewMetrics(preview);
    // Cut by CSS only: one line with an ellipsis, the whole text still in the DOM.
    expect(collapsed.whiteSpace).toBe("nowrap");
    expect(collapsed.textOverflow).toBe("ellipsis");
    expect(collapsed.scrollWidth).toBeGreaterThan(collapsed.clientWidth);
    expect(collapsed.height).toBeLessThan(40);
    expect(collapsed.text).toBe(LONG_BODY);
    await expect(expand).toHaveAttribute("aria-expanded", "false");
    await expect(expand).toHaveAccessibleName("Показать текст новости");

    await expand.click();
    await expect(expand).toHaveAttribute("aria-expanded", "true");
    await expect(expand).toHaveAccessibleName("Свернуть текст новости");
    const expanded = await previewMetrics(preview);
    expect(expanded.whiteSpace).toBe("pre-wrap");
    expect(expanded.height).toBeGreaterThan(collapsed.height + 20);
    expect(expanded.scrollWidth).toBeLessThanOrEqual(expanded.clientWidth);
    // Expanding rewrites nothing: the very same characters come back.
    expect(expanded.text).toBe(LONG_BODY);

    await expand.click();
    await expect(expand).toHaveAttribute("aria-expanded", "false");
    expect((await previewMetrics(preview)).height).toBeLessThan(40);
  });

  test("карандаш возвращает форму с исходным содержимым и «Предыдущим разбором»", async ({
    page,
  }) => {
    const posts = countAnalyzePosts(page);
    await page.goto("/");
    await analyze(page, TITLE, BODY);
    expect(posts.posts).toBe(1);

    await editButton(page).click();

    await expect(sourceCard(page)).toHaveCount(0);
    await expect(titleField(page)).toHaveValue(TITLE);
    await expect(bodyField(page)).toHaveValue(BODY);
    // The editor opens on the first field, ready to be rewritten.
    await expect(titleField(page)).toBeFocused();
    await expect(submitButton(page)).toBeEnabled();
    // The analysis of the material being edited stays visible, now titled.
    const heading = previousResultHeading(page);
    await expect(heading).toBeVisible();
    await expect(page.locator("blockquote", { hasText: TITLE })).toBeVisible();
    const headingBox = await heading.boundingBox();
    const resultBox = await page.locator(".result").boundingBox();
    expect(headingBox!.y + headingBox!.height).toBeLessThanOrEqual(resultBox!.y + 1);
    // Opening the editor is not a new analysis.
    expect(posts.posts).toBe(1);
  });

  test("«Отмена» возвращает карточку и результат без обращения к серверу", async ({ page }) => {
    const posts = countAnalyzePosts(page);
    await page.goto("/");
    await analyze(page, TITLE, BODY);

    await editButton(page).click();
    await titleField(page).fill("Черновик, который не должен попасть в карточку");
    await bodyField(page).fill("Черновик текста новости.");
    const cancel = page.getByRole("button", { name: "Отмена", exact: true });
    await expect(cancel).toBeVisible();
    await cancel.click();

    const card = sourceCard(page);
    await expect(card).toBeVisible();
    await expect(card.getByRole("heading", { name: TITLE })).toBeVisible();
    await expect(card.locator("p")).toHaveText(BODY);
    await expect(page.locator("blockquote", { hasText: TITLE })).toBeVisible();
    await expect(previousResultHeading(page)).toHaveCount(0);
    await expect(submitButton(page)).toHaveCount(0);
    // The focus comes back to the affordance that leads into the editor.
    await expect(editButton(page)).toBeFocused();
    // Nothing was sent: cancelling is a local fold, not a new analysis.
    expect(posts.posts).toBe(1);

    // The cancelled drafts are gone: the editor reopens on the assessed material.
    await editButton(page).click();
    await expect(titleField(page)).toHaveValue(TITLE);
    await expect(bodyField(page)).toHaveValue(BODY);
  });

  test("Escape в редакторе работает как «Отмена»", async ({ page }) => {
    const posts = countAnalyzePosts(page);
    await page.goto("/");
    await analyze(page, TITLE, BODY);

    await editButton(page).click();
    await bodyField(page).fill("Другой текст новости.");
    await page.keyboard.press("Escape");

    await expect(sourceCard(page)).toBeVisible();
    await expect(sourceCard(page).locator("p")).toHaveText(BODY);
    await expect(page.locator("blockquote", { hasText: TITLE })).toBeVisible();
    await expect(previousResultHeading(page)).toHaveCount(0);
    await expect(editButton(page)).toBeFocused();
    expect(posts.posts).toBe(1);
  });

  test("повторный разбор из редактора обновляет карточку и результат", async ({ page }) => {
    const posts = countAnalyzePosts(page);
    await page.goto("/");
    await analyze(page, TITLE, BODY);

    // Expand the preview: the next material must start collapsed again.
    await expandButton(page).click();
    await expect(expandButton(page)).toHaveAttribute("aria-expanded", "true");

    await editButton(page).click();
    await analyze(page, NEUTRAL_TITLE, NEUTRAL_BODY);

    expect(posts.posts).toBe(2);
    const card = sourceCard(page);
    await expect(card.getByRole("heading", { name: NEUTRAL_TITLE })).toBeVisible();
    await expect(card.locator("p")).toHaveText(NEUTRAL_BODY);
    await expect(card.getByRole("heading", { name: TITLE })).toHaveCount(0);
    // Both the card and the result follow the new analysis.
    await expect(page.locator('[data-card="meter"] [data-gauge="verdict"]')).toHaveText(
      "Не выявлена",
    );
    await expect(page.locator("blockquote", { hasText: TITLE })).toHaveCount(0);
    await expect(previousResultHeading(page)).toHaveCount(0);
    await expect(submitButton(page)).toHaveCount(0);
    // A fresh card is collapsed: the expanded state belonged to the old material.
    await expect(expandButton(page)).toHaveAttribute("aria-expanded", "false");
  });

  test("неудачный повторный разбор сохраняет «Предыдущий разбор»", async ({ page }) => {
    await page.goto("/");
    await analyze(page, TITLE, BODY);

    await editButton(page).click();
    await page.route("**/api/analyze", (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ code: "internal-error", message: "Модель недоступна." }),
      }),
    );
    await titleField(page).fill(`${TITLE} и ещё кое-что`);
    await submitButton(page).click();

    // The editor keeps the typed text, the failure is announced above the form,
    // and the previous analysis is still there to compare against.
    // KB-026: the failed resubmission does not switch the page heading back.
    await expectSinglePageHeading(page, EDIT_HEADING);
    await expect(pageHeading(page, RESULT_HEADING)).toHaveCount(0);
    await expect(page.locator("[data-tone]")).toContainText("Модель недоступна.");
    await expect(titleField(page)).toHaveValue(`${TITLE} и ещё кое-что`);
    await expect(previousResultHeading(page)).toBeVisible();
    await expect(page.locator("blockquote", { hasText: TITLE })).toBeVisible();
    await expect(sourceCard(page)).toHaveCount(0);
    await expect(submitButton(page)).toBeEnabled();

    // «Отмена» from the failed attempt still restores the card and its result.
    await page.getByRole("button", { name: "Отмена", exact: true }).click();
    await expect(sourceCard(page).getByRole("heading", { name: TITLE })).toBeVisible();
    await expect(sourceCard(page).locator("p")).toHaveText(BODY);
    await expect(page.locator("[data-tone]")).toHaveCount(0);
  });

  test("мобильный viewport: карточка без горизонтальной прокрутки", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/");
    await analyze(page, TITLE, LONG_BODY);

    const card = sourceCard(page);
    await expect(card).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      375,
    );
    // Narrow cards stack their two buttons and drop the decorative document tile.
    const editBox = await editButton(page).boundingBox();
    const expandBox = await expandButton(page).boundingBox();
    expect(editBox && expandBox).toBeTruthy();
    expect(Math.abs(editBox!.x - expandBox!.x)).toBeLessThan(2);
    expect(expandBox!.y).toBeGreaterThan(editBox!.y);
    await expect(card.locator("svg:visible")).toHaveCount(2);
    // The expand toggle still fits the narrow card.
    await expandButton(page).click();
    await expect(expandButton(page)).toHaveAttribute("aria-expanded", "true");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      375,
    );
  });

  test("карточка берёт размеры и отступы из прототипа", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await analyze(page, TITLE, BODY);

    const card = sourceCard(page);

    const box = await cardStyle(card);
    expect(box.padding).toBe("22px 26px");
    expect(box.gap).toBe("18px");
    expect(box.marginBottom).toBe("22px");
    expect(box.alignItems).toBe("center");

    // The document tile is 48×52 with the prototype's 13px radius.
    const tile = card.locator("div").first();
    const tileBox = await tile.boundingBox();
    expect(Math.round(tileBox!.width)).toBe(48);
    expect(Math.round(tileBox!.height)).toBe(52);
    expect((await cardStyle(tile)).borderRadius).toBe("13px");

    const heading = await cardStyle(card.getByRole("heading", { name: TITLE }));
    expect(heading.fontSize).toBe("17px");
    expect(heading.fontWeight).toBe("620");
    expect((await cardStyle(card.locator("p"))).fontSize).toBe("14px");
    expect((await cardStyle(editButton(page))).borderRadius).toBe("10px");
    for (const button of [editButton(page), expandButton(page)]) {
      const buttonBox = await button.boundingBox();
      expect(Math.round(buttonBox!.width)).toBe(36);
      expect(Math.round(buttonBox!.height)).toBe(36);
    }

    // Expanded: the row aligns to the top so the text can grow downwards.
    // (Chrome normalises `flex-start` to the newer `flow-start` keyword.)
    await expandButton(page).click();
    expect((await cardStyle(card)).alignItems).toBe("flow-start");

    // Narrow: 15px padding, stacked 32×32 buttons, smaller heading, no tile.
    await page.setViewportSize({ width: 375, height: 900 });
    const narrow = await cardStyle(card);
    expect(narrow.padding).toBe("15px");
    expect(narrow.marginBottom).toBe("14px");
    expect((await cardStyle(card.getByRole("heading", { name: TITLE }))).fontSize).toBe("15px");
    for (const button of [editButton(page), expandButton(page)]) {
      const buttonBox = await button.boundingBox();
      expect(Math.round(buttonBox!.width)).toBe(32);
      expect(Math.round(buttonBox!.height)).toBe(32);
    }
    await expect(tile).toBeHidden();
  });

  test("цвета карточки следуют схеме и остаются читаемыми", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await analyze(page, TITLE, BODY);

    const card = sourceCard(page);
    const heading = card.getByRole("heading", { name: TITLE });
    const preview = card.locator("p");
    const pencil = editButton(page);

    const light = await schemeColors(card);
    // The text never dissolves into the surface it sits on.
    expect(light.heading).not.toBe(light.cardBackground);
    // The headline is the page's ink, inherited the way the prototype inherits it
    // (`body { color: var(--ink) }`, nothing on `.source-copy h2`).
    expect(light.heading).toBe(light.cardColor);
    // …while the preview steps down to the secondary tone.
    expect(light.preview).not.toBe(light.cardBackground);
    expect(light.preview).not.toBe(light.heading);
    // The tile is a tinted plate with an accent icon, not an invisible box.
    expect(light.tileBackground).not.toBe(light.cardBackground);
    expect(light.tileColor).not.toBe(light.tileBackground);
    // The tools sit in the dimmed tone without losing their own surface.
    expect(light.icon).toBe(light.preview);
    expect(light.icon).not.toBe(light.cardBackground);
    // The tool is a hairline-outlined plate: its border, not its fill, sets it
    // apart from the card surface.
    expect(light.pencilBorderWidth).toBe("1px");
    expect(light.pencilBorder).not.toBe(light.pencilBackground);

    // Hover paints the icon with the accent, as in the prototype. The colour is
    // transitioned, so the change is polled rather than read once.
    await pencil.hover();
    const iconColor = () => pencil.locator("svg").evaluate((svg) => getComputedStyle(svg).color);
    await expect.poll(iconColor).not.toBe(light.icon);
    // The hover accent is the same one the document tile uses.
    await expect.poll(iconColor).toBe(light.tileColor);
    await page.mouse.move(0, 0);
    await expect.poll(iconColor).toBe(light.icon);

    // The dark scheme repaints every one of those surfaces and colours.
    await page.getByRole("button", { name: "Тёмная тема" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-mantine-color-scheme", "dark");
    await expect(heading).toBeVisible();
    await expect(preview).toBeVisible();
    const dark = await schemeColors(card);
    expect(dark.cardBackground).not.toBe(light.cardBackground);
    expect(dark.heading).not.toBe(light.heading);
    expect(dark.heading).not.toBe(dark.cardBackground);
    expect(dark.preview).not.toBe(dark.cardBackground);
    expect(dark.icon).toBe(dark.preview);
    expect(dark.icon).not.toBe(dark.cardBackground);
    expect(dark.tileBackground).not.toBe(dark.cardBackground);
    expect(dark.tileColor).not.toBe(dark.tileBackground);
    expect(dark.pencilBorderWidth).toBe("1px");
    expect(dark.pencilBorder).not.toBe(dark.pencilBackground);
    expect(dark.pencilBorder).not.toBe(dark.cardBackground);

    // The expanded preview steps up from the dimmed tone to the body tone of the
    // page (`--text` in the prototype: `.source.expanded p { color: var(--text) }`),
    // which stays readable on the card in the dark scheme.
    await expandButton(page).click();
    const expanded = await preview.evaluate((element) => getComputedStyle(element).color);
    expect(expanded).not.toBe(dark.preview);
    expect(expanded).not.toBe(dark.cardBackground);
    expect(expanded).not.toBe(dark.heading);
  });
});
