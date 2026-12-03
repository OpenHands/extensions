# Game Dev

Instructions for building and changing a browser game that the user plays beside the chat in Agent Canvas.

The agent builds an HTML5 game with [Phaser 3](https://phaser.io/) in `game/` at the workspace root and serves it with `game/serve.py` on port 12000. The [Game Studio App](../../apps/game-studio/README.md) shows that port in a **Game** tab: the sandbox's `WORKER_1` URL on OpenHands Cloud, `http://localhost:12000` on a local Agent Server. Its **Send feedback** box sends messages that start with `Game feedback from the Game tab:`, which the skill tells the agent to treat as change requests. On a recent Agent Canvas the App's **Game Studio** page also starts a game: it sends `Make this game in Game Studio:` followed by the user's request, and shows the chat beside the game, which reloads as the agent edits files in `game/`. The skill therefore has the agent start the server right after copying the starter, before it writes the game, so the user sees the game grow.

## Triggers

`game`, `phaser`, `godot`, `space shooter`, `platformer`. Feedback messages from the Game tab start with "Game feedback" and requests from the Game Studio page with "Make this game in Game Studio", so they match the `game` trigger too.

## Godot

When the request carries `Engine for this game: Godot 4` (the Game Studio page's **Godot 4** engine) or the user asks for Godot, the agent builds a Godot 4.4 project in `godot/` and exports it for the web into `game/`, which is served and reloaded like an HTML5 game. `scripts/godot_setup.py` installs the tools it needs: the Godot 4.4.1 editor from the official GitHub release, checked against the release's `SHA512-SUMS.txt`, and only the single-thread Web export templates, read out of the 1 GB template archive with HTTP range requests and checked by their zip CRCs (about 20 MB, 15 seconds). `assets/godot-starter/` is the starting project: Compatibility renderer, single-thread Web export preset writing to `../game/index.html`, and a small scene where you catch falling stars. An export takes about 10 seconds; the exported engine (`index.wasm`) is about 40 MB.

## HTML5 starter

`assets/html5-starter/` is the template the agent copies to `game/`. It is also a starting point for anyone who wants to write a Phaser game by hand:

- `index.html` loads `vendor/phaser.min.js`, then `main.js`.
- `main.js` is a small playable scene: move with the arrow keys or WASD, or click a spot, and collect the stars. Textures are drawn at runtime, so there are no image files.
- `serve.py` serves the directory on `127.0.0.1:12000` (or a port given as its argument, and another address with `--bind`) with `Cache-Control: no-store`, so a reload in the Game tab picks up the latest edit. It uses only the Python standard library, which the Agent Server image ships.
- `vendor/phaser.min.js` is Phaser 3.90.0, the last Phaser 3 release, copied unmodified from the npm package (SHA-256 `e92ddef111ba42e92d316979c732311757093688ea1810591cb7aa2858eba7a7`). `vendor/phaser-LICENSE.md` is its MIT license.

Phaser is vendored rather than loaded from a CDN so that the game needs no network access once served, works in sandboxes and browsers that block CDNs, and cannot change underneath a game. Run the starter with:

```bash
python3 skills/game-dev/assets/html5-starter/serve.py
```

and open `http://localhost:12000/`.

By default the server listens on loopback only, so on a local machine the game is not reachable from the network. On OpenHands Cloud the skill tells the agent to run it with `--bind 0.0.0.0`, which the sandbox's `WORKER_1` URL needs. If the Agent Server runs on another machine than the browser (for example reached through a port forward), the user forwards port 12000 too and enters the forwarded address in the Game tab's URL field.
