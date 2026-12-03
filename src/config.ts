import { resolve } from "node:path";
import layout from "../data/layout.json" with { type: "json" };
import { PROVIDERS, type Config, type Provider } from "./types.ts";

export const defaults = (): Config => ({
  output: resolve("sprites"),
  vendor: resolve("vendor"),
  fallbacks: resolve("fallbacks"),
  data: resolve("data/emojis.json"),
  providers: [...PROVIDERS],
  // Grid layout lives in data/layout.json so lib/meta.ts and the generator
  // always agree.
  cell: layout.cell,
  base: { ...layout.base },
  skin: { ...layout.skin },
  concurrency: 64,
  crossFallback: ["fluentui-emoji", "noto-emoji"],
  quiet: false,
});

export const isProvider = (s: string): s is Provider => {
  return (PROVIDERS as readonly string[]).includes(s);
};

export const parseProviderList = (s: string): Provider[] => {
  const items = s
    .split(",")
    .map(x => x.trim())
    .filter(Boolean);

  for (const item of items) {
    if (!isProvider(item)) {
      throw new Error(
        `Unknown provider "${item}". Valid: ${PROVIDERS.join(", ")}`,
      );
    }
  }

  return items as Provider[];
};
