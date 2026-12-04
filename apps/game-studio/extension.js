// Game Studio: shows the game the agent serves on port 12000 in a "Game" tab
// beside the chat, and sends the user's feedback back to the conversation.
// On a Canvas with host.conversation.start and .watch, its page is a studio:
// the user describes a game, the App starts a conversation, and shows its chat
// beside the game, which reloads as the agent edits it.
//
// On a local Agent Server every game started here gets its own port (12001,
// 12002, ...), named in the start message, so two games never share 12000.
// The port is one no saved game uses and nothing on this machine answers on.
//
// The frame only displays the agent's served page: its src is always an
// http(s) preview URL, never srcdoc, and the App never injects code into it.

const LOCAL_PORT = 12000;
const FIRST_GAME_PORT = 12001;
const LAST_GAME_PORT = 12999;
// A port another game's server already answers on is skipped; at most this many are asked.
const PORT_PROBES = 20;
const PORT_PROBE_TIMEOUT_MS = 1500;
// The game-dev skill reads this line; on Cloud the agent keeps port 12000 (WORKER_1).
const PORT_LINE = "Port for this game on a local Agent Server:";
const PREVIEW_NAME = "WORKER_1";
const FEEDBACK_PREFIX = "Game feedback from the Game tab:";
// The game-dev skill triggers on "game"; the user's words follow unchanged.
const START_PREFIX = "Make this game in Game Studio:";
const PAGE_PATH = "/extensions/game-studio/studio";
const GAMES_PREFIX = "games/";
const RELOAD_DELAY_MS = 1000;
// host.conversation.exists takes at most this many ids per call (the backends' batch limit).
const EXISTS_BATCH = 99;
// A game this young is never dropped: its conversation may still be starting.
const PRUNE_MIN_AGE_MS = 2 * 60 * 1000;
// A Delete button asks again for this long, then goes back to "Delete".
const CONFIRM_MS = 5000;
const TITLE_WORDS = 6;
const TITLE_LENGTH = 60;
const STATUS_LABELS = {
  starting: "Starting",
  running: "Working",
  idle: "Waiting for you",
  paused: "Paused: the sandbox sleeps after 20 idle minutes",
  deleted: "Deleted: this game's sandbox is gone, only the chat is left",
  error: "Error: the conversation or the connection to it failed",
};
const SERVE_AGAIN =
  "The game preview does not answer: its server stopped, for example because the sandbox was paused. Serve the game again as in step 2 of the game-dev skill, on the same port as before, without changing the game.";

