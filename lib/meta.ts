import layout from "../data/layout.json" with { type: "json" };
import { PROVIDERS, type SpriteMeta } from "./types.js";

/**
 * Sprite-sheet layout constants. Read these instead of hard-coding cell
 * size or grid dimensions in your CSS / canvas code so you don't drift
 * out of sync with the published sheets.
 *
 * @example
 * ```ts
 * import { meta } from "emoji-sprites";
 * // CSS:
 * //   width: ${meta.cell}px; height: ${meta.cell}px;
 * ```
 */
export const meta: SpriteMeta = {
  cell: layout.cell,
  base: { ...layout.base },
  skin: { ...layout.skin },
  providers: PROVIDERS,
};
