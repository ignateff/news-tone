import { readFileSync } from "node:fs";
import { DEFAULT_THEME, defaultCssVariablesResolver, mergeMantineTheme } from "@mantine/core";
import { describe, expect, it } from "vitest";
import {
  cssVariablesResolver,
  darkTokens,
  levelBadgeTokens,
  lightTokens,
  theme,
} from "../src/app/theme";

/** The theme as Mantine actually applies it: overrides merged onto the defaults. */
const resolved = mergeMantineTheme(DEFAULT_THEME, theme);
const variables = defaultCssVariablesResolver(resolved);

/** Resolves a Mantine colour variable to the hex it points at. */
function resolveVariable(variable: string): string | undefined {
  const named = /^var\(--mantine-color-(white|black)\)$/.exec(variable);
  if (named) {
    return named[1] === "white" ? resolved.white : resolved.black;
  }
  const match = /^var\(--mantine-color-([a-z-]+)-(\d+)\)$/.exec(variable);
  if (!match) {
    // Some variables hold the resolved value directly (`body` is `theme.white`).
    return variable;
  }
  const color = resolved.colors[match[1] as string] as readonly string[] | undefined;
  return color?.[Number(match[2])];
}

const globalsCss = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");

describe("prototype tokens", () => {
  it("keeps the light-scheme values from the prototype `:root` block", () => {
    expect(lightTokens).toEqual({
      bg: "#f3f6fb",
      paper: "#ffffff",
      ink: "#172136",
      text: "#36445c",
      secondary: "#64728a",
      border: "#e2e8f1",
      wash: "#f2f5fa",
      accent: "#275be9",
      accentHover: "#194cd6",
      accentPale: "#edf3ff",
      quote: "#f3f7ff",
      red: "#d82c40",
      marked: "#ffeef0",
      levelNone: "#29bb8b",
      levelLow: "#f4c335",
      levelMedium: "#ff923c",
      levelHigh: "#ff5058",
    });
  });

  it("keeps the dark-scheme overrides from the prototype `:root.dark` block", () => {
    expect(darkTokens).toEqual({
      bg: "#111827",
      paper: "#1a2335",
      ink: "#f6f8ff",
      text: "#d9e0ef",
      secondary: "#acb9d1",
      border: "#303d53",
      wash: "#243148",
      accent: "#92b3ff",
      accentPale: "#253963",
      quote: "#222f4a",
      red: "#ff939a",
      marked: "#502a37",
    });
  });
});

describe("palette", () => {
  it("places the accent and alert colours on the shades Mantine derives them from", () => {
    // primary filled (6), filled-hover (7), dark-scheme text/anchor (4)
    expect(resolved.colors.blue?.[0]).toBe("#f3f7ff");
    expect(resolved.colors.blue?.[1]).toBe("#edf3ff");
    expect(resolved.colors.blue?.[4]).toBe("#92b3ff");
    expect(resolved.colors.blue?.[6]).toBe("#275be9");
    expect(resolved.colors.blue?.[7]).toBe("#194cd6");

    // marked wash (1), dark-scheme accent (4), light error (6)
    expect(resolved.colors.red?.[1]).toBe("#ffeef0");
    expect(resolved.colors.red?.[4]).toBe("#ff939a");
    expect(resolved.colors.red?.[6]).toBe("#d82c40");
  });

  it("keeps one shade per yellow level in both schemes", () => {
    expect(resolved.colors["level-none"]).toEqual(["#29bb8b", ...Array(9).fill("#29bb8b")]);
    expect(resolved.colors["level-low"]).toEqual(["#f4c335", ...Array(9).fill("#f4c335")]);
    expect(resolved.colors["level-medium"]).toEqual(["#ff923c", ...Array(9).fill("#ff923c")]);
    expect(resolved.colors["level-high"]).toEqual(["#ff5058", ...Array(9).fill("#ff5058")]);
  });

  it("keeps the prototype verdict badge pairs per scheme", () => {
    expect(levelBadgeTokens).toEqual({
      light: {
        none: { text: "#11684e", background: "#def6eb" },
        low: { text: "#805706", background: "#fff2c8" },
        medium: { text: "#a44408", background: "#ffead8" },
        high: { text: "#d82c40", background: "#ffeef0" },
      },
      dark: {
        none: { text: "#85e8c1", background: "#183f39" },
        low: { text: "#ffdc76", background: "#493c23" },
        medium: { text: "#ffbc83", background: "#543528" },
        high: { text: "#ff939a", background: "#502a37" },
      },
    });
  });

  it("uses the prototype ink and paper for body text and background", () => {
    expect(resolved.white).toBe("#ffffff");
    expect(resolved.black).toBe("#172136");
    expect(resolved.primaryColor).toBe("blue");
    // Pinned to 6 in both schemes, so filled controls keep the brand colour.
    expect(resolved.primaryShade).toEqual({ light: 6, dark: 6 });
  });
});

