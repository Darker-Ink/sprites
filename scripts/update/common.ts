import { dirname, join } from "node:path";
import { stemOf } from "../../src/codepoints.ts";
import { TONE_CODES, type Emoji } from "../../src/types.ts";

export const ROOT = join(dirname(new URL(import.meta.url).pathname), "..", "..");
export const path = (...p: string[]) => join(ROOT, ...p);

export interface EmojisJson {
  emojis: Emoji[];
  emojisByCategory: Record<string, [number, number]>;
  nameToEmoji: Record<string, number>;
  surrogateToEmoji: Record<string, number>;
  numDiversitySprites: number;
  numNonDiversitySprites: number;
}

export const loadData = async (): Promise<EmojisJson> =>
  Bun.file(path("data", "emojis.json")).json();

/** Every emoji the generator draws a tile for, in the same order. */
export const drawnTiles = (data: EmojisJson): { emoji: Emoji; key: string }[] => {
  const out: { emoji: Emoji; key: string }[] = [];
  for (const e of data.emojis) {
    if (e.hasDiversityParent || e.hasMultiDiversityParent || e.spriteIndex === undefined) continue;
    out.push({ emoji: e, key: stemOf(e) });
    if (!e.hasDiversity) continue;
    for (const tone of TONE_CODES.slice(1)) {
      const child = (e.diversityChildren ?? [])
        .map(i => data.emojis[i]!)
        .find(c => c.hasDiversityParent && c.diversity?.[0] === tone);
      if (child) out.push({ emoji: child, key: stemOf(child) });
    }
  }
  return out;
};
