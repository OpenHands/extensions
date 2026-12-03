---
name: game-dev
description: Build or change a browser game that the user plays in the Agent Canvas Game tab or the Game Studio page - an HTML5 game with Phaser 3, or a Godot 4 game exported for the web, served from game/ on port 12000. Use when the user asks to make or change a game, or sends a "Make this game in Game Studio" or "Game feedback" message.
triggers:
- game
- phaser
- godot
- space shooter
- platformer
---

# Game development for the Game tab

The Game Studio App shows whatever is served on port 12000 in a **Game** tab beside the chat: the sandbox's `WORKER_1` URL on OpenHands Cloud, `http://localhost:12000` on a local Agent Server. Build HTML5 games with Phaser 3 (2D), keep them in `game/` at the workspace root, and keep a static server running on port 12000.

The user may be watching you build: in the Game tab, or in the Game Studio page, which shows this conversation's chat beside the game. A message that starts with `Make this game in Game Studio:` was sent from that page. On a recent Agent Canvas both reload the game when you edit a file under `game/` and when your turn ends, so start the server early and keep `game/main.js` runnable after every edit.

## Make a new game

1. **Start from the starter.** Copy this skill's `assets/html5-starter/` directory to `game/`. It holds `index.html`, `main.js` (a small playable Phaser scene), `serve.py`, and Phaser 3.90.0 in `vendor/`. If you were not told where this skill is, find it with:

   ```bash
   find ${EXTENSIONS_PATH:+"$EXTENSIONS_PATH"} ~/.openhands /opt -type d -path '*/game-dev/assets/html5-starter' -print -quit 2>/dev/null
   ```

   If it is not on disk, write `game/index.html` yourself (load `vendor/phaser.min.js`, then `main.js`) and fetch Phaser from npm, which checks the package's integrity:

   ```bash
   mkdir -p game/vendor && (cd "$(mktemp -d)" && npm pack phaser@3.90.0 --silent && tar xzf phaser-3.90.0.tgz \
     && cp package/dist/phaser.min.js "$OLDPWD/game/vendor/" && cp package/LICENSE.md "$OLDPWD/game/vendor/phaser-LICENSE.md")
   ```

   Without `serve.py`, use `python3 -m http.server 12000 --bind <address> --directory game` in step 2, with the address step 2 gives. It allows caching, so tell the user to hard-reload if **Restart** shows an old version.

2. **Serve it on port 12000 now, in the background, before you write the game.** The user then sees the starter at once and the game as it grows.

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

   `serve.py` serves `game/` on port 12000 of `127.0.0.1`, or of the `--bind` address, and turns caching off so a reload shows the latest files. Never run it in the foreground: it does not exit. It serves files from disk, so edits need no server restart.

   If port 12000 is taken by something other than this game on a local machine, run `python3 game/serve.py <port>` with a free port and tell the user to enter `http://localhost:<port>` in the Game tab's URL field. On Cloud, always use port 12000: the Game tab shows `WORKER_1`.

3. **Write the game in `game/main.js`.** The starter is already playable, so the user sees it while you work. Rules:
   - Use the Phaser **3.90** API (not Phaser 4). Use Arcade physics unless the game needs something else.
   - Load nothing from the network at runtime: no CDNs, fonts, or remote images. Draw textures with `Phaser.GameObjects.Graphics#generateTexture` or put files under `game/assets/`.
   - Keep `scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH }` so the game fits the tab.
   - Support the keyboard and the pointer (click or tap). Show the score and a one-line control hint on screen.
   - On game over, show the result and restart the scene on a key or click, without a page reload.
   - Everything in `game/` is served to anyone with the URL: never put secrets or credentials there.

4. **Check before handing over.**

   ```bash
   node --check game/main.js
   curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:12000/main.js
   ```

   Expect no syntax error and `200`. If you have a browser tool, open `http://localhost:12000/` and confirm that the canvas renders and the console shows no errors.

