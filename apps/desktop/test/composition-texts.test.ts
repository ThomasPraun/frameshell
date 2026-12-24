import { describe, expect, it } from "vitest";
import { compositionTexts } from "../src/renderer/src/composition-texts.js";

describe("compositionTexts", () => {
  it("lists the text variables of a composition, unescaped", () => {
    const html = `<html data-composition-variables='[{"id":"name","type":"string","label":"Name","default":"O&#39;Neil &amp; Co"},{"id":"ink","type":"color","label":"Ink","default":"#fff"},{"id":"role","type":"string","default":"Chef"}]'>`;
    expect(compositionTexts(html)).toEqual([
      { id: "name", label: "Name", default: "O'Neil & Co" },
      { id: "role", label: "role", default: "Chef" },
    ]);
  });

  it("finds none without the attribute or in a broken one", () => {
    expect(compositionTexts("<html><body></body></html>")).toEqual([]);
    expect(compositionTexts("<html data-composition-variables='[{'>")).toEqual([]);
    expect(compositionTexts(`<html data-composition-variables='{"id":"a"}'>`)).toEqual([]);
  });
});
