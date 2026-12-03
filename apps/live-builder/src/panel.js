/* The Live Builder conversation panel: the app the agent serves, framed at a
   chosen width, an element picker and a request box that sends the picked
   element's source location to the agent.

   The preview frame only displays the agent's served app. The App never
   injects code into it: the picker comes from the oh-inspector Vite plugin
   inside that app, and the two talk only through postMessage, checked
   against the frame's window and the preview URL's origin both ways. */

import { ROOT_CLASS } from "./styles.js";

const LOCAL_PREVIEW_URL = "http://localhost:12000";
const WIDTHS = [
  { label: "Fit", width: null },
  { label: "375", width: 375 },
  { label: "768", width: 768 },
  { label: "1280", width: 1280 },
];
const PICK_ANSWER_TIMEOUT_MS = 2000;
// The v1 managed-backend view uses the same frame sandbox.
const FRAME_SANDBOX = "allow-forms allow-modals allow-popups allow-same-origin allow-scripts";
// "<path>:<line>"; the path may contain spaces but no other whitespace.
const SOURCE = /^[^\s:](?:\S| )*:\d+$/;
const MAX_SOURCE = 512;
const MAX_SELECTOR = 200;

/** The http(s) URL to frame, or an Error explaining why it cannot be. */
function parsePreviewUrl(value, canvasOrigin) {
  let url;
  try {
    url = new URL(String(value).trim());
  } catch {
    return new Error("Enter a full preview URL, such as http://localhost:12000.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return new Error("The preview URL must start with http:// or https://.");
  }
  if (url.origin === canvasOrigin) {
    return new Error("The preview must be served from a different origin than Agent Canvas.");
  }
  return url;
}

/** A picked element from the inspector, or null when the message is malformed. */
function readPicked(data) {
  const { source, selector } = data;
  if (typeof source !== "string" || source.length > MAX_SOURCE || !SOURCE.test(source)) return null;
  return {
    source,
    selector: typeof selector === "string" ? selector.trim().slice(0, MAX_SELECTOR) : "",
  };
}

function requestMessage(picked, request) {
  const where = picked.selector ? `${picked.source} (${picked.selector})` : picked.source;
  return `Live Builder: In ${where}: ${request}`;
}

function element(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "className" || key === "textContent" || key === "type" || key === "value") node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}

function errorMessage(error) {
  return error instanceof Error && error.message ? error.message : String(error);
}

function renderUnsupported(container) {
  const root = element("div", { className: `${ROOT_CLASS} ${ROOT_CLASS}--notice` }, [
    element("p", {
      role: "alert",
      textContent:
        "This version of Agent Canvas cannot preview a conversation's app or send messages from Apps. Update Agent Canvas to use Live Builder.",
    }),
  ]);
  container.append(root);
  return () => root.remove();
}

