import { expect, test, type Page } from "@playwright/test";

/*
 * KB-021: the invariants of the redesign that a reader can see and a test can
 * measure. The full reconciliation with `apps/web/news-tone.prototype.html` is a
 * measurement pass over both documents (`scripts/visual-review.mjs --measure`),
 * which is far too slow and too dependent on a file:// mock for the suite. What
 * is pinned here is the shape that has to survive future edits: the page follows
 * the prototype's width and heading steps, the result is two columns with the
 * meter on the left and one column with the meter on top, both schemes paint the
 * page and the cards from their own tokens, and no width overflows.
 */

const TITLE = "ШОК: цены рухнули";
const BODY = "Цены рухнули на один процент. Власти сказали: срочно бегите покупать запасы.";

/** The acceptance widths of the redesign contract. */
const WIDTHS = [1440, 1280, 1024, 768, 390, 320];

/**
 * The prototype's `.wrap` width, recomputed here the way its own media queries
 * do: a percentage of the layout viewport, so a scrollbar gutter would shift it
 * by a pixel or two on a platform that draws one.
 */
async function expectedPageWidth(page: Page) {
  return page.evaluate(() => {
    const viewport = document.documentElement.clientWidth;
    if (viewport <= 720) return Math.min(viewport - 32, 550);
    if (viewport <= 1050) return viewport * 0.94;
    return Math.min(1140, viewport * 0.91);
  });
}

/** `h1`: `clamp(30px, 3vw, 38px)`, 24px under 720px and 21px under 390px. */
const HEADING_SIZE: Record<number, number> = {
  1440: 38,
  1280: 38,
  1024: 30.72,
  768: 30,
  400: 24,
  390: 21,
  320: 21,
};

/** Under 720px the two cards stack and the meter comes first. */
const STACKED = new Set([390, 320]);

function pageWrap(page: Page) {
  // `page.tsx` renders the page inside Mantine's `Container`; the header has a
  // second one, so the page wrap is taken from its own `<main>`.
  return page.locator("main").locator("..");
}

function meter(page: Page) {
  return page.locator('section.result [data-card="meter"]');
}

function findings(page: Page) {
  return page.locator('section.result [data-card="findings"]');
}

/** Runs one analysis through the form, which is how a reader gets a result. */
async function analyze(page: Page) {
  await page.getByLabel("Заголовок", { exact: true }).fill(TITLE);
  await page.getByLabel("Текст новости", { exact: true }).fill(BODY);
  await page.getByRole("button", { name: "Разобрать" }).click();
  await expect(meter(page)).toBeVisible();
}

