# Game Studio App

Play the game an agent is building in a **Game** tab beside the chat, and send the agent feedback without leaving the game.

Install it in Agent Canvas from **Customize → Apps → Add app** with:

```text
https://github.com/OpenHands/extensions
```

and the path `apps/game-studio`. Enable the [`game-dev` skill](../../skills/game-dev/README.md) too: it tells the agent to build the game in `game/` with Phaser 3 and serve it on port 12000, which is where this App looks.

## The Game tab

The App adds a **Game** tab to every conversation. It shows the game in a frame:

- On OpenHands Cloud, the frame opens the conversation's `WORKER_1` URL (port 12000 of its sandbox). Until the sandbox reports one, the tab says so and offers **Retry**.
- On a local Agent Server there are no preview URLs, so the frame opens `http://localhost:12000`. If Agent Canvas itself is served from that origin, the tab refuses it and asks for the game's URL.
- A local backend can also be an Agent Server on another machine, reached through a port forward. It has no preview URLs either, and `http://localhost:12000` is then your own machine: forward port 12000 too and enter the forwarded address in the URL field.
- The URL field changes the address, for example to another port. The App remembers it for that conversation until Canvas reloads. Clear the field and press **Open** to go back to the default.

The controls:

- **Play** gives the game keyboard focus.
- **Restart** loads the game again in a new frame. Press it after the agent changes the game.
- **Fullscreen** shows the game full screen.
- **Send feedback** sends your text to the conversation as a chat message that starts with `Game feedback from the Game tab:`. The form is disabled while the message is sent, an error keeps your text, and a sent message clears it.

The App cannot see into the frame: the game is served from another origin. If the frame shows a blank page or a connection error, the agent probably has not started the game server yet. Ask it to, then press **Restart**.

## The Game Studio page

Canvas requires every App to declare a routed page, so the App also has a **Game Studio** page at `/extensions/game-studio/studio`. It has the same player with the local default and the URL field, but no feedback box because there is no conversation. On a Canvas without conversation panels, the App registers only this page and logs that there is no Game tab. On a Canvas with panels but without `host.conversation`, the tab uses the local default and asks you to type feedback in the chat.

## What the frame may do

Canvas Apps must not create frames to isolate their own code. This frame only displays the page the agent serves:

- its `src` is always the preview URL from Canvas or a URL you enter, and only `http:` and `https:` URLs are accepted (never `javascript:`, `data:`, `file:` or `srcdoc`);
- a URL on Canvas's own origin is refused, since that page would run with Canvas's authority;
- the App never injects code into the frame or reads from it;
- the frame is sandboxed with `allow-scripts allow-same-origin allow-forms allow-modals allow-pointer-lock`, so it cannot navigate Canvas or open pop-ups, and its `allow` list grants `autoplay`, `fullscreen` and `gamepad`.

## Host API

The App uses members of Canvas host API 1 that newer Canvas builds add, and checks for each before using it:

| Member | Used for | Without it |
| --- | --- | --- |
| `host.registerConversationPanel` | the Game tab | only the Game Studio page |
| `host.conversation.getPreviewUrls` | the `WORKER_1` URL | the local default (or the empty state on Cloud) |
| `host.conversation.send` | Send feedback | the feedback box is disabled |

## Develop and verify

The App is one dependency-free browser module, `extension.js`, with no build step. Tests run it against a fake host with [linkedom](https://github.com/WebReflection/linkedom):

```bash
cd apps/game-studio
npm ci
npm test
node ../../skills/canvas-extension-api/scripts/validate-extension.mjs .
```
