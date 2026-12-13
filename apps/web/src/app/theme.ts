import {
  colorsTuple,
  createTheme,
  type CSSVariablesResolver,
  type MantineColorsTuple,
} from "@mantine/core";

/**
 * Design tokens and the Mantine theme of the web app.
 *
 * Every value below comes from the approved redesign prototype
 * (`apps/web/news-tone.prototype.html`): its `:root` block is the light scheme,
 * `:root.dark` the dark one. The prototype is a static mock-up, so these values
 * are translated here exactly once — components consume tokens
 * (`var(--mantine-…)`, `theme.…`) and never repeat raw hex codes.
 *
 * This module intentionally has no React or DOM imports, so
 * `apps/web/test/theme.test.ts` can assert the mapping in a node environment.
 */

/** Light-scheme tokens — prototype `:root`. */
export const lightTokens = {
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
} as const;

/**
 * Dark-scheme tokens — prototype `:root.dark`.
 *
 * The prototype overrides only these values in the dark scheme; `--hover`,
 * `--shadow`, `--round` and the four level colours keep their light values
 * there, so they are not repeated here.
 */
export const darkTokens = {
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
} as const;

/** Prototype font stack; Mantine applies it to the whole document via `body`. */
const fontStack = '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';

/**
 * Neutral ramp for the light scheme.
 *
 * Mantine derives its layout colours from `gray`, so each prototype neutral
 * sits on the shade Mantine reads it from: `0` = `--mantine-color-default-hover`,
 * `4` = `--mantine-color-default-border`, `5` = `placeholder`,
 * `6` = `--mantine-color-dimmed`, and the `white`/`black` accents below cover
 * `default` and `text`. The remaining shades are in-between tints of the same
 * ramp.
 */
const gray: MantineColorsTuple = [
  lightTokens.bg, // 0 — default-hover (prototype --bg, one step from --wash)
  lightTokens.wash, // 1 — prototype --wash
  "#eef1f7",
  "#e9edf5",
  lightTokens.border, // 4 — default-border
  "#a7b3c6", // 5 — placeholder
  lightTokens.secondary, // 6 — dimmed
  "#4b5975",
  lightTokens.text, // 8 — secondary body text
  lightTokens.ink, // 9 — prototype --ink
];

/**
 * Neutral ramp for the dark scheme.
 *
 * Mantine reads the dark layout from `dark`: `0` = `--mantine-color-text`,
 * `2` = `dimmed`, `3` = `placeholder`, `4` = `default-border`, `5` =
 * `default-hover`, `6` = `default` (paper), `7` = `body` (page background).
 */
const dark: MantineColorsTuple = [
  darkTokens.ink, // 0 — text
  darkTokens.text, // 1 — secondary body text
  darkTokens.secondary, // 2 — dimmed
  "#8f9db8", // 3 — placeholder
  darkTokens.border, // 4 — default-border
  darkTokens.wash, // 5 — default-hover
  darkTokens.paper, // 6 — default (paper)
  darkTokens.bg, // 7 — body
  "#0d131f",
  "#080d15",
];

/**
 * Accent ramp shared by both schemes.
 *
 * Index `6` is the brand colour (`--mantine-primary-color-filled` and the light
 * `--mantine-color-anchor`), index `7` its hover state, and index `4` the dark
 * accent: in the dark scheme Mantine takes `-text` and `-anchor` from shade 4,
 * which is exactly the prototype's `--blue` switch from `#275be9` to `#92b3ff`.
 * `primaryShade` is pinned to `6` for both schemes so that filled controls keep
 * the brand colour in the dark scheme as well.
 */
const blue: MantineColorsTuple = [
  lightTokens.quote, // 0 — prototype --quote
  lightTokens.accentPale, // 1 — prototype --pale
  "#dbe6ff",
  "#b9ccff",
  darkTokens.accent, // 4 — dark-scheme accent (prototype :root.dark --blue)
  "#5b86f5",
  lightTokens.accent, // 6 — primary filled
  lightTokens.accentHover, // 7 — primary filled-hover
  "#123aa8",
  "#0c2b7d",
];

/**
 * Alert ramp. Index `1` is the prototype's `--marked` wash and index `6` the
 * light `--red`, which Mantine uses for `--mantine-color-error`; index `4`
 * (dark `-text`) carries the dark-scheme `--red`, see `cssVariablesResolver`.
 */