/** The document must never scroll sideways, at any width or in any state. */
async function expectNoHorizontalOverflow(page: Page, context: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `horizontal overflow in ${context}`).toBeLessThanOrEqual(0);
}
test.describe("сверка с прототипом (KB-021)", () => {
  test("ширина страницы, ступени заголовка и колонки совпадают с прототипом", async ({ page }) => {
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
      await page.goto("/");

      // `.wrap`: the same width the prototype gives its own content column.
      const wrap = await pageWrap(page).boundingBox();
      expect(wrap?.width, `page width at ${width}px`).toBeCloseTo(await expectedPageWidth(page), 0);
      await expect(pageWrap(page)).toHaveCSS("padding-left", "0px");
      await expectNoHorizontalOverflow(page, `the empty page at ${width}px`);

      // The heading scale steps with the prototype's own breakpoints.
      await expect(page.locator("main h1")).toHaveCSS("font-size", `${HEADING_SIZE[width]}px`);

      await analyze(page);

      // Two columns with the meter on the left; one column, meter first, below
      // 720px. Both are read from the boxes, so a broken media query fails here.
      const column = await meter(page).boundingBox();
      const list = await findings(page).boundingBox();
      expect(column, `meter box at ${width}px`).not.toBeNull();
      expect(list, `findings box at ${width}px`).not.toBeNull();
      if (STACKED.has(width)) {
        expect(column!.x, `meter leads the column at ${width}px`).toBeCloseTo(list!.x, 0);
        expect(column!.y, `meter is above the findings at ${width}px`).toBeLessThan(list!.y);
      } else {
        expect(
          column!.x + column!.width,
          `meter is left of the findings at ${width}px`,
        ).toBeLessThanOrEqual(list!.x);
        expect(column!.y, `columns start on the same line at ${width}px`).toBeCloseTo(list!.y, 0);
      }
      await expectNoHorizontalOverflow(page, `the result at ${width}px`);

      // The gauge keeps its proportions inside the card it heads.
      const gauge = await page.locator('[data-gauge="dial"]').boundingBox();
      expect(gauge!.width, `dial fits the card at ${width}px`).toBeLessThanOrEqual(column!.width);

      // Reset by reloading: the next width starts from the empty form.
      await page.goto("/");
    }

    // The heading takes one more step below 720px. 400px is visited because the
    // phone step between 720px and 390px is otherwise unmeasured (at 390px the
    // narrower step already applies).
    await page.setViewportSize({ width: 400, height: 844 });
    await page.goto("/");
    await expect(page.locator("main h1")).toHaveCSS("font-size", `${HEADING_SIZE[400]}px`);
    await expectNoHorizontalOverflow(page, "the empty page at 400px");
  });

  test("обе схемы берут фон страницы, карточки и радиусы из своих токенов", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto("/");

    // The prototype's `--bg` / `--ink` pair, painted on the page itself.
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(243, 246, 251)");
    await expect(page.locator("body")).toHaveCSS("color", "rgb(23, 33, 54)");
    // Cards sit one step lighter than the page, on the `--paper` token.
    await expect(page.locator("header")).toHaveCSS("background-color", "rgb(255, 255, 255)");
    expect((await pageWrap(page).boundingBox())?.width).toBeCloseTo(
      await expectedPageWidth(page),
      0,
    );

    await page.getByRole("button", { name: "Тёмная тема" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-mantine-color-scheme", "dark");
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(17, 24, 39)");
    await expect(page.locator("body")).toHaveCSS("color", "rgb(246, 248, 255)");
    await expectNoHorizontalOverflow(page, "the dark empty page");

    // The cards and the field follow the scheme instead of staying white.
    await analyze(page);
    await expect(meter(page)).toHaveCSS("background-color", "rgb(26, 35, 53)");
    await expect(meter(page)).toHaveCSS("border-radius", "20px");
    // The source card is a paper too, so it must not keep the light sheet.
    await expect(page.locator('[aria-label="Исходная новость"]')).toHaveCSS(
      "background-color",
      "rgb(26, 35, 53)",
    );
    await expectNoHorizontalOverflow(page, "the dark result");

    // `.round` steps down to 16px with the prototype's phone breakpoint.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(meter(page)).toHaveCSS("border-radius", "16px");
    await expectNoHorizontalOverflow(page, "the dark result at 390px");
  });

  test("прогон по ширинам и схемам не даёт ошибок в консоли и в странице", async ({ page }) => {
    const failures: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") failures.push(message.text());
    });
    page.on("pageerror", (error) => failures.push(error.message));

    // Both schemes are switched in place, and a dark reload joins the pass
    // (KB-022): the stored scheme is re-applied before first paint and the
    // hydrated toggle agrees with it, so neither may log a hydration error.
    // The analysis result itself is not persisted across a reload, so the
    // light result below is produced by an explicit re-analysis.
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
      await page.goto("/");
      await page.getByRole("button", { name: "Тёмная тема" }).click();
      await analyze(page);
      await expect(meter(page)).toBeVisible();

      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-mantine-color-scheme", "dark");
      const toggle = page.getByRole("button", { name: "Тёмная тема" });
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await expect(toggle.locator("svg.tabler-icon-sun")).toHaveCount(1);

      await page.getByRole("button", { name: "Тёмная тема" }).click();
      await expect(page.locator("html")).toHaveAttribute("data-mantine-color-scheme", "light");
      await analyze(page);
      await expect(meter(page)).toBeVisible();
    }

    expect(failures, "console errors and page errors").toEqual([]);
  });
});
