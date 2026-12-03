// Fetch the newest Segoe UI Emoji (seguiemj.ttf) from the latest Windows 11
// Insider base build. UUP dump's API lists the build's update packages, which
// download straight from Microsoft's CDN; on base builds the font is a whole
// file (not a delta) inside one ~1 GB package that wimlib reads on Linux.
import { $ } from "bun";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

const API = "https://api.uupdump.net";
const PACKAGE = /^microsoft-windows-client-desktop-required-package\.esd$/i;
const UA = { "user-agent": "emoji-sprites-updater" };

export interface FontInfo {
  path: string;
  /** e.g. "1.70" */
  version: string;
  sha256: string;
  /** e.g. "Windows 11 Insider Preview 29712.1000 (rs_prerelease)" */
  source: string;
}

const getJson = async (url: string) => {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return ((await res.json()) as any).response;
};

const buildNumber = (b: string) => b.split(".").map(Number);
const cmp = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
};
export const compareVersions = (a: string, b: string) => cmp(buildNumber(a), buildNumber(b));

/** Version string (name ID 5, "Version 1.70") read straight from the font's name table. */
export const fontVersion = (buf: Buffer): string => {
  const numTables = buf.readUInt16BE(4);
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    if (buf.toString("latin1", rec, rec + 4) !== "name") continue;
    const table = buf.readUInt32BE(rec + 8);
    const count = buf.readUInt16BE(table + 2);
    const strings = table + buf.readUInt16BE(table + 4);
    for (let r = 0; r < count; r++) {
      const at = table + 6 + r * 12;
      const [platform, , , nameId, length, offset] = [0, 2, 4, 6, 8, 10].map(o => buf.readUInt16BE(at + o));
      if (nameId !== 5 || platform !== 3) continue;
      const raw = buf.subarray(strings + offset!, strings + offset! + length!);
      const text = Buffer.from(raw).swap16().toString("utf16le");
      return text.replace(/^Version\s*/i, "").trim();
    }
  }
  throw new Error("font has no version string");
};

/** Newest Windows 11 Insider base builds (full packages, not deltas), newest first. */
const candidateBuilds = async () => {
  const res = await getJson(`${API}/listid.php?search=${encodeURIComponent("Windows 11 Insider Preview")}&sortByDate=1`);
  const builds: any[] = Object.values(res.builds);
  return builds
    .filter(b => b.arch === "amd64" && /\(rs_prerelease\)$/.test(b.title))
    .sort((a, b) => cmp(buildNumber(b.build), buildNumber(a.build)));
};

export const fetchLatestFont = async (dir: string, log = console.log): Promise<FontInfo> => {
  await mkdir(dir, { recursive: true });
  const errors: string[] = [];
  for (const build of (await candidateBuilds()).slice(0, 3)) {
    const esd = join(dir, "package.esd");
    try {
      const { files } = await getJson(`${API}/get.php?id=${build.uuid}&lang=en-us&edition=professional`);
      const [, file] = Object.entries<any>(files).find(([name]) => PACKAGE.test(name)) ?? [];
      if (!file) throw new Error("no desktop package in this build");

      log(`downloading ${(Number(file.size) / 1e9).toFixed(2)} GB package from ${build.title}`);
      const res = await fetch(file.url, { headers: UA });
      if (!res.ok) throw new Error(`download: HTTP ${res.status}`);
      await Bun.write(esd, res);
      const hasher = new Bun.CryptoHasher("sha1");
      for await (const chunk of Bun.file(esd).stream()) hasher.update(chunk);
      const sha1 = hasher.digest("hex");
      if (file.sha1 && sha1 !== file.sha1) throw new Error("download checksum mismatch");

      const listing = await $`wimlib-imagex dir ${esd} 1`.quiet().text();
      const inner = listing.split("\n").find(l => /\/seguiemj\.ttf$/i.test(l.trim()))?.trim();
      if (!inner) throw new Error("seguiemj.ttf not in package");
      await $`wimlib-imagex extract ${esd} 1 ${inner} --dest-dir=${dir} --no-acls`.quiet();

      const path = join(dir, "seguiemj.ttf");
      const buf = await readFile(path);
      return {
        path,
        version: fontVersion(buf),
        sha256: new Bun.CryptoHasher("sha256").update(buf).digest("hex"),
        source: build.title,
      };
    } catch (err) {
      errors.push(`${build.title}: ${err instanceof Error ? err.message : err}`);
    } finally {
      await rm(esd, { force: true });
    }
  }
  throw new Error(`couldn't fetch Segoe UI Emoji:\n  ${errors.join("\n  ")}`);
};