const STYLE = `
.oh-game-studio{display:flex;flex-direction:column;gap:12px;min-height:100%;padding:16px;box-sizing:border-box;color:var(--oh-foreground,#eef2f7);font-size:14px}
.oh-game-studio p,.oh-game-studio h1,.oh-game-studio h2,.oh-game-studio ol,.oh-game-studio ul{margin:0}
.oh-game-studio h1{font-size:20px}
.oh-game-studio h2{font-size:14px}
.oh-game-studio .intro{color:var(--oh-muted,#a3b0c4)}
.oh-game-studio .row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.oh-game-studio form.row>input,.oh-game-studio form.row>textarea{flex:1;min-width:0}
.oh-game-studio input,.oh-game-studio textarea{height:36px;padding:0 12px;border:1px solid var(--oh-border,#4b5468);border-radius:8px;background:var(--oh-color-base-secondary,#21252f);color:var(--oh-contrast,#fff);font:inherit;box-sizing:border-box}
.oh-game-studio textarea{height:72px;padding:8px 12px;resize:none}
.oh-game-studio input[type=checkbox]{height:auto;margin:0}
.oh-game-studio label.toggle{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--oh-muted,#a3b0c4)}
.oh-game-studio button{height:36px;padding:0 12px;border:1px solid var(--oh-border,#4b5468);border-radius:8px;background:var(--oh-color-base-secondary,#21252f);color:var(--oh-contrast,#fff);font:inherit;cursor:pointer}
.oh-game-studio button.primary{border-color:transparent;background:var(--oh-color-primary,#c9b974);color:var(--oh-accent-foreground,#0b0e14)}
.oh-game-studio button:hover{background:var(--oh-surface-raised,#2c313f)}
.oh-game-studio button.danger{border-color:var(--oh-danger,#e76a5e);color:var(--oh-danger,#e76a5e)}
.oh-game-studio button.primary:hover{background:var(--oh-color-primary,#c9b974);opacity:.8}
.oh-game-studio button:disabled,.oh-game-studio input:disabled,.oh-game-studio textarea:disabled{cursor:not-allowed;opacity:.5}
.oh-game-studio .note,.oh-game-studio .hint,.oh-game-studio .status{font-size:12px;color:var(--oh-muted,#a3b0c4)}
.oh-game-studio .error{color:var(--oh-danger,#e76a5e)}
.oh-game-studio .stage{position:relative;flex:1;min-height:320px;display:flex;border:1px solid var(--oh-border-subtle,#383f50);border-radius:12px;overflow:hidden;background:#000}
.oh-game-studio .stage iframe{flex:1;width:100%;min-height:320px;border:0;background:#000}
.oh-game-studio .empty{margin:auto;padding:24px;max-width:420px;text-align:center;display:flex;flex-direction:column;align-items:center;gap:12px;color:var(--oh-muted,#a3b0c4)}
.oh-game-studio .start{width:100%;max-width:640px;margin:0 auto;display:flex;flex-direction:column;gap:12px}
.oh-game-studio .games{list-style:none;padding:0;display:flex;flex-direction:column;gap:6px}
.oh-game-studio .games li{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;padding:6px 8px;border:1px solid var(--oh-border-subtle,#383f50);border-radius:8px}
.oh-game-studio .games li[aria-current]{border-color:var(--oh-color-primary,#c9b974);background:var(--oh-color-base-secondary,#21252f)}
.oh-game-studio .games button.open{height:auto;padding:0;border:0;background:none;text-align:left;font-weight:600;overflow-wrap:anywhere}
.oh-game-studio .games button.open:hover{background:none;text-decoration:underline}
.oh-game-studio .games button.conversation{height:28px;margin-left:auto;font-size:12px}
.oh-game-studio .games .meta{flex-basis:100%;font-size:12px;color:var(--oh-muted,#a3b0c4)}
.oh-game-studio.fill{height:100%;min-height:420px;overflow:hidden;container-type:inline-size}
.oh-game-studio .bar{display:flex;align-items:center;gap:8px;min-width:0}
.oh-game-studio .bar .games{flex:1;min-width:0;flex-direction:row;overflow-x:auto;padding-bottom:2px}
.oh-game-studio .bar .games li{flex:0 0 auto;max-width:220px;flex-direction:column;align-items:flex-start;flex-wrap:nowrap;gap:0;padding:3px 10px}
.oh-game-studio .bar .games button.open{max-width:200px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.oh-game-studio .bar .games .meta{flex-basis:auto;max-width:200px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.oh-game-studio .bar .note:empty{display:none}
.oh-game-studio .game-heading{display:flex;align-items:baseline;gap:12px;min-width:0}
.oh-game-studio .game-heading h1{flex:0 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.oh-game-studio .request{flex:1;min-width:0;color:var(--oh-muted,#a3b0c4);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.oh-game-studio .note:empty{display:none}
.oh-game-studio .spacer{flex:1}
.oh-game-studio .columns{flex:1;min-height:0;display:grid;grid-template-columns:minmax(280px,32%) minmax(0,1fr);grid-template-rows:minmax(0,1fr);gap:16px}
.oh-game-studio.fill .stage,.oh-game-studio.fill .stage iframe{min-height:0}
@container (max-width:760px){.oh-game-studio .columns{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr) minmax(0,2fr)}}
.oh-game-studio .chat,.oh-game-studio .preview{display:flex;flex-direction:column;gap:8px;min-height:0}
.oh-game-studio .chat-status{font-size:12px;font-weight:600}
.oh-game-studio .chat-status[data-status=running],.oh-game-studio .chat-status[data-status=starting]{color:var(--oh-color-primary,#c9b974)}
.oh-game-studio .chat-status[data-status=error]{color:var(--oh-danger,#e76a5e)}
.oh-game-studio .messages{flex:1;min-height:0;overflow:auto;list-style:none;padding:8px;display:flex;flex-direction:column;gap:6px;border:1px solid var(--oh-border-subtle,#383f50);border-radius:12px}
.oh-game-studio .messages>li{flex-shrink:0}
.oh-game-studio .message code{font-family:var(--oh-font-mono,ui-monospace,monospace);font-size:.9em}
.oh-game-studio .message{padding:8px 10px;border-radius:8px;background:var(--oh-color-base-secondary,#21252f);white-space:pre-wrap;overflow-wrap:anywhere}
.oh-game-studio .message.user{align-self:flex-end;background:var(--oh-surface-raised,#2c313f)}
.oh-game-studio .step{font-size:12px;color:var(--oh-muted,#a3b0c4);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
`;

const errorMessage = (error) => (error instanceof Error ? error.message : String(error));

/** Returns `text` as an absolute http(s) URL, or throws a message for the user. */
function parsePreviewUrl(text) {
  let url;
  try {
    url = new URL(String(text).trim());
  } catch {
    throw new Error("Enter a full URL, such as http://localhost:12000.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only http and https game URLs can be opened.");
  }
  // A page on Canvas's own origin would run with Canvas's authority.
  if (url.origin === globalThis.location?.origin) {
    throw new Error("That URL is Agent Canvas itself, not the game.");
  }
  return url.href;
}

function element(tag, properties = {}, children = []) {
  const node = document.createElement(tag);
  Object.assign(node, properties);
  node.append(...children);
  return node;
}

