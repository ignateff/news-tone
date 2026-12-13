import {
  IconAlertTriangle,
  IconClick,
  IconEyeOff,
  IconHelp,
  IconScale,
  IconTag,
  IconUserQuestion,
  type TablerIcon,
} from "@tabler/icons-react";
import { rubric } from "@news-tone/shared";

/**
 * Icon and label mapping of the findings card.
 *
 * The approved prototype draws one thematic icon per technique from its own SVG
 * sprite (`#click`, `#fear`, `#eye`, `#label` in
 * `apps/web/news-tone.prototype.html`); the browser needs real components, so
 * each sprite symbol is translated here once, to the closest Tabler icon. The
 * two rubric techniques the prototype never shows (its sample material only
 * triggers four) get a thematic icon of the same family.
 *
 * This module deliberately has no JSX, so `apps/web/test/finding-card.test.ts`
 * can assert the mapping in a node environment, and the card component stays the
 * only place that decides how an icon is laid out.
 */

/**
 * Prototype sprite symbol → Tabler icon:
 *
 * - `clickbait` ← `#click` (cursor with motion strokes) — `IconClick` is the
 *   same pointer-in-action drawing.
 * - `fear` ← `#fear` (triangle with an exclamation mark) — `IconAlertTriangle`
 *   is that exact warning glyph.
 * - `labels` ← `#label` (a price-tag with a punched hole) — `IconTag`.
 * - `conspiracy` ← `#eye` (an eye struck through) — `IconEyeOff`, the crossed-out
 *   eye, i.e. the "what is being hidden" hint the prototype draws.
 * - `false_dilemma` has no prototype symbol; two weighed options are what the
 *   technique describes, hence `IconScale`.
 * - `anonymous_experts` has no prototype symbol; an unnamed person under a
 *   question mark is `IconUserQuestion`.
 */
const TECHNIQUE_ICONS: Record<string, TablerIcon> = {
  clickbait: IconClick,
  fear: IconAlertTriangle,
  labels: IconTag,
  conspiracy: IconEyeOff,
  false_dilemma: IconScale,
  anonymous_experts: IconUserQuestion,
};

/**
 * Icon of a technique the rubric does not know.
 *
 * A finding always gets an icon: an unknown type is a contract drift, not a
 * reason to render `undefined` into an SVG slot.
 */
export const fallbackTechniqueIcon: TablerIcon = IconHelp;

/** The thematic icon of a rubric technique; unknown types get the fallback. */
export function techniqueIcon(type: string): TablerIcon {
  return TECHNIQUE_ICONS[type] ?? fallbackTechniqueIcon;
}

/** Human name of a technique; an unknown type is shown as the server spelled it. */
export function techniqueLabel(type: string): string {
  return rubric.techniques[type]?.label ?? type;
}

/** Source-field names of the contract, as the card spells them out. */
const SOURCE_LABELS: Record<string, string> = {
  title: "Заголовок",
  body: "Текст",
};

/** Human name of the field the quote was taken from. */
export function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source;
}

/**
 * Intensity labels of one finding's verified strength (KB-025): a local
 * wording vs a technique that noticeably changes perception. The badge
 * text is the encoding itself — colour never carries this alone.
 */
const STRENGTH_LABELS: Record<number, string> = {
  1: "Лёгкая формулировка",
  2: "Выраженный приём",
};

/** Human name of a finding's strength; an unknown value is shown as it arrived. */
export function strengthLabel(strength: number): string {
  return STRENGTH_LABELS[strength] ?? String(strength);
}

/**
 * Text of the expand-all button.
 *
 * "Свернуть все" only when every finding is open and there is at least one
 * finding to close; the prototype's `openItems.size === list.length` alone would
 * call an empty list "all open".
 */
export function expandAllLabel(openCount: number, total: number): string {
  return total > 0 && openCount === total ? "Свернуть все" : "Развернуть все";
}
