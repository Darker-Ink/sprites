#!/usr/bin/env bun
// Monthly update. Checks, in order:
//   1. vendor repos: did the art of any emoji we draw change upstream?
//   2. Unicode: are there emoji in the latest standard we can now add?
//   3. Windows: is there a newer Segoe UI Emoji to refresh Fluent UI fallbacks
//      (the emoji microsoft/fluentui-emoji hasn't published) from?
// If anything changed it updates data + sprites, pins vendors, bumps the
// version (minor: new emoji, patch: art only) and writes a CHANGELOG entry.
//
// --force regenerates and releases (patch) even when nothing changed.
//
// usage: bun scripts/update/run.ts [--dry-run] [--force] [--cache DIR] [--font FILE] [--skip-font]
import { $ } from "bun";
import { existsSync } from "node:fs";
import { appendFile, copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { isFlag, isStandaloneRegionalIndicator, stemOf } from "../../src/codepoints.ts";
import { defaults } from "../../src/config.ts";
import { buildFallbackIndex, buildNotoLetterMap, resolveSvg, type ResolverContext } from "../../src/resolve.ts";
import { PROVIDERS, type CodepointMap, type Emoji, type Provider } from "../../src/types.ts";
import { drawnTiles, loadData, path, type EmojisJson } from "./common.ts";
import { compareVersions, fetchLatestFont, fontVersion, type FontInfo } from "./font.ts";
import { addNewEmoji, parseCldr } from "./new-emoji.ts";
import { fetchVendors, indexer, pinVendors, vendorChanges } from "./vendors.ts";

const { values: opts } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    "dry-run": { type: "boolean" },
    force: { type: "boolean" },
    cache: { type: "string", default: path(".update-cache") },
    font: { type: "string" },
    "skip-font": { type: "boolean" },
    python: { type: "string", default: process.env.PYTHON ?? "python3" },
  },
});
const dry = !!opts["dry-run"];
const cache = opts.cache!;
const log = (msg: string) => console.log(msg);

const EMOJI_TEST = "https://www.unicode.org/Public/emoji/latest/emoji-test.txt";
const CLDR = "https://raw.githubusercontent.com/unicode-org/cldr/main/common";

interface State {
  emojiStandard: string;
  font: { version: string; sha256: string; source: string };
  fontFallbacks: string[];
}