/** Agent replies are Markdown: show `**bold**` and `` `code` `` as such, everything else as plain text. */
function inlineMarkdown(text) {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/).filter(Boolean).map((part) => {
    if (/^\*\*[^*\n]+\*\*$/.test(part)) return element("strong", { textContent: part.slice(2, -2) });
    if (/^`[^`\n]+`$/.test(part)) return element("code", { textContent: part.slice(1, -1) });
    return document.createTextNode(part);
  });
}

const button = (label, className = "") => element("button", { type: "button", textContent: label, className });

/** Collects a mount's listeners and cleanups; `disposed` turns late work into no-ops. */
function createScope() {
  const cleanups = [];
  return {
    disposed: false,
    on(target, type, listener) {
      target.addEventListener(type, listener);
      cleanups.push(() => target.removeEventListener(type, listener));
    },
    add(cleanup) {
      cleanups.push(cleanup);
    },
    dispose() {
      this.disposed = true;
      for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    },
  };
}

/**
 * A text form that submits once at a time: the field and button are disabled
 * while `submit(text)` runs, a rejection keeps the text and shows the error,
 * and success clears the field and shows the text `submit` resolves with.
 */
function createSendForm(scope, { field = "input", name, label, placeholder, buttonLabel, emptyText, pendingText, submit }) {
  const input = element(field, { name, placeholder });
  if (field === "input") input.type = "text";
  input.setAttribute("aria-label", label);
  const send = element("button", { type: "submit", textContent: buttonLabel, className: field === "textarea" ? "primary" : "" });
  const status = element("p", { className: "status" });
  status.setAttribute("role", "status");
  const form = element("form", { className: "row" }, [input, send]);
  const setStatus = (text, isError = false) => {
    status.textContent = text;
    status.classList.toggle("error", isError);
  };
  const setBusy = (busy) => {
    input.disabled = busy;
    send.disabled = busy;
  };

  scope.on(form, "submit", async (event) => {
    event.preventDefault();
    // Disabled while a message is in flight, so a second submit is dropped.
    if (send.disabled) return;
    const text = input.value.trim();
    if (!text) {
      setStatus(emptyText, true);
      return;
    }
    setBusy(true);
    setStatus(pendingText);
    try {
      const done = await submit(text);
      if (scope.disposed) return;
      input.value = "";
      setStatus(done ?? "");
    } catch (error) {
      if (!scope.disposed) setStatus(errorMessage(error), true);
    } finally {
      if (!scope.disposed) setBusy(false);
    }
  });
  if (field === "textarea") {
    // Enter sends, Shift+Enter starts a new line.
    scope.on(input, "keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      form.dispatchEvent(new Event("submit", { cancelable: true }));
    });
  }
  return { form, input, status, setStatus, setBusy };
}

/**
 * The player: Play, Restart, Fullscreen, the URL field and the frame.
 * `conversationId` is null on the fallback page, which has no conversation to
 * read preview URLs from. `userUrls` keeps URLs the user typed, per
 * conversation, for this activation.
 */
function createPlayer(scope, { host, conversationId, userUrls, studio }) {
  const key = conversationId ?? "";
  let resolveRun = 0;
  let previewUrl = "";
  let frame = null;

  const play = button("Play", "primary");
  const restart = button("Restart");
  const fullscreen = button("Fullscreen");
  for (const control of [play, restart, fullscreen]) control.disabled = true;
  const controls = element("div", { className: "row" }, [play, restart, fullscreen]);
  const urlInput = element("input", { type: "text", name: "url", placeholder: "Game URL", autocomplete: "off" });
  urlInput.setAttribute("aria-label", "Game URL");
  const urlForm = element("form", { className: "row" }, [urlInput, element("button", { type: "submit", textContent: "Open" })]);
  const note = element("p", { className: "note" });
  note.setAttribute("role", "status");
  const stage = element("div", { className: "stage" });
  const hint = element("p", { className: "hint" });
  const canServe = Boolean(conversationId) && typeof host.conversation?.send === "function";
  const serveAgain = button("Serve the game again");
  const setHint = (port) => {
    hint.textContent = canServe
      ? "Blank page or a connection error? The game server may have stopped, for example when the sandbox paused: ask the agent to serve it again."
      : `Blank page or a connection error? The game server may not be running yet: ask the agent to serve the game on port ${port}, then press Restart.`;
  };
  setHint(LOCAL_PORT);

  const setNote = (text, isError = false) => {
    note.textContent = text;
    note.classList.toggle("error", isError);
  };

  const load = () => {
    frame = element("iframe", { title: "Game preview", src: previewUrl });
    frame.setAttribute("allow", "autoplay; fullscreen; gamepad");
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-modals allow-pointer-lock");
    stage.replaceChildren(frame);
  };

  const showEmpty = () => {
    frame = null;
    const retry = button("Retry", "primary");
    scope.on(retry, "click", () => resolve());
    stage.replaceChildren(
      element("div", { className: "empty" }, [
        element("p", { textContent: "No game to show yet. Ask the agent to build a game and serve it, then press Retry." }),
        retry,
      ]),
    );
  };

  const show = (url, text, isError = false) => {
    previewUrl = url;
    urlInput.value = url;
    for (const control of [play, restart, fullscreen]) control.disabled = !url;
    setNote(text, isError);
    if (url) load();
    else showEmpty();
  };

  async function resolve() {
    const run = ++resolveRun;
    const userUrl = userUrls.get(key);
    if (userUrl) {
      show(userUrl, "Showing the URL you entered. Clear it and press Open to go back to the default.");
      return;
    }
    setNote("Looking for the game...");
    let previews = [];
    let failure = "";
    if (conversationId && typeof host.conversation?.getPreviewUrls === "function") {
      try {
        previews = await host.conversation.getPreviewUrls(conversationId);
      } catch (error) {
        failure = `Could not read this conversation's preview URLs: ${errorMessage(error)}. `;
      }
      if (scope.disposed || run !== resolveRun) return;
    }
    const preview = Array.isArray(previews) ? previews.find((candidate) => candidate?.name === PREVIEW_NAME) : undefined;
    if (preview) {
      try {
        show(parsePreviewUrl(preview.url), `${PREVIEW_NAME}: port 12000 of this conversation's sandbox.`);
        return;
      } catch (error) {
        failure = `${PREVIEW_NAME} has an unusable URL: ${errorMessage(error)} `;
      }
    }
    if (host.backend?.kind === "cloud") {
      show("", `${failure}No preview URL yet: the sandbox may still be starting. Press Retry, or enter the game's URL.`, Boolean(failure));
      return;
    }
    const game = conversationId && studio ? await studio.find(conversationId) : undefined;
    if (scope.disposed || run !== resolveRun) return;
    const port = game?.port ?? LOCAL_PORT;
    setHint(port);
    let where = `Local Agent Server: the game is served on port ${port} of this machine.`;
    if (game?.port) where = `Local Agent Server: this game is served on port ${port} of this machine.`;
    else if (game) where = `Local Agent Server: this game was made before each game got its own port, so port ${LOCAL_PORT} may show another game. Ask the agent to serve it on a free port, then enter that address.`;
    try {
      show(parsePreviewUrl(`http://localhost:${port}/`), `${failure}${where} If the Agent Server runs on another machine, enter the game's URL.`, Boolean(failure));
    } catch (error) {
      show("", `${failure}${errorMessage(error)} Enter the game's URL.`, true);
    }
  }

  // A click is the user's intent: wake a paused sandbox, then ask the agent.
  scope.on(serveAgain, "click", async () => {
    serveAgain.disabled = true;
    try {
      await host.conversation.wake?.(conversationId);
      if (scope.disposed) return;
      const game = host.backend?.kind === "cloud" || !studio ? undefined : await studio.find(conversationId);
      if (scope.disposed) return;
      await host.conversation.send(conversationId, game?.port ? `${SERVE_AGAIN}\n\n${PORT_LINE} ${game.port}` : SERVE_AGAIN);
      if (!scope.disposed) setNote("Asked the agent to serve the game again. The game reloads when the agent is done.");
    } catch (error) {
      if (!scope.disposed) setNote(`Could not ask the agent: ${errorMessage(error)}`, true);
    } finally {
      if (!scope.disposed) serveAgain.disabled = false;
    }
  });

  // The frame loads as soon as there is a URL; Play hands it the keyboard.
  scope.on(play, "click", () => frame.focus());
  scope.on(restart, "click", () => {
    // A new frame refetches the page; a cross-origin frame cannot be reloaded in place.
    load();
    frame.focus();
  });
  scope.on(fullscreen, "click", () => {
    if (typeof stage.requestFullscreen !== "function") {
      setNote("Fullscreen is not available in this browser.", true);
      return;
    }
    stage.requestFullscreen().catch((error) => {
      if (!scope.disposed) setNote(`Fullscreen failed: ${errorMessage(error)}`, true);
    });
  });
  scope.on(urlForm, "submit", (event) => {
    event.preventDefault();
    const text = urlInput.value.trim();
    if (!text) {
      userUrls.delete(key);
      resolve();
      return;
    }
    try {
      userUrls.set(key, parsePreviewUrl(text));
    } catch (error) {
      setNote(errorMessage(error), true);
      return;
    }
    resolve();
  });

  return {
    controls,
    elements: [controls, urlForm, note, stage, canServe ? element("div", { className: "row hint-row" }, [hint, serveAgain]) : hint],
    resolve,
    setNote,
    /** Looks for the game only when none is shown, e.g. once a paused sandbox runs again. */
    findIfMissing: () => {
      if (!previewUrl) resolve();
    },
    /** Loads the game again without taking the keyboard; looks for it again if there is none yet. */
    reload: () => (previewUrl ? load() : resolve()),
  };
}

