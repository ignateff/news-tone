import { expect, test, type Page } from "@playwright/test";

const TITLE = "ШОК: цены рухнули";
const BODY = "Цены рухнули на один процент. Власти сказали: срочно бегите покупать запасы.";

/** The dial is decorative; every fact it draws also has to exist as text. */
function dial(page: Page) {
  return page.locator('[data-gauge="dial"]');
}
function meter(page: Page) {
  return page.locator('section.result [data-card="meter"]');
}
function findings(page: Page) {
  return page.locator('section.result [data-card="findings"]');
}

async function analyze(page: Page, title: string, body: string) {
  const submit = page.getByRole("button", { name: "Разобрать" });
  // KB-018 folds the form into the source card after a success, so a second
  // analysis on the same page starts at the pencil.
  const edit = page.getByRole("button", { name: "Редактировать новость" });
  if (await edit.isVisible()) await edit.click();
  await page.getByLabel("Заголовок", { exact: true }).fill(title);
  await page.getByLabel("Текст новости", { exact: true }).fill(body);
  await submit.click();
}

const LEVELS = ["none", "low", "medium", "high"] as const;

test.describe("индикатор желтизны", () => {
  test("основная модель: стрелка, деления и проценты уровней (wide)", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await analyze(page, TITLE, BODY);

    const card = meter(page);
    await expect(card).toContainText("Уровень желтизны");
    // The drawing is replaced for assistive tech …
    await expect(dial(page)).toHaveAttribute("aria-hidden", "true");
    // … while the score and the verdict stay ordinary text.
    await expect(card.locator('[data-gauge="score"]')).toHaveText("70");
    await expect(card.locator('[data-gauge="verdict"]')).toHaveText("Умеренная");

    // Deciations and the marker exist only when the metric exists.
    await expect(card.locator('[data-gauge="ticks"] path')).toHaveCount(41);
    await expect(card.locator('[data-gauge="marker"]')).toHaveCount(1);

    // Shares of the four levels, straight from `metrics.distribution`.
    const legend = card.locator("[data-legend]");
    await expect(legend).toHaveAttribute("aria-label", "Вероятности уровней");
    await expect(legend.locator("li")).toHaveCount(4);
    for (const [index, id] of LEVELS.entries()) {
      await expect(legend.locator(`[data-legend-item="${id}"]`)).toBeVisible();
      await expect(legend.locator(`[data-legend-percent="${id}"]`)).toHaveText(
        `${[5, 15, 70, 10][index]}%`,
      );
    }
    // The published level is the only highlighted row and the only coloured
    // segment besides the marker.
    await expect(legend.locator('[data-active="true"]')).toHaveCount(1);
    await expect(legend.locator('[data-legend-item="medium"]')).toHaveAttribute(
      "data-active",
      "true",
    );
    await expect(card.locator('[data-gauge="segment"][data-active="true"]')).toHaveAttribute(
      "data-level",
      "medium",
    );

    // Provenance: confidence of the primary model and the model itself.
    await expect(card.getByText("Уверенность Jev")).toBeVisible();
    await expect(card.locator('[data-meta="confidence"]')).toContainText("90%");
    await expect(card.locator('[data-meta="model"]')).toHaveText("Модель: jev-1.14");
    await expect(card.getByText("Резервная модель", { exact: true })).toHaveCount(0);

    // The dial uses the theme's level colour, not a hard-coded hex.
    await expect(card.locator('[data-gauge="segment"][data-level="medium"]')).toHaveCSS(
      "stroke",
      "rgb(255, 146, 60)",
    );

    // Two columns: the gauge card is the narrow left one, the findings take
    // the wider right one, and the dial itself does not stretch with it.
    const cardBox = await card.boundingBox();
    const findingsBox = await findings(page).boundingBox();
    expect(cardBox).not.toBeNull();
    expect(findingsBox).not.toBeNull();
    expect(cardBox!.x + cardBox!.width).toBeLessThanOrEqual(findingsBox!.x);
    expect(cardBox!.width).toBeLessThan(findingsBox!.width);
    const dialBox = await dial(page).boundingBox();
    expect(dialBox).not.toBeNull();
    expect(dialBox!.width).toBeLessThanOrEqual(317);
    // The score is drawn inside the arc, not next to it.
    const scoreBox = await card.locator('[data-gauge="score"]').boundingBox();
    const centre = dialBox!.x + dialBox!.width / 2;
    expect(Math.abs(scoreBox!.x + scoreBox!.width / 2 - centre)).toBeLessThan(2);

    // The card follows the reader while the findings scroll.
    await expect(card).toHaveCSS("position", "sticky");

    await page.screenshot({ path: "test-results/kb-019-primary-wide.png", fullPage: true });
  });

  test("резервная модель: уровень без делений, стрелки и процентов (wide)", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await analyze(page, `${TITLE} Резерв (e2e)`, BODY);

    const card = meter(page);
    await expect(card.locator('[data-gauge="verdict"]')).toHaveText("Умеренная");
    // No metrics, so no number, no ticks and no marker — not a zeroed dial.
    await expect(card.locator('[data-gauge="score"]')).toHaveCount(0);
    await expect(card.locator('[data-gauge="ticks"]')).toHaveCount(0);
    await expect(card.locator('[data-gauge="marker"]')).toHaveCount(0);
    await expect(card.locator('[data-gauge="segment"]')).toHaveCount(4);

    // The legend degrades to bare level names: there are no shares to print.
    const legend = card.locator("[data-legend]");
    await expect(legend).toHaveAttribute("aria-label", "Уровни желтизны");
    await expect(legend.locator("li")).toHaveCount(4);
    await expect(legend.locator("[data-legend-percent]")).toHaveCount(0);

    await expect(card.getByText("Резервная модель", { exact: true })).toBeVisible();
    await expect(card.locator('[data-meta="model"]')).toHaveText("Модель: qwen3.8-flash");
    await expect(card.locator('[data-meta="confidence"]')).toHaveCount(0);

    await page.screenshot({ path: "test-results/kb-019-fallback-wide.png", fullPage: true });
  });

  test("неопубликованный уровень: карточка объясняет причину и не рисует шкалу", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await analyze(page, `${TITLE} Расхождение (e2e)`, BODY);

    const card = page.locator('section.result [data-card="withheld"]');
    await expect(card).toBeVisible();
    await expect(card).toContainText("Уровень желтизны");
    await expect(card).toContainText("Без общей оценки");
    // The reason the server gave, spelled out as text.
    await expect(card).toContainText("независимые оценки расходятся");
    await expect(dial(page)).toHaveCount(0);
    await expect(card.locator("[data-legend]")).toHaveCount(0);
    await expect(page.locator("[data-legend-percent]")).toHaveCount(0);

    // Findings survive the withheld level: the analysis itself still exists.
    await expect(findings(page).locator("blockquote", { hasText: TITLE })).toBeVisible();
    await expect(page.locator("section.result")).toHaveAttribute("data-level", "withheld");

    await page.screenshot({ path: "test-results/kb-019-withheld-wide.png", fullPage: true });
  });

  test("уровень «Не выявлена» публикуется с нулевым показателем и процентами", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await analyze(
      page,
      `${TITLE} Нейтрально (e2e)`,
      "Город опубликовал обычный отчёт о ремонте дорог.",
    );

    const card = meter(page);
    await expect(card.locator('[data-gauge="verdict"]')).toHaveText("Не выявлена");
    await expect(card.locator('[data-gauge="score"]')).toHaveText("3");
    await expect(card.locator('[data-gauge="segment"][data-active="true"]')).toHaveAttribute(
      "data-level",
      "none",
    );
    await expect(card.locator('[data-legend-percent="none"]')).toHaveText("90%");
    await expect(findings(page).getByText("Приёмы не выявлены")).toBeVisible();

    await page.screenshot({ path: "test-results/kb-019-none-wide.png", fullPage: true });
  });

  test("тёмная схема: бейдж уровня и подписи берут цвета из темы", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    // The header toggle keeps a stable accessible name (KB-016).
    await page.getByRole("button", { name: "Тёмная тема" }).click();
    await analyze(page, TITLE, BODY);

    const card = meter(page);
    const verdict = card.locator('[data-gauge="verdict"]');
    await expect(verdict).toHaveText("Умеренная");
    // Dark pair of `levelBadgeTokens.medium`, not the light one.
    await expect(verdict).toHaveCSS("color", "rgb(255, 188, 131)");
    await expect(verdict).toHaveCSS("background-color", "rgb(84, 53, 40)");
    // Panel copy follows the scheme bridge instead of the static body ink.
    await expect(card).toHaveCSS("color", "rgb(217, 224, 239)");
    // The dial numbers stay dimmed rather than disappearing.
    const labelColour = await page
      .locator('[data-gauge="dial"] text')
      .first()
      .evaluate((element) => getComputedStyle(element).fill);
    expect(labelColour).not.toBe("rgb(26, 26, 24)");

    await page.screenshot({ path: "test-results/kb-019-primary-wide-dark.png", fullPage: true });
  });

  test("узкий экран: карточка индикатора стоит над находками", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/");
    await analyze(page, TITLE, BODY);

    await expect(meter(page).locator('[data-gauge="score"]')).toHaveText("70");
    // One column: the card stops sticking so it scrolls with the findings.
    await expect(meter(page)).toHaveCSS("position", "static");
    const cardBox = await meter(page).boundingBox();
    const findingsBox = await findings(page).boundingBox();
    expect(cardBox).not.toBeNull();
    expect(findingsBox).not.toBeNull();
    // One column: the gauge leads and the findings start below it.
    expect(findingsBox!.y).toBeGreaterThan(cardBox!.y + cardBox!.height - 1);
    expect(Math.abs(findingsBox!.x - cardBox!.x)).toBeLessThan(2);
    // Nothing overflows the viewport.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);

    await page.screenshot({ path: "test-results/kb-019-primary-narrow.png", fullPage: true });
  });
});
