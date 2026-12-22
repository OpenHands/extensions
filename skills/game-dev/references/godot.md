# Godot recipe

Godot **4.4** in GDScript: the project is in `godot/` at the workspace root, and its web export goes to `game/`. `<skill-dir>` is the folder of this skill's `SKILL.md`.

## Set up

This skill's `scripts/godot_setup.py` downloads the Godot 4.4.1 editor from the official release, checks its SHA-512, reads only the Web export template (about 20 MB) out of the 1 GB template archive, and prints the editor's path. It takes about 15 seconds and reuses what it installed on later runs.

```bash
GODOT=$(python3 <skill-dir>/scripts/godot_setup.py)
cp -R <skill-dir>/assets/godot-starter godot
mkdir -p game && cp <skill-dir>/assets/serve.py game/serve.py
```

The starter is a small playable scene (catch the falling stars) with the Compatibility renderer and a single-thread Web export preset that writes `../game/index.html`. `GODOT` is only set in this shell: run the setup script again to get the path later.

## Build

Export after each change:

```bash
"$GODOT" --headless --path godot --import > /tmp/godot-import.log 2>&1
"$GODOT" --headless --path godot --export-release Web ../game/index.html 2>&1 | grep -E 'SCRIPT ERROR|Failed to load script'
```

Expect no output from the second command (other `ERROR:` lines, such as `Unable to load fontconfig`, are harmless). **The export succeeds even when a script does not parse**, and the game is then a blank page: fix every `SCRIPT ERROR` and export again. An export takes about 10 seconds, so batch related edits into one export.

## Rules

- Keep the Compatibility renderer, the single-thread Web export and the 800x600 `canvas_items` stretch from the starter's `project.godot` and `export_presets.cfg`: the Web player supports nothing else. No C#, no GDExtensions, no threads.
- Give variables whose type GDScript cannot infer an explicit type (`var hit: bool = ...`): `:=` on an untyped value is a parse error.
- Load nothing from the network. Draw with `_draw()` or simple nodes, or put files under `godot/` and load them with `res://`.
- Never edit `game/` by hand: it is the export's output, replaced on every export.
