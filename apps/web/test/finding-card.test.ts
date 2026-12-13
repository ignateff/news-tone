import { rubric } from "@news-tone/shared";
import { describe, expect, it } from "vitest";
import {
  expandAllLabel,
  fallbackTechniqueIcon,
  sourceLabel,
  strengthLabel,
  techniqueIcon,
} from "../src/app/_components/technique-icons";

/**
 * The prototype draws four of the six rubric techniques from its own sprite and
 * never shows the other two, so the card has to map all six on its own. These
 * tests pin that map: a technique the rubric grows later fails here instead of
 * silently rendering the fallback icon.
 */
const expectedTechniques = [
  "clickbait",
  "fear",
  "labels",
  "conspiracy",
  "false_dilemma",
  "anonymous_experts",
] as const;

describe("иконки приёмов", () => {
  it("знает все шесть техник рубрики", () => {
    expect(Object.keys(rubric.techniques).toSorted()).toEqual(expectedTechniques.toSorted());
  });

  it("каждой технике рубрики даёт иконку, и иконки попарно различны", () => {
    const icons = Object.keys(rubric.techniques).map((type) => techniqueIcon(type));
    for (const icon of icons) expect(icon).toBeTypeOf("object");
    // Identity of the component is what the render uses; equal icons would make
    // two techniques indistinguishable in the list.
    expect(new Set(icons).size).toBe(icons.length);
  });

  it("неизвестному типу даёт фолбэк-иконку, а не undefined", () => {
    expect(techniqueIcon("не-из-рубрики")).toBe(fallbackTechniqueIcon);
    expect(techniqueIcon("")).toBe(fallbackTechniqueIcon);
    expect(fallbackTechniqueIcon).toBeTruthy();
  });
});

describe("подпись источника цитаты", () => {
  it("называет поле контракта по-русски", () => {
    expect(sourceLabel("title")).toBe("Заголовок");
    expect(sourceLabel("body")).toBe("Текст");
  });

  it("неизвестное поле показывает как есть, а не пустую строку", () => {
    expect(sourceLabel("footer")).toBe("footer");
  });
});

describe("подпись интенсивности находки", () => {
  it("называет обе силы по-русски", () => {
    expect(strengthLabel(1)).toBe("Лёгкая формулировка");
    expect(strengthLabel(2)).toBe("Выраженный приём");
  });

  it("неизвестное значение показывает как есть, а не пустую строку", () => {
    expect(strengthLabel(3)).toBe("3");
    expect(strengthLabel(0)).toBe("0");
  });
});

describe("подпись кнопки «развернуть все»", () => {
  it("сворачивает, только когда раскрыты все находки", () => {
    expect(expandAllLabel(3, 3)).toBe("Свернуть все");
    expect(expandAllLabel(2, 3)).toBe("Развернуть все");
    expect(expandAllLabel(0, 3)).toBe("Развернуть все");
  });

  it("пустой список не считает «всё раскрыто»", () => {
    expect(expandAllLabel(0, 0)).toBe("Развернуть все");
  });
});
