// Add emoji from the latest Unicode emoji-test.txt that data/emojis.json
// doesn't have yet: names / keywords from CLDR, placed next to their Unicode
// neighbours, with skin-tone variants wired up. Only families every provider
// can draw are added; the rest wait for a later run.
import { TONE_CODES, type Emoji } from "../../src/types.ts";
import type { EmojisJson } from "./common.ts";

const TONES = TONE_CODES.slice(1) as readonly string[];
const TONE_WORDS = ["light", "medium_light", "medium", "medium_dark", "dark"];
const strip = (s: string) => s.replaceAll("️", "");
const hex = (s: string) => [...s].map(c => c.codePointAt(0)!.toString(16));
const tonesOf = (s: string) => hex(s).filter(c => TONES.includes(c));

export interface TestEntry {
  seq: string;
  version: string;
  name: string;
  group: string;
  subgroup: string;
}

/** Fully-qualified entries of emoji-test.txt, in file (CLDR) order. */
export const parseEmojiTest = (text: string): { version: string; entries: TestEntry[] } => {
  const version = text.match(/^# Version: ([\d.]+)/m)?.[1] ?? "?";
  const entries: TestEntry[] = [];
  let group = "", subgroup = "";
  for (const line of text.split("\n")) {
    const g = line.match(/^# group: (.+)/);
    if (g) { group = g[1]!.trim(); continue; }
    const sg = line.match(/^# subgroup: (.+)/);
    if (sg) { subgroup = sg[1]!.trim(); continue; }
    const m = line.match(/^([0-9A-F ]+?)\s*; fully-qualified\s*# \S+ E([\d.]+) (.+)$/);
    if (!m) continue;
    const seq = m[1]!.split(" ").map(c => String.fromCodePoint(parseInt(c, 16))).join("");
    entries.push({ seq, version: m[2]!, name: m[3]!.trim(), group, subgroup });
  }
  return { version, entries };
};

/** CLDR annotations (keywords + tts names) from en.xml / annotationsDerived en.xml. */
export const parseCldr = (...xmls: string[]) => {
  const kw = new Map<string, string[]>(), tts = new Map<string, string>();
  const unescape = (s: string) =>
    s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  for (const xml of xmls) {
    for (const m of xml.matchAll(/<annotation cp="([^"]+)"( type="tts")?>([^<]*)<\/annotation>/g)) {
      const cp = strip(unescape(m[1]!)), text = unescape(m[3]!);
      if (m[2]) tts.set(cp, text);
      else kw.set(cp, text.split("|").map(t => t.trim()).filter(Boolean));
    }
  }
  return { kw, tts };
};

const snake = (name: string) =>
  name.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ").replace(/['’.!]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

const nameFor = (e: TestEntry): string => {
  const cps = [...e.seq].map(c => c.codePointAt(0)!);
  if (cps.length === 2 && cps.every(c => c >= 0x1f1e6 && c <= 0x1f1ff)) {
    return "flag_" + cps.map(c => String.fromCharCode(c - 0x1f1e6 + 97)).join("");
  }
  return snake(e.name);
};

const versionNumber = (v: string) => Number(v.endsWith(".0") ? v.slice(0, -2) : v);

export interface NewEmojiResult {
  data: EmojisJson;
  secondary: Record<string, string[]>;
  standard: string;
  added: { surrogates: string; name: string; category: string; version: string; tones: number }[];
  converted: { surrogates: string; name: string; to: "hasDiversity" | "hasMultiDiversity"; tones: number }[];
  waiting: { surrogates: string; name: string; version: string }[];
}

interface Family {
  parent: TestEntry;
  existing: Emoji | undefined;
  children: TestEntry[];
}

export const addNewEmoji = (
  oldData: EmojisJson,
  oldSecondary: Record<string, string[]>,
  emojiTest: string,
  cldr: ReturnType<typeof parseCldr>,
  canRender: (surrogates: string) => boolean,
): NewEmojiResult => {
  const { version: standard, entries } = parseEmojiTest(emojiTest);
  const old = oldData.emojis;
  const isChild = (e: Emoji) => e.hasDiversityParent || e.hasMultiDiversityParent;
  const nPrimary = old.findIndex(isChild);
  const have = new Set(old.map(e => strip(e.surrogates)));
  const byName = new Map(entries.filter(e => tonesOf(e.seq).length === 0).map(e => [e.name, e]));
  const existingBySeq = new Map(old.slice(0, nPrimary).map(e => [strip(e.surrogates), e]));

  // ---- group missing sequences into families ------------------------------
  const families = new Map<string, Family>();
  const family = (parent: TestEntry) => {
    const k = strip(parent.seq);
    if (!families.has(k)) families.set(k, { parent, existing: existingBySeq.get(k), children: [] });
    return families.get(k)!;
  };
  for (const e of entries) {
    if (have.has(strip(e.seq))) continue;
    if (tonesOf(e.seq).length === 0) { family(e); continue; }
    const parent = byName.get(e.name.split(":")[0]!.trim());
    if (parent) family(parent).children.push(e);
  }

  const result: NewEmojiResult = { data: oldData, secondary: oldSecondary, standard, added: [], converted: [], waiting: [] };
  const accepted: Family[] = [];
  for (const f of families.values()) {
    const multi = f.children.some(c => new Set(tonesOf(c.seq)).size > 1) ||
      !!f.existing?.hasMultiDiversity;
    const single = !multi && (f.children.length > 0 || !!f.existing?.hasDiversity);
    // Tiles the generator would draw for this family.
    const draws = [
      ...(f.existing ? [] : [f.parent.seq]),
      ...(single ? f.children.map(c => c.seq) : []),
    ];
    if (draws.every(canRender)) accepted.push(f);
    else result.waiting.push({ surrogates: f.parent.seq, name: f.parent.name, version: f.parent.version });
  }
  if (accepted.length === 0) return result;

  // ---- working copies ---------------------------------------------------------
  const clone = (e: Emoji): Emoji => structuredClone(e);
  const primaries = old.slice(0, nPrimary).map(clone);
  const childrenOf = new Map<Emoji, Emoji[]>();
  old.slice(0, nPrimary).forEach((orig, i) => {
    if (orig.diversityChildren) childrenOf.set(primaries[i]!, orig.diversityChildren.map(c => clone(old[c]!)));
  });
  const claimed = new Set(old.slice(0, nPrimary).flatMap(e => e.diversityChildren ?? []));
  const orphans = old.slice(nPrimary).filter((_, i) => !claimed.has(nPrimary + i)).map(clone);

  const cats = Object.entries(oldData.emojisByCategory);
  const catOf = new Map<Emoji, string>();
  primaries.forEach((p, i) => catOf.set(p, cats.find(([, [a, b]]) => a <= i && i < b)![0]));

  // Which data category a Unicode subgroup / group mostly lives in.
  const tally = (key: (e: TestEntry) => string) => {
    const t = new Map<string, Map<string, number>>();
    const bySeq = new Map(primaries.map(p => [strip(p.surrogates), p]));
    for (const e of entries) {
      const p = bySeq.get(strip(e.seq));
      if (!p) continue;
      const m = t.get(key(e)) ?? new Map<string, number>();
      m.set(catOf.get(p)!, (m.get(catOf.get(p)!) ?? 0) + 1);
      t.set(key(e), m);
    }
    return (k: string) => [...(t.get(k) ?? new Map()).entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  };
  const subgroupCat = tally(e => e.subgroup), groupCat = tally(e => e.group);
  const entryIndex = new Map(entries.map((e, i) => [strip(e.seq), i]));

  const names = new Set(Object.keys(oldData.nameToEmoji));
  const uniqueName = (n: string) => {
    if (!names.has(n)) { names.add(n); return n; }
    for (let i = 2; ; i++) if (!names.has(`${n}_${i}`)) { names.add(`${n}_${i}`); return `${n}_${i}`; }
  };

  const toneChild = (parentName: string, e: TestEntry, multi: boolean): Emoji => {
    const t = tonesOf(e.seq);
    const distinct = [...new Set(t)];
    const ids = distinct.map(x => TONES.indexOf(x));
    return {
      names: [
        `${parentName}_${ids.map(i => `tone${i + 1}`).join("_")}`,
        `${parentName}_${ids.map(i => `${TONE_WORDS[i]}_skin_tone`).join("_")}`,
      ],
      surrogates: e.seq,
      ...(multi ? { hasMultiDiversityParent: true } : { hasDiversityParent: true }),
      diversity: distinct,
      unicodeVersion: versionNumber(e.version),
    } as Emoji;
  };

  const newSecondary: [string, string[], Emoji][] = [];
  for (const f of accepted) {
    const multi = f.children.some(c => new Set(tonesOf(c.seq)).size > 1) || !!f.existing?.hasMultiDiversity;
    let parent: Emoji;
    if (f.existing) {
      parent = primaries.find(p => strip(p.surrogates) === strip(f.parent.seq))!;
      if (!parent.hasDiversity && !parent.hasMultiDiversity && f.children.length) {
        if (multi) parent.hasMultiDiversity = true;
        else parent.hasDiversity = true;
        result.converted.push({
          surrogates: parent.surrogates, name: parent.names[0]!,
          to: multi ? "hasMultiDiversity" : "hasDiversity", tones: f.children.length,
        });
      }
    } else {
      const name = uniqueName(nameFor(f.parent));
      parent = {
        names: [name],
        surrogates: f.parent.seq,
        ...(f.children.length ? (multi ? { hasMultiDiversity: true } : { hasDiversity: true }) : {}),
        unicodeVersion: versionNumber(f.parent.version),
      } as Emoji;
      const cat = subgroupCat(f.parent.subgroup) ?? groupCat(f.parent.group) ?? cats.at(-1)![0];
      catOf.set(parent, cat);
      primaries.splice(insertionPoint(f.parent, cat), 0, parent);
      if (!name.startsWith("flag_")) {
        const k = strip(f.parent.seq);
        const words = [...new Set([...(cldr.kw.get(k) ?? []), ...(cldr.tts.has(k) ? [cldr.tts.get(k)!] : [])])].sort();
        if (words.length) newSecondary.push([name, words, parent]);
      }
      result.added.push({ surrogates: parent.surrogates, name, category: cat, version: f.parent.version, tones: f.children.length });
    }
    if (f.children.length) {
      // Dataset order is a tone grid: 1-1, 1-2 … 1-5, 2-1, 2-2 … (same-tone = n-n).
      const rank = (c: TestEntry) => {
        const [a, b = a] = tonesOf(c.seq).map(t => TONES.indexOf(t));
        return a! * 5 + b!;
      };
      const kids = childrenOf.get(parent) ?? [];
      kids.push(...[...f.children].sort((x, y) => rank(x) - rank(y)).map(c => toneChild(parent.names[0]!, c, multi)));
      childrenOf.set(parent, kids);
    }
  }

  function insertionPoint(e: TestEntry, cat: string): number {
    const inCat = (i: number) => catOf.get(primaries[i]!) === cat;
    const posOf = (seq: string) => primaries.findIndex(p => strip(p.surrogates) === strip(seq));
    if (e.subgroup === "country-flag") {
      // Country flags are (mostly) ordered by name in this dataset: go between
      // the first pair of neighbouring flags that brackets the new name.
      const flagName = (p: Emoji) => entries[entryIndex.get(strip(p.surrogates)) ?? -1];
      let prev: string | null = null, last = -1;
      for (let i = 0; i < primaries.length; i++) {
        const t = flagName(primaries[i]!);
        if (!inCat(i) || t?.subgroup !== "country-flag") continue;
        if (prev !== null && prev.localeCompare(e.name) < 0 && t.name.localeCompare(e.name) > 0) return i;
        prev = t.name;
        last = i;
      }
      if (last >= 0) return last + 1;
    }
    // After the nearest preceding Unicode neighbour that's in the same category…
    const at = entryIndex.get(strip(e.seq))!;
    for (let j = at - 1; j >= 0; j--) {
      const i = posOf(entries[j]!.seq);
      if (i >= 0 && inCat(i)) return i + 1;
    }
    // …or before the nearest following one, or at the end of the category.
    for (let j = at + 1; j < entries.length; j++) {
      const i = posOf(entries[j]!.seq);
      if (i >= 0 && inCat(i)) return i;
    }
    let end = 0;
    primaries.forEach((p, i) => { if (catOf.get(p) === cat) end = i + 1; });
    return end;
  }

  // ---- flatten + renumber -----------------------------------------------------
  const emojis: Emoji[] = [...primaries];
  for (const p of primaries) emojis.push(...(childrenOf.get(p) ?? []));
  emojis.push(...orphans);
  const index = new Map(emojis.map((e, i) => [e, i]));

  let base = 0, skin = 0;
  for (const p of primaries) {
    const kids = childrenOf.get(p);
    const { spriteIndex: _s, diversityChildren: _d, ...rest } = p;
    const keyed: Emoji = { ...rest, spriteIndex: p.hasDiversity ? skin++ : base++ };
    if (kids?.length) keyed.diversityChildren = kids.map(k => index.get(k)!);
    // Keep the dataset's key order: names, surrogates, flags…, unicodeVersion, spriteIndex, diversityChildren.
    const ordered: Record<string, unknown> = { names: keyed.names, surrogates: keyed.surrogates };
    for (const k of ["hasDiversity", "hasMultiDiversity"] as const) if (keyed[k]) ordered[k] = true;
    ordered.unicodeVersion = keyed.unicodeVersion;
    ordered.spriteIndex = keyed.spriteIndex;
    if (keyed.diversityChildren) ordered.diversityChildren = keyed.diversityChildren;
    Object.keys(p).forEach(k => delete (p as any)[k]);
    Object.assign(p, ordered);
  }

  const emojisByCategory: Record<string, [number, number]> = {};
  for (const [c] of cats) {
    const idx = primaries.flatMap((p, i) => (catOf.get(p) === c ? [i] : []));
    emojisByCategory[c] = [idx[0]!, idx.at(-1)! + 1];
    if (idx.at(-1)! - idx[0]! + 1 !== idx.length) throw new Error(`category ${c} is not contiguous`);
  }

  // nameToEmoji: first name wins, plus `<parent>::skin-tone-N` for single-tone children.
  const nameToEmoji: Record<string, number> = {};
  emojis.forEach((e, i) => {
    for (const n of e.names) if (!(n in nameToEmoji)) nameToEmoji[n] = i;
    if (!e.hasDiversity) return;
    for (const c of e.diversityChildren ?? []) {
      const tone = TONES.indexOf(emojis[c]!.diversity![0]!) + 1;
      for (const n of e.names) {
        const k = `${n}::skin-tone-${tone}`;
        if (!(k in nameToEmoji)) nameToEmoji[k] = c;
      }
    }
  });

  // surrogateToEmoji: every glyph, the old FE0F-less aliases, and the same kind of alias for new non-ZWJ glyphs.
  const surrogateToEmoji: Record<string, number> = {};
  const bySurrogate = new Map(emojis.map((e, i) => [e.surrogates, i]));
  emojis.forEach((e, i) => { if (!(e.surrogates in surrogateToEmoji)) surrogateToEmoji[e.surrogates] = i; });
  for (const [k, v] of Object.entries(oldData.surrogateToEmoji)) {
    if (!(k in surrogateToEmoji)) surrogateToEmoji[k] = bySurrogate.get(old[v]!.surrogates)!;
  }
  const oldSurrogates = new Set(old.map(e => e.surrogates));
  emojis.forEach((e, i) => {
    const s = strip(e.surrogates);
    if (!oldSurrogates.has(e.surrogates) && s !== e.surrogates && !e.surrogates.includes("‍") && !(s in surrogateToEmoji)) {
      surrogateToEmoji[s] = i;
    }
  });

  // secondary.json: new keys go after the nearest preceding emoji that has one.
  const sec = Object.entries(oldSecondary);
  for (const [name, words, p] of newSecondary) {
    let at = sec.length;
    for (let i = primaries.indexOf(p) - 1; i >= 0; i--) {
      const hit = primaries[i]!.names.find(n => n in oldSecondary || sec.some(([k]) => k === n));
      if (hit) { at = sec.findIndex(([k]) => k === hit) + 1; break; }
    }
    sec.splice(at, 0, [name, words]);
  }

  result.data = {
    emojis,
    emojisByCategory,
    nameToEmoji,
    surrogateToEmoji,
    numDiversitySprites: skin,
    numNonDiversitySprites: base,
  };
  result.secondary = Object.fromEntries(sec);
  return result;
};
