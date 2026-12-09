# Whiteboard App

An [Excalidraw](https://github.com/excalidraw/excalidraw) whiteboard for Agent Canvas. Boards autosave to Canvas App storage, so the App works on local Agent Servers and on OpenHands Cloud. On a Canvas release without App storage, boards are saved on the active Agent Server as standard `.excalidraw` files instead.

Install it in Agent Canvas from **Customize → Apps → Add app** with:

```text
https://github.com/OpenHands/extensions
```

and the path `apps/whiteboard`.

## Pages and boards

The manifest declares one `board` page at `/boards`, so board URLs read `/extensions/whiteboard/boards/<id>`: `whiteboard` is the App name and `boards` the page path.

- `/extensions/whiteboard/boards` reopens the last board you used in this browser (the `default` board the first time).
- `/extensions/whiteboard/boards/<id>` opens a specific board. Ids use lowercase letters, digits, and hyphens.

The board button next to Excalidraw's main-menu button opens the board picker. (In Excalidraw's compact layout, where the menu moves to the bottom bar, the button sits in the top toolbar instead.)

- **Switch**: lists boards, most recently edited first.
- **Create**: name a board. Its id is derived from the name plus a short random suffix (for example `sprint-plan-k3x9`).
- **Rename board**: changes the title; the id and URL stay the same.
- **Archive board**: hides the board from the list after a confirmation. Nothing is deleted.

## Storage

### App storage

When Canvas provides App storage (`host.storage`), boards are personal: they are kept in the `user` scope, so on Cloud each user sees only their own boards, and on a local Agent Server they are shared by everyone using that server, as before. Each board uses these keys:

- `boards/<id>/meta`: `{ "title", "createdAt", "updatedAt", "archived"? }`.
- `boards/<id>/scene`: the board's Excalidraw document, with its embedded images replaced by `fileIds`, the ids of those images.
- `boards/<id>/files/<fileId>`: one embedded image.

App storage holds at most 1 MiB of JSON per key. Images therefore have keys of their own, and each is written once. A drawing over 1 MiB without its images, or a single image over 1 MiB, is not saved: the status shows **Save failed** with the size and what to do, and the edits are kept so the next edit retries. Cloud also allows at most 1000 keys and 25 MiB per user and App. A board takes two keys plus one per image it shows, so with images near 1 MiB the 25 MiB run out first, at about 25 images. When an image is removed from a board, the next save deletes its key; once a board is opened, its next save also deletes image keys that another tab's saves left unused.

Archiving a board keeps all its keys, and the App cannot delete a board or reopen an archived one, so archived boards keep counting toward both limits. When Cloud refuses a save because the App already stores 1000 keys or 25 MiB, the status shows **Save failed** with that message: free space by removing images you no longer need from boards you still use (each frees its key and its bytes at the next save), and remove a board's images before you archive it.

On a local Agent Server, App storage lives under `<agent-server-home>/.openhands/canvas-extensions/storage/whiteboard/user/`.

### Boards from earlier versions

Whiteboard 0.2 saved boards as files below `<agent-server-home>/.openhands/apps/whiteboard/boards/`. The first time this version opens on a local backend with App storage, it copies those boards, archived ones included, into App storage. It skips a board whose metadata App storage already holds (a board copy writes its metadata last, so one cut short is copied again), and then records the copy in the `legacy-import` key so it never runs again. A tab that is copying stops before its next board once another tab has recorded the copy, so it does not overwrite boards that may have been edited since. If the copy fails partway, for example because the Agent Server is unreachable, the page shows the error and the next attempt picks up where it stopped. A board that App storage cannot hold, such as one with an image over 1 MiB, an id too long for a key, or a file that is unreadable or that the Agent Server refuses to read (a 4xx response), is not copied: the board picker names it and the reason. The original files are never changed or deleted, but later edits go to App storage only. On Cloud there are no such files, so nothing is copied.

### Without App storage

On a Canvas release without App storage, each board is a directory below `<agent-server-home>/.openhands/apps/whiteboard/boards/<id>/`:

- `board.excalidraw`: a standard Excalidraw document, which excalidraw.com or an agent on the same server can open.
- `meta.json`: `{ "title", "createdAt", "updatedAt", "archived"? }`.

The file API can list directories but not files, so the board list comes from those directories rather than a shared index. That also means two tabs creating boards never write the same file. A board directory without `meta.json` still appears, titled from its id. App storage keeps the same shape, a metadata key per board and no index, for the same reason.

### Saving

Edits are saved about a second after the drawing changes and when the page unmounts. Pointer movement, zoom, and selection do not trigger writes. Saving refreshes `updatedAt` at most once a minute. The light/dark theme is not part of an `.excalidraw` file, so it is remembered per browser and backend in `localStorage`, together with the last board opened.

Two tabs editing the same board overwrite each other (last write wins). With App storage, an image removed in one tab can also disappear from a board the other tab saves later.

## How the bundle stays fast

Canvas fetches and imports every enabled App's entrypoint when it starts, but Excalidraw and React are about 2 MB of minified JavaScript. `build.mjs` builds in two stages:

1. `src/board.jsx` (React, Excalidraw, its CSS, and fonts) is bundled, gzipped, and base64-encoded.
2. `src/extension.js`, the small shell that registers the page and owns persistence (`src/store.js`), embeds that payload as a string constant.

Importing the shell at Canvas startup parses one string literal (about 6 ms in Chrome). The first time the page opens, the shell decodes the payload with `Uint8Array.fromBase64`, decompresses it with `DecompressionStream`, and imports it from a Blob URL (about 150 to 200 ms). Later visits during the same activation reuse the evaluated module, so a remount takes about 10 ms. The artifact is still one self-contained ESM file.

The build also resolves Excalidraw's lazily loaded assets so nothing is fetched at runtime:

- Fonts are embedded as `data:` URLs. The 12 MB Xiaolai CJK font is left out, and Excalidraw is prevented from falling back to its CDN for it.
- Only the English locale is bundled.
- The Mermaid-to-Excalidraw dialog is stubbed out because it would add several megabytes.
- Font subsetting for SVG export (1.7 MB of WebAssembly) is replaced with Excalidraw's own fallback, which embeds the whole font face. Exported SVGs are larger, but otherwise the same.

Excalidraw's stylesheet is injected only while the page is mounted. It defines a few `:root` custom properties and unscoped class names, all prefixed or specific to Excalidraw.

## Develop and verify

Requirements: Node.js 22 or newer, npm, and Google Chrome for the Blob smoke test (set `CHROME_PATH` if Chrome is installed elsewhere).

```sh
npm ci
npm run check
```

`npm run build` writes the checked-in `extension.js`. `npm test` runs the unit tests against the built bundle and the store, with both an in-memory App storage (`test/fake-storage.mjs`, which enforces the key and size rules) and an in-memory Agent Server file API. `npm run test:blob` imports the bundle from a Blob URL in headless Chrome, draws a rectangle, checks the autosave upload, creates a board from the picker with real keystrokes, and verifies cleanup and remounting. It then repeats the autosave on a Cloud host with App storage and checks that a rejected write and a rejected read appear on the page. It also fails if the page makes any network request.

To test in a local Agent Canvas, install this directory as a local path from **Customize → Apps → Add app**, enable it, and open **Whiteboard** in the sidebar. After rebuilding, use **Update** on the App card to reload the bundle.
