import { expect, test, type Page } from "@playwright/test";

/*
 * KB-022: production smoke of a reload with a stored dark scheme.
 *
 * The server renders `AppHeader` without knowing the stored scheme, so its
 * toggle markup is the light state. Before the mount seam the first client
 * render already read the stored scheme and contradicted the server —
 * production React answers that mismatch with error #418, while next dev
 * mostly tolerates it. That is why this spec runs its own config against
 * `next start` (see `playwright.production.config.ts`) and is excluded from
 * the dev suite in `playwright.config.ts`.
 *
 * The scheme is seeded with `addInitScript` before every navigation, the way
 * a returning visitor's localStorage would look. The dark tokens must be on
 * the document and the header from the first paint (ColorSchemeScript), and
 * the hydrated toggle must agree with them — with zero browser or hydration
 * diagnostics. The final click proves the toggle still drives the real
 * Mantine scheme, not only its own display state.
 */

const SCHEME_ATTRIBUTE = "data-mantine-color-scheme";
const SCHEME_KEY = "mantine-color-scheme-value";
/** The dark panel the header paints on in both schemes' token sets. */
const DARK_HEADER_BG = "rgb(26, 35, 53)";

/** Diagnostics that mark a hydration mismatch, in dev or minified production. */
const HYDRATION_PATTERN =
  /hydrat|did not match|does not match|Text content does not match|Minified React error #(418|423|425)/i;

/** Attaches the listeners before navigation and seeds the stored dark scheme. */
async function seedDarkScheme(page: Page) {
  const failures: { consoleErrors: string[]; pageErrors: string[] } = {
    consoleErrors: [],
    pageErrors: [],
  };
  page.on("console", (message) => {
    if (message.type() === "error") failures.consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => failures.pageErrors.push(error.message));
  await page.addInitScript(
    ([key, value]) => {
      localStorage.setItem(key, value);
    },
    [SCHEME_KEY, "dark"] as const,
  );
  return failures;
}

/** The collected diagnostics must be empty, hydration ones included. */
function expectClean(failures: { consoleErrors: string[]; pageErrors: string[] }) {
  const all = [...failures.consoleErrors, ...failures.pageErrors];
  expect(
    all.filter((text) => HYDRATION_PATTERN.test(text)),
    "hydration diagnostics",
  ).toEqual([]);
  expect(failures.pageErrors, "page errors").toEqual([]);
  expect(failures.consoleErrors, "console errors").toEqual([]);
}

for (const width of [1280, 390]) {
  test(`сохранённая тёмная схема гидратируется без ошибок на ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
    const failures = await seedDarkScheme(page);

    await page.goto("/");

    // ColorSchemeScript applies the stored scheme before the first paint.
    await expect(page.locator("html")).toHaveAttribute(SCHEME_ATTRIBUTE, "dark");
    await expect(page.locator("header")).toHaveCSS("background-color", DARK_HEADER_BG);

    // After mount the toggle agrees with the stored scheme: pressed, Sun.
    const toggle = page.getByRole("button", { name: "Тёмная тема" });
    await expect(toggle).toHaveCount(1);
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(toggle.locator("svg.tabler-icon-sun")).toHaveCount(1);

    // The toggle still drives the real scheme, not a display-only state.
    await toggle.click();
    await expect(page.locator("html")).toHaveAttribute(SCHEME_ATTRIBUTE, "light");
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(toggle.locator("svg.tabler-icon-moon")).toHaveCount(1);

    expectClean(failures);
  });
}