const canWatch = (host) => typeof host.conversation?.watch === "function";
const isGamePath = (path) => typeof path === "string" && path.startsWith("game/");

/**
 * Follows the conversation with host.conversation.watch and reloads the player
 * when the agent edits a file under game/ or finishes a turn (running -> idle),
 * once per burst. watch first replays the conversation's history and ends it
 * with one status item, so only items after the first status count as edits.
 * Adds an "Auto-reload" toggle to the player's controls; `onItem` sees every item.
 */
function followGame(scope, { host, conversationId, player, onItem }) {
  const toggle = element("input", { type: "checkbox", name: "auto-reload", checked: true });
  player.controls.append(element("label", { className: "toggle" }, [toggle, "Auto-reload"]));
  let live = false;
  let status = "";
  let timer = null;
  const cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  const schedule = () => {
    if (!toggle.checked) return;
    cancel();
    timer = setTimeout(() => {
      timer = null;
      player.reload();
    }, RELOAD_DELAY_MS);
  };
  scope.on(toggle, "change", () => {
    if (!toggle.checked) cancel();
  });

  const unwatch = host.conversation.watch(conversationId, (item) => {
    if (scope.disposed || !item) return;
    onItem?.(item);
    if (item.type === "status") {
      if (live && status === "running" && item.status === "idle") schedule();
      status = item.status;
      live = true;
    } else if (live && item.type === "step" && Array.isArray(item.paths) && item.paths.some(isGamePath)) {
      schedule();
    }
  });
  scope.add(() => {
    cancel();
    if (typeof unwatch === "function") unwatch();
  });
}