const text = async (url: string) => {
  const res = await fetch(url, { headers: { "user-agent": "emoji-sprites-updater" } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
};
const json = (v: unknown) => JSON.stringify(v, null, 4);
const list = (xs: string[], max = 60) =>
  xs.length > max ? `${xs.slice(0, max).join(" ")} and ${xs.length - max} more` : xs.join(" ");

// ---------------------------------------------------------------------------

const state: State = await Bun.file(path("scripts/update/state.json")).json();
let data = await loadData();
let secondary: Record<string, string[]> = await Bun.file(path("data/secondary.json")).json();

log("fetching vendor repos…");
const vendors = await fetchVendors(join(cache, "vendors"));
const vchanges = await vendorChanges(vendors, data);
for (const v of vchanges) log(`  ${v.provider}: ${v.changed.length} drawn emoji changed upstream`);

// Resolver over upstream HEAD + our fallbacks: what the generator would draw.
const providerIndex = new Map<Provider, CodepointMap>();
for (const v of vendors) providerIndex.set(v.provider, await indexer[v.provider](v.headDir));
const config = defaults();
const fallbackIndex = new Map<Provider, CodepointMap>();
for (const p of PROVIDERS) fallbackIndex.set(p, await buildFallbackIndex(config.fallbacks, p));
const ctx: ResolverContext = {
  config, providerIndex, fallbackIndex,
  notoLetterByCp: buildNotoLetterMap(providerIndex.get("noto-emoji")!),
};
const canRender = (surrogates: string) =>
  PROVIDERS.every(p => resolveSvg(ctx, p, { surrogates } as Emoji) !== null);

log("checking the latest Unicode emoji standard…");
const cldr = parseCldr(
  await text(`${CLDR}/annotations/en.xml`),
  await text(`${CLDR}/annotationsDerived/en.xml`),
);
const fresh = addNewEmoji(data, secondary, await text(EMOJI_TEST), cldr, canRender);
log(`  Emoji ${fresh.standard}: ${fresh.added.length} new, ${fresh.converted.length} gained skin tones, ${fresh.waiting.length} waiting for art`);
data = fresh.data;
secondary = fresh.secondary;

// ---- Fluent UI fallbacks from Segoe UI Emoji -----------------------------------
const fluent = providerIndex.get("fluentui-emoji")!;
const fbDir = path("fallbacks", "fluentui-emoji");
const fromFont = new Set(state.fontFallbacks);
// Font-made fallbacks Microsoft has since published in the repo: the repo wins.
const superseded = [...fromFont].filter(stem => fluent.has(stem));
// Every emoji the repo lacks except flags and regional letters (Windows has no
// art for those): drawn tiles plus the variants not laid out on the sheets
// (mixed-skin-tone couples, skin-tone swatches). Hand-made files are left alone.
const drawn = new Set(drawnTiles(data).map(t => t.key));
const seen = new Set<string>();
const targets = data.emojis
  .map(emoji => ({ emoji, key: stemOf(emoji) }))
  .filter(({ key }) => !seen.has(key) && seen.add(key))
  .filter(({ emoji, key }) => !isFlag(emoji) && !isStandaloneRegionalIndicator(emoji) && !fluent.has(key))
  .filter(({ key }) => fromFont.has(key) || !existsSync(join(fbDir, `${key}.svg`)));

let font: FontInfo | null = null;
if (!opts["skip-font"]) {
  try {
    if (opts.font) {
      const buf = await readFile(opts.font);
      font = {
        path: opts.font, version: fontVersion(buf),
        sha256: new Bun.CryptoHasher("sha256").update(buf).digest("hex"), source: opts.font,
      };
    } else {
      log("fetching the latest Segoe UI Emoji…");
      font = await fetchLatestFont(join(cache, "font"), log);
    }
    log(`  Segoe UI Emoji ${font.version} from ${font.source} (ours: ${state.font.version})`);
    if (compareVersions(font.version, state.font.version) < 0) {
      log("  older than the font our fallbacks came from; not using it");
      font = null;
    }
  } catch (err) {
    log(`  ::warning::skipping the font step: ${err instanceof Error ? err.message : err}`);
    font = null;
  }
}

const fontChanged: string[] = []; // drawn on the sheets: worth a release
const fontChangedOther: string[] = []; // not drawn: committed without a release
const fontMade = new Set([...fromFont].filter(s => !superseded.includes(s)));
if (font && targets.length) {
  const out = join(cache, "font-svgs");
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const seqFile = join(cache, "font-targets.txt");
  await writeFile(seqFile, targets.map(t => t.key).join("\n") + "\n");
  await $`${opts.python} ${path("scripts/extract-font-svgs.py")} ${font.path} -o ${out} --sequences ${seqFile} --quiet`.quiet();
  for (const { emoji, key } of targets) {
    const made = join(out, `${key}.svg`);
    if (!existsSync(made)) continue; // the font doesn't have it (yet)
    const dest = join(fbDir, `${key}.svg`);
    const before = existsSync(dest) ? await readFile(dest) : null;
    const after = await readFile(made);
    fontMade.add(key);
    if (before && before.equals(after)) continue;
    (drawn.has(key) ? fontChanged : fontChangedOther).push(emoji.surrogates);
    if (!dry) await copyFile(made, dest);
  }
}
log(`  Fluent UI fallbacks: ${fontChanged.length} drawn + ${fontChangedOther.length} other new/updated from the font, ${superseded.length} now in the repo`);

// ---- anything to do? ---------------------------------------------------------------
const vendorChanged = vchanges.filter(v => v.changed.length);
const newEmoji = fresh.added.length + fresh.converted.length > 0;
// Drawn tiles that Microsoft has since published show up as vendor changes.
const detected = vendorChanged.length > 0 || newEmoji || fontChanged.length > 0;
const housekeeping = fontChangedOther.length > 0 || superseded.length > 0;
const changed = detected || !!opts.force;
const fontUsed = !!font && fontChanged.length + fontChangedOther.length > 0;
const newState = () => json({
  emojiStandard: compareVersions(fresh.standard, state.emojiStandard) > 0 && fresh.waiting.length === 0
    ? fresh.standard : state.emojiStandard,
  font: fontUsed ? { version: font!.version, sha256: font!.sha256, source: font!.source } : state.font,
  fontFallbacks: [...fontMade].sort(),
}) + "\n";

const output = async (vals: Record<string, string>) => {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  for (const [k, v] of Object.entries(vals)) await appendFile(file, `${k}=${v}\n`);
};

if (!changed && housekeeping) {
  // Only fallback files nothing draws: commit them, no release.
  const title = `chore: refresh fluent ui fallbacks from segoe ui emoji ${font?.version ?? state.font.version}`;
  log(`\n${title}: ${fontChangedOther.length} updated, ${superseded.length} removed (no release)`);
  if (!dry) {
    for (const stem of superseded) await rm(join(fbDir, `${stem}.svg`), { force: true });
    await writeFile(path("scripts/update/state.json"), newState());
  }
  await output({ changed: "true", bump: "none", title });
  process.exit(0);
}

if (!changed) {
  log("\nno changes");
  await output({ changed: "false" });
  process.exit(0);
}

// ---- version + changelog -------------------------------------------------------------
const pkgText = await readFile(path("package.json"), "utf8");
const current = JSON.parse(pkgText).version as string;
const [maj, min, pat] = current.split(".").map(Number) as [number, number, number];
const bump = newEmoji ? "minor" : "patch";
const version = bump === "minor" ? `${maj}.${min + 1}.0` : `${maj}.${min}.${pat + 1}`;
const today = new Date().toISOString().slice(0, 10);
const NAMES: Record<Provider, string> = { twemoji: "Twemoji", "fluentui-emoji": "Fluent UI", "noto-emoji": "Noto" };

const notes: string[] = [];
if (fresh.added.length) {
  notes.push("### New emoji", "");
  for (const a of fresh.added) {
    notes.push(`- ${a.surrogates} \`${a.name}\`${a.tones ? ` with ${a.tones} skin-tone variants` : ""} (Emoji ${a.version})`);
  }
  notes.push("");
}
if (fresh.converted.length) {
  notes.push("### New skin tones", "");
  for (const c of fresh.converted) notes.push(`- ${c.surrogates} \`${c.name}\`: ${c.tones} skin-tone variants`);
  notes.push("");
}
const art = [
  ...vendorChanged.map(v => `- ${NAMES[v.provider]} (\`${v.pinned.slice(0, 7)}\` → \`${v.head.slice(0, 7)}\`): ${list(v.changed)}`),
  ...(fontChanged.length ? [`- Fluent UI, from Segoe UI Emoji ${font!.version} (${font!.source}): ${list(fontChanged)}`] : []),
  ...(fontChangedOther.length ? [`- Fluent UI fallbacks not drawn on the sheets, from the same font: ${fontChangedOther.length} updated`] : []),
  ...(superseded.length ? [`- Fluent UI: ${superseded.length} emoji now use Microsoft's published art instead of the Windows font`] : []),
];
if (art.length) notes.push("### Art updates", "", ...art, "");
if (!detected) notes.push("### Maintenance", "", "- Sprites regenerated from the current sources (forced run)", "");
if (fresh.waiting.length) {
  notes.push("### Waiting for art", "", `From Unicode Emoji ${fresh.standard}, added once every provider has art: ${list(fresh.waiting.map(w => w.surrogates))}`, "");
}
const section = `## ${version} (${today})\n\n${notes.join("\n").trim()}\n`;
const title = newEmoji
  ? `feat: add ${fresh.added.length} new emoji` + (fresh.converted.length ? `, ${fresh.converted.length} gain skin tones` : "")
  : detected ? "chore: update emoji art" : "chore: regenerate sprites";

log(`\n${section}`);
const notesFile = join(cache, "release-notes.md");
await mkdir(cache, { recursive: true });
await writeFile(notesFile, section);

if (dry) {
  log(`dry run: would release ${version} (${bump})`);
  await output({ changed: "true", bump, version, title, notes: notesFile });
  process.exit(0);
}

// ---- write everything --------------------------------------------------------------
await writeFile(path("data/emojis.json"), json(data));
await writeFile(path("data/secondary.json"), json(secondary));
for (const stem of superseded) await rm(join(fbDir, `${stem}.svg`), { force: true });
await writeFile(path("scripts/update/state.json"), newState());

await fitLayout(data);
await pinVendors(vendors);

log("regenerating sprites…");
await $`bun ${path("src/cli.ts")} --vendor ${join(cache, "vendors")} --strict --quiet`;
await $`bun run build`.cwd(path()).quiet();

await writeFile(path("package.json"), pkgText.replace(`"version": "${current}"`, `"version": "${version}"`));
const changelog = existsSync(path("CHANGELOG.md")) ? await readFile(path("CHANGELOG.md"), "utf8") : "# Changelog\n";
await writeFile(path("CHANGELOG.md"), changelog.replace(/^# Changelog\n+/, `# Changelog\n\n${section}\n`));

await output({ changed: "true", bump, version, title, notes: notesFile });
log(`updated to ${version}`);

// Grow the sheets (rows only) when the emoji no longer fit, keeping docs in step.
async function fitLayout(d: EmojisJson) {
  const layoutPath = path("data/layout.json");
  const layout = await Bun.file(layoutPath).json();
  const docs = [path("README.md"), path("lib/types.ts")];
  let grew = false;
  for (const [sheet, n] of [["base", d.numNonDiversitySprites], ["skin", d.numDiversitySprites]] as const) {
    const { cols, rows } = layout[sheet];
    const need = Math.ceil(n / cols);
    if (need <= rows) continue;
    grew = true;
    layout[sheet].rows = need;
    for (const doc of docs) {
      const t = await readFile(doc, "utf8");
      await writeFile(doc, t
        .replaceAll(`${cols} × ${rows}`, `${cols} × ${need}`)
        .replaceAll(`cols: ${cols}, rows: ${rows}`, `cols: ${cols}, rows: ${need}`));
    }
    log(`  ${sheet} sheet grows to ${cols} × ${need}`);
  }
  if (grew) await writeFile(layoutPath, json(layout));
}