describe("CSS variable mapping", () => {
  it("resolves every light-scheme layout variable to a prototype token", () => {
    expect(resolveVariable(variables.light["--mantine-color-body"] as string)).toBe("#ffffff");
    expect(resolveVariable(variables.light["--mantine-color-text"] as string)).toBe("#172136");
    expect(resolveVariable(variables.light["--mantine-color-dimmed"] as string)).toBe("#64728a");
    expect(resolveVariable(variables.light["--mantine-color-default-border"] as string)).toBe(
      "#e2e8f1",
    );
    expect(resolveVariable(variables.light["--mantine-color-default-hover"] as string)).toBe(
      "#f3f6fb",
    );
    expect(resolveVariable(variables.light["--mantine-color-anchor"] as string)).toBe("#275be9");
    expect(resolveVariable(variables.light["--mantine-color-error"] as string)).toBe("#d82c40");
    expect(resolveVariable(variables.light["--mantine-color-placeholder"] as string)).toBe(
      "#a7b3c6",
    );
    // Mantine points `default` at `--mantine-color-white`, i.e. the paper token.
    expect(variables.light["--mantine-color-default"]).toBe("var(--mantine-color-white)");
  });

  it("resolves every dark-scheme layout variable to a prototype token", () => {
    expect(resolveVariable(variables.dark["--mantine-color-body"] as string)).toBe("#111827");
    expect(resolveVariable(variables.dark["--mantine-color-text"] as string)).toBe("#f6f8ff");
    expect(resolveVariable(variables.dark["--mantine-color-dimmed"] as string)).toBe("#acb9d1");
    expect(resolveVariable(variables.dark["--mantine-color-default"] as string)).toBe("#1a2335");
    expect(resolveVariable(variables.dark["--mantine-color-default-border"] as string)).toBe(
      "#303d53",
    );
    expect(resolveVariable(variables.dark["--mantine-color-default-hover"] as string)).toBe(
      "#243148",
    );
    expect(resolveVariable(variables.dark["--mantine-color-anchor"] as string)).toBe("#92b3ff");
    expect(resolveVariable(variables.dark["--mantine-color-placeholder"] as string)).toBe(
      "#8f9db8",
    );
    expect(resolveVariable(variables.dark["--mantine-color-error"] as string)).toBe("#9a1527");
  });

  it("adds the scheme-scoped variables Mantine cannot derive", () => {
    const providerVariables = cssVariablesResolver(resolved);

    expect(providerVariables.variables).toEqual({});
    expect(providerVariables.light["--news-tone-text"]).toBe("#36445c");
    expect(providerVariables.dark["--news-tone-text"]).toBe("#d9e0ef");
    expect(providerVariables.dark["--mantine-color-error"]).toBe("var(--mantine-color-red-4)");
    expect(providerVariables.light["--mantine-color-error"]).toBeUndefined();
  });

  it("exposes the quote wash and the findings counter fill per scheme", () => {
    const providerVariables = cssVariablesResolver(resolved);

    // Prototype `--quote` and `--pale` differ per scheme, so both variables have
    // to, unlike the layout variables Mantine derives from its ramps.
    expect(providerVariables.light["--news-tone-quote"]).toBe(lightTokens.quote);
    expect(providerVariables.dark["--news-tone-quote"]).toBe(darkTokens.quote);
    expect(providerVariables.light["--news-tone-count-bg"]).toBe(lightTokens.accentPale);
    expect(providerVariables.dark["--news-tone-count-bg"]).toBe(darkTokens.accentPale);
  });

  it("exposes the verdict badge colours of both schemes", () => {
    const providerVariables = cssVariablesResolver(resolved);

    for (const level of ["none", "low", "medium", "high"] as const) {
      expect(providerVariables.light[`--news-tone-level-${level}-badge-text`]).toBe(
        levelBadgeTokens.light[level].text,
      );
      expect(providerVariables.light[`--news-tone-level-${level}-badge-bg`]).toBe(
        levelBadgeTokens.light[level].background,
      );
      expect(providerVariables.dark[`--news-tone-level-${level}-badge-text`]).toBe(
        levelBadgeTokens.dark[level].text,
      );
      expect(providerVariables.dark[`--news-tone-level-${level}-badge-bg`]).toBe(
        levelBadgeTokens.dark[level].background,
      );
    }
  });
});

