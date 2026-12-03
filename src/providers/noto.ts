import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { normalizeKey } from "../codepoints.ts";
import type { CodepointMap } from "../types.ts";

// Upstream moved the SVGs from `svg/` to `2D/svg/` alongside Emoji 18.
const SVG_DIRS = ["2D/svg", "svg"];

const readSvgDir = async (
  root: string,
): Promise<{ dir: string; files: string[] } | null> => {
  for (const sub of SVG_DIRS) {
    const dir = join(root, sub);
    try {
      return { dir, files: await readdir(dir) };
    } catch {
      continue;
    }
  }
  return null;
};

export const buildNotoIndex = async (root: string): Promise<CodepointMap> => {
  const map: CodepointMap = new Map();

  const found = await readSvgDir(root);
  if (!found) {
    return map;
  }
  const { dir, files } = found;

  for (const f of files) {
    if (!f.endsWith(".svg") || !f.startsWith("emoji_u")) {
      continue;
    }

    const stem = f.slice("emoji_u".length, -4);
    const key = normalizeKey(stem.split("_"));
    if (!map.has(key)) {
      map.set(key, join(dir, f));
    }
  }

  return map;
};
