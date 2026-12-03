// Game Studio: shows the game the agent serves on port 12000 in a "Game" tab
// beside the chat, and sends the user's feedback back to the conversation.
//
// The frame only displays the agent's served page: its src is always an
// http(s) preview URL, never srcdoc, and the App never injects code into it.

const LOCAL_PREVIEW_URL = "http://localhost:12000/";
const PREVIEW_NAME = "WORKER_1";
const FEEDBACK_PREFIX = "Game feedback from the Game tab:";
const PAGE_PATH = "/extensions/game-studio/studio";

const STYLE = `
.oh-game-studio{display:flex;flex-direction:column;gap:12px;min-height:100%;padding:16px;box-sizing:border-box;color:var(--oh-foreground,#eef2f7);font-size:14px}
.oh-game-studio p{margin:0}
.oh-game-studio .intro{color:var(--oh-muted,#a3b0c4)}
.oh-game-studio .row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.oh-game-studio form.row>input{flex:1;min-width:0}
.oh-game-studio input{height:36px;padding:0 12px;border:1px solid var(--oh-border,#4b5468);border-radius:8px;background:var(--oh-color-base-secondary,#21252f);color:var(--oh-contrast,#fff);font:inherit;box-sizing:border-box}
.oh-game-studio button{height:36px;padding:0 12px;border:1px solid var(--oh-border,#4b5468);border-radius:8px;background:var(--oh-color-base-secondary,#21252f);color:var(--oh-contrast,#fff);font:inherit;cursor:pointer}
.oh-game-studio button.primary{border-color:transparent;background:var(--oh-color-primary,#c9b974);color:var(--oh-accent-foreground,#0b0e14)}
.oh-game-studio button:hover{background:var(--oh-surface-raised,#2c313f)}
.oh-game-studio button.primary:hover{background:var(--oh-color-primary,#c9b974);opacity:.8}
.oh-game-studio button:disabled,.oh-game-studio input:disabled{cursor:not-allowed;opacity:.5}
.oh-game-studio .note,.oh-game-studio .hint,.oh-game-studio .status{font-size:12px;color:var(--oh-muted,#a3b0c4)}
.oh-game-studio .error{color:var(--oh-danger,#e76a5e)}
.oh-game-studio .stage{position:relative;flex:1;min-height:320px;display:flex;border:1px solid var(--oh-border-subtle,#383f50);border-radius:12px;overflow:hidden;background:#000}
.oh-game-studio .stage iframe{flex:1;width:100%;min-height:320px;border:0;background:#000}
.oh-game-studio .empty{margin:auto;padding:24px;max-width:420px;text-align:center;display:flex;flex-direction:column;align-items:center;gap:12px;color:var(--oh-muted,#a3b0c4)}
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

/**
 * Mounts the player. `conversationId` is null on the Game Studio page, which
 * has no conversation to read preview URLs from or send feedback to.
 * `userUrls` keeps URLs the user typed, per conversation, for this activation.
 */
function mountGame({ host, container, conversationId, userUrls }) {
  const key = conversationId ?? "";
  const removers = [];
  const on = (target, type, listener) => {
    target.addEventListener(type, listener);
    removers.push(() => target.removeEventListener(type, listener));
  };
  let disposed = false;
  let resolveRun = 0;
  let previewUrl = "";
  let frame = null;

  const button = (label, className = "") => element("button", { type: "button", textContent: label, className });
  const play = button("Play", "primary");
  const restart = button("Restart");
  const fullscreen = button("Fullscreen");
  for (const control of [play, restart, fullscreen]) control.disabled = true;
  const urlInput = element("input", { type: "text", name: "url", placeholder: "Game URL", autocomplete: "off" });
  urlInput.setAttribute("aria-label", "Game URL");
  const urlForm = element("form", { className: "row" }, [urlInput, element("button", { type: "submit", textContent: "Open" })]);
  const note = element("p", { className: "note" });
  note.setAttribute("role", "status");
  const stage = element("div", { className: "stage" });
  const hint = element("p", {
    className: "hint",
    textContent: "Blank page or a connection error? The game server may not be running yet: ask the agent to serve the game on port 12000, then press Restart.",
  });

  const intro = conversationId
    ? []
    : [element("p", {
      className: "intro",
      textContent: "Open the Game tab beside a conversation to play the game its agent is building and send feedback. Here you can open a served game by URL.",
    })];
  const root = element("section", { className: "oh-game-studio" }, [
    element("style", { textContent: STYLE }),
    ...intro,
    element("div", { className: "row" }, [play, restart, fullscreen]),
    urlForm,
    note,
    stage,
    hint,
  ]);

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
    on(retry, "click", () => resolve());
    stage.replaceChildren(
      element("div", { className: "empty" }, [
        element("p", { textContent: "No game to show yet. Ask the agent to build a game and serve it on port 12000, then press Retry." }),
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
      if (disposed || run !== resolveRun) return;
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
    } else {
      try {
        show(parsePreviewUrl(LOCAL_PREVIEW_URL), `${failure}Local Agent Server: the game is served on port 12000 of this machine. If the Agent Server runs on another machine, enter the game's URL.`, Boolean(failure));
      } catch (error) {
        show("", `${failure}${errorMessage(error)} Enter the game's URL.`, true);
      }
    }
  }

  // The frame loads as soon as there is a URL; Play hands it the keyboard.
  on(play, "click", () => frame.focus());
  on(restart, "click", () => {
    // A new frame refetches the page; a cross-origin frame cannot be reloaded in place.
    load();
    frame.focus();
  });
  on(fullscreen, "click", () => {
    if (typeof stage.requestFullscreen !== "function") {
      setNote("Fullscreen is not available in this browser.", true);
      return;
    }
    stage.requestFullscreen().catch((error) => {
      if (!disposed) setNote(`Fullscreen failed: ${errorMessage(error)}`, true);
    });
  });
  on(urlForm, "submit", (event) => {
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

  if (conversationId) {
    const feedbackInput = element("input", { type: "text", name: "feedback", placeholder: "Make the ship faster..." });
    feedbackInput.setAttribute("aria-label", "Feedback for the agent");
    const send = element("button", { type: "submit", textContent: "Send feedback" });
    const status = element("p", { className: "status" });
    status.setAttribute("role", "status");
    const feedbackForm = element("form", { className: "row" }, [feedbackInput, send]);
    root.append(feedbackForm, status);
    const setStatus = (text, isError = false) => {
      status.textContent = text;
      status.classList.toggle("error", isError);
    };

    if (typeof host.conversation?.send !== "function") {
      feedbackInput.disabled = true;
      send.disabled = true;
      setStatus("This Agent Canvas cannot send messages from Apps: type your feedback in the chat.");
    }
    on(feedbackForm, "submit", async (event) => {
      event.preventDefault();
      // Disabled while a message is in flight, so a second submit is dropped.
      if (send.disabled) return;
      const text = feedbackInput.value.trim();
      if (!text) {
        setStatus("Describe what to change first.", true);
        return;
      }
      feedbackInput.disabled = true;
      send.disabled = true;
      setStatus("Sending...");
      try {
        await host.conversation.send(conversationId, `${FEEDBACK_PREFIX}\n\n${text}`);
        if (disposed) return;
        feedbackInput.value = "";
        setStatus("Sent. When the agent says the change is done, press Restart.");
      } catch (error) {
        if (!disposed) setStatus(`Could not send: ${errorMessage(error)}`, true);
      } finally {
        if (!disposed) {
          feedbackInput.disabled = false;
          send.disabled = false;
        }
      }
    });
  }

  container.append(root);
  resolve();

  return () => {
    disposed = true;
    for (const remove of removers) remove();
    root.remove();
  };
}

export function activate(host) {
  if (host.apiVersion !== "1") throw new Error("Game Studio requires Canvas host API 1.");
  const userUrls = new Map();
  const disposers = [
    host.registerPage("studio", ({ container, path, navigate }) => {
      if (path) {
        const back = element("button", { type: "button", textContent: "Open Game Studio" });
        back.addEventListener("click", () => navigate(PAGE_PATH));
        const notice = element("section", { className: "oh-game-studio" }, [
          element("p", { textContent: "Unknown Game Studio page." }),
          back,
        ]);
        container.append(notice);
        return () => notice.remove();
      }
      return mountGame({ host, container, conversationId: null, userUrls });
    }),
  ];
  if (typeof host.registerConversationPanel === "function") {
    disposers.push(
      host.registerConversationPanel({
        id: "game",
        title: "Game",
        mount: ({ container, conversationId }) => mountGame({ host, container, conversationId, userUrls }),
      }),
    );
  } else {
    console.info("Game Studio: this Agent Canvas has no conversation panels, so there is no Game tab. Open the Game Studio page instead.");
  }
  return () => {
    for (const dispose of disposers.reverse()) dispose();
  };
}
