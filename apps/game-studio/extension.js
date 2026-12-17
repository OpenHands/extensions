// On a local Agent Server each game gets its own port (12001+), so games never share 12000.
// The frame only loads the agent's http(s) preview URL: never srcdoc, never injected code.

const LOCAL_PORT = 12000;
const FIRST_GAME_PORT = 12001;
const LAST_GAME_PORT = 12999;
// At most this many ports are probed for a server that already answers.
const PORT_PROBES = 20;
const PORT_PROBE_TIMEOUT_MS = 1500;
// The game-dev skill reads this line.
const PORT_LINE = "Port for this game on a local Agent Server:";
const PREVIEW_NAME = "WORKER_1";
// On Cloud the agent may not have the game-dev skill, so the message names the port.
const CLOUD_PORT_LINE = `Serve the game on port ${LOCAL_PORT}: the Game tab shows this sandbox's ${PREVIEW_NAME} URL, which is port ${LOCAL_PORT}.`;
const FEEDBACK_PREFIX = "Game feedback from the Game tab:";
// The game-dev skill triggers on "game studio".
const START_PREFIX = "Make this game in Game Studio:";
// The game-dev skill reads this line; without it (Auto) the agent chooses.
const ENGINE_LINE = "Engine:";
const ENGINES = ["Godot", "Three.js"];
// The game-dev skill reads this line too.
const MODELS_LINE = "Models: Blender";
const PAGE_PATH = "/extensions/game-studio/studio";
const GAMES_PREFIX = "games/";
const RELOAD_DELAY_MS = 1000;
// The backends' batch limit for host.conversation.exists.
const EXISTS_BATCH = 99;
// A younger game is never pruned: its conversation may still be starting.
const PRUNE_MIN_AGE_MS = 2 * 60 * 1000;
const CONFIRM_MS = 5000;
const TITLE_WORDS = 6;
const TITLE_LENGTH = 60;
const STATUS_LABELS = {
  starting: "Starting",
  running: "Working",
  idle: "Waiting for you",
  paused: "Paused: the sandbox is asleep",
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
.oh-game-studio input,.oh-game-studio select,.oh-game-studio textarea{height:36px;padding:0 12px;border:1px solid var(--oh-border,#4b5468);border-radius:8px;background:var(--oh-color-base-secondary,#21252f);color:var(--oh-contrast,#fff);font:inherit;box-sizing:border-box}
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

function parsePreviewUrl(text) {
  let url;
  try {
    url = new URL(String(text).trim());
  } catch {
    throw new Error("It is not a full URL.");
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

/** Renders only `**bold**` and `` `code` ``; everything else stays plain text. */
function inlineMarkdown(text) {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/).filter(Boolean).map((part) => {
    if (/^\*\*[^*\n]+\*\*$/.test(part)) return element("strong", { textContent: part.slice(2, -2) });
    if (/^`[^`\n]+`$/.test(part)) return element("code", { textContent: part.slice(1, -1) });
    return document.createTextNode(part);
  });
}

const button = (label, className = "") => element("button", { type: "button", textContent: label, className });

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

/** `submit(text)` resolves with the status to show; a rejection keeps the text. */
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
    scope.on(input, "keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      form.dispatchEvent(new Event("submit", { cancelable: true }));
    });
  }
  return { form, input, status, setStatus, setBusy };
}

function createPlayer(scope, { host, conversationId, studio }) {
  let resolveRun = 0;
  let previewUrl = "";
  let frame = null;

  const play = button("Play", "primary");
  const restart = button("Restart");
  const fullscreen = button("Fullscreen");
  for (const control of [play, restart, fullscreen]) control.disabled = true;
  const controls = element("div", { className: "row" }, [play, restart, fullscreen]);
  const note = element("p", { className: "note" });
  note.setAttribute("role", "status");
  const stage = element("div", { className: "stage" });
  const hint = element("p", {
    className: "hint",
    textContent: "Blank page or a connection error? The game server may have stopped, for example when the sandbox paused: ask the agent to serve it again.",
  });
  const serveAgain = button("Serve the game again");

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
    for (const control of [play, restart, fullscreen]) control.disabled = !url;
    setNote(text, isError);
    if (url) load();
    else showEmpty();
  };

  async function resolve() {
    const run = ++resolveRun;
    setNote("Looking for the game...");
    let previews = [];
    let failure = "";
    try {
      previews = await host.conversation.getPreviewUrls(conversationId);
    } catch (error) {
      failure = `Could not read this conversation's preview URLs: ${errorMessage(error)}. `;
    }
    if (scope.disposed || run !== resolveRun) return;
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
      show("", `${failure}No preview URL yet: the sandbox may still be starting. Press Retry.`, Boolean(failure));
      return;
    }
    const game = await studio.find(conversationId);
    if (scope.disposed || run !== resolveRun) return;
    const port = game?.port ?? LOCAL_PORT;
    const where = game?.port
      ? `Local Agent Server: this game is served on port ${port} of this machine.`
      : `Local Agent Server: the game is served on port ${port} of this machine.`;
    try {
      show(parsePreviewUrl(`http://localhost:${port}/`), `${failure}${where}`, Boolean(failure));
    } catch (error) {
      show("", `${failure}${errorMessage(error)}`, true);
    }
  }

  scope.on(serveAgain, "click", async () => {
    serveAgain.disabled = true;
    try {
      await host.conversation.wake(conversationId);
      if (scope.disposed) return;
      const cloud = host.backend?.kind === "cloud";
      const game = cloud ? undefined : await studio.find(conversationId);
      if (scope.disposed) return;
      const portLine = cloud ? CLOUD_PORT_LINE : game?.port ? `${PORT_LINE} ${game.port}` : "";
      await host.conversation.send(conversationId, portLine ? `${SERVE_AGAIN}\n\n${portLine}` : SERVE_AGAIN);
      if (!scope.disposed) setNote("Asked the agent to serve the game again. The game reloads when the agent is done.");
    } catch (error) {
      if (!scope.disposed) setNote(`Could not ask the agent: ${errorMessage(error)}`, true);
    } finally {
      if (!scope.disposed) serveAgain.disabled = false;
    }
  });

  // The frame loads as soon as there is a URL; Play only focuses it.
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
  return {
    controls,
    elements: [controls, note, stage, element("div", { className: "row hint-row" }, [hint, serveAgain])],
    resolve,
    setNote,
    findIfMissing: () => {
      if (!previewUrl) resolve();
    },
    reload: () => (previewUrl ? load() : resolve()),
  };
}

// Reloads the player after each agent turn (running -> idle). watch first replays
// history ending with one status item, so only statuses after it count.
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
    }
  });
  scope.add(() => {
    cancel();
    unwatch();
  });
}

