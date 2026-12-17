---
name: game-dev
description: Build or change a browser game that the user plays in the Agent Canvas Game tab or the Game Studio page - a Godot 4 or Three.js game whose web build is in game/, served on port 12000. Use when the user asks to make or change a game, or sends a "Make this game in Game Studio" or "Game feedback" message.
triggers:
- godot
- three.js game
- game studio
- game feedback
---

# Game development for the Game tab

The Game Studio App shows whatever is served on port 12000 in a **Game** tab beside the chat: the sandbox's `WORKER_1` URL on OpenHands Cloud, `http://localhost:12000` on a local Agent Server. Build games with **Godot** or **Three.js**. Either way, the game's web build is in `game/` at the workspace root, and a static server on port 12000 serves `game/`.

The user may be watching you build: in the Game tab, or in the Game Studio page, which shows this conversation's chat beside the game. A message that starts with `Make this game in Game Studio:` was sent from that page. Both reload the game when your turn ends, so build the starter and start the server early, and keep the game playable after every change.

## Choose the engine

- **The user chose:** a message from the Game Studio page may have a line `Engine: Godot` or `Engine: Three.js`, or the user may name one of them. Use it.
- **A game that exists** keeps its engine: Godot if there is a `godot/` folder, Three.js if not. Change it only if the user asks, and first move `godot/` and the old `game/` out of the way.
- **Otherwise choose:** Three.js for a 3D game with simple movement and collisions, Godot for a 2D game and for anything that needs physics, tile maps or an animation player.

Then read that engine's recipe before you write anything: [references/godot.md](references/godot.md) or [references/threejs.md](references/threejs.md). It has the commands and rules for the steps below.

## Make a new game

1. **Set up the engine and copy the starter**, as in the recipe's *Set up*.

2. **Build it, then serve it on port 12000 now, in the background, before you write the game.** Build as in the recipe's *Build*. The user then sees the starter at once and the game as it grows.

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

   `serve.py` serves `game/` on port 12000 of `127.0.0.1`, or of the `--bind` address, and makes the browser check every file on reload, so a reload shows the latest build and downloads only what changed. Never run it in the foreground: it does not exit. It serves files from disk, so a new build needs no server restart.

   If port 12000 is taken by something other than this game on a local machine, run `python3 game/serve.py <port>` with a free port and tell the user to open `http://localhost:<port>` in a browser tab: the Game tab only shows the game's own port. On Cloud, always use port 12000: the Game tab shows `WORKER_1`.

3. **Write the game.** The starter is already playable, so the user sees it while you work. Follow the recipe's *Rules*, and:
   - Support the keyboard and the pointer (click or tap). Show the score and a one-line control hint on screen.
   - On game over, show the result and restart on a key or click, without a page reload.
   - When the user asks for Blender or for detailed 3D models, or the message has a line `Models: Blender`, make them as in [references/blender.md](references/blender.md), once the starter is served.
   - Everything in `game/` is served to anyone with the URL: never put secrets or credentials in the game.
   - Build after each change, and always before you end your turn.

4. **Check before handing over.** The build prints no error, and the engine's file, `index.wasm` for Godot or `three/build/three.module.js` for Three.js, answers `200`:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:12000/<file>
   ```

   If you have a browser tool, open `http://localhost:12000/` and confirm that the game renders and the console shows no errors.

5. **Tell the user** to open the **Game** tab beside the chat (or to look at the game beside the chat in the Game Studio page, if they started there), press **Play** (or click the game) to give it the keyboard, and which keys to use. A Godot game takes a few seconds to load. Without the Game Studio App, give them the URL instead: the `WORKER_1` host on Cloud, `http://localhost:12000` locally. If the Agent Server runs on another machine than the user's browser (for example reached through a port forward), the Game tab cannot find the game: tell the user to forward port 12000 as well and open the forwarded address, such as `http://localhost:12000`, in a browser tab.

## React to game feedback

The Game tab's **Send feedback** box sends messages that start with `Game feedback from the Game tab:`. Treat the rest, and any change the user asks for in the Game Studio page's chat, as a change request for the game:

1. Make the smallest change that does what the user asked, in the game's own engine, and build again as in step 2. Keep the server running.
2. Run the checks in step 4.
3. Reply in one or two sentences with what changed. The Game tab and the Game Studio page reload the game when your turn ends; if the user says they still see the old version, ask them to press **Restart**.
