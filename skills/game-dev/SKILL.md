---
name: game-dev
description: Build or change a browser game that the user plays in the Agent Canvas Game tab - an HTML5 game with Phaser 3 in game/, served on port 12000. Use when the user asks to make or change a game, or sends a "Game feedback" message.
triggers:
- game
- phaser
- space shooter
- platformer
---

# Game development for the Game tab

The Game Studio App shows whatever is served on port 12000 in a **Game** tab beside the chat: the sandbox's `WORKER_1` URL on OpenHands Cloud, `http://localhost:12000` on a local Agent Server. Build HTML5 games with Phaser 3 (2D), keep them in `game/` at the workspace root, and keep a static server running on port 12000.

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

   Without `serve.py`, use `python3 -m http.server 12000 --bind <address> --directory game` in step 3, with the address step 3 gives. It allows caching, so tell the user to hard-reload if **Restart** shows an old version.

2. **Write the game in `game/main.js`.** Rules:
   - Use the Phaser **3.90** API (not Phaser 4). Use Arcade physics unless the game needs something else.
   - Load nothing from the network at runtime: no CDNs, fonts, or remote images. Draw textures with `Phaser.GameObjects.Graphics#generateTexture` or put files under `game/assets/`.
   - Keep `scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH }` so the game fits the tab.
   - Support the keyboard and the pointer (click or tap). Show the score and a one-line control hint on screen.
   - On game over, show the result and restart the scene on a key or click, without a page reload.
   - Everything in `game/` is served to anyone with the URL: never put secrets or credentials there.

3. **Serve it on port 12000, in the background.** Check first; start the server only if nothing answers:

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

4. **Check before handing over.**

   ```bash
   node --check game/main.js
   curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:12000/main.js
   ```

   Expect no syntax error and `200`. If you have a browser tool, open `http://localhost:12000/` and confirm that the canvas renders and the console shows no errors.

5. **Tell the user** to open the **Game** tab beside the chat, press **Play** (or click the game) to give it the keyboard, and which keys to use. Without the Game Studio App, give them the URL instead: the `WORKER_1` host on Cloud, `http://localhost:12000` locally. If the Agent Server runs on another machine than the user's browser (for example reached through a port forward), the Game tab cannot find the game: tell the user to forward port 12000 as well and enter the forwarded address, such as `http://localhost:12000`, in the Game tab's URL field.

## React to game feedback

The Game tab's **Send feedback** box sends messages that start with `Game feedback from the Game tab:`. Treat the rest as a change request for the game in `game/`:

1. Make the smallest change in `game/` that does what the user asked. Keep the server running.
2. Run the checks in step 4.
3. Reply in one or two sentences with what changed, and ask the user to press **Restart** in the Game tab to load it.
