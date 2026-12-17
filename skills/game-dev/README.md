# Game Dev

Instructions for building and changing a browser game that the user plays beside the chat in Agent Canvas.

The agent builds the game with one of two engines and serves its web build from `game/` with `game/serve.py` on port 12000:

- [Godot 4.4](https://godotengine.org/), in GDScript: the project is in `godot/` at the workspace root and is exported to `game/`.
- [Three.js](https://threejs.org/) 0.187, in plain JavaScript modules: the source is in `game/` itself, with no build step.

The user picks the engine in the Game Studio page or names it in a message; otherwise the agent chooses. `SKILL.md` has the steps both engines share, and `references/` has one recipe per engine. A new engine needs a recipe and a starter, and must put a static web build in `game/`.

For detailed 3D models, the agent writes a Python script that builds them with [Blender](https://www.blender.org/) and exports `.glb` files, which both engines load. Blender is not part of the sandbox: the agent gets its Python package (`bpy`) with `uv` when a game needs it.

The [Game Studio App](../../apps/game-studio/README.md) shows that port in a **Game** tab: the sandbox's `WORKER_1` URL on OpenHands Cloud, `http://localhost:12000` on a local Agent Server. Its **Send feedback** box sends messages that start with `Game feedback from the Game tab:`, which the skill tells the agent to treat as change requests. On a recent Agent Canvas the App's **Game Studio** page also starts a game: it sends `Make this game in Game Studio:` followed by the user's request, and shows the chat beside the game, which reloads when the agent finishes a turn. The skill therefore has the agent build the starter and start the server before it writes the game, so the user sees something at once.

## Triggers

`godot`, `three.js game`, `game studio`, `game feedback`. Requests from the Game Studio page start with "Make this game in Game Studio" and feedback messages from the Game tab with "Game feedback", so the skill loads for both. A trigger matches only as whole words, and there is no bare `game` trigger, so a message about a "game plan" or "game theory" does not load it. Nor is there a bare `three.js` trigger: most Three.js work is not a game.

## Files

- `references/godot.md` and `references/threejs.md` are the engines' recipes: set up, build and rules.
- `references/blender.md` is the optional recipe for 3D models: a sample script, how to run it and how to load the result in each engine. It pins `bpy` 5.3.1, which needs Python 3.13 and has no package for Linux on arm64 or for Intel Macs.
- `scripts/godot_setup.py` installs what the agent needs, using only the Python standard library: the Godot 4.4.1 editor from the official GitHub release, checked against the release's `SHA512-SUMS.txt`, and only the single-thread Web export templates, read out of the 1 GB template archive with HTTP range requests and checked by their zip CRCs. That is about 20 MB of templates and 15 seconds; later runs reuse the install. It prints the editor's path. Linux (x86_64, arm64) and macOS.
- `assets/godot-starter/` is the project the agent copies to `godot/`: the Compatibility renderer, an 800x600 `canvas_items` stretch, a single-thread Web export preset that writes `../game/index.html`, and a small scene where you catch falling stars with the arrow keys or the mouse.
- `assets/threejs-starter/` is the same game in 3D, which the agent copies to `game/`. Three.js itself is not vendored: the agent gets the pinned version with `npm pack`, which checks its integrity.
- `assets/serve.py` serves the directory it is in on `127.0.0.1:12000` (or a port given as its argument, and another address with `--bind`) with gzip, an ETag per file and `Cache-Control: no-cache`, so a reload in the Game tab picks up the latest build. The agent copies it to `game/serve.py`.

A Godot export takes about 10 seconds. The exported engine (`game/index.wasm`) is about 44 MB, 9 MB gzipped; it is the same file after every export, so after the first load a reload gets `304 Not Modified` for it and downloads only the files that changed. `godot --export-release` exits with status 0 even when a script does not parse, so the skill has the agent search the export's output for `SCRIPT ERROR` and `Failed to load script`. `node --check` has the same trap for Three.js: it exits with status 0 on a module that does not parse, so the skill checks modules with `node --input-type=module --check < file`.

## Run the starters by hand

With Godot 4.4.1 and its Web export templates installed (`python3 skills/game-dev/scripts/godot_setup.py` prints the editor's path):

```bash
cp -R skills/game-dev/assets/godot-starter /tmp/godot && mkdir -p /tmp/game && cp skills/game-dev/assets/serve.py /tmp/game/
GODOT=$(python3 skills/game-dev/scripts/godot_setup.py)
"$GODOT" --headless --path /tmp/godot --import
"$GODOT" --headless --path /tmp/godot --export-release Web ../game/index.html
python3 /tmp/game/serve.py
```

For the Three.js starter, in an empty folder:

```bash
mkdir -p game/three && cp -R <repo>/skills/game-dev/assets/threejs-starter/. game/ && cp <repo>/skills/game-dev/assets/serve.py game/
npm pack --silent three@0.187.0 --pack-destination /tmp
tar -xzf /tmp/three-0.187.0.tgz -C game/three --strip-components=1 package/LICENSE package/build/three.module.js package/build/three.core.js package/examples/jsm
python3 game/serve.py
```

and open `http://localhost:12000/`.

By default the server listens on loopback only, so on a local machine the game is not reachable from the network. On OpenHands Cloud the skill tells the agent to run it with `--bind 0.0.0.0`, which the sandbox's `WORKER_1` URL needs. If the Agent Server runs on another machine than the browser (for example reached through a port forward), the user forwards port 12000 too and opens the forwarded address in a browser tab.