function mountGame({ host, container, conversationId, studio }) {
  const scope = createScope();
  const player = createPlayer(scope, { host, conversationId, studio });
  const root = element("section", { className: "oh-game-studio" }, [
    element("style", { textContent: STYLE }),
    ...player.elements,
  ]);

  const feedback = createSendForm(scope, {
    name: "feedback",
    label: "Feedback for the agent",
    placeholder: "Make the ship faster...",
    buttonLabel: "Send feedback",
    emptyText: "Describe what to change first.",
    pendingText: "Sending...",
    async submit(text) {
      try {
        // send rejects while the sandbox is paused or starting; wake waits for it to run.
        await host.conversation.wake(conversationId);
        await host.conversation.send(conversationId, `${FEEDBACK_PREFIX}\n\n${text}`);
      } catch (error) {
        throw new Error(`Could not send: ${errorMessage(error)}`);
      }
      return "Sent. The game reloads when the agent changes it.";
    },
  });
  root.append(feedback.form, feedback.status);
  followGame(scope, { host, conversationId, player });

  container.append(root);
  player.resolve();
  scope.add(() => root.remove());
  return () => scope.dispose();
}

// Conversation panels, host.conversation and host.storage come in the same Canvas release.
const canBuild = (host) => typeof host.registerConversationPanel === "function" && typeof host.conversation?.start === "function";

