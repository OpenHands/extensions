# Live Builder

Agent instructions for the Live Builder App for Agent Canvas
([`apps/live-builder`](../../apps/live-builder)). The App previews the app the
agent serves on port 12000; the user picks an element and describes a change,
and the agent edits the file and line that element came from.

## What the skill tells the agent

- **Set up a Vite + React project once:** copy `oh-inspector.mjs` (and
  `oh-inspector.d.mts` for TypeScript configs) next to `vite.config.*`,
  register it after the React plugin and run Vite on port 12000 in the
  background: on a local Agent Server with `--host 127.0.0.1` and Vite's
  default `allowedHosts`; on OpenHands Cloud with `--host 0.0.0.0` and
  `allowedHosts` set to the one preview hostname listed for port 12000 in the
  agent's context. If the Agent Server is on another machine than the
  browser, the user forwards port 12000 and enters the address in the panel.
- **Handle requests:** a message like
  `Live Builder: In src/App.tsx:24 (section#center > button.counter): make this a pill`
  means: open `src/App.tsx` at line 24 first and change that element.

The keyword triggers `live builder` and `data-oh-source` load the skill when
such a message arrives.

## The `oh-inspector` Vite plugin

`oh-inspector.mjs` is one dependency-free ES module, so an agent can add it to
any project without installing a package. On the dev server only:

- it tags DOM elements written in the project's JSX with
  `data-oh-source="<path relative to the Vite root>:<line>"`;
- it injects a picker that highlights tagged elements and reports the clicked
  one to the page framing the preview.

It needs no parser: in development every React JSX compiler (Oxc in
`@vitejs/plugin-react` 6, Babel, SWC, esbuild) calls `jsxDEV` with the
element's source file and line. The plugin points the project's
`<jsxImportSource>/jsx-dev-runtime` imports (`react/jsx-dev-runtime`, or for
example `@emotion/react/jsx-dev-runtime`) at a wrapper around that runtime
that copies the location onto host elements. Components, fragments,
`node_modules`, `vite build` output and Vitest runs (mode `test`) are
untouched. Elements created without JSX, or with `createElement`, are not
tagged.

Picker messages, exchanged with `window.parent` only:

| Direction | Message |
| --- | --- |
| to preview | `{type: "oh-inspector:pick"}` starts picking; answered with `{type: "oh-inspector:picking"}` |
| to preview | `{type: "oh-inspector:cancel"}` stops picking |
| from preview | `{type: "oh-inspector:picked", source, selector, text, rect}` |
| from preview | `{type: "oh-inspector:cancelled"}` when the user presses Escape |

Replies go only to the origin that sent the pick request, which can be any
page that frames the dev server: such a page can read a clicked element's
file and line, selector and first 80 characters of text. There is no
screenshot: the host API sends text messages only.

The plugin's tests live with the App, in `apps/live-builder/test/`.