const red: MantineColorsTuple = [
  "#fff7f8",
  lightTokens.marked, // 1 — prototype --marked
  "#ffdfe2",
  "#ffb7bd",
  darkTokens.red, // 4 — dark-scheme accent (prototype :root.dark --red)
  "#ef5b68",
  lightTokens.red, // 6 — error (light scheme)
  "#b91f33",
  "#9a1527",
  "#7d0f1f",
];

/*
 * Yellow-level scale. The prototype does not override these colours in the dark
 * scheme, and all four already clear WCAG AA on the dark surfaces (`--paper`
 * #1a2335: 6.4:1, 9.5:1, 7.1:1 and 4.9:1 for levels 0-3), so a single value per
 * level is enough in both schemes. `colorsTuple` repeats that value across all
 * ten shades, which keeps every derived variable (`-filled`, `-text`, `-light`,
 * …) on the prototype colour.
 */
const levelNone = colorsTuple(lightTokens.levelNone);
const levelLow = colorsTuple(lightTokens.levelLow);
const levelMedium = colorsTuple(lightTokens.levelMedium);
const levelHigh = colorsTuple(lightTokens.levelHigh);

export const theme = createTheme({
  primaryColor: "blue",
  primaryShade: { light: 6, dark: 6 },
  /** The prototype shows a pointer cursor on every interactive element. */
  cursorType: "pointer",
  /** `--paper` and `--ink` become `--mantine-color-body` and `--mantine-color-text`. */
  white: lightTokens.paper,
  black: lightTokens.ink,
  colors: {
    blue,
    dark,
    gray,
    red,
    "level-none": levelNone,
    "level-low": levelLow,
    "level-medium": levelMedium,
    "level-high": levelHigh,
  },
  fontFamily: fontStack,
  /** Prototype sets `font: 16px/1.5` on `:root`; 16px is Mantine's `md` already. */
  lineHeights: { md: "1.5" },
  /*
   * Headings follow the prototype scale. h4-h6 keep Mantine's defaults, and
   * letter-spacing (which the theme type does not expose) is applied per order
   * in the `Title` component defaults below.
   */
  headings: {
    sizes: {
      h1: { fontSize: "clamp(30px, 3vw, 38px)", lineHeight: "1.18", fontWeight: "720" },
      h2: { fontSize: "21px", lineHeight: "1.3", fontWeight: "670" },
      h3: { fontSize: "16px", lineHeight: "1.4", fontWeight: "650" },
    },
  },
  /*
   * Radii come from the prototype: 7px tags, 10px secondary icon buttons,
   * 12px inputs and primary buttons, 16px panels on narrow screens, 22px
   * dialogs. `round` is the default panel radius and stays responsive through
   * the `--news-tone-round` variable declared in `globals.css` (`rem()` passes
   * non-numeric values through untouched).
   */
  radius: {
    xs: "7px",
    sm: "10px",
    md: "12px",
    lg: "16px",
    xl: "22px",
    round: "var(--news-tone-round)",
  },
  defaultRadius: "round",
  shadows: {
    panel: "0 3px 8px #2c497405, 0 1px 2px #2c497404",
    button: "0 2px 3px #2451c214",
    dialog: "0 24px 120px #101e4640",
  },
  /**
   * The prototype's media queries are written as `max-width` breakpoints; they
   * are mirrored here as min-width values (Mantine's convention), so `md` is the
   * 720px boundary, `lg` the 830px one and `xl` the 1050px one.
   */
  breakpoints: {
    xs: "21.875em", // 350px
    sm: "24.375em", // 390px
    md: "45em", // 720px
    lg: "51.875em", // 830px
    xl: "65.625em", // 1050px
  },
  /**
   * Component defaults, one entry per prototype element: `.square` (icon
   * buttons), `.verdict` (badge), `.primary`/`.secondary` (buttons), `.panel`
   * (paper), `.wrap` (container), `dialog` (modal), the input and the headings.
   * Spacing keeps Mantine's default scale, which already matches the prototype
   * steps (12px/16px/20px/32px).
   */
  components: {
    /*
     * `.finding .toggle` and the finding row around it. The row is a real
     * heading (`order: 3`), so the list is navigable by headings and the
     * browser gives the toggle button its own text from the label.
     *
     * Only scheme and structure live here. Anything the prototype steps across
     * breakpoints — row height, name size, the 14px grid, the 54px explanation
     * indent — lives in `_components/FindingCard.module.css`: `styles` is
     * emitted as an inline style, and no media query beats an inline style.
     */
    Accordion: {
      defaultProps: {
        variant: "default",
        chevronPosition: "right",
        chevronIconSize: 18,
        order: 3,
        /* The prototype rotates the chevron for 0.18s. */
        transitionDuration: 180,
      },
      styles: {
        item: { borderBottom: 0 },
        control: {
          paddingInline: 0,
          paddingBlock: 14,
          /* The prototype names inherit the body tone, not Mantine's `bright`. */
          color: "var(--news-tone-text)",
          fontWeight: 625,
          letterSpacing: "-0.02em",
          textAlign: "left",
        },
        label: {
          /* Name and source badge share one line; the chevron closes the row. */
          display: "flex",
          alignItems: "center",
          overflow: "visible",
          paddingBlock: 0,
        },
        icon: { marginInlineEnd: 14 },
        chevron: { marginInlineStart: 14 },
      },
    },
    ActionIcon: {
      defaultProps: { variant: "subtle", color: "gray", radius: "sm", size: 38 },
      /*
       * `.square` shows `--text` and switches to `--wash` background with the
       * accent colour on hover. `--news-tone-text` is the one token Mantine has
       * no variable for; `default-hover` and `anchor` already resolve to the
       * prototype's wash and accent in both schemes.
       */
      vars: () => ({
        root: {
          "--ai-color": "var(--news-tone-text)",
          "--ai-hover": "var(--mantine-color-default-hover)",
          "--ai-hover-color": "var(--mantine-color-anchor)",
        },
      }),
    },
    Badge: {
      defaultProps: { radius: "xl", fw: 600, tt: "none" },
    },
    /*
     * Prototype `blockquote`: the quote mark sits inline before the quoted
     * words on the `--quote` wash — Mantine's default floats it in the corner
     * over the card background, which the prototype layout has no room for.
     */
    Blockquote: {
      defaultProps: { iconSize: 20, color: "blue" },
      vars: () => ({
        root: {
          /* One variable for both schemes: the theme scopes its value. */
          "--bq-bg-light": "var(--news-tone-quote)",
          "--bq-bg-dark": "var(--news-tone-quote)",
          "--bq-radius": "var(--mantine-radius-md)",
        },
      }),
      styles: {
        root: {
          border: 0,
          display: "flex",
          alignItems: "flex-start",
          color: "var(--mantine-color-text)",
          overflowWrap: "anywhere",
          /* Mantine squares the two start corners to make room for its accent
             bar; without the bar the quote is a plain wash with four equal
             corners, as in the prototype. */
          borderRadius: "var(--bq-radius)",
        },
        icon: {
          position: "static",
          flex: "0 0 auto",
          marginTop: 2,
          background: "none",
          color: "var(--mantine-color-anchor)",
        },
      },
    },
    Button: {
      defaultProps: { radius: "md", fw: 600 },
    },
    Card: {
      defaultProps: { withBorder: true, radius: "round", shadow: "panel", padding: "lg" },
      /*
       * Mantine declares the paper hairline on the element itself, taking grey
       * step 3 in the light scheme — one step lighter than the prototype's
       * `--border`. The dark scheme happens to land on the prototype's step
       * already, so both point at the border token through the default one.
       */
      vars: () => ({ root: { "--paper-border-color": "var(--mantine-color-default-border)" } }),
    },
    Container: {
      /** `lg` is 71.25rem (1140px), the prototype's `.wrap` width. */
      defaultProps: { size: "lg" },
    },
    Modal: {
      defaultProps: {
        centered: true,
        radius: "xl",
        padding: "lg",
        shadow: "dialog",
        overlayProps: { color: "#0b1530", backgroundOpacity: 0.34, blur: 4 },
      },
    },
    Paper: {
      defaultProps: { withBorder: true, radius: "round", shadow: "panel" },
      /* See `Card` above: the same hairline token. */
      vars: () => ({ root: { "--paper-border-color": "var(--mantine-color-default-border)" } }),
    },
    Textarea: {
      defaultProps: { radius: "md" },
    },
    Title: {
      /** The theme type has no slot for letter-spacing, the prototype does. */
      styles: (_theme: unknown, props: { order?: number }) => ({
        root: {
          letterSpacing:
            props.order === 1 ? "-0.043em" : props.order === 2 ? "-0.032em" : "-0.012em",
        },
      }),
    },
  },
});

