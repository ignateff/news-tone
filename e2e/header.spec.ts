import { expect, test, type Page } from "@playwright/test";

const SCHEME_ATTRIBUTE = "data-mantine-color-scheme";

/** The scheme Mantine currently applies to the document. */
async function colorScheme(page: Page) {
  return page.locator("html").getAttribute(SCHEME_ATTRIBUTE);
}

/**
 * The four rubric levels are rendered from `@news-tone/shared`, so the dialog
 * cannot drift away from the published rubric.
 */
const LEVEL_LABELS = ["Не выявлена", "Низкая", "Умеренная", "Высокая"];

test.describe("шапка приложения (KB-016)", () => {
  test("показывает бренд, справку и переключатель темы над формой", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");

    const header = page.locator("header");
    await expect(header).toBeVisible();
    await expect(header.getByText("NewsTone", { exact: true })).toBeVisible();
    const guide = header.getByRole("button", { name: "Как это работает" });
    await expect(guide).toBeVisible();
    // `.help` typography and the `--news-tone-text` tone from the theme.
    await expect(guide).toHaveCSS("font-size", "14px");
    await expect(guide).toHaveCSS("color", "rgb(54, 68, 92)");
    // The prototype's 72px header bar.
    const box = await header.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(72);
    expect(box?.height).toBeLessThanOrEqual(74);

    const toggle = header.getByRole("button", { name: "Тёмная тема" });
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    // `.square`: 38px icon button with the theme's 10px radius.
    await expect(toggle).toHaveCSS("width", "38px");
    await expect(toggle).toHaveCSS("border-radius", "10px");
    // The existing page is untouched by the header: the form is still there.
    await expect(page.getByRole("heading", { name: "Оценка подачи новости" })).toBeVisible();
    await expect(page.getByLabel("Заголовок", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Разобрать" })).toBeVisible();
  });

  test("справка открывается, показывает уровни из рубрики и закрывается", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Как это работает" }).click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Как это работает" })).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Уровень желтизны" })).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Приёмы подачи" })).toBeVisible();
    for (const label of LEVEL_LABELS) {
      await expect(dialog.getByText(label, { exact: true })).toBeVisible();
    }
    // Criterion text comes from the shared rubric, not from the dialog.
    await expect(dialog.getByText(/Нет заметных манипулятивных приёмов/)).toBeVisible();

    await dialog.getByRole("button", { name: "Закрыть" }).click();
    await expect(dialog).toBeHidden();

    // Escape closes it as well and focus returns to the page.
    await page.getByRole("button", { name: "Как это работает" }).click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("переключатель меняет схему, запоминает выбор и переживает перезагрузку", async ({
    page,
  }) => {
    // Listeners go on before the first navigation: the reload below is the
    // case that used to mismatch (server light markup, client dark state).
    const failures: string[] = [];
    const hydration: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") failures.push(message.text());
    });
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto("/");
    expect(await colorScheme(page)).toBe("light");

    const toggle = page.getByRole("button", { name: "Тёмная тема" });
    await toggle.click();
    await expect(page.locator("html")).toHaveAttribute(SCHEME_ATTRIBUTE, "dark");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    // The header follows the scheme through the theme's own variables, and the
    // guide label switches to the dark `--news-tone-text` tone.
    await expect(page.locator("header")).toHaveCSS("background-color", "rgb(26, 35, 53)");
    await expect(page.getByRole("button", { name: "Как это работает" })).toHaveCSS(
      "color",
      "rgb(217, 224, 239)",
    );

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute(SCHEME_ATTRIBUTE, "dark");
    await expect(page.locator("header")).toHaveCSS("background-color", "rgb(26, 35, 53)");
    // After hydration the toggle from the server's light markup agrees with
    // the stored dark scheme: pressed, with the Sun for switching back.
    const reloadedToggle = page.getByRole("button", { name: "Тёмная тема" });
    await expect(reloadedToggle).toHaveAttribute("aria-pressed", "true");
    await expect(reloadedToggle.locator("svg.tabler-icon-sun")).toHaveCount(1);

    await page.getByRole("button", { name: "Тёмная тема" }).click();
    await expect(page.locator("html")).toHaveAttribute(SCHEME_ATTRIBUTE, "light");
    await expect(page.locator("header")).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await expect(reloadedToggle).toHaveAttribute("aria-pressed", "false");
    await expect(reloadedToggle.locator("svg.tabler-icon-moon")).toHaveCount(1);

    for (const text of failures) {
      if (
        /hydrat|did not match|does not match|Text content does not match|Minified React error #(418|423|425)/i.test(
          text,
        )
      ) {
        hydration.push(text);
      }
    }
    expect(hydration, "hydration diagnostics").toEqual([]);
    expect(failures, "console errors and page errors").toEqual([]);
  });

  test("ColorSchemeScript стоит в head до контента страницы", async ({ page }) => {
    await page.goto("/");

    // The script must live in <head> (before any body content) and run before
    // first paint, so a stored dark scheme never flashes light.
    const script = page.locator("head script[data-mantine-script]");
    await expect(script).toHaveCount(1);
    const placement = await page.evaluate(() => {
      const el = document.head.querySelector("script[data-mantine-script]");
      if (!el) return null;
      return {
        appliesScheme: el.textContent?.includes("data-mantine-color-scheme") === true,
        // PRECEDING (2): <body> comes after the script in document order.
        precedesBody: (document.body.compareDocumentPosition(el) & 2) !== 0,
      };
    });
    expect(placement).not.toBeNull();
    expect(placement?.appliesScheme).toBe(true);
    expect(placement?.precedesBody).toBe(true);
  });

  test("загрузка, переключение схемы и справка проходят без ошибок гидрации", async ({ page }) => {
    const failures: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") {
        failures.push(message.text());
      }
    });
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto("/");
    await page.getByRole("button", { name: "Как это работает" }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Тёмная тема" }).click();
    await page.getByRole("button", { name: "Тёмная тема" }).click();
    await expect(page.locator("html")).toHaveAttribute(SCHEME_ATTRIBUTE, "light");

    expect(
      failures.filter((text) => /hydrat|did not match|Minified React error/i.test(text)),
    ).toEqual([]);
  });

  test("на узком экране шапка не даёт горизонтальной прокрутки, а справка остаётся доступной", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/");

    // The prototype hides the guide label and the divider at 720px and below;
    // the accessible name stays because it comes from `aria-label`, not from the
    // visible text.
    await expect(
      page.locator("header").getByText("Как это работает", { exact: true }),
    ).toBeHidden();
    await page.getByRole("button", { name: "Как это работает" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      375,
    );
  });

  test("снимки шапки и справки для отчёта", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await expect(page.locator("header")).toBeVisible();
    await page.screenshot({ path: "test-results/kb-016-header-light.png" });

    // The dialog overlay covers the header, so the scheme is switched with the
    // dialog closed and the dialog is reopened for the second pair of shots.
    await page.getByRole("button", { name: "Как это работает" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await page.screenshot({ path: "test-results/kb-016-help-light.png" });
    await dialog.getByRole("button", { name: "Закрыть" }).click();
    await expect(dialog).toBeHidden();

    await page.getByRole("button", { name: "Тёмная тема" }).click();
    await expect(page.locator("html")).toHaveAttribute(SCHEME_ATTRIBUTE, "dark");
    await page.screenshot({ path: "test-results/kb-016-header-dark.png" });

    await page.getByRole("button", { name: "Как это работает" }).click();
    await expect(dialog).toBeVisible();
    await page.screenshot({ path: "test-results/kb-016-help-dark.png" });
  });
});