export function mountPanel(host, { container, conversationId }) {
  const conversation = host.conversation;
  if (typeof conversation?.send !== "function" || typeof conversation.getPreviewUrls !== "function") {
    return renderUnsupported(container);
  }
  const win = window;
  let disposed = false;
  let previewOrigin = null;
  let picking = false;
  let pickTimer = null;
  let picked = null;
  let sending = false;

  const urlInput = element("input", {
    className: `${ROOT_CLASS}__input`,
    type: "url",
    "aria-label": "Preview URL",
    placeholder: LOCAL_PREVIEW_URL,
  });
  const urlForm = element("form", { className: `${ROOT_CLASS}__url` }, [
    urlInput,
    element("button", { className: `${ROOT_CLASS}__button`, type: "submit", textContent: "Open" }),
  ]);
  const widthButtons = WIDTHS.map(({ label, width }) => {
    const button = element("button", {
      className: `${ROOT_CLASS}__button`,
      type: "button",
      textContent: label,
      "aria-pressed": String(width === null),
      title: width ? `Preview at ${width} px` : "Fit the panel",
    });
    button.addEventListener("click", () => setWidth(width));
    return button;
  });
  const pickButton = element("button", {
    className: `${ROOT_CLASS}__button ${ROOT_CLASS}__button--primary`,
    type: "button",
    textContent: "Pick",
    disabled: "",
  });
  const frame = element("iframe", { title: "App preview", sandbox: FRAME_SANDBOX });
  const stage = element("div", { className: `${ROOT_CLASS}__stage` }, [frame]);
  const status = element("p", { className: `${ROOT_CLASS}__status`, role: "status" });
  const pickedLabel = element("code", { className: `${ROOT_CLASS}__picked` });
  const clearButton = element("button", {
    className: `${ROOT_CLASS}__button`,
    type: "button",
    textContent: "Clear",
    hidden: "",
  });
  const requestInput = element("textarea", {
    className: `${ROOT_CLASS}__input`,
    rows: "2",
    "aria-label": "Change request",
    placeholder: "Describe the change, e.g. make this a pill",
  });
  const sendButton = element("button", {
    className: `${ROOT_CLASS}__button ${ROOT_CLASS}__button--primary`,
    type: "submit",
    textContent: "Send",
  });
  const errorBox = element("p", { className: `${ROOT_CLASS}__error`, role: "alert" });
  const requestForm = element("form", { className: `${ROOT_CLASS}__request` }, [
    element("div", { className: `${ROOT_CLASS}__row` }, [pickedLabel, clearButton]),
    element("div", { className: `${ROOT_CLASS}__row` }, [requestInput, sendButton]),
    errorBox,
  ]);
  const root = element("div", { className: ROOT_CLASS }, [
    element("div", { className: `${ROOT_CLASS}__toolbar` }, [
      urlForm,
      element("div", { className: `${ROOT_CLASS}__row`, role: "group", "aria-label": "Preview width" }, widthButtons),
      pickButton,
    ]),
    stage,
    status,
    requestForm,
  ]);
  container.append(root);

  const setStatus = (text) => {
    status.textContent = text;
  };
  const setError = (text) => {
    errorBox.textContent = text;
  };

  function setWidth(width) {
    frame.style.width = width ? `${width}px` : "100%";
    widthButtons.forEach((button, index) => {
      button.setAttribute("aria-pressed", String(WIDTHS[index].width === width));
    });
  }

  function setPicked(next) {
    picked = next;
    pickedLabel.textContent = next
      ? next.selector ? `${next.source} · ${next.selector}` : next.source
      : "Pick an element in the preview.";
    clearButton.hidden = !next;
  }

  function stopPicking() {
    picking = false;
    clearTimeout(pickTimer);
    pickTimer = null;
    pickButton.textContent = "Pick";
  }

  function post(message) {
    frame.contentWindow?.postMessage(message, previewOrigin);
  }

  function openPreview(value) {
    const url = parsePreviewUrl(value, win.location.origin);
    if (url instanceof Error) {
      setError(url.message);
      return;
    }
    setError("");
    stopPicking();
    setPicked(null);
    urlInput.value = url.href;
    previewOrigin = url.origin;
    frame.src = url.href;
    pickButton.disabled = false;
  }

  function cancelPick() {
    post({ type: "oh-inspector:cancel" });
    stopPicking();
    setStatus("");
  }

  function togglePick() {
    setError("");
    if (picking) {
      cancelPick();
      return;
    }
    picking = true;
    pickButton.textContent = "Cancel";
    setStatus("Click an element in the preview. Press Escape to cancel.");
    post({ type: "oh-inspector:pick" });
    pickTimer = setTimeout(() => {
      stopPicking();
      setStatus("");
      setError(
        "The preview did not answer. Ask the agent to add the Live Builder inspector (the live-builder skill), then reload the preview.",
      );
    }, PICK_ANSWER_TIMEOUT_MS);
  }

  function onMessage(event) {
    if (!previewOrigin || event.source !== frame.contentWindow || event.origin !== previewOrigin) return;
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.type === "oh-inspector:picking" && picking) {
      clearTimeout(pickTimer);
      pickTimer = null;
    } else if (data.type === "oh-inspector:picked" && picking) {
      const next = readPicked(data);
      stopPicking();
      if (!next) {
        setStatus("");
        setError("The preview sent an element without a valid source location.");
        return;
      }
      setPicked(next);
      setStatus("");
      requestInput.focus();
    } else if (data.type === "oh-inspector:cancelled" && picking) {
      stopPicking();
      setStatus("");
    }
  }

  async function send(event) {
    event.preventDefault();
    if (sending) return;
    const request = requestInput.value.trim();
    if (!picked) {
      setError("Pick an element in the preview first.");
      return;
    }
    if (!request) {
      setError("Describe the change you want.");
      return;
    }
    sending = true;
    sendButton.disabled = true;
    setError("");
    setStatus("Sending…");
    try {
      await conversation.send(conversationId, requestMessage(picked, request));
      if (disposed) return;
      requestInput.value = "";
      setPicked(null);
      setStatus("Sent. The agent will edit the picked source first.");
    } catch (error) {
      if (disposed) return;
      setStatus("");
      setError(`Could not send the request: ${errorMessage(error)}`);
    } finally {
      sending = false;
      if (!disposed) sendButton.disabled = false;
    }
  }

  // A reload (Vite full reload, navigation) restarts the picker.
  const onFrameLoad = () => {
    if (picking) stopPicking();
  };

  urlForm.addEventListener("submit", (event) => {
    event.preventDefault();
    setStatus("");
    openPreview(urlInput.value);
  });
  pickButton.addEventListener("click", togglePick);
  // Focus stays in the panel after Pick, so Escape usually arrives here
  // rather than in the preview.
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && picking) cancelPick();
  });
  clearButton.addEventListener("click", () => setPicked(null));
  requestForm.addEventListener("submit", send);
  frame.addEventListener("load", onFrameLoad);
  win.addEventListener("message", onMessage);
  setWidth(null);
  setPicked(null);
  setStatus("Looking for the conversation's preview…");

  (async () => {
    let url = LOCAL_PREVIEW_URL;
    let note = `No preview URL from the sandbox: showing ${LOCAL_PREVIEW_URL}. If the Agent Server runs on another machine, enter the app's address above.`;
    try {
      const previews = await conversation.getPreviewUrls(conversationId);
      const worker = Array.isArray(previews) ? previews.find((preview) => preview?.name === "WORKER_1") : null;
      if (worker && typeof worker.url === "string") {
        url = worker.url;
        note = "";
      }
    } catch (error) {
      note = `Could not read the conversation's preview URL (${errorMessage(error)}): showing ${LOCAL_PREVIEW_URL}.`;
    }
    if (disposed) return;
    setStatus(note);
    openPreview(url);
  })();

  return () => {
    disposed = true;
    if (picking) post({ type: "oh-inspector:cancel" });
    stopPicking();
    win.removeEventListener("message", onMessage);
    frame.removeEventListener("load", onFrameLoad);
    root.remove();
  };
}
