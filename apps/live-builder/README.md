# Live Builder

**Beta.** Install explicitly and enable only after reviewing the source.

Live Builder adds a **Live Builder** tab beside the chat of every conversation.
It previews the app the agent serves on port 12000. Choose **Pick**, click an
element in the preview, describe the change ("make this a pill") and press
**Send**: the agent receives

```text
Live Builder: In src/App.tsx:24 (section#center > button.counter): make this a pill
```

and edits that file and line first.

The file and line come from the `oh-inspector` Vite plugin that the
[`live-builder` skill](../../skills/live-builder) tells the agent to add to a
Vite + React project. Enable that skill too, so the agent knows how to set up
the preview and how to read these messages.

## Requirements

- An Agent Canvas with conversation panels
  (`host.registerConversationPanel`) and the conversation host API
  (`host.conversation.getPreviewUrls` and `host.conversation.send`). On an
  older Canvas the App's page says to update, and the panel is not offered.
- A Vite + React app served by the agent with the `oh-inspector` plugin, on
  port 12000.

## Install in Agent Canvas

In **Customize -> Apps -> Add app**, use:

- Source: `https://github.com/OpenHands/extensions`
- Path within repository: `apps/live-builder`
- Revision: choose the reviewed release tag or commit containing this app.

Installation leaves the app disabled. Review the source and revision, then
choose **Enable trusted app**, and open a conversation.

## The preview

On OpenHands Cloud the panel frames the conversation's `WORKER_1` URL (the
sandbox's port 12000). A local Agent Server has no preview URLs, so the panel
falls back to `http://localhost:12000`; the URL field above the preview takes
any other `http(s)` address. Width buttons switch between the panel's width
(**Fit**) and 375, 768 and 1280 px.

A local backend can also be an Agent Server on another machine, reached
through a port forward. It has no preview URLs either, and
`http://localhost:12000` is then the user's own machine: forward port 12000
too and enter the forwarded address in the URL field.

The skill tells the agent to serve the dev server on `127.0.0.1` with Vite's
default `allowedHosts` on a local Agent Server, and on Cloud to listen on all
interfaces but allow only the preview's exact hostname, so Vite's
DNS-rebinding check stays on. While the dev server runs, any page that frames
it can drive the picker and read a clicked element's file and line, selector
and first 80 characters of text; the picker cannot tell Agent Canvas from
another page.

The preview frame only displays the agent's served app:

- its `src` is the preview URL, which must be `http:` or `https:` and on a
  different origin than Agent Canvas; there is no `srcdoc`;
- it uses the managed-backend view's sandbox
  (`allow-forms allow-modals allow-popups allow-same-origin allow-scripts`);
  the separate origin is the isolation boundary, as for that view;
- the App never injects code into it. The picker comes from the plugin inside
  the served app, and the two exchange only `postMessage` messages: the App
  posts to the preview URL's origin and accepts a message only when its
  `source` is the frame's window and its `origin` is the preview URL's origin;
  the picker answers only `window.parent`, at the origin that asked.

The message sent to the agent carries the picked element's source location
and selector, and nothing else from the preview. There is no screenshot: the
host API sends text.

## Build

The checked-in `extension.js` is the built bundle; the sources are in `src/`.

```bash
npm ci
npm run check     # build + unit tests + headless Chrome smoke test
```

## Tests

- `test/panel.test.mjs` mounts the built bundle against linkedom and a fake
  host: preview URL selection and fallback, URL validation, widths, the pick
  and send flow, message filtering, a rejected or repeated send, conversation
  changes, disposal, and older Canvas builds.
- `test/inspector.test.mjs` runs the `oh-inspector` plugin from
  `skills/live-builder/` in a Vite dev server, a Vitest-mode (`test`) server
  and a production build of `test/fixture`, and checks the tags it adds
  against React rendering of Oxc-compiled TSX, also with a custom
  `jsxImportSource`.
- `test/picker.test.mjs` runs the injected picker against a stub parent
  window.
- `test/browser-smoke.mjs` serves `test/fixture` on a real Vite dev server and
  drives the bundle in headless Chrome: pick, Escape, widths and send. It
  also checks that the dev server, served on loopback with Vite's default
  `allowedHosts`, refuses a request for another host name. Set
  `CHROME_PATH` if Chrome is not in the default location.
