import { useEffect, useState } from "react";

/** One text a generated clip shows: the prop that holds it, its name and what it says unless the clip sets it. */
export interface CompositionText {
  id: string;
  label: string;
  default: string;
}

/**
 * The texts a composition declares in its `data-composition-variables` attribute (HyperFrames), in order; none for a
 * page without the attribute or with a broken one.
 */
export function compositionTexts(html: string): CompositionText[] {
  const attribute = /\bdata-composition-variables=(?:'([^']*)'|"([^"]*)")/.exec(html);
  if (!attribute) return [];
  try {
    const variables: unknown = JSON.parse(unescapeHtml(attribute[1] ?? attribute[2] ?? ""));
    if (!Array.isArray(variables)) return [];
    return variables.flatMap((variable: Record<string, unknown> | null) =>
      variable?.["type"] === "string" && typeof variable["id"] === "string" && typeof variable["default"] === "string"
        ? [{ id: variable["id"], label: typeof variable["label"] === "string" ? variable["label"] : variable["id"], default: variable["default"] }]
        : [],
    );
  } catch {
    return [];
  }
}

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'" };

function unescapeHtml(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|#39|apos);/g, (_, name: string) => ENTITIES[name]!);
}

/** The texts of the composition at project-relative `source`, read again when the file changes; none while unknown. */
export function useCompositionTexts(source: string | null): readonly CompositionText[] {
  const [texts, setTexts] = useState<readonly CompositionText[]>([]);
  useEffect(() => {
    setTexts([]);
    if (source === null || !/\.html?$/i.test(source)) return;
    let current = true;
    const read = () =>
      window.frameshell.files.read(source).then(
        (html) => current && setTexts(compositionTexts(html)),
        () => current && setTexts([]),
      );
    void read();
    const off = window.frameshell.files.onChanged((paths) => {
      if (paths.includes(source)) void read();
    });
    return () => {
      current = false;
      off();
    };
  }, [source]);
  return texts;
}
