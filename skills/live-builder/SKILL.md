---
name: live-builder
description: Connect a Vite + React app to the Live Builder App in Agent Canvas - add the oh-inspector Vite plugin, serve the app on port 12000, and handle Live Builder requests that name a file and line by editing that file and line first.
triggers:
- live builder
- data-oh-source
---

# Live Builder

The Live Builder App shows the app you serve on port 12000 in a panel beside
the chat. The user picks an element there and describes a change, and the App
sends a message such as:

```text
Live Builder: In src/components/Hero.tsx:42 (section#hero > a.cta): make this a pill
```

## Handle a Live Builder message

1. Open the named file first and go to the named line. The path is relative
   to the Vite project root (the directory with `vite.config.*`); the line is
   where the picked element's JSX tag starts.
2. Change that element. The text in parentheses is a CSS-like description
   (tag, id, first classes, up to two ancestors) that confirms which element
   it is.
3. If the tag is inside a shared component and the request is about this one
   use, change the call site (for example pass a prop or class) rather than
   every use, and say which you did.
4. Keep the dev server running: Vite hot-reloads the preview. Restart it only
   if it stopped (see below).
5. Reply with the file and line you changed. Line numbers move after edits, so
   the user picks again for the next change.

If the named file does not exist, search for the selector's id or classes, then
say the preview may be serving a different project than the one you edited.

## Set up the preview (once per project)

This applies to Vite + React projects (`vite.config.*` with
`@vitejs/plugin-react` or `@vitejs/plugin-react-swc`). For anything else,
serve the app on port 12000 as in steps 2 and 4 and tell the user that
picking elements needs Vite + React.

1. Copy the plugin and its type declaration from this skill's directory into
   the Vite project root, next to `vite.config.*`:

   ```bash
   cp "<skill location>/oh-inspector.mjs" "<skill location>/oh-inspector.d.mts" .
   ```

   If this skill's directory is not on disk, download both files from
   `https://raw.githubusercontent.com/OpenHands/extensions/main/skills/live-builder/`.
   The declaration file keeps `tsc` happy when `vite.config.ts` imports the
   plugin.

2. Find out where the preview runs. On OpenHands Cloud your context lists
   the hosts the user can reach a web application on ("The user has access
   to the following hosts for accessing a web application ..."); the one
   marked `(port 12000)` is the Live Builder preview, for example
   `* https://work-1-abc123.example.dev (port 12000)`. Its hostname is
   `work-1-abc123.example.dev`. If no host is listed for port 12000, you are
   on a local Agent Server: the preview is `http://localhost:12000` on the
   machine the agent runs on.

3. Register the plugin after the React plugin. Keep every existing plugin
   and option; add only what is missing:

   ```ts
   import react from "@vitejs/plugin-react";
   import { defineConfig } from "vite";
   import ohInspector from "./oh-inspector.mjs";

   export default defineConfig({
     plugins: [react(), ohInspector()],
     // OpenHands Cloud only: the port 12000 hostname from step 2, exactly.
     server: { allowedHosts: ["work-1-abc123.example.dev"] },
   });
   ```

   Vite rejects requests whose `Host` is not localhost or an IP address,
   which protects the dev server against DNS rebinding. On Cloud, allow only
   that one preview hostname. Never set `allowedHosts: true` and never add a
   leading-dot wildcard. On a local Agent Server, leave `allowedHosts` out.

4. Start the dev server in the background on port 12000 and leave it
   running. On OpenHands Cloud, listen on all interfaces so the sandbox's
   preview proxy reaches it:

   ```bash
   nohup npx vite --host 0.0.0.0 --port 12000 --strictPort > /tmp/live-builder-vite.log 2>&1 &
   ```

   On a local Agent Server, listen on loopback only, so the dev server is not
   reachable from the network:

   ```bash
   nohup npx vite --host 127.0.0.1 --port 12000 --strictPort > /tmp/live-builder-vite.log 2>&1 &
   ```

   `--strictPort` makes Vite fail instead of moving to another port, which the
   App would not find. If it fails because the port is busy, check what holds
   it (`lsof -i :12000` or `ss -ltnp`) and stop it only if it is an earlier dev
   server of this project.

5. Check that the plugin is active:

   ```bash
   curl -s http://127.0.0.1:12000/ | grep -c 'oh-inspector:pick'   # 1 or more
   ```

6. Tell the user to open the **Live Builder** tab beside the chat (or press
   **Open** there to reload), choose **Pick** and click an element. If the
   Agent Server is on another machine than the user's browser (for example
   reached through a port forward), the panel cannot find the preview: tell
   the user to forward port 12000 as well and enter the forwarded address,
   such as `http://localhost:12000`, in the panel's URL field.

## What the plugin does

`oh-inspector.mjs` runs on the dev server only; `vite build` output and
Vitest runs never contain it. It adds `data-oh-source="<file>:<line>"` to DOM
elements written in the project's own JSX, including with a custom
`jsxImportSource` such as `@emotion/react`, and injects a small picker that
answers only the page framing the preview. That can be any page that frames
the dev server: while it runs, such a page can start the picker and, when the
user clicks an element in it, read that element's file and line, selector
and first 80 characters of text. That is why the dev server listens on
loopback on a local Agent Server and allows only the preview hostname on
Cloud. Production code, components, fragments and files under `node_modules`
are not changed. It is safe to keep in the project; ask the user before
committing it.