/**
 * Rubric order of the four levels, used to key the badge variables below.
 */
const levelOrder = ["none", "low", "medium", "high"] as const;

type LevelKey = (typeof levelOrder)[number];

/**
 * Verdict badge colours — prototype `.verdict` and its `[data-level]` overrides.
 *
 * This is the one pair of colours the level ramp cannot supply: the ramp value
 * is a saturated dot/marker colour, and pairing it with its own pale tint drops
 * the badge text below WCAG AA. The prototype therefore pairs a darker text
 * tone with a hand-picked wash, and those pairs differ per scheme, which the
 * single-value `colorsTuple` ramps deliberately do not. They reach components
 * as `--news-tone-level-<level>-badge-text` / `-badge-bg` (see
 * `cssVariablesResolver`), so no hex code is repeated outside this file.
 */
export const levelBadgeTokens = {
  light: {
    none: { text: "#11684e", background: "#def6eb" },
    low: { text: "#805706", background: "#fff2c8" },
    medium: { text: "#a44408", background: "#ffead8" },
    // The prototype lets `high` fall through to `--red` on `--marked`.
    high: { text: lightTokens.red, background: lightTokens.marked },
  },
  dark: {
    none: { text: "#85e8c1", background: "#183f39" },
    low: { text: "#ffdc76", background: "#493c23" },
    medium: { text: "#ffbc83", background: "#543528" },
    // Dark `--red` on dark `--marked`.
    high: { text: darkTokens.red, background: darkTokens.marked },
  },
} as const satisfies Record<
  "light" | "dark",
  Record<LevelKey, { text: string; background: string }>
