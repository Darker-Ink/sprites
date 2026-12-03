# Changelog

Versions follow [semver](https://semver.org): **minor** releases add emoji (new Unicode standards, new skin tones), **patch** releases update art (a vendor redraws emoji we use, or newer Fluent UI art from Windows), and **major** releases are breaking API changes. Tile positions can move in any release, so always use `tilePosition()` / `meta` from the same version as the sprites.

## 1.0.1 (2026-12-03)

### Changes

- `CHANGELOG.md` is now included in the package
- Sprite grid sizes now come from `data/layout.json`, shared by `meta` and the generator
- Fluent UI fallbacks for mixed skin-tone couples and the skin-tone swatches updated to the current Windows art (not drawn on the sheets, so the sprites are unchanged)

## 1.0.0 (2026-12-03)

### New emoji

- Unicode Emoji 16.0 and 17.0: 🫪 🫩 🫈 🧑‍🩰 🫆 🫍 🪾 🫜 🪊 🪉 🛘 🪎 🪏 🫯 🫟 🇨🇶
- 🧑‍🩰 ballet dancer with 5 skin-tone variants

### New skin tones

- 👯 👯‍♂️ 👯‍♀️ 🤼 🤼‍♂️ 🤼‍♀️: 25 skin-tone variants each

### Art updates

- Twemoji 17.0.3, latest Noto and Fluent UI
- Fluent UI: Emoji 16.0/17.0, couples and families from Segoe UI Emoji 1.70

### Changes

- Skin-tone sheets are now 10 × 32
- `tilePosition()` returns tiles for multi-person emoji (🤝, 👫, 🧑‍🤝‍🧑…) instead of `null`