/** The Game tab beside the chat, and the fallback page (`conversationId` null). */
function mountGame({ host, container, conversationId, userUrls, studio, intro = [] }) {
  const scope = createScope();
  const player = createPlayer(scope, { host, conversationId, userUrls, studio });
  const root = element("section", { className: "oh-game-studio" }, [
    element("style", { textContent: STYLE }),
    ...intro,
    ...player.elements,
  ]);

  if (conversationId) {
    const watching = canWatch(host);
    const feedback = createSendForm(scope, {
      name: "feedback",
      label: "Feedback for the agent",
      placeholder: "Make the ship faster...",
      buttonLabel: "Send feedback",
      emptyText: "Describe what to change first.",
      pendingText: "Sending...",
      async submit(text) {
        try {
          await host.conversation.send(conversationId, `${FEEDBACK_PREFIX}\n\n${text}`);
        } catch (error) {
          throw new Error(`Could not send: ${errorMessage(error)}`);
        }
        return watching
          ? "Sent. The game reloads when the agent changes it."
          : "Sent. When the agent says the change is done, press Restart.";
      },
    });
    root.append(feedback.form, feedback.status);
    if (typeof host.conversation?.send !== "function") {
      feedback.setBusy(true);
      feedback.setStatus("This Agent Canvas cannot send messages from Apps: type your feedback in the chat.");
    }
    if (watching) followGame(scope, { host, conversationId, player });
  }

  container.append(root);
  player.resolve();
  scope.add(() => root.remove());
  return () => scope.dispose();
}

const canBuild = (host) => typeof host.conversation?.start === "function" && canWatch(host);
const storageOf = (host) => (["get", "set", "list"].every((method) => typeof host.storage?.[method] === "function") ? host.storage : null);

/** A storage key segment is 1-250 of [A-Za-z0-9._-], and not "." or "..". */
const storableId = (id) => /^[A-Za-z0-9._-]{1,250}$/.test(id) && id !== "." && id !== "..";
const gamePath = (conversationId) => `${PAGE_PATH}/${encodeURIComponent(conversationId)}`;

/** The first words of the request, as the game's title. */
function titleFrom(text) {
  const words = text.trim().split(/\s+/);
  const start = words.slice(0, TITLE_WORDS).join(" ");
  const title = start.slice(0, TITLE_LENGTH).trimEnd();
  return words.length > TITLE_WORDS || title.length < start.length ? `${title}...` : title;
}

const isGamePort = (port) => Number.isInteger(port) && port >= FIRST_GAME_PORT && port <= LAST_GAME_PORT;

/** A saved game: `request` and `port` are absent in games saved before version 0.3.0. */
function gameRecord(value) {
  const record = {
    title: typeof value?.title === "string" && value.title ? value.title : "Untitled game",
    createdAt: Number.isFinite(value?.createdAt) ? value.createdAt : 0,
  };
  if (typeof value?.request === "string" && value.request) record.request = value.request;
  if (isGamePort(value?.port)) record.port = value.port;
  return record;
}

/**
 * The user's games for this activation: `games` holds every game started or
 * loaded, `load()` reads the saved ones once (again after a failure), `add()`
 * keeps a new one and saves it, resolving with an error message or "".
 * `notices` carries a save error from the start screen to the game view.
 */
function createGames(host) {
  const games = new Map();
  let loading = null;
  return {
    games,
    notices: new Map(),
    load() {
      const storage = storageOf(host);
      if (!storage) return Promise.resolve();
      loading ??= (async () => {
        const keys = (await storage.list(GAMES_PREFIX)).filter((key) => key.startsWith(GAMES_PREFIX));
        const values = await Promise.all(keys.map((key) => storage.get(key)));
        keys.forEach((key, index) => {
          const id = key.slice(GAMES_PREFIX.length);
          if (values[index] !== null && !games.has(id)) games.set(id, gameRecord(values[index]));
        });
      })().catch((error) => {
        loading = null;
        throw error;
      });
      return loading;
    },
    /** The game for a conversation, after the saved games are read (or failed to be). */
    async find(id) {
      await this.load().catch(() => {});
      return games.get(id);
    },
    /**
     * The lowest local port no known game uses and `isTaken` (when given) does
     * not report in use, asking it about at most PORT_PROBES ports; null when
     * every port is taken.
     */
    async nextPort(isTaken) {
      const used = new Set([...games.values()].map((game) => game.port));
      let probes = 0;
      for (let port = FIRST_GAME_PORT; port <= LAST_GAME_PORT; port += 1) {
        if (used.has(port)) continue;
        if (isTaken && probes < PORT_PROBES) {
          probes += 1;
          if (await isTaken(port)) continue;
        }
        return port;
      }
      return null;
    },
    /** Forgets a game, in memory and in storage; a failed storage delete is left to the next prune. */
    async forget(id) {
      games.delete(id);
      this.notices.delete(id);
      const storage = storageOf(host);
      if (storage && typeof storage.delete === "function" && storableId(id)) {
        await storage.delete(`${GAMES_PREFIX}${id}`).catch(() => {});
      }
    },
    /**
     * Forgets the games whose conversation was deleted (in Canvas or elsewhere),
     * except games younger than PRUNE_MIN_AGE_MS. Keeps every game when Canvas
     * cannot tell (no `exists`, or it failed). Resolves with the forgotten ids.
     */
    async prune() {
      const exists = host.conversation?.exists;
      if (typeof exists !== "function") return [];
      const ids = [...games].filter(([, game]) => Date.now() - game.createdAt >= PRUNE_MIN_AGE_MS).map(([id]) => id);
      const gone = [];
      for (let start = 0; start < ids.length; start += EXISTS_BATCH) {
        const batch = ids.slice(start, start + EXISTS_BATCH);
        let kept;
        try {
          kept = new Set(await exists(batch));
        } catch {
          return gone;
        }
        for (const id of batch) {
          if (kept.has(id)) continue;
          gone.push(id);
          await this.forget(id);
        }
      }
      return gone;
    },
    /** Whether Canvas says this game's conversation was deleted; false when it cannot tell. */
    async isGone(id) {
      const exists = host.conversation?.exists;
      if (typeof exists !== "function") return false;
      try {
        return !(await exists([id])).includes(id);
      } catch {
        return false;
      }
    },
    /** Deletes the game's conversation through Canvas, then forgets the game. */
    async remove(id) {
      await host.conversation.delete(id);
      await this.forget(id);
    },
    async add(id, record) {
      games.set(id, record);
      const storage = storageOf(host);
      if (!storage) return "";
      if (!storableId(id)) return "its conversation id cannot be a storage key.";
      try {
        await storage.set(`${GAMES_PREFIX}${id}`, record);
        return "";
      } catch (error) {
        return errorMessage(error);
      }
    },
  };
}

