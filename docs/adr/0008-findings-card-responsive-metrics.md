# Responsive values of the findings card live in the CSS module, not the theme

The «Приёмы подачи» card (`apps/web/src/app/_components/FindingCard.tsx`) draws the prototype's finding rows with a Mantine `Accordion`: a control that is a real button inside a heading, a pale square with the technique icon, the technique name, the source badge, the chevron, and a panel with the verbatim quote on the quote wash and the reason line.

The prototype steps most of those numbers four times — 1050px, 830px, 720px and 390px — and the card has to follow it. Mantine's `styles` API is convenient for a single value, but it is emitted as an **inline style** on the element, and no media query in any stylesheet can override an inline style. A theme `styles` entry that also changes across breakpoints therefore cannot be expressed at all: the desktop value wins at every width, silently.

So the split is by _kind of value_, not by component:

- `theme.ts` keeps what a theme is for: the scheme-scoped tokens (`--news-tone-quote`, `--news-tone-count-bg`), the accordion's structural defaults (`variant`, `chevronPosition`, `chevronIconSize`, `order`, `transitionDuration`), the parts of the row that never change (`padding`, the name tone `--news-tone-text`, `font-weight`, tracking, `text-align`, the icon margins, the blockquote's flex row) and the `--bq-*` variables of the quote.
- `FindingCard.module.css` keeps every value with a breakpoint: row `min-height`, name `font-size`, the control and label gaps, the tile size and radius, the badge padding and size, the expand-all button size, the 54px explanation indent, and the quote's padding and font size.
- The module writes its rules as `.card <slot>` (two classes) rather than one, so it wins over Mantine's own single-class slot styles whichever stylesheet the bundler emits first.

The same reasoning applies to the "open row is the accent one" detail: a chevron colour set through `styles` would be an inline style that the `[data-rotate]` rule could never override, so the chevron colour lives in the module too.

## Considered options

- **Keep everything in `theme.ts` and use `!important` in the module** — makes every responsive value a specificity fight, and `!important` in a module that is loaded before Mantine's stylesheet is the fragile half of the pattern.
- **Do everything in the module** — the theme is where the scheme tokens and the component defaults of this design system already live (KB-016 set that precedent), and the unit tests in `apps/web/test/theme.test.ts` use it to pin the tokens; moving all of it would scatter the design values again.
- **`useMediaQuery` in the component** — re-renders the list on every resize, duplicates the breakpoints in JavaScript, and the first paint happens before hydration, so the card would flash at the desktop layout on a phone.

## Consequences

- A value that has a breakpoint must not be added to `theme.ts`; `apps/web/test/theme.test.ts` asserts that the responsive properties are _absent_ from the accordion and blockquote `styles`, so adding one back fails the unit suite.
- The theme tests keep pinning tokens and structure; the browser tests (`e2e/analyze.spec.ts`) pin the rendered behaviour — first row open, `aria-expanded`/`aria-controls` wired to a labelled region, the expand-all toggle, keyboard operation and the 375px layout with no horizontal scroll.
- The card is controlled (`value`/`onChange`) and resets its open rows while rendering from the identity of the `findings` array it was given, so every analysis starts with its first row open. A content fingerprint is not enough: the same material analysed twice (e.g. a withheld repeat with the same quotes) yields equal content, and the previous expansion would survive.
