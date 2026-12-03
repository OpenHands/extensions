# Game Studio App

Describe a game and watch the agent build it: the **Game Studio** page starts a conversation and shows its chat beside the live game, which reloads as the agent edits it. In any conversation, the **Game** tab beside the chat plays the game and sends the agent feedback without leaving it.

Install it in Agent Canvas from **Customize → Apps → Add app** with:

```text
https://github.com/OpenHands/extensions
```

and the path `apps/game-studio`. Enable the [`game-dev` skill](../../skills/game-dev/README.md) too: it tells the agent to build the game in `game/` with Phaser 3 and serve it on port 12000, which is where this App looks.

## The Game Studio page

Open **Game Studio** in the navigation (`/extensions/game-studio/studio`). It asks "What game do you want to make?":

1. Describe the game and press **Start** (or Enter; Shift+Enter starts a new line). The App starts a conversation the way New Chat does, with the message `Make this game in Game Studio:` followed by your words, which triggers the `game-dev` skill. An empty request is refused; while the conversation starts the form is disabled; an error keeps your text.
2. The game opens at `/extensions/game-studio/studio/<conversation id>`:
   - **Left: the chat.** Your messages and the agent's, and each agent action as one compact line, such as `Edit game/main.js`. Above it, the agent's status: *Starting*, *Working*, *Waiting for you* or *Error*. Below it, a box to send the agent more messages (Enter sends). The full steps, with their output, stay in the conversation: **Open conversation** shows it in Canvas.
   - **Right: the game**, in the same player as the Game tab (Play, Restart, Fullscreen, the URL field).
3. **New game** goes back to the first screen, which lists your games, newest first. Click one to reopen it.

Your games are saved with `host.storage` (user scope) as `games/<conversation id>` with `{ title, createdAt }`; the title is the first six words of your request. Without `host.storage`, or if saving fails, the list keeps the game until Canvas reloads and the page says so. A conversation id that is not a valid storage key segment (1 to 250 of `A-Z a-z 0-9 . _ -`) is kept in memory only.

### Live reload

The page and the Game tab follow the conversation with `host.conversation.watch` and load the game again when the agent edits a file under `game/` or finishes a turn (its status goes from *Working* to *Waiting for you*). A burst of edits loads it once, a second after the last one. `watch` first replays the conversation's history and then sends the current status, so the App counts only the items after that first status: opening a game does not reload it for edits it already had. Turn **Auto-reload** off to play without interruptions; turning it off also cancels a pending reload.

A reload makes a new frame, like **Restart**, so the game starts over. If there is no game URL yet (on Cloud before the sandbox reports `WORKER_1`), a reload looks for it again.

### Older Agent Canvas

`host.conversation.start` and `host.conversation.watch` are new. Without both, the page stays a player with the local default and the URL field, and says that a newer Agent Canvas lets you build games there; the Game tab works as before, without Auto-reload, and asks you to press **Restart** after a change.

## The Game tab

The App adds a **Game** tab to every conversation. It shows the game in a frame:

- On OpenHands Cloud, the frame opens the conversation's `WORKER_1` URL (port 12000 of its sandbox). Until the sandbox reports one, the tab says so and offers **Retry**.
- On a local Agent Server there are no preview URLs, so the frame opens `http://localhost:12000`. If Agent Canvas itself is served from that origin, the tab refuses it and asks for the game's URL.
- A local backend can also be an Agent Server on another machine, reached through a port forward. It has no preview URLs either, and `http://localhost:12000` is then your own machine: forward port 12000 too and enter the forwarded address in the URL field.
- The URL field changes the address, for example to another port. The App remembers it for that conversation until Canvas reloads. Clear the field and press **Open** to go back to the default.

The controls:

- **Play** gives the game keyboard focus.
- **Restart** loads the game again in a new frame.
- **Auto-reload** (on a Canvas with `host.conversation.watch`) restarts the game when the agent changes it, as on the Game Studio page.
- **Fullscreen** shows the game full screen.
- **Send feedback** sends your text to the conversation as a chat message that starts with `Game feedback from the Game tab:`. The form is disabled while the message is sent, an error keeps your text, and a sent message clears it.

The App cannot see into the frame: the game is served from another origin. If the frame shows a blank page or a connection error, the agent probably has not started the game server yet. Ask it to, then press **Restart**.

On a Canvas without conversation panels, the App registers only the Game Studio page and logs that there is no Game tab. On a Canvas with panels but without `host.conversation`, the tab uses the local default and asks you to type feedback in the chat.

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
| `host.conversation.send` | Send feedback, and the studio's chat box | the feedback and chat boxes are disabled |
| `host.conversation.start` and `.watch` | the studio | the page is the player only |
| `host.conversation.watch` | Auto-reload in the Game tab | press Restart after a change |
| `host.navigate` | Open conversation | (always present) |
| `host.storage` | saving your games | games are listed until Canvas reloads |

## Develop and verify

The App is one dependency-free browser module, `extension.js`, with no build step. Tests run it against a fake host with [linkedom](https://github.com/WebReflection/linkedom):

```bash
cd apps/game-studio
npm ci
npm test
node ../../skills/canvas-extension-api/scripts/validate-extension.mjs .
```