const canDelete = (host) => typeof host.conversation?.delete === "function";

/**
 * A Delete button that asks again before it acts: the first click turns it into
 * "Delete game and conversation?" for CONFIRM_MS, the second runs `action`.
 * `onError` gets the message of a failed delete.
 */
function createDeleteButton(scope, { label, onDelete, onError }) {
  const node = button("Delete", "delete");
  node.setAttribute("aria-label", `Delete ${label} and its conversation`);
  let timer = null;
  const disarm = () => {
    clearTimeout(timer);
    timer = null;
    node.textContent = "Delete";
    node.classList.remove("danger");
  };
  scope.add(() => clearTimeout(timer));
  scope.on(node, "click", async () => {
    if (node.disabled) return;
    if (!timer) {
      node.textContent = "Delete game and conversation?";
      node.classList.add("danger");
      timer = setTimeout(disarm, CONFIRM_MS);
      return;
    }
    disarm();
    node.disabled = true;
    node.textContent = "Deleting...";
    try {
      await onDelete();
    } catch (error) {
      if (scope.disposed) return;
      node.disabled = false;
      node.textContent = "Delete";
      onError(`Could not delete ${label}: ${errorMessage(error)}`);
    }
  });
  return node;
}

/**
 * The user's games, newest first: each opens its studio page and says when it
 * was made and, locally, where it is served. `currentId` marks the open game.
 */
function createGameList(scope, { host, studio, navigate, currentId = null }) {
  const note = element("p", { className: "note" });
  const list = element("ul", { className: "games" });
  list.setAttribute("aria-label", "Your games");
  const render = (text = "", isError = false) => {
    const games = [...studio.games].sort(([, a], [, b]) => b.createdAt - a.createdAt);
    list.replaceChildren(
      ...games.map(([id, game]) => {
        const open = button(game.title, "open");
        open.dataset.id = id;
        if (game.request) open.title = game.request;
        scope.on(open, "click", () => navigate(gamePath(id)));
        const children = [open];
        if (currentId === null) {
          const conversation = button("Conversation", "conversation");
          conversation.setAttribute("aria-label", `Open the conversation of ${game.title}`);
          scope.on(conversation, "click", () => host.navigate(`/conversations/${encodeURIComponent(id)}`));
          children.push(conversation);
          if (canDelete(host)) {
            children.push(createDeleteButton(scope, {
              label: game.title,
              onDelete: async () => {
                await studio.remove(id);
                if (!scope.disposed) render();
              },
              onError: (text) => render(text, true),
            }));
          }
        }
        const meta = [];
        if (game.createdAt) meta.push(new Date(game.createdAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }));
        if (game.port && host.backend?.kind !== "cloud") meta.push(`localhost:${game.port}`);
        if (meta.length) children.push(element("span", { className: "meta", textContent: meta.join(" · ") }));
        const item = element("li", {}, children);
        if (id === currentId) item.setAttribute("aria-current", "page");
        return item;
      }),
    );
    note.textContent = text || (games.length ? "" : "No games yet.");
    note.classList.toggle("error", isError);
  };
  const load = () => {
    if (!storageOf(host)) {
      render("This Agent Canvas cannot save games for Apps: your games are listed until Canvas reloads.");
      return Promise.resolve();
    }
    if (!studio.games.size) note.textContent = "Loading your games...";
    else render();
    // A game whose conversation was deleted in Canvas leaves the list too.
    return studio.load().then(() => studio.prune()).then(
      () => !scope.disposed && render(),
      (error) => !scope.disposed && render(`Could not load your saved games: ${errorMessage(error)}`, true),
    );
  };
  return { note, list, load };
}

