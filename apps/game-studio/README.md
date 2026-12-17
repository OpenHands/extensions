# Game Studio App

Describe a game and watch the agent build it with [Godot](https://godotengine.org/) or [Three.js](https://threejs.org/): the **Game Studio** page starts a conversation and shows its chat beside the live game, which reloads each time the agent finishes a change. In any conversation, the **Game** tab beside the chat plays the game and sends the agent feedback without leaving it.

Install it in Agent Canvas from **Customize → Apps → Add app** with:

```text
https://github.com/OpenHands/extensions
```

and the path `apps/game-studio`. Enable the [`game-dev` skill](../../skills/game-dev/README.md) too: it tells the agent how to build the game with either engine, put its web build in `game/`, and serve `game/` on port 12000, which is where this App looks.

## The Game Studio page

Open **Game Studio** in the navigation (`/extensions/game-studio/studio`). It asks "What game do you want to make?":

1. Pick an **Engine**, or leave it on *Auto* to let the agent choose. Tick **Make 3D models with Blender** for a 3D game with detailed models: it works with either engine, and the agent downloads Blender the first time (about 430 MB on Linux). Describe the game and press **Start** (or Enter; Shift+Enter starts a new line). The App starts a conversation the way New Chat does, with the message `Make this game in Game Studio:` followed by your words, which triggers the `game-dev` skill, a line such as `Engine: Three.js` if you picked one, the line `Models: Blender` if you ticked the box, and a last line naming the game's local port (see below). An empty request is refused; while the conversation starts the form is disabled; an error keeps your text. With Godot, the agent installs the editor (about 15 seconds the first time) and exports the game after each change (about 10 seconds), and the game loads a 40 MB engine, so it takes a few seconds to appear. Three.js has no build step and loads about 2 MB.
2. The game opens at `/extensions/game-studio/studio/<conversation id>`. The page fills the window and follows its size, so nothing needs resizing:
   - **Top: your games**, in a row, newest first, the open one marked, each with when you made it and, locally, its address. Click one to switch; **New game** goes back to the first screen. Below the row, the game's title and your full request.
   - **Left: the chat.** Your messages and the agent's, and each agent action as one compact line, such as `Edit godot/main.gd`. Above it, the agent's status: *Starting*, *Working*, *Waiting for you*, *Paused*, *Deleted* or *Error*. Below it, a box to send the agent more messages (Enter sends). The full steps, with their output, stay in the conversation: **Open conversation** shows it in Canvas.
   - **Right: the game**, in the same player as the Game tab (Play, Restart, Fullscreen). When the App is narrower than 760 px, the chat goes above the game.
3. The first screen lists your games too, each with a **Conversation** button that opens its conversation in Canvas, and a **Delete** button.

Your games are saved with `host.storage` (user scope) as `games/<conversation id>` with `{ title, request, createdAt, port }`; the title is the first six words of your request. If saving fails, the list keeps the game until Canvas reloads and the page says so. A conversation id that is not a valid storage key segment (1 to 250 of `A-Z a-z 0-9 . _ -`) is kept in memory only.

### Live reload

The page and the Game tab follow the conversation with `host.conversation.watch` and load the game again a second after the agent finishes a turn (its status goes from *Working* to *Waiting for you*): a Godot game changes only when the agent exports it, from a terminal command, which Canvas does not report as a file edit. `watch` first replays the conversation's history and then sends the current status, so the App counts only the statuses after that first one: opening a game does not reload it for turns it already had. Turn **Auto-reload** off to play without interruptions; turning it off also cancels a pending reload.

A reload makes a new frame, like **Restart**, so the game starts over. If there is no game URL yet (on Cloud before the sandbox reports `WORKER_1`), a reload looks for it again.

### Deleting a game

A game and its conversation go together:

- **Delete in Game Studio** (on the first screen, or on the game's page) asks once more ("Delete game and conversation?", for 5 seconds), then deletes the conversation through Canvas, as Delete in the conversation list does, and removes the game. If the delete fails, the game stays and the page says why.
- **Delete the conversation in Canvas**, and the game leaves Game Studio the next time it shows your games: it asks Canvas which conversations still exist (one request per 99 games) and removes the others from your list and from storage. A game younger than two minutes is never removed this way, since its conversation may still be starting. Opening a deleted game's page says the game was deleted, and nothing is woken.

A Cloud sandbox deleted after 10 days is not a deleted conversation: the game stays, as below.

### Paused and deleted games

On OpenHands Cloud a conversation's sandbox pauses after 20 idle minutes and is deleted after 10 days. Opening a game is your intent to play it, so the page first wakes its sandbox with `host.conversation.wake`, then looks for the game. Sending a message wakes it first too, since Canvas refuses a message while the sandbox is paused or starting. The App never wakes a game you did not open: each running sandbox counts against your Cloud limit, and waking one pauses your oldest.

A paused sandbox runs again without the processes the agent started, such as the game's server. When a game comes back from *Paused*, the page says so; press **Serve the game again** (under the game, also in the Game tab) to ask the agent, in one message, to serve it again on the same port. A *Deleted* game keeps its chat in the conversation, but can't run or change any more, so the page disables its message box.

## The Game tab

The App adds a **Game** tab to every conversation. It shows the game in a frame:

- On OpenHands Cloud, the frame opens the conversation's `WORKER_1` URL (port 12000 of its sandbox). Until the sandbox reports one, the tab says so and offers **Retry**. The start message, and the one **Serve the game again** sends, ask the agent for port 12000 themselves, so the game shows there even when the agent does not have the `game-dev` skill.
- On a local Agent Server there are no preview URLs, and every conversation runs on the same machine. So each game started from the Game Studio page gets its own port: the lowest of 12001-12999 that no saved game uses and nothing on this machine answers on (the App asks each candidate with a `no-cors` request, at most 20 of them). The start message names it and the `game-dev` skill serves the game there, so two games never share an address. The page and the game's Game tab open `http://localhost:<port>`. Any other conversation uses `http://localhost:12000`.
- Otherwise on a local Agent Server the frame opens `http://localhost:12000`. If Agent Canvas itself is served from that origin, the tab refuses it.
- A local backend can also be an Agent Server on another machine, reached through a port forward. It has no preview URLs either, and `http://localhost:12000` is then your own machine: the Game tab shows nothing useful there, so the agent gives you the game's address to open in a browser tab, after you forward its port.

The controls:

- **Play** gives the game keyboard focus.
- **Restart** loads the game again in a new frame.
- **Auto-reload** restarts the game when the agent finishes a turn, as on the Game Studio page.
- **Fullscreen** shows the game full screen.
- **Send feedback** sends your text to the conversation as a chat message that starts with `Game feedback from the Game tab:`. The form is disabled while the message is sent, an error keeps your text, and a sent message clears it.

The App cannot see into the frame: the game is served from another origin. If the frame shows a blank page or a connection error, the agent probably has not started the game server yet. Ask it to, then press **Restart**.

## What the frame may do

Canvas Apps must not create frames to isolate their own code. This frame only displays the page the agent serves:

- its `src` is always the conversation's preview URL from Canvas or `http://localhost:<port>`, and only `http:` and `https:` URLs are accepted (never `javascript:`, `data:`, `file:` or `srcdoc`);
- a URL on Canvas's own origin is refused, since that page would run with Canvas's authority;
- the App never injects code into the frame or reads from it;
- the frame is sandboxed with `allow-scripts allow-same-origin allow-forms allow-modals allow-pointer-lock`, so it cannot navigate Canvas or open pop-ups, and its `allow` list grants `autoplay`, `fullscreen` and `gamepad`.

## Host API

The App uses members of Canvas host API 1 that newer Canvas builds add together: conversation panels, `host.conversation` and `host.storage`. It checks for `host.registerConversationPanel` and `host.conversation.start` once, when Canvas activates it; on a Canvas without them its page only says "Game Studio needs a newer Agent Canvas".

| Member | Used for |
| --- | --- |
| `host.registerConversationPanel` | the Game tab |
| `host.conversation.getPreviewUrls` | the `WORKER_1` URL |
| `host.conversation.start` | starting a game |
| `host.conversation.watch` | the studio's chat, and Auto-reload |
| `host.conversation.send` and `.wake` | Send feedback, the studio's chat box, and Serve the game again |
| `host.conversation.exists` and `.delete` | deleting games |
| `host.navigate` | Open conversation |
| `host.storage` | saving your games |

## Develop and verify

The App is one dependency-free browser module, `extension.js`, with no build step. Tests run it against a fake host with [linkedom](https://github.com/WebReflection/linkedom):

```bash
cd apps/game-studio
npm ci
npm test
node ../../skills/canvas-extension-api/scripts/validate-extension.mjs .
```
