# Game Dev

Instructions for building and changing a browser game that the user plays beside the chat in Agent Canvas.

The agent builds the game with [Godot 4.4](https://godotengine.org/) in GDScript, keeps the project in `godot/` at the workspace root, exports it for the web into `game/`, and serves `game/` with `game/serve.py` on port 12000. The [Game Studio App](../../apps/game-studio/README.md) shows that port in a **Game** tab: the sandbox's `WORKER_1` URL on OpenHands Cloud, `http://localhost:12000` on a local Agent Server. Its **Send feedback** box sends messages that start with `Game feedback from the Game tab:`, which the skill tells the agent to treat as change requests. On a recent Agent Canvas the App's **Game Studio** page also starts a game: it sends `Make this game in Game Studio:` followed by the user's request, and shows the chat beside the game, which reloads when the agent finishes a turn. The skill therefore has the agent export the starter and start the server before it writes the game, so the user sees something at once.

## Triggers

`godot`, `game studio`, `game feedback`. Requests from the Game Studio page start with "Make this game in Game Studio" and feedback messages from the Game tab with "Game feedback", so the skill loads for both. A trigger matches only as whole words, and there is no bare `game` trigger, so a message about a "game plan" or "game theory" does not load it.

## Files

- `scripts/godot_setup.py` installs what the agent needs, using only the Python standard library: the Godot 4.4.1 editor from the official GitHub release, checked against the release's `SHA512-SUMS.txt`, and only the single-thread Web export templates, read out of the 1 GB template archive with HTTP range requests and checked by their zip CRCs. That is about 20 MB of templates and 15 seconds; later runs reuse the install. It prints the editor's path. Linux (x86_64, arm64) and macOS.
- `assets/godot-starter/` is the project the agent copies to `godot/`: the Compatibility renderer, an 800x600 `canvas_items` stretch, a single-thread Web export preset that writes `../game/index.html`, and a small scene where you catch falling stars with the arrow keys or the mouse.
- `assets/serve.py` serves the directory it is in on `127.0.0.1:12000` (or a port given as its argument, and another address with `--bind`) with gzip, an ETag per file and `Cache-Control: no-cache`, so a reload in the Game tab picks up the latest export. The agent copies it to `game/serve.py`.

An export takes about 10 seconds. The exported engine (`game/index.wasm`) is about 44 MB, 9 MB gzipped; it is the same file after every export, so after the first load a reload gets `304 Not Modified` for it and downloads only the files that changed. `godot --export-release` exits with status 0 even when a script does not parse, so the skill has the agent search the export's output for `SCRIPT ERROR` and `Failed to load script`.

## Run the starter by hand

With Godot 4.4.1 and its Web export templates installed (`python3 skills/game-dev/scripts/godot_setup.py` prints the editor's path):

```bash
cp -R skills/game-dev/assets/godot-starter /tmp/godot && mkdir -p /tmp/game && cp skills/game-dev/assets/serve.py /tmp/game/
GODOT=$(python3 skills/game-dev/scripts/godot_setup.py)
"$GODOT" --headless --path /tmp/godot --import
"$GODOT" --headless --path /tmp/godot --export-release Web ../game/index.html
python3 /tmp/game/serve.py
```

and open `http://localhost:12000/`.

By default the server listens on loopback only, so on a local machine the game is not reachable from the network. On OpenHands Cloud the skill tells the agent to run it with `--bind 0.0.0.0`, which the sandbox's `WORKER_1` URL needs. If the Agent Server runs on another machine than the browser (for example reached through a port forward), the user forwards port 12000 too and opens the forwarded address in a browser tab.