/**
 * Whether something answers on a port of this machine. A refused connection
 * rejects at once; a server that does not answer in time counts as taken.
 */
async function localPortAnswers(port) {
  try {
    await fetch(`http://localhost:${port}/`, { mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(PORT_PROBE_TIMEOUT_MS) });
    return true;
  } catch (error) {
    return error?.name === "TimeoutError";
  }
}

/** The studio's first screen: describe a game, or reopen one. */
function mountStart({ host, container, navigate, studio }) {
  const scope = createScope();
  const request = createSendForm(scope, {
    field: "textarea",
    name: "request",
    label: "Describe your game",
    placeholder: "A space shooter where asteroids split when you hit them...",
    buttonLabel: "Start",
    emptyText: "Describe the game first.",
    pendingText: "Starting a conversation...",
    async submit(text) {
      // Saved games' ports must be known before picking one.
      await studio.load().catch(() => {});
      // Only a local game's port is on this machine; on Cloud the line is ignored.
      const local = host.backend?.kind !== "cloud" && typeof fetch === "function";
      const port = await studio.nextPort(local ? localPortAnswers : null);
      const message = `${START_PREFIX}\n\n${text}${port ? `\n\n${PORT_LINE} ${port}` : ""}`;
      let conversationId;
      try {
        ({ conversationId } = await host.conversation.start({ message }));
      } catch (error) {
        throw new Error(`Could not start: ${errorMessage(error)}`);
      }
      if (typeof conversationId !== "string" || !conversationId) throw new Error("Could not start: Canvas returned no conversation id.");
      // The conversation exists now, so the game is kept even if the page closed meanwhile.
      const record = { title: titleFrom(text), request: text, createdAt: Date.now() };
      if (port) record.port = port;
      const saveError = await studio.add(conversationId, record);
      if (saveError) studio.notices.set(conversationId, `This game is not saved for later: ${saveError} It stays in your list until Canvas reloads.`);
      if (!scope.disposed) navigate(gamePath(conversationId));
      return "";
    },
  });
  const games = createGameList(scope, { host, studio, navigate });
  const root = element("section", { className: "oh-game-studio" }, [
    element("style", { textContent: STYLE }),
    element("div", { className: "start" }, [
      element("h1", { textContent: "What game do you want to make?" }),
      element("p", { className: "intro", textContent: "Describe it and press Start. The agent builds it with Godot in a new conversation: watch the chat beside the game, which reloads each time the agent finishes a change." }),
      request.form,
      request.status,
      element("h2", { textContent: "Your games" }),
      games.note,
      games.list,
    ]),
  ]);
  games.load();

  container.append(root);
  scope.add(() => root.remove());
  return () => scope.dispose();
}

