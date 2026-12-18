# Top Bar Layout

[![CI](https://github.com/hwngtr/topbar-layout/actions/workflows/ci.yml/badge.svg)](https://github.com/hwngtr/topbar-layout/actions/workflows/ci.yml)

A GNOME Shell extension that gives every top bar indicator its own layout controls: **zone**, **exact slot**, **left/right spacing**, and **visibility**. Use it to spread out a crowded top bar, move indicators between the left, center, and right boxes, or hide the ones you never use.

Works on GNOME Shell **45–51** (Wayland and X11), with any panel extensions you already have installed.

## Features

- **Per-indicator control** for every built-in indicator, extension indicator, tray icon, and custom panel widget.
- **Move between zones**: Left, Center, or Right.
- **Pin an exact slot** inside a zone (`0` = first/leftmost). Offsets are resolved deterministically, so colliding or out-of-range values never lose an item.
- **Add horizontal spacing** before or after an individual item (0–128 px).
- **Hide individual indicators** without disabling the extension that provides them.
- **Stable identity**: AppIndicator tray icons are tracked by application id, not by transient D-Bus names; unnamed panel widgets no longer change key when moved between zones.
- **Non-destructive**: original box, position, style, and visibility are restored when you reset an item, reset all items, disable the extension, or lock the session.
- **Live preferences** grouped by current zone, with per-item reset and a live Refresh button that asks the running extension to rescan the panel.
- **Safe persistence**: settings are stored as validated, deterministically serialized JSON in GSettings.

## Installation

### From a release (recommended)

1. Download `topbar-layout@hwngtr.github.io.shell-extension.zip` from the [latest release](https://github.com/hwngtr/topbar-layout/releases/latest).
2. Install it:

   ```bash
   gnome-extensions install --force topbar-layout@hwngtr.github.io.shell-extension.zip
   ```

3. Enable it:

   ```bash
   gnome-extensions enable topbar-layout@hwngtr.github.io
   ```

   You can also enable it from the **Extensions** app.

4. **Log out and log back in.** GNOME Shell on Wayland only discovers newly installed extension UUIDs at session start. (On X11, press `Alt+F2`, type `r`, and press Enter.)

### From source

```bash
git clone https://github.com/hwngtr/topbar-layout.git
cd topbar-layout
./scripts/install.sh
```

The installer builds the bundle, installs it, enables the extension UUID with `gsettings`, and prints the command to open preferences. Log out and back in once after a first install or after updating the extension code.

Requirements for building from source: `bash`, `glib-compile-schemas` (from GLib), `zip`, and `gnome-extensions` (from GNOME Shell) for installing.

## Usage

Open the settings window:

```bash
gnome-extensions prefs topbar-layout@hwngtr.github.io
```

Or open **Extensions → Top Bar Layout → Preferences**.

Each indicator gets an expandable row:

| Control | What it does |
| --- | --- |
| **Zone** | `Default` keeps the item in its current GNOME box. `Left`, `Center`, or `Right` pins it to that zone. |
| **Position in zone** | Final slot inside the chosen zone. `0` is the first (leftmost) position of that zone. Ignored when Zone is `Default`. |
| **Left spacing (px)** | Extra space on the left of the item. |
| **Right spacing (px)** | Extra space on the right of the item. |
| **Hide from top bar** | Hides the item while leaving its extension enabled. |
| **Reset this item** | Restores the original zone, slot, spacing, and visibility. |

The **Refresh** button in the overview asks the running extension to rescan the top bar; **Reset All** clears every override at once.

### How ordering works

- Items with **Zone = Default** keep their current relative order in whatever box they are in.
- Items pinned to a zone are placed at their requested final slot. If two items request the same slot, they keep their original order and occupy consecutive slots. Offsets past the end of the zone are clamped to the end.
- Items stay updated when other extensions add, remove, or replace indicators.

### Just Perfection note

If you also run **Just Perfection** and move or pin **Clock & Calendar** here, set Just Perfection's **Clock → Clock Menu Position** back to **Center (default)** so the two extensions do not compete for the same indicator.

### Resetting or backing up configuration

All per-item overrides live in one GSettings key:

```bash
gsettings --schemadir ~/.local/share/gnome-shell/extensions/topbar-layout@hwngtr.github.io/schemas \
  get org.gnome.shell.extensions.topbar-layout item-configs
```

Reset everything from the command line:

```bash
gsettings --schemadir ~/.local/share/gnome-shell/extensions/topbar-layout@hwngtr.github.io/schemas \
  reset org.gnome.shell.extensions.topbar-layout item-configs
```

## Compatibility

- GNOME Shell 45, 46, 47, 48, 49, 50, 51
- GJS ESM extensions (GNOME 45+)
- Wayland and X11

## Development

```bash
npm test          # Node built-in test runner, pure logic tests
npm run check     # Syntax check JS files
./scripts/build.sh
```

The runtime bundle contains only `metadata.json`, `extension.js`, `prefs.js`, `lib/`, and `schemas/` (including the compiled schema). Unit tests cover config parsing/sanitization, key and label generation, and the deterministic box-ordering algorithm in [`lib/layout.js`](lib/layout.js).

Project layout:

```text
extension.js         GNOME Shell side: scans panel boxes, applies layout, restores state
prefs.js             GTK4 / libadwaita preferences UI
lib/layout.js        Pure parsing, labels, and layout-order engine (shared + unit tested)
schemas/             GSettings schema
scripts/build.sh     Compiles schemas and builds the extension zip
scripts/install.sh   Builds, installs, and enables the extension locally
tests/               Node tests
.github/workflows/   CI on pushes/PRs and release asset on version tags
```

### Releasing

Push a version tag to build and attach the extension zip to a GitHub Release:

```bash
git tag v2.0.0
git push origin v2.0.0
```

## License

[MIT](LICENSE)