5. **Tell the user** to open the **Game** tab beside the chat (or to look at the game beside the chat in the Game Studio page, if they started there), press **Play** (or click the game) to give it the keyboard, and which keys to use. Without the Game Studio App, give them the URL instead: the `WORKER_1` host on Cloud, `http://localhost:12000` locally. If the Agent Server runs on another machine than the user's browser (for example reached through a port forward), the Game tab cannot find the game: tell the user to forward port 12000 as well and enter the forwarded address, such as `http://localhost:12000`, in the Game tab's URL field.

## Make a Godot game

Use Godot instead of Phaser when the request contains the line `Engine for this game: Godot 4` (the Game Studio page adds it when the user picks Godot) or the user asks for Godot. The project lives in `godot/`; you export it for the web into `game/`, which is served exactly as above. Follow "Make a new game" with these differences:

1. **Install Godot.** Find this skill's `scripts/godot_setup.py` as in step 1 (search for `*/game-dev/scripts/godot_setup.py`) and run it. It downloads the Godot 4.4.1 editor from the official release, checks its SHA-512, reads only the Web export template (about 20 MB) out of the 1 GB template archive, and prints the editor's path. It takes about 15 seconds and reuses what it installed on later runs:

   ```bash
   GODOT=$(python3 /path/to/game-dev/scripts/godot_setup.py)
   ```

   If the skill is not on disk, get it from the extensions repository first: `git clone --depth 1 --filter=blob:none --sparse https://github.com/OpenHands/extensions /tmp/extensions && git -C /tmp/extensions sparse-checkout set skills/game-dev`.

2. **Start from the starter.** Copy this skill's `assets/godot-starter/` to `godot/` (a playable scene: catch the falling stars), create `game/`, and copy `assets/html5-starter/serve.py` to `game/serve.py`.

3. **Export, then serve.** Export before you start the server, so the user sees the starter at once:

   ```bash
   "$GODOT" --headless --path godot --import > /tmp/godot-import.log 2>&1
   "$GODOT" --headless --path godot --export-release Web ../game/index.html 2>&1 | grep -E 'SCRIPT ERROR|Failed to load script'
   ```

   Expect no output from the second command (other `ERROR:` lines, such as `Unable to load fontconfig`, are harmless). **The export succeeds even when a script does not parse**, and the game is then a blank page: fix every `SCRIPT ERROR` and export again. Then start `game/serve.py` as in step 2 above, with the same port rules.

4. **Write the game in `godot/`**, in GDScript for Godot **4.4**. Rules:
   - Keep the Compatibility renderer, the single-thread Web export and the 800x600 `canvas_items` stretch from the starter's `project.godot` and `export_presets.cfg`: the Web player supports nothing else. No C#, no GDExtensions, no threads.
   - Give variables whose type GDScript cannot infer an explicit type (`var hit: bool = ...`): `:=` on an untyped value is a parse error.
   - Load nothing from the network. Draw with `_draw()` or simple nodes, or put files under `godot/` and load them with `res://`.
   - Support the keyboard and the pointer; show the score and a one-line control hint; restart on a key or click after game over, without a page reload.
   - Never edit `game/` by hand for a Godot game: it is the export's output, replaced on every export.

5. **Export after every change.** The page reloads the game when `game/` changes, so run the export command of step 3 after each edit and fix any error it prints. An export takes about 10 seconds, and each reload downloads the 40 MB engine again, so batch related edits into one export.

6. **Check before handing over:** the export prints no error, and `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:12000/index.wasm` gives `200` (with this game's port). Then tell the user as in step 5 above, and that the game may take a few seconds to load.

## React to game feedback

The Game tab's **Send feedback** box sends messages that start with `Game feedback from the Game tab:`. Treat the rest, and any change the user asks for in the Game Studio page's chat, as a change request for the game in `game/`:

1. Make the smallest change in `game/` that does what the user asked; for a Godot game (a `godot/` project), change `godot/` and export again as in "Make a Godot game". Keep the server running.
2. Run the checks in step 4 (for a Godot game, step 6 of "Make a Godot game").
3. Reply in one or two sentences with what changed. The Game tab and the Game Studio page reload the game when you edit it; if the user says they still see the old version, ask them to press **Restart**.