>;

/** Badge variables of one scheme, ready for the CSS variable resolver. */
function badgeVariables(scheme: "light" | "dark"): Record<string, string> {
  const variables: Record<string, string> = {};
  for (const level of levelOrder) {
    variables[`--news-tone-level-${level}-badge-text`] = levelBadgeTokens[scheme][level].text;
    variables[`--news-tone-level-${level}-badge-bg`] = levelBadgeTokens[scheme][level].background;
  }
  return variables;
}

/**
 * Scheme-scoped variables Mantine cannot derive from a ramp.
 *
 * - `--news-tone-text` is the prototype's secondary body tone (`--text`,
 *   `#36445c` in light, `#d9e0ef` in dark); Mantine's `--mantine-color-text`
 *   points at `--ink` instead, so header controls use this variable.
 * - `--news-tone-bg` / `--news-tone-ink` are the prototype's page pair
 *   (`--bg` + `--ink`). Mantine's `--mantine-color-body` is white in the light
 *   scheme, while the prototype tints the page one step away from the cards, so
 *   the document paints itself from these two variables instead.
 * - `--mantine-color-body` itself is re-pointed at the paper token: the ramps
 *   spend their `body` slot on the page colour, which would paint every card,
 *   input and dialog in the page's own tone. The prototype keeps surfaces one
 *   step lighter than the page (`--paper` against `--bg`) in both schemes.
 * - `--news-tone-level-<level>-badge-text` / `-badge-bg` are the verdict badge
 *   pairs from `levelBadgeTokens`.
 * - `--news-tone-quote` is the prototype's `--quote` wash (`#f3f7ff` in light,
 *   `#222f4a` in dark). Mantine's blockquote reads one variable per scheme, so
 *   pointing both at this one keeps the wash in a single place.
 * - `--news-tone-count-bg` is the prototype's `--pale` (`--accentPale`), the
 *   fill of the findings counter next to the card title.
 * - `--mantine-color-error` defaults to shade 8 in the dark scheme, which would
 *   make error text nearly invisible; the prototype's dark `--red` lives on
 *   shade 4 of the alert ramp.
 *
 * Every other prototype token maps onto a Mantine variable through the ramps
 * above; the full table lives in the task document.
 */
export const cssVariablesResolver: CSSVariablesResolver = () => ({
  variables: {},
  light: {
    "--news-tone-text": lightTokens.text,
    "--news-tone-bg": lightTokens.bg,
    "--news-tone-ink": lightTokens.ink,
    "--mantine-color-body": lightTokens.paper,
    "--news-tone-quote": lightTokens.quote,
    "--news-tone-count-bg": lightTokens.accentPale,
    ...badgeVariables("light"),
  },
  dark: {
    "--news-tone-text": darkTokens.text,
    "--news-tone-bg": darkTokens.bg,
    "--news-tone-ink": darkTokens.ink,
    "--mantine-color-body": darkTokens.paper,
    "--news-tone-quote": darkTokens.quote,
    "--news-tone-count-bg": darkTokens.accentPale,
    ...badgeVariables("dark"),
    "--mantine-color-error": "var(--mantine-color-red-4)",
  },
});
