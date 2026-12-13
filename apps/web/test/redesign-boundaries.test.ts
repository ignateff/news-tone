import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * KB-021: the boundary of the redesign. Three things the approved prototype
 * offers are deliberately *not* part of the application, and this test states
 * them as rules over the source rather than as a hope:
 *
 *  - no HTML is injected: every node comes from a React element, so the
 *    analysed text can never become markup;
 *  - the analysed text is not persisted: it lives in component state and leaves
 *    the page only in the request the reader sends;
 *  - the prototype's demo machinery (the state hash, the «Примеры» picker, the
 *    «Новый разбор» button, its canned examples) is not ported. The prototype
 *    file stays in the repository as a read-only reference for the design.
 *
 * The rules are checked against the source tree, not against a render, because
 * what they forbid is a *capability*: a helper that stores the text is a
 * violation even when today's code path never calls it.
 */

const SOURCE_ROOT = new URL("../src", import.meta.url).pathname;

/** Every source file of the web app, as `relative path -> text`. */
function sources(): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(tsx?|css)$/.test(entry.name)) {
        files.set(relative(SOURCE_ROOT, path), readFileSync(path, "utf8"));
      }
    }
  };
  walk(SOURCE_ROOT);
  return files;
}

const SOURCES = sources();

/** Fails with the offending `file: line` for every match of `pattern`. */
function expectNoMatch(pattern: RegExp, why: string) {
  const offenders: string[] = [];
  for (const [file, text] of SOURCES) {
    for (const [index, line] of text.split("\n").entries()) {
      if (pattern.test(line)) offenders.push(`${file}:${index + 1}: ${line.trim()}`);
    }
  }
  expect(offenders, why).toEqual([]);
}

describe("границы редизайна (KB-021)", () => {
  it("читает дерево исходников, а не пустой список файлов", () => {
    // A broken walk would make every rule below vacuously true.
    expect([...SOURCES.keys()]).toContain("app/page.tsx");
    expect([...SOURCES.keys()]).toContain("app/_components/FindingCard.tsx");
    expect(SOURCES.size).toBeGreaterThan(10);
  });

  it("не вставляет HTML: текст новости остаётся текстом", () => {
    expectNoMatch(
      /dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|document\.write/,
      "the app renders React elements only",
    );
  });

  it("не сохраняет текст новости ни в браузере, ни в cookie", () => {
    // Mantine itself keeps the *colour scheme* in localStorage; the app must not
    // reach for any storage API of its own, so the material cannot follow the
    // reader to the next visit.
    expectNoMatch(
      /localStorage|sessionStorage|document\.cookie|indexedDB|openDatabase|caches\./,
      "nothing about the analysed material is persisted",
    );
  });

  it("не переносит демонстрационную машинерию прототипа", () => {
    expectNoMatch(
      /location\.hash|hashchange|#example\b|\bПримеры для прототипа/,
      "the prototype's demo state machine is not ported",
    );
    expectNoMatch(/«?Примеры»/, "the prototype's demo controls are not ported");
    // KB-026: the text «Новый разбор» is the form heading (the prototype's
    // formTitle), so only the prototype *button* stays forbidden — its id, its
    // aria-label on a button, and its plus icon; the heading carries none of those.
    expectNoMatch(
      /id="new"|aria-label="Новый разбор"|#plus\b/,
      "the prototype's «Новый разбор» button is not ported (KB-026 heading text is allowed)",
    );
    // The prototype's canned examples, by their own headlines.
    for (const headline of ["Сенсация на кухне", "Закрытие сквера", "Открытие библиотеки"]) {
      expectNoMatch(new RegExp(headline), "the prototype's canned examples are not ported");
    }
  });

  it("ссылается на прототип только в комментариях, но не во время работы", () => {
    // Doc comments name the prototype as the source of every measured value;
    // that is the point. What must not exist is a runtime reference, which would
    // make the mock part of the shipped application.
    expectNoMatch(
      /(import|require|fetch|readFile)[^\n]*prototype\.html|(src|href)="[^"]*prototype\.html/,
      "the prototype stays a read-only reference",
    );
    // …while it is still shipped in the app package for the next comparison.
    expect(readFileSync(new URL("../news-tone.prototype.html", import.meta.url), "utf8")).toContain(
      "NewsTone",
    );
  });
});