describe("typography, shape and layout tokens", () => {
  it("uses the prototype font stack and 16px/1.5 body rhythm", () => {
    expect(resolved.fontFamily).toBe(
      '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
    );
    expect(resolved.lineHeights.md).toBe("1.5");
  });

  it("uses the prototype heading scale", () => {
    expect(resolved.headings.sizes.h1.fontSize).toBe("clamp(30px, 3vw, 38px)");
    expect(resolved.headings.sizes.h1.lineHeight).toBe("1.18");
    expect(resolved.headings.sizes.h1.fontWeight).toBe("720");
    expect(resolved.headings.sizes.h2.fontSize).toBe("21px");
    expect(resolved.headings.sizes.h2.fontWeight).toBe("670");
    expect(resolved.headings.sizes.h3.fontSize).toBe("16px");
    // h4-h6 are not part of the prototype and keep Mantine's defaults.
    expect(resolved.headings.sizes.h4.fontSize).toBe(DEFAULT_THEME.headings.sizes.h4.fontSize);
  });

  it("uses the prototype radii and keeps panels responsive", () => {
    expect(resolved.radius).toMatchObject({
      xs: "7px",
      sm: "10px",
      md: "12px",
      lg: "16px",
      xl: "22px",
      round: "var(--news-tone-round)",
    });
    expect(resolved.defaultRadius).toBe("round");
    // The variable is what makes the panel radius collapse on narrow screens.
    expect(globalsCss).toContain("--news-tone-round: 20px");
    expect(globalsCss).toContain("--news-tone-round: 16px");
  });

  it("uses the prototype shadows and keeps the Mantine scale", () => {
    expect(resolved.shadows).toMatchObject({
      panel: "0 3px 8px #2c497405, 0 1px 2px #2c497404",
      button: "0 2px 3px #2451c214",
      dialog: "0 24px 120px #101e4640",
    });
    expect(resolved.shadows.md).toBe(DEFAULT_THEME.shadows.md);
  });

  it("uses the prototype breakpoints and keeps the default spacing scale", () => {
    expect(resolved.breakpoints).toEqual({
      xs: "21.875em",
      sm: "24.375em",
      md: "45em",
      lg: "51.875em",
      xl: "65.625em",
    });
    // Spacing is deliberately left at Mantine's defaults, which already match.
    expect(resolved.spacing).toEqual(DEFAULT_THEME.spacing);
  });
});

