// Fetch the vendor repos (sparse, blobless) at their pinned commit and at
// upstream HEAD, and work out which emoji we draw have different art.
import { $ } from "bun";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildFluentUIIndex } from "../../src/providers/fluentui.ts";
import { buildNotoIndex } from "../../src/providers/noto.ts";
import { buildTwemojiIndex } from "../../src/providers/twemoji.ts";
import type { CodepointMap, Provider } from "../../src/types.ts";
import { ROOT, drawnTiles, type EmojisJson } from "./common.ts";

// Only what the generator reads, so the checkouts stay small.
const SPARSE: Record<Provider, string[]> = {
  twemoji: ["/assets/svg/", "/LICENSE*"],
  "noto-emoji": ["/2D/svg/", "/svg/", "/LICENSE"],
  "fluentui-emoji": ["/assets/*/metadata.json", "/assets/**/Color/*.svg", "/LICENSE"],
};

const INDEXERS: Record<Provider, (root: string) => Promise<CodepointMap>> = {
  twemoji: buildTwemojiIndex,
  "noto-emoji": buildNotoIndex,
  "fluentui-emoji": buildFluentUIIndex,
};

export interface VendorCheckout {
  provider: Provider;
  url: string;
  pinned: string;
  head: string;
  /** Checkout of upstream HEAD (what we'd generate from). */
  headDir: string;
  /** Checkout of the commit currently pinned in the repo. */
  pinnedDir: string;
}

const submodules = async (): Promise<{ provider: Provider; url: string; pinned: string }[]> => {
  const gm = await readFile(join(ROOT, ".gitmodules"), "utf8");
  const out = [];
  for (const m of gm.matchAll(/path = vendor\/(\S+)\s+url = (\S+)/g)) {
    const provider = m[1] as Provider;
    const pinned = (await $`git -C ${ROOT} rev-parse :vendor/${provider}`.text()).trim();
    out.push({ provider, url: m[2]!, pinned });
  }
  return out;
};

const sparseCheckout = async (dir: string, provider: Provider, ref: string) => {
  await $`git -C ${dir} sparse-checkout set --no-cone ${SPARSE[provider]}`.quiet();
  await $`git -C ${dir} checkout -q --detach ${ref}`.quiet();
};

export const fetchVendors = async (cache: string): Promise<VendorCheckout[]> => {
  await mkdir(cache, { recursive: true });
  return Promise.all(
    (await submodules()).map(async ({ provider, url, pinned }) => {
      const headDir = join(cache, provider);
      const pinnedDir = join(cache, `${provider}@pinned`);
      if (!existsSync(headDir)) {
        await $`git clone -q --filter=blob:none --no-checkout ${url} ${headDir}`;
      } else {
        await $`git -C ${headDir} fetch -q origin`;
      }
      const head = (await $`git -C ${headDir} rev-parse origin/HEAD`.text()).trim();
      await sparseCheckout(headDir, provider, head);

      if (!existsSync(pinnedDir)) {
        await $`git -C ${headDir} worktree add -q --no-checkout --detach ${pinnedDir} ${pinned}`;
      }
      await sparseCheckout(pinnedDir, provider, pinned);
      return { provider, url, pinned, head, headDir, pinnedDir };
    }),
  );
};

const digest = async (path: string | undefined): Promise<string | null> => {
  if (!path) return null;
  return new Bun.CryptoHasher("sha256").update(await Bun.file(path).arrayBuffer()).digest("hex");
};

export interface VendorChange {
  provider: Provider;
  pinned: string;
  head: string;
  /** Surrogates of drawn emoji whose upstream art was added, changed or removed. */
  changed: string[];
}

/** Per provider: which drawn emoji have different upstream art at HEAD than at the pin. */
export const vendorChanges = async (
  vendors: VendorCheckout[],
  data: EmojisJson,
): Promise<VendorChange[]> => {
  const tiles = drawnTiles(data);
  return Promise.all(
    vendors.map(async v => {
      const [before, after] = await Promise.all([
        INDEXERS[v.provider](v.pinnedDir),
        INDEXERS[v.provider](v.headDir),
      ]);
      const changed: string[] = [];
      for (const { emoji, key } of tiles) {
        const [a, b] = await Promise.all([digest(before.get(key)), digest(after.get(key))]);
        if (a !== b) changed.push(emoji.surrogates);
      }
      return { provider: v.provider, pinned: v.pinned, head: v.head, changed };
    }),
  );
};

/** Point the vendor/ gitlinks at the commits we generated from. */
export const pinVendors = async (vendors: VendorCheckout[]): Promise<void> => {
  for (const v of vendors) {
    await $`git -C ${ROOT} update-index --cacheinfo 160000,${v.head},vendor/${v.provider}`;
  }
};

export const indexer = INDEXERS;
