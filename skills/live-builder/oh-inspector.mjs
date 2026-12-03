/* OpenHands Live Builder inspector: a Vite plugin for React apps.

   Copy this file into the project and register it in vite.config:

     import ohInspector from "./oh-inspector.mjs";
     export default defineConfig({ plugins: [react(), ohInspector()] });

   On the dev server only (never in `vite build` or under Vitest) it

   1. tags every DOM element written in JSX with
      data-oh-source="<path relative to the Vite root>:<line>", and
   2. injects a picker that the Live Builder App drives with postMessage from
      the page that frames the preview.

   Tagging needs no parser. In development every React JSX compiler (Oxc in
   @vitejs/plugin-react 6, Babel, SWC, esbuild) emits jsxDEV calls that carry
   the element's source file and line. The plugin points the app's
   `<jsxImportSource>/jsx-dev-runtime` imports (`react/jsx-dev-runtime`, or
   for example `@emotion/react/jsx-dev-runtime`) at a small wrapper around
   that same runtime that copies the location onto host elements ("div",
   "button", ...) and leaves components, fragments and everything outside the
   app's own sources untouched.

   Picker protocol, all messages to and from window.parent only:
     in   {type: "oh-inspector:pick"}      start picking (answered with
                                           {type: "oh-inspector:picking"})
     in   {type: "oh-inspector:cancel"}    stop picking
     out  {type: "oh-inspector:picked", source, selector, text, rect}
     out  {type: "oh-inspector:cancelled"} the user pressed Escape
   Replies go only to the origin that sent the pick request. */

const DEV_RUNTIME = "react/jsx-dev-runtime";
const TAGGED_RUNTIME = "\0oh-inspector:jsx-dev-runtime";

/* The wrapper's id: TAGGED_RUNTIME for React's runtime, and
   TAGGED_RUNTIME:<specifier> for another JSX import source's. */
function taggedId(source) {
  return source === DEV_RUNTIME ? TAGGED_RUNTIME : `${TAGGED_RUNTIME}:${source}`;
}

function taggedRuntime(root, runtime) {
  const prefix = `${root.replace(/\\/g, "/").replace(/\/+$/, "")}/`;
  return `import { Fragment, jsxDEV as reactJsxDEV } from ${JSON.stringify(runtime)};
const ROOT = ${JSON.stringify(prefix)};
export { Fragment };
export function jsxDEV(type, props, key, isStaticChildren, source, self) {
  if (typeof type === "string" && props && source && source.fileName) {
    const file = String(source.fileName).replace(/\\\\/g, "/");
    const path = file.startsWith(ROOT) ? file.slice(ROOT.length) : file;
    props = { ...props, "data-oh-source": path + ":" + source.lineNumber };
  }
  return reactJsxDEV(type, props, key, isStaticChildren, source, self);
}
`;
}

/* Runs inside the previewed page; serialized into a <script>, so it must not
   reference anything outside its own body. */
function picker() {
  if (window.parent === window) return;
  const ATTR = "data-oh-source";
  const BLOCKED = ["pointerdown", "mousedown", "pointerup", "mouseup", "click"];
  let requester = null;
  let overlay = null;
  let restoreCursor = "";

  const post = (message) => window.parent.postMessage(message, requester);
  const taggedAt = (target) =>
    target && typeof target.closest === "function" ? target.closest(`[${ATTR}]`) : null;

  function describe(element) {
    const parts = [];
    for (let node = element; node && node.nodeType === 1 && parts.length < 3; node = node.parentElement) {
      if (node.id) {
        parts.unshift(`${node.localName}#${node.id}`);
        break;
      }
      const classes = Array.from(node.classList).slice(0, 2).map((name) => `.${name}`).join("");
      parts.unshift(node.localName + classes);
      if (node === document.body) break;
    }
    return parts.join(" > ");
  }

  function highlight(element) {
    if (!element) {
      overlay.style.display = "none";
      return;
    }
    const rect = element.getBoundingClientRect();
    Object.assign(overlay.style, {
      display: "block",
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
    overlay.firstChild.textContent = element.getAttribute(ATTR);
  }

  function onMove(event) {
    highlight(taggedAt(event.target));
  }

  function onPress(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type !== "click") return;
    const element = taggedAt(event.target);
    if (!element) return;
    const rect = element.getBoundingClientRect();
    post({
      type: "oh-inspector:picked",
      source: element.getAttribute(ATTR),
      selector: describe(element),
      text: (element.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80),
      rect: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    });
    stop();
  }

  function onKey(event) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    stop();
    post({ type: "oh-inspector:cancelled" });
  }

  function start() {
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.style.cssText =
        "position:fixed;z-index:2147483647;pointer-events:none;display:none;box-sizing:border-box;" +
        "border:2px solid #4f8cff;background:rgba(79,140,255,.15);border-radius:2px;";
      const label = document.createElement("span");
      label.style.cssText =
        "position:absolute;left:-2px;bottom:100%;padding:2px 6px;font:12px/1.4 ui-monospace,monospace;" +
        "color:#fff;background:#4f8cff;border-radius:2px;white-space:nowrap;";
      overlay.append(label);
      document.documentElement.append(overlay);
      document.addEventListener("mousemove", onMove, true);
      for (const type of BLOCKED) document.addEventListener(type, onPress, true);
      document.addEventListener("keydown", onKey, true);
      restoreCursor = document.documentElement.style.cursor;
      document.documentElement.style.cursor = "crosshair";
    }
    post({ type: "oh-inspector:picking" });
  }

  function stop() {
    if (!overlay) return;
    overlay.remove();
    overlay = null;
    document.removeEventListener("mousemove", onMove, true);
    for (const type of BLOCKED) document.removeEventListener(type, onPress, true);
    document.removeEventListener("keydown", onKey, true);
    document.documentElement.style.cursor = restoreCursor;
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent || !event.origin || event.origin === "null") return;
    const type = event.data && typeof event.data === "object" ? event.data.type : null;
    if (type === "oh-inspector:pick") {
      requester = event.origin;
      start();
    } else if (type === "oh-inspector:cancel" && event.origin === requester) {
      stop();
    }
  });
}

export default function ohInspector() {
  let root = "";
  return {
    name: "oh-inspector",
    // The dev server, but not Vitest (also "serve", in mode "test"), so DOM
    // tests and snapshots see no data-oh-source.
    apply: (_, env) => env.command === "serve" && env.mode !== "test",
    // Before Vite's resolver, which would otherwise resolve the runtime first.
    enforce: "pre",
    configResolved(config) {
      root = config.root;
    },
    resolveId(source, importer) {
      if (!/^[^./].*\/jsx-dev-runtime$/.test(source) || !importer || importer.startsWith(TAGGED_RUNTIME)) return null;
      return importer.replace(/\\/g, "/").includes("/node_modules/") ? null : taggedId(source);
    },
    load(id) {
      if (id === TAGGED_RUNTIME) return taggedRuntime(root, DEV_RUNTIME);
      return id.startsWith(`${TAGGED_RUNTIME}:`) ? taggedRuntime(root, id.slice(TAGGED_RUNTIME.length + 1)) : null;
    },
    transformIndexHtml() {
      return [
        { tag: "script", attrs: { type: "module" }, children: `(${picker})();`, injectTo: "body" },
      ];
    },
  };
}