/** The studio's game view: the chat beside the player. */
function mountStudioGame({ host, container, navigate, conversationId, studio, userUrls }) {
  const scope = createScope();
  const title = element("h1", { textContent: studio.games.get(conversationId)?.title ?? "Game" });
  const savedRequest = studio.games.get(conversationId)?.request ?? "";
  const request = element("p", { className: "request", textContent: savedRequest, title: savedRequest });
  const newGame = button("New game", "primary");
  newGame.classList.add("new-game");
  const games = createGameList(scope, { host, studio, navigate, currentId: conversationId });
  const openConversation = button("Open conversation");
  scope.on(newGame, "click", () => navigate(PAGE_PATH));
  scope.on(openConversation, "click", () => host.navigate(`/conversations/${encodeURIComponent(conversationId)}`));
  const notice = element("p", { className: "note error", textContent: studio.notices.get(conversationId) ?? "" });
  studio.notices.delete(conversationId);
  const headingButtons = [openConversation];
  if (canDelete(host)) {
    headingButtons.push(createDeleteButton(scope, {
      label: "this game",
      onDelete: async () => {
        await studio.remove(conversationId);
        if (!scope.disposed) navigate(PAGE_PATH);
      },
      onError: (text) => {
        notice.textContent = text;
      },
    }));
  }

  const chatStatus = element("p", { className: "chat-status", textContent: "Connecting..." });
  chatStatus.setAttribute("role", "status");
  const messages = element("ol", { className: "messages" });
  messages.setAttribute("aria-label", "Chat");
  const chat = createSendForm(scope, {
    field: "textarea",
    name: "message",
    label: "Message to the agent",
    placeholder: "Make the ship faster...",
    buttonLabel: "Send",
    emptyText: "Write a message first.",
    pendingText: "Sending...",
    async submit(text) {
      try {
        // A paused sandbox rejects messages; sending is the user's intent to wake it.
        if (chatStatus.dataset.status === "paused") await host.conversation.wake?.(conversationId);
        await host.conversation.send(conversationId, text);
      } catch (error) {
        throw new Error(`Could not send: ${errorMessage(error)}`);
      }
      return "";
    },
  });
  if (typeof host.conversation.send !== "function") {
    chat.setBusy(true);
    chat.setStatus("This Agent Canvas cannot send messages from Apps: open the conversation to reply.");
  }

  const player = createPlayer(scope, { host, conversationId, userUrls, studio });
  const root = element("section", { className: "oh-game-studio" }, [
    element("style", { textContent: STYLE }),
    element("nav", { className: "bar" }, [newGame, games.list, games.note]),
    element("div", { className: "game-heading" }, [title, request, ...headingButtons]),
    notice,
    element("div", { className: "columns" }, [
      element("div", { className: "chat" }, [chatStatus, messages, chat.form, chat.status]),
      element("div", { className: "preview" }, player.elements),
    ]),
  ]);
  root.classList.add("fill");
  root.querySelector(".bar").setAttribute("aria-label", "Your games");

  let wasPaused = false;
  const addItem = (item) => {
    if (item.type === "status") {
      chatStatus.textContent = STATUS_LABELS[item.status] ?? item.status;
      chatStatus.dataset.status = item.status;
      if (item.status === "deleted") {
        chat.setBusy(true);
        chat.setStatus("Sandboxes are deleted after 10 days without use, so this game can't run or change any more. Its chat stays in the conversation.");
      } else if (item.status === "paused") {
        wasPaused = true;
      } else if (wasPaused && (item.status === "idle" || item.status === "running")) {
        wasPaused = false;
        // Processes do not survive a pause: the game server may be gone.
        notice.textContent = "The sandbox was paused and runs again. If the game doesn't load, press Serve the game again.";
        player.findIfMissing();
      }
      return;
    }
    let entry;
    if (item.type === "message") {
      entry = item.role === "user"
        ? element("li", { className: "message user", textContent: item.text })
        : element("li", { className: "message agent" }, inlineMarkdown(item.text));
    } else if (item.type === "step") {
      entry = element("li", { className: "step", textContent: item.summary, title: item.summary });
    } else {
      return;
    }
    messages.append(entry);
    messages.scrollTop = messages.scrollHeight;
  };
  games.load().then(() => {
    const game = studio.games.get(conversationId);
    if (scope.disposed || !game) return;
    title.textContent = game.title;
    request.textContent = game.request ?? "";
    request.title = game.request ?? "";
  });

  // Canvas gives a page only a minimum height; while the studio is open its
  // container takes the page's full height, so the chat and the game fill the window.
  const previousHeight = container.style.height;
  container.style.height = "100%";
  scope.add(() => {
    container.style.height = previousHeight;
  });
  container.append(root);
  scope.add(() => root.remove());

  /** The page for a game whose conversation was deleted: the game is gone too. */
  const showGone = () => {
    title.textContent = "This game was deleted";
    request.textContent = "Its conversation was deleted, so Game Studio removed the game from your list.";
    request.removeAttribute("title");
    headingButtons.forEach((node) => node.remove());
    root.querySelector(".columns").remove();
    notice.textContent = "";
    games.load();
  };

  const open = () => {
    followGame(scope, { host, conversationId, player, onItem: addItem });
    // Opening a game is the user's intent: wake its sandbox, then look for the game.
    if (typeof host.conversation.wake === "function") {
      player.setNote("Waking the game's sandbox...");
      host.conversation.wake(conversationId).then(
        () => {
          if (!scope.disposed) player.resolve();
        },
        (error) => {
          if (scope.disposed) return;
          notice.textContent = `Could not wake this game's sandbox: ${errorMessage(error)}`;
          player.resolve();
        },
      );
    } else {
      player.resolve();
    }
  };
  if (typeof host.conversation.exists === "function") {
    studio.isGone(conversationId).then(async (gone) => {
      if (scope.disposed) return;
      if (!gone) return open();
      await studio.forget(conversationId);
      if (!scope.disposed) showGone();
    });
  } else {
    open();
  }
  return () => scope.dispose();
}

function mountUnknownPage({ container, navigate }) {
  const back = button("Open Game Studio");
  back.addEventListener("click", () => navigate(PAGE_PATH));
  const notice = element("section", { className: "oh-game-studio" }, [
    element("p", { textContent: "Unknown Game Studio page." }),
    back,
  ]);
  container.append(notice);
  return () => notice.remove();
}

export function activate(host) {
  if (host.apiVersion !== "1") throw new Error("Game Studio requires Canvas host API 1.");
  const userUrls = new Map();
  const studio = createGames(host);
  const disposers = [
    host.registerPage("studio", ({ container, path, navigate }) => {
      if (!canBuild(host)) {
        if (path) return mountUnknownPage({ container, navigate });
        const intro = [
          element("p", {
            className: "intro",
            textContent: "Open the Game tab beside a conversation to play the game its agent is building and send feedback. Here you can open a served game by URL.",
          }),
          element("p", { className: "note", textContent: "A newer Agent Canvas lets you describe a game here and watch the agent build it." }),
        ];
        return mountGame({ host, container, conversationId: null, userUrls, intro });
      }
      if (!path) return mountStart({ host, container, navigate, studio });
      if (path.includes("/")) return mountUnknownPage({ container, navigate });
      return mountStudioGame({ host, container, navigate, conversationId: path, studio, userUrls });
    }),
  ];
  if (typeof host.registerConversationPanel === "function") {
    disposers.push(
      host.registerConversationPanel({
        id: "game",
        title: "Game",
        mount: ({ container, conversationId }) => mountGame({ host, container, conversationId, userUrls, studio }),
      }),
    );
  } else {
    console.info("Game Studio: this Agent Canvas has no conversation panels, so there is no Game tab. Open the Game Studio page instead.");
  }
  return () => {
    for (const dispose of disposers.reverse()) dispose();
  };
}