describe("component defaults", () => {
  it("centralises the prototype element defaults", () => {
    expect(resolved.components.ActionIcon?.defaultProps).toMatchObject({
      variant: "subtle",
      color: "gray",
      radius: "sm",
      size: 38,
    });
    expect(resolved.components.Button?.defaultProps).toMatchObject({ radius: "md", fw: 600 });
    expect(resolved.components.Badge?.defaultProps).toMatchObject({
      radius: "xl",
      fw: 600,
      tt: "none",
    });
    expect(resolved.components.Container?.defaultProps).toMatchObject({ size: "lg" });
    expect(resolved.components.Paper?.defaultProps).toMatchObject({
      withBorder: true,
      radius: "round",
      shadow: "panel",
    });
    expect(resolved.components.Textarea?.defaultProps).toMatchObject({ radius: "md" });
    expect(resolved.components.Modal?.defaultProps).toMatchObject({
      centered: true,
      radius: "xl",
      shadow: "dialog",
    });
  });

  it("points icon buttons at the prototype text, hover and accent colours", () => {
    const vars = resolved.components.ActionIcon?.vars?.();
    expect(vars.root["--ai-color"]).toBe("var(--news-tone-text)");
    expect(vars.root["--ai-hover"]).toBe("var(--mantine-color-default-hover)");
    expect(vars.root["--ai-hover-color"]).toBe("var(--mantine-color-anchor)");
  });

  it("gives the findings accordion the prototype heading level and structure", () => {
    const accordion = resolved.components.Accordion;
    expect(accordion?.defaultProps).toMatchObject({
      variant: "default",
      chevronPosition: "right",
      chevronIconSize: 18,
      order: 3,
      transitionDuration: 180,
    });

    const styles = accordion?.styles as Record<string, Record<string, unknown>>;
    // `.finding`: a row separator between findings only, none after the last.
    expect(styles.item.borderBottom).toBe(0);
    // `.toggle`: the padding and the name tone are the same at every width.
    expect(styles.control).toMatchObject({
      paddingInline: 0,
      paddingBlock: 14,
      color: "var(--news-tone-text)",
      fontWeight: 625,
      letterSpacing: "-0.02em",
      textAlign: "left",
    });
    // Row height, name size and the 14px grid step across breakpoints, so they
    // belong to `FindingCard.module.css`: an inline style would win over the
    // media queries that have to change them.
    expect(styles.control).not.toHaveProperty("minHeight");
    expect(styles.control).not.toHaveProperty("fontSize");
    expect(styles.label).toMatchObject({ display: "flex", alignItems: "center" });
    expect(styles.label).not.toHaveProperty("gap");
    expect(styles.icon.marginInlineEnd).toBe(14);
    expect(styles.chevron).toMatchObject({ marginInlineStart: 14 });
    // The chevron is dimmed until the row opens, and that flips in CSS.
    expect(styles.chevron).not.toHaveProperty("color");
    // `.explanation`: the 54px indent steps to 0 at 1050px while the closing
    // 21px of air stays, so the whole panel padding belongs to the module.
    expect(styles.content).toBeUndefined();
  });

  it("draws the quote on the quote token with the mark before the words", () => {
    const blockquote = resolved.components.Blockquote;
    expect(blockquote?.defaultProps).toMatchObject({ iconSize: 20, color: "blue" });

    const vars = blockquote?.vars?.();
    // One scheme-scoped wash for both of Mantine's blockquote variables.
    expect(vars.root["--bq-bg-light"]).toBe("var(--news-tone-quote)");
    expect(vars.root["--bq-bg-dark"]).toBe("var(--news-tone-quote)");
    expect(vars.root["--bq-radius"]).toBe("var(--mantine-radius-md)");

    const styles = blockquote?.styles as Record<string, Record<string, unknown>>;
    expect(styles.root).toMatchObject({
      border: 0,
      display: "flex",
      alignItems: "flex-start",
      color: "var(--mantine-color-text)",
    });
    // Quote padding and size step down at 720px, so they live in the module.
    expect(styles.root).not.toHaveProperty("fontSize");
    expect(styles.root).not.toHaveProperty("padding");
    // Mantine floats the icon over the card edge; the prototype inlines it.
    expect(styles.icon).toMatchObject({ position: "static", marginTop: 2 });
  });

  it("applies the prototype tracking to headings", () => {
    const styles = resolved.components.Title?.styles as (
      theme: unknown,
      props: { order?: number },
    ) => { root: { letterSpacing: string } };
    expect(styles(resolved, { order: 1 }).root.letterSpacing).toBe("-0.043em");
    expect(styles(resolved, { order: 2 }).root.letterSpacing).toBe("-0.032em");
    expect(styles(resolved, { order: 3 }).root.letterSpacing).toBe("-0.012em");
  });
});
