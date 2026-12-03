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
serve the app on port 12000 as in step 3 and tell the user that picking
elements needs Vite + React.

1. Copy the plugin and its type declaration from this skill's directory into
   the Vite project root, next to `vite.config.*`:

   ```bash
   cp "<skill location>/oh-inspector.mjs" "<skill location>/oh-inspector.d.mts" .
   ```

   If this skill's directory is not on disk, download both files from
   `https://raw.githubusercontent.com/OpenHands/extensions/main/skills/live-builder/`.
   The declaration file keeps `tsc` happy when `vite.config.ts` imports the
   plugin.

2. Register the plugin after the React plugin and let the sandbox's preview
   hostname reach the dev server. Keep every existing plugin and option; add
   only what is missing:

   ```ts
   import react from "@vitejs/plugin-react";
   import { defineConfig } from "vite";
   import ohInspector from "./oh-inspector.mjs";

   export default defineConfig({
     plugins: [react(), ohInspector()],
     server: { allowedHosts: true },
   });
   ```

   `allowedHosts: true` is needed because Vite rejects requests whose `Host`
   is not localhost, and the Live Builder preview URL on OpenHands Cloud is a
   sandbox hostname.

3. Start the dev server in the background on all interfaces, port 12000, and
   leave it running:

   ```bash
   nohup npx vite --host 0.0.0.0 --port 12000 --strictPort > /tmp/live-builder-vite.log 2>&1 &
   ```

   `--strictPort` makes Vite fail instead of moving to another port, which the
   App would not find. If it fails because the port is busy, check what holds
   it (`lsof -i :12000` or `ss -ltnp`) and stop it only if it is an earlier dev
   server of this project.

4. Check that the plugin is active:

   ```bash
   curl -s http://localhost:12000/ | grep -c 'oh-inspector:pick'   # 1 or more
   ```

5. Tell the user to open the **Live Builder** tab beside the chat (or press
   **Open** there to reload), choose **Pick** and click an element.

## What the plugin does

`oh-inspector.mjs` runs on the dev server only (`apply: "serve"`); `vite build`
output never contains it. It adds `data-oh-source="<file>:<line>"` to DOM
elements written in the project's own JSX and injects a small picker that only
answers the page that frames the preview. Production code, components,
fragments and files under `node_modules` are not changed. It is safe to keep
in the project; ask the user before committing it.