// Canvas's storage key segment rules.
const storableId = (id) => /^[A-Za-z0-9._-]{1,250}$/.test(id) && id !== "." && id !== "..";
const gamePath = (conversationId) => `${PAGE_PATH}/${encodeURIComponent(conversationId)}`;

function titleFrom(text) {
  const words = text.trim().split(/\s+/);
  const start = words.slice(0, TITLE_WORDS).join(" ");
  const title = start.slice(0, TITLE_LENGTH).trimEnd();
  return words.length > TITLE_WORDS || title.length < start.length ? `${title}...` : title;
}

// `notices` carries a save error from the start screen to the game view.
function createGames(host) {
  const games = new Map();
  let loading = null;
  return {
    games,
    notices: new Map(),
    load() {
      loading ??= (async () => {
        const keys = (await host.storage.list(GAMES_PREFIX)).filter((key) => key.startsWith(GAMES_PREFIX));
        const values = await Promise.all(keys.map((key) => host.storage.get(key)));
        keys.forEach((key, index) => {
          const id = key.slice(GAMES_PREFIX.length);
          if (values[index] !== null && !games.has(id)) games.set(id, values[index]);
        });
      })().catch((error) => {
        loading = null;
        throw error;
      });
      return loading;
    },
    async find(id) {
      await this.load().catch(() => {});
      return games.get(id);
    },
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
    // A failed storage delete is left to the next prune.
    async forget(id) {
      games.delete(id);
      this.notices.delete(id);
      if (storableId(id)) await host.storage.delete(`${GAMES_PREFIX}${id}`).catch(() => {});
    },
    // Keeps every game when Canvas cannot tell which conversations exist.
    async prune() {
      const ids = [...games].filter(([, game]) => Date.now() - game.createdAt >= PRUNE_MIN_AGE_MS).map(([id]) => id);
      const gone = [];
      for (let start = 0; start < ids.length; start += EXISTS_BATCH) {
        const batch = ids.slice(start, start + EXISTS_BATCH);
        let kept;
        try {
          kept = new Set(await host.conversation.exists(batch));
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
    async isGone(id) {
      try {
        return !(await host.conversation.exists([id])).includes(id);
      } catch {
        return false;
      }
    },
    async remove(id) {
      await host.conversation.delete(id);
      await this.forget(id);
    },
    async add(id, record) {
      games.set(id, record);
      if (!storableId(id)) return "its conversation id cannot be a storage key.";
      try {
        await host.storage.set(`${GAMES_PREFIX}${id}`, record);
        return "";
      } catch (error) {
        return errorMessage(error);
      }
    },
  };
}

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
          children.push(conversation, createDeleteButton(scope, {
            label: game.title,
            onDelete: async () => {
              await studio.remove(id);
              if (!scope.disposed) render();
            },
            onError: (text) => render(text, true),
          }));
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
    if (!studio.games.size) note.textContent = "Loading your games...";
    else render();
    return studio.load().then(() => studio.prune()).then(
      () => !scope.disposed && render(),
      (error) => !scope.disposed && render(`Could not load your saved games: ${errorMessage(error)}`, true),
    );
  };
  return { note, list, load };
}

// A refused connection rejects at once; a server too slow to answer counts as taken.
async function localPortAnswers(port) {
  try {
    await fetch(`http://localhost:${port}/`, { mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(PORT_PROBE_TIMEOUT_MS) });
    return true;
  } catch (error) {
    return error?.name === "TimeoutError";
  }
}

function mountStart({ host, container, navigate, studio }) {
  const scope = createScope();
  const engine = element("select", { name: "engine" }, [
    element("option", { value: "", textContent: "Auto" }),
    ...ENGINES.map((name) => element("option", { value: name, textContent: name })),
  ]);
  const blender = element("input", { type: "checkbox", name: "blender" });
  const request = createSendForm(scope, {
    field: "textarea",
    name: "request",
    label: "Describe your game",
    placeholder: "A space shooter where asteroids split when you hit them...",
    buttonLabel: "Start",
    emptyText: "Describe the game first.",
    pendingText: "Starting a conversation...",
    async submit(text) {
      const engineLine = engine.value ? `${ENGINE_LINE} ${engine.value}` : "";
      const modelsLine = blender.checked ? MODELS_LINE : "";
      // Saved games' ports must be known before picking one.
      await studio.load().catch(() => {});
      // On Cloud each sandbox has its own port 12000.
      const cloud = host.backend?.kind === "cloud";
      const port = cloud ? null : await studio.nextPort(typeof fetch === "function" ? localPortAnswers : null);
      const portLine = cloud ? CLOUD_PORT_LINE : port ? `${PORT_LINE} ${port}` : "";
      const message = [START_PREFIX, text, engineLine, modelsLine, portLine].filter(Boolean).join("\n\n");
      let conversationId;
      try {
        ({ conversationId } = await host.conversation.start({ message }));
      } catch (error) {
        throw new Error(`Could not start: ${errorMessage(error)}`);
      }
      if (typeof conversationId !== "string" || !conversationId) throw new Error("Could not start: Canvas returned no conversation id.");
      // The conversation exists now, so keep the game even if the page closed.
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
      element("p", { className: "intro", textContent: "Describe it and press Start. The agent builds it in a new conversation: watch the chat beside the game, which reloads each time the agent finishes a change." }),
      element("div", { className: "row" }, [
        element("label", { className: "toggle" }, ["Engine", engine]),
        element("label", { className: "toggle" }, [blender, "Make 3D models with Blender"]),
      ]),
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

function mountStudioGame({ host, container, navigate, conversationId, studio }) {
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
  const headingButtons = [
    openConversation,
    createDeleteButton(scope, {
      label: "this game",
      onDelete: async () => {
        await studio.remove(conversationId);
        if (!scope.disposed) navigate(PAGE_PATH);
      },
      onError: (text) => {
        notice.textContent = text;
      },
    }),
  ];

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
        await host.conversation.wake(conversationId);
        await host.conversation.send(conversationId, text);
      } catch (error) {
        throw new Error(`Could not send: ${errorMessage(error)}`);
      }
      return "";
    },
  });

  const player = createPlayer(scope, { host, conversationId, studio });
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
        chat.setStatus("This game's sandbox was deleted, so the game can't run or change any more. Its chat stays in the conversation.");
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

  // Canvas gives a page only a minimum height; take the full height to fill the window.
  const previousHeight = container.style.height;
  container.style.height = "100%";
  scope.add(() => {
    container.style.height = previousHeight;
  });
  container.append(root);
  scope.add(() => root.remove());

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
    // Opening a game is the user's intent to wake its sandbox.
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
  };
  studio.isGone(conversationId).then(async (gone) => {
    if (scope.disposed) return;
    if (!gone) return open();
    await studio.forget(conversationId);
    if (!scope.disposed) showGone();
  });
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

const NEEDS_NEWER_CANVAS = "Game Studio needs a newer Agent Canvas.";

export function activate(host) {
  if (host.apiVersion !== "1") throw new Error("Game Studio requires Canvas host API 1.");
  if (!canBuild(host)) {
    console.info(NEEDS_NEWER_CANVAS);
    return host.registerPage("studio", ({ container }) => {
      const notice = element("p", { className: "oh-game-studio", textContent: NEEDS_NEWER_CANVAS });
      container.append(notice);
      return () => notice.remove();
    });
  }
  const studio = createGames(host);
  const disposers = [
    host.registerPage("studio", ({ container, path, navigate }) => {
      if (!path) return mountStart({ host, container, navigate, studio });
      if (path.includes("/")) return mountUnknownPage({ container, navigate });
      return mountStudioGame({ host, container, navigate, conversationId: path, studio });
    }),
    host.registerConversationPanel({
      id: "game",
      title: "Game",
      mount: ({ container, conversationId }) => mountGame({ host, container, conversationId, studio }),
    }),
  ];
  return () => {
    for (const dispose of disposers.reverse()) dispose();
  };
}
