---
name: game-dev
description: Build or change a browser game that the user plays in the Agent Canvas Game tab or the Game Studio page - a Godot 4 game in godot/, exported for the web into game/ and served on port 12000. Use when the user asks to make or change a game, or sends a "Make this game in Game Studio" or "Game feedback" message.
triggers:
- game
- godot
- space shooter
- platformer
---

# Game development for the Game tab

The Game Studio App shows whatever is served on port 12000 in a **Game** tab beside the chat: the sandbox's `WORKER_1` URL on OpenHands Cloud, `http://localhost:12000` on a local Agent Server. Build games with **Godot 4.4** in GDScript: keep the project in `godot/` at the workspace root, export it for the web into `game/`, and keep a static server running on port 12000 that serves `game/`.

The user may be watching you build: in the Game tab, or in the Game Studio page, which shows this conversation's chat beside the game. A message that starts with `Make this game in Game Studio:` was sent from that page. Both reload the game when your turn ends, so export the starter and start the server early, and keep the project exportable after every change.

## Make a new game

1. **Install Godot and copy the starter.** This skill's `scripts/godot_setup.py` downloads the Godot 4.4.1 editor from the official release, checks its SHA-512, reads only the Web export template (about 20 MB) out of the 1 GB template archive, and prints the editor's path. It takes about 15 seconds and reuses what it installed on later runs. If you were not told where this skill is, find it with:

   ```bash
   SKILL=$(dirname "$(find ${EXTENSIONS_PATH:+"$EXTENSIONS_PATH"} ~/.openhands /opt -type f -path '*/game-dev/scripts/godot_setup.py' -print -quit 2>/dev/null)")/..
   ```

   If it is not on disk, get it from the extensions repository: `git clone --depth 1 --filter=blob:none --sparse https://github.com/OpenHands/extensions /tmp/extensions && git -C /tmp/extensions sparse-checkout set skills/game-dev`, and use `SKILL=/tmp/extensions/skills/game-dev`. Then:

   ```bash
   GODOT=$(python3 "$SKILL/scripts/godot_setup.py")
   cp -R "$SKILL/assets/godot-starter" godot
   mkdir -p game && cp "$SKILL/assets/serve.py" game/serve.py
   ```

   The starter is a small playable scene (catch the falling stars) with the Compatibility renderer and a single-thread Web export preset that writes `../game/index.html`. `GODOT` is only set in this shell: run the setup script again to get the path later.

2. **Export, then serve it on port 12000 now, in the background, before you write the game.** The user then sees the starter at once and the game as it grows.

   ```bash
   "$GODOT" --headless --path godot --import > /tmp/godot-import.log 2>&1
   "$GODOT" --headless --path godot --export-release Web ../game/index.html 2>&1 | grep -E 'SCRIPT ERROR|Failed to load script'
   ```

   Expect no output from the second command (other `ERROR:` lines, such as `Unable to load fontconfig`, are harmless). **The export succeeds even when a script does not parse**, and the game is then a blank page: fix every `SCRIPT ERROR` and export again.

   **The port.** A message from the Game Studio page ends with `Port for this game on a local Agent Server: <port>`. On a local Agent Server, use that port instead of 12000 for this game, in every command and URL in this skill (`python3 game/serve.py <port>`, the `curl` checks, the address you give the user): other games may be served on 12000, and the page shows this game on its own port. Log to `/tmp/game-server-<port>.log`. On Cloud, ignore that line.

   Check first; start the server only if nothing answers:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:12000/
   ```

   On OpenHands Cloud your context lists the hosts the user can reach a web application on ("The user has access to the following hosts for accessing a web application ..."), one of them for port 12000. There, listen on every interface so that host (the `WORKER_1` URL) reaches the server:

   ```bash
   nohup python3 game/serve.py --bind 0.0.0.0 > /tmp/game-server.log 2>&1 &
   ```

   If no host is listed for port 12000, you are on a local Agent Server: listen on loopback only, so the game is not reachable from the network:

   ```bash
   nohup python3 game/serve.py > /tmp/game-server.log 2>&1 &
   ```

   `serve.py` serves `game/` on port 12000 of `127.0.0.1`, or of the `--bind` address, and makes the browser check every file on reload, so a reload shows the latest export and downloads only what changed. Never run it in the foreground: it does not exit. It serves files from disk, so a new export needs no server restart.

   If port 12000 is taken by something other than this game on a local machine, run `python3 game/serve.py <port>` with a free port and tell the user to open `http://localhost:<port>` in a browser tab: the Game tab only shows the game's own port. On Cloud, always use port 12000: the Game tab shows `WORKER_1`.

3. **Write the game in `godot/`**, in GDScript for Godot **4.4**. The starter is already playable, so the user sees it while you work. Rules:
   - Keep the Compatibility renderer, the single-thread Web export and the 800x600 `canvas_items` stretch from the starter's `project.godot` and `export_presets.cfg`: the Web player supports nothing else. No C#, no GDExtensions, no threads.
   - Give variables whose type GDScript cannot infer an explicit type (`var hit: bool = ...`): `:=` on an untyped value is a parse error.
   - Load nothing from the network. Draw with `_draw()` or simple nodes, or put files under `godot/` and load them with `res://`.
   - Support the keyboard and the pointer (click or tap). Show the score and a one-line control hint on screen.
   - On game over, show the result and restart on a key or click, without a page reload.
   - Never edit `game/` by hand: it is the export's output, replaced on every export. Everything in `game/` is served to anyone with the URL: never put secrets or credentials in the project.
   - Export after each change, as in step 2. An export takes about 10 seconds, so batch related edits into one export, and always export before you end your turn.

4. **Check before handing over.** The export prints no error, and:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:12000/index.wasm
   ```

   gives `200`. If you have a browser tool, open `http://localhost:12000/` and confirm that the game renders and the console shows no errors.

5. **Tell the user** to open the **Game** tab beside the chat (or to look at the game beside the chat in the Game Studio page, if they started there), press **Play** (or click the game) to give it the keyboard, and which keys to use. The game takes a few seconds to load. Without the Game Studio App, give them the URL instead: the `WORKER_1` host on Cloud, `http://localhost:12000` locally. If the Agent Server runs on another machine than the user's browser (for example reached through a port forward), the Game tab cannot find the game: tell the user to forward port 12000 as well and open the forwarded address, such as `http://localhost:12000`, in a browser tab.

## React to game feedback

The Game tab's **Send feedback** box sends messages that start with `Game feedback from the Game tab:`. Treat the rest, and any change the user asks for in the Game Studio page's chat, as a change request for the game in `godot/`:

1. Make the smallest change in `godot/` that does what the user asked, and export again as in step 2. Keep the server running.
2. Run the checks in step 4.
3. Reply in one or two sentences with what changed. The Game tab and the Game Studio page reload the game when your turn ends; if the user says they still see the old version, ask them to press **Restart**.
