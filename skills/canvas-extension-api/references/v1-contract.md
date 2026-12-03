# Canvas Extensions API v1 contract

Use this reference for manifest schema 1 and host API 1 as implemented by the initial Apps frontend landing.

## Authoritative sources

Upstream repository: <https://github.com/OpenHands/OpenHands>

Initial frontend landing: [PR #16895](https://github.com/OpenHands/OpenHands/pull/16895), `feat: land the Canvas Extensions frontend (load pages, sidebar, customize)`.

Inspect these files when targeting a newer OpenHands revision:

- `specs/canvas-extensions.md` - product decisions and package contract.
- `src/types/canvas-extension.ts` - TypeScript source of truth for host API types.
- `src/extensions/canvas-extension-module-loader.ts` - ESM loading and `activate` validation.
- `src/components/features/canvas-extensions/canvas-extensions-runtime.tsx` - registration, activation, disposal, and backend scoping.
- `src/routes/canvas-extension-page.tsx` - route matching and mount lifecycle.
- `src/api/canvas-extensions-service.ts` - management endpoints and authenticated Agent Server request behavior.
- `src/fixtures/canvas-extensions/demo-page/` - minimal dependency-free fixture.
- `docs/CANVAS_EXTENSIONS_TESTING.md` - mock frontend workflow.

## Product and trust model

Treat the active Agent Server as the owner of installed apps. Source, resolved revision, files, manifest, and enabled state live on that backend. Switching backend replaces the active app inventory.

Treat enabled code as trusted same-realm JavaScript. No iframe, worker sandbox, granular permission boundary, or CSS security boundary exists in v1 for App-authored code or the App's own frame. Enabled code has the ambient browser authority available to Canvas and can use authenticated helpers for the current backend. The only frame in v1 is the host-owned managed-backend view, created by the `host.appBackendView` helper described below and never by the App; it isolates the backend's own content on a separate ingress origin and grants the App no authority it did not already have.

Keep install and enable separate. Installation produces a disabled app. Enabling is the explicit execution consent point. Enablement and disablement are hot and require no restart.

## Manifest schema 1

Filename: `canvas-extension.json` at the app package root.

```ts
interface CanvasExtensionManifest {
  schema_version: 1;
  name: string;
  display_name?: string | null;
  version: string;
  description?: string | null;
  entrypoint: string;
  contributes?: {
    pages?: CanvasExtensionPageContribution[] | null;
  } | null;
  backend?: CanvasExtensionBackend | null;
}

interface CanvasExtensionBackend {
  schema_version: 1;
  artifacts: Partial<Record<"linux-amd64" | "linux-arm64", {
    path?: string;
    url?: string;
    sha256: string;
    strip_components?: number;
  }>>;
  additional_artifacts?: Record<string, {
    path?: string;
    url?: string;
    sha256: string;
    strip_components?: number;
  }>;
  argv: string[];
  health?: {
    path?: string;
    timeout_seconds?: number;
    interval_seconds?: number;
  };
  inherit_environment?: string[];
}

interface CanvasExtensionPageContribution {
  id: string;
  title: string;
  path: string;
  nav_label?: string | null;
  description?: string | null;
}
```

Required manifest fields are `schema_version`, `name`, `version`, and `entrypoint`. A useful page package also supplies `display_name`, `description`, and at least one `contributes.pages` entry. `backend` is optional: omitting it preserves a browser-only App or a manual/deployment-owned Sidecar.

The managed-backend contract requires the stacked, unreleased Agent Server changes in [software-agent-sdk PR #5270](https://github.com/OpenHands/software-agent-sdk/pull/5270) at `ac7b322ddf7d2e0e90a3643c5e26d848236af9a3` and [PR #5272](https://github.com/OpenHands/software-agent-sdk/pull/5272) at `6d9c82973e765cce4843d6a2fb52f634efa64293`. Remote artifact sources additionally require [software-agent-sdk PR #5503](https://github.com/OpenHands/software-agent-sdk/pull/5503). Until releases containing the needed changes land, those revisions or PR heads are the minimum Agent Server implementation. Feature-detect `canvas_app_backend_bridge_v1` in `GET /server_info`; the same response must provide `app_backend_ingress_url`.

The minimum host is the Agent Canvas revision that adds the optional `host.appBackendView` helper specified under Host API 1 below — the frontend change in OpenHands/OpenHands#17641, which this document's PR lists as a merge prerequisite. No upstream release pins that helper yet, so there is no release number to name; until there is, the minimum host is exactly "the build whose `host.appBackendView` is present", and feature-detecting that helper is the only supported test. Absence is an actionable unsupported state, not a reason to guess an ingress port or read Canvas internals.

All references in this bundle to "the minimum host version documented in `v1-contract.md`" mean this paragraph.

For a managed backend:

- Keep `artifacts` keyed by `linux-amd64` or `linux-arm64` for response compatibility.
- [software-agent-sdk PR #6792](https://github.com/OpenHands/software-agent-sdk/pull/6792) adds optional `additional_artifacts` for `darwin-amd64`, `darwin-arm64`, and `windows-amd64`. Schema v1 still requires at least one canonical Linux artifact. Unknown platforms are ignored, and `artifacts` takes precedence on duplicate keys. This is an unreleased dependency; older servers ignore the new field and do not support macOS or Windows backends. Windows requires a native `.exe` entrypoint and its bundled runtime; `.cmd`/`.bat` entrypoints are rejected. The same structured `argv` applies to each platform.
- That PR also materializes contained symbolic links to regular files during archive extraction. Absolute, escaping, unresolved and cyclic links remain rejected; no filesystem symlinks are created. Official code-server archives require this behavior. Validate against the dependency's head until a containing release is available; do not claim released-server support before then.
- Declare exactly one artifact source: either a package-relative, contained `.tar.gz` `path`, or a credential-free HTTPS `.tar.gz` `url`.
- For remote archives, optionally set `strip_components` to an integer from 0 through 16; it defaults to 0 and is invalid for local paths.
- Set `sha256` to exactly 64 lowercase hexadecimal characters. Remote downloads are accepted only when this digest matches.
- Use a non-empty structured `argv`; `argv[0]` must resolve inside `{artifact_dir}`.
- Use only `{artifact_dir}`, `{data_dir}`, and `{port}` placeholders.
- Keep `health.path` root-relative. Defaults are `/health`, 30 seconds, and 0.1 seconds.
- Request only `LANG`, `LC_ALL`, `LC_CTYPE`, `PATH`, `TMPDIR`, or `TZ` in `inherit_environment`, without duplicates. Ambient Agent Server credentials are never inherited.

Apply these rules:

- Match app manifest names and contribution IDs against `^[a-z0-9]+(?:-[a-z0-9]+)*$`.
- Begin each page path with `/`.
- Use one or more kebab-case route segments for each page path.
- Keep the entrypoint inside the installed app package root.
- Produce one self-contained browser ESM entrypoint.
- Bundle or embed dependencies, CSS, and small assets.
- Leave no unresolved bare imports or external output chunks.

The frontend normalizes the declared leading slash away for internal route matching. It validates the app manifest name, contribution ID, and every path segment before admitting the page.

## Host API 1

```ts
interface CanvasExtensionHost {
  readonly apiVersion: "1";
  readonly extension: Readonly<{
    name: string;
    version: string;
    resolvedRef: string | null;
  }>;
  readonly backend: Readonly<{
    id: string;
    kind: "local" | "cloud";
    orgId: string | null;
  }>;
  registerPage(
    contributionId: string,
    mount: CanvasExtensionPageMount,
  ): () => void;
  navigate(path: string): void;
  agentServer: {
    request<T = unknown>(request: {
      method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
      path: string;
      body?: unknown;
      headers?: Record<string, string>;
    }): Promise<T>;
  };
  readonly appBackendView?: {
    mount(options: { container: HTMLElement }): () => void;
  };
  // Additive members; feature-detect each (see "Conversation panels, workspace and storage").
  registerConversationPanel?(panel: {
    id: string;
    title: string;
    mount: CanvasExtensionConversationPanelMount;
  }): () => void;
  readonly conversation?: {
    getPreviewUrls(conversationId: string): Promise<{ name: string; url: string }[]>;
    send(conversationId: string, text: string): Promise<void>;
    // Newer still (OpenHands/OpenHands#20287); feature-detect each.
    start?(options: { message: string }): Promise<{ conversationId: string }>;
    wake?(conversationId: string): Promise<void>;
    exists?(conversationIds: string[]): Promise<string[]>;
    delete?(conversationId: string): Promise<void>;
    watch?(
      conversationId: string,
      listener: (
        item:
          | { type: "message"; id: string; role: "user" | "agent"; text: string }
          | { type: "step"; id: string; summary: string; paths: string[] }
          | {
              type: "status";
              status: "starting" | "running" | "idle" | "paused" | "deleted" | "error";
            },
      ) => void,
    ): () => void;
  };
  readonly workspace?: {
    list(
      conversationId: string,
      path?: string,
    ): Promise<{ path: string; name: string; isDirectory: boolean }[]>;
    readText(conversationId: string, path: string): Promise<string>;
    readBytes(conversationId: string, path: string): Promise<ArrayBuffer>;
  };
  readonly storage?: {
    get<T = unknown>(key: string, options?: { scope?: "user" | "org" }): Promise<T | null>;
    set(key: string, value: unknown, options?: { scope?: "user" | "org" }): Promise<void>;
    delete(key: string, options?: { scope?: "user" | "org" }): Promise<void>;
    list(prefix?: string, options?: { scope?: "user" | "org" }): Promise<string[]>;
  };
}

type CanvasExtensionConversationPanelMount = (context: {
  container: HTMLElement;
  conversationId: string;
}) => void | (() => void) | Promise<void | (() => void)>;

type CanvasExtensionPageMount = (context: {
  container: HTMLElement;
  path: string;
  navigate(path: string): void;
}) => void | (() => void) | Promise<void | (() => void)>;
```

The ESM entrypoint must export:

```ts
export function activate(
  host: CanvasExtensionHost,
): void | (() => void) | Promise<void | (() => void)>;
```

The loader fetches authenticated JavaScript text, creates a temporary Blob URL, imports it as ESM, verifies the `activate` export, and revokes the Blob URL. Import does not activate a disabled installation.

`appBackendView` is additive and optional. Feature-detect it before mounting. It is absent for host builds without the helper, no-backend and cloud selections, or selected Agent Servers without `canvas_app_backend_bridge_v1`, `app_backend_ingress_url`, and the compatible typed client. `mount({ container })` returns a disposer. The helper obtains an app-scoped session, validates the HTTP(S) ingress and sandbox, renders loading/error/retry and safe new-tab fallback, and revokes the session on disposal. It does not prepare, start, stop, or delete backend data.

## Conversation panels, workspace and storage

Canvas builds with OpenHands/OpenHands#20271 (panels), #20272 (conversation and workspace) and #20273 (storage) add `registerConversationPanel`, `conversation`, `workspace` and `storage` to host API 1. `apiVersion` stays `"1"`. Older builds omit them, so check each member before using it:

```js
export function activate(host) {
  if (!host.registerConversationPanel || !host.conversation) return undefined;
  return host.registerConversationPanel({ id: "game", title: "Game", mount });
}
```

- **Panels.** `registerConversationPanel` adds a tab beside the chat in every conversation, after the built-in tabs, with the tab id `app:{extension-name}:{id}`. Register during activation; it is not declared in the manifest. Canvas and the Agent Server accept a manifest with no `contributes.pages`, but this skill's validator (`scripts/validate-extension.mjs`) still requires at least one routed page, so a panel-only App declares and registers one page (for example a short help page) to pass it. The `id` must be kebab-case, `title` non-empty and `mount` a function; a duplicate `id` fails activation. Canvas calls `mount` when the tab opens and again when the conversation changes, and calls the returned cleanup when the tab closes or the App is deactivated.
- **Conversation.** `getPreviewUrls` returns the Cloud sandbox's `WORKER_1` / `WORKER_2` URLs (ports 12000 and 12001). A local Agent Server exposes none and returns `[]`, so offer a fallback such as `http://localhost:12000`; a paused Cloud sandbox also returns `[]`. `send` posts a user message to the conversation; it rejects when the conversation's sandbox is gone (missing or errored) and, on Cloud, while the sandbox is paused or still starting: it does not resume a paused sandbox, `wake` does.
- **Starting, waking and following conversations.** `start`, `wake` and `watch` come with OpenHands/OpenHands#20287, after the other members; check each one separately (`typeof host.conversation?.start === "function"`).
  - `start({ message })` creates a conversation the way New Chat does: same backend, agent profile, model and default workspace. It then sends `message` as the first user message and resolves with the id that `/conversations/{id}` opens. On Cloud it waits until the sandbox task is ready. It rejects an empty message, and it rejects without creating anything once the App is deactivated.
  - `wake(conversationId)` makes the conversation's sandbox run, as opening its chat does. On Cloud it resumes a paused sandbox and resolves once it runs, within 3 minutes; it resolves at once for a sandbox that already runs, and always on a local Agent Server. Calls for the same conversation share one request. It rejects when the sandbox is gone for good or has failed, when the conversation is unknown, and once the App is deactivated.
  - `watch(conversationId, listener)` first delivers the conversation's newest page of history, oldest first, then one current `status`, then each new item as it arrives. It stops when you call the returned function or the App is deactivated.
  - Items have stable ids and are never delivered twice. Messages carry finished text, not streaming deltas. A `step` is one agent action, with the same one-line title the chat shows; `paths` lists the workspace-relative files it created or edited, and is `[]` for any other action, terminal commands included.
  - `status` is `starting` while the sandbox or runtime is not ready, `running` while the agent works, `idle` when it waits for the user (finished, stopped or waiting for confirmation), `paused` when a Cloud sandbox paused while idle, `deleted` when the sandbox is gone for good and only the history is left, and `error` when the conversation is unknown or its runtime failed or cannot be reached. `watch` keeps reconnecting after an `error`, and picks a woken sandbox up by itself.
  - Everything up to and including the first `status` is history. Treat only later items as new, for example before reloading a preview.
- **Checking and deleting conversations.** `exists` and `delete` come with OpenHands/OpenHands#20287 too; check each one separately.
  - `exists(conversationIds)` resolves with the ids, in the given order, whose conversation was not deleted, in one request (at most 99 ids, the backends' batch limit). A conversation whose Cloud sandbox is gone still exists: its status is `deleted` and its history is kept. Use it to drop your own records of conversations the user deleted in Canvas; keep them all when it rejects, and skip conversations started in the last minutes, which a Cloud backend may not list yet.
  - `delete(conversationId)` deletes the conversation as Delete in the conversation list does (history, sandbox and list entry), and resolves also when it no longer exists. It never touches a local workspace folder. Call it only when the user asked to delete, after asking again.
- **Sandbox lifecycle.** On Cloud a conversation's sandbox pauses after 20 idle minutes, at most 10 run per user (starting or resuming one pauses the oldest), and a sandbox is deleted after 10 days. Canvas owns this lifecycle; an App does not.
  - Never assume the sandbox runs: show the `status` from `watch`, and say what a `paused` or `deleted` conversation means.
  - Call `wake` only when the user opens a conversation's view or acts on it, never on a timer or for a list of conversations: each wake can pause another of the user's sandboxes.
  - On `deleted`, offer to open the conversation and stop retrying; nothing brings that sandbox back.
  - Don't pick ports or start processes yourself. Read `getPreviewUrls` after `wake`. Processes the agent started in the background do not come back after a pause, so ask the agent in one message to serve the preview again when the preview does not answer.
- **Workspace.** Paths are relative to the workspace root; absolute paths and `..` reject before any request. `list` returns a directory's direct children (at most 2,000 files below it, default exclusions such as `node_modules` and `.git` skipped) and allows 5 requests per second per conversation; identical calls in flight share one request and calls past the limit reject. On Cloud, `readText` uses the Cloud text endpoint, which returns `""` instead of rejecting when the file is missing, the sandbox is not running, or the file is not valid UTF-8, so `""` does not prove the file is empty. On a local Agent Server, `readText` downloads the file and decodes it as UTF-8 (invalid bytes become U+FFFD), and rejects for a missing file. `readBytes` reads exact bytes from the running sandbox and rejects when it cannot.
- **Storage.** JSON values for the current user (`scope: "user"`, the default) or every member of the organization (`scope: "org"`). Keys are 1-256 characters of letters, digits, `.`, `_`, `-` and `/`, with no leading or trailing `/`, no empty, `.` or `..` segment, and each `/`-separated segment at most 250 characters (a local Agent Server stores a key as nested files named after its segments, the last one as `{segment}.json`). A segment other than the last may not end in `.json`: on a local Agent Server key `a` is the file `a.json`, so `a` and `a.json/b` cannot both exist, and Canvas and Cloud reject such keys. A value is at most 1 MiB as compact UTF-8 JSON. Canvas checks the `JSON.stringify` size, but Cloud measures its own re-encoding of the parsed value, which can be slightly longer (`1e-7` becomes `1e-07`), so keep values a little under the limit. Strings must be valid Unicode (no lone surrogates) and numbers finite; Cloud rejects other values with HTTP 422. Cloud keeps at most 1000 keys per App and owner. `get` returns `null` for an absent key and `delete` resolves for one. Calls on one key run in order, but nothing locks a read-modify-write across calls. On a local Agent Server values live under `~/.openhands/canvas-extensions/storage/{extension-name}/{scope}/`; both scopes are on that one machine.

Calls run against the backend the App was activated for and reject after the App is deactivated.

A panel may show the conversation's preview URL, or a URL the user typed for a local server, in an `iframe`. That frame only displays the agent's running app: allow only `http:` and `https:` URLs, never use `srcdoc`, and never treat the frame as an isolation boundary for App code. The App and the served app may talk only through `postMessage`, checking `event.source` and `event.origin` on both sides.

Every App API call is scoped to the active backend. When the user changes backend, Canvas disposes the old activation, mounted backend views, and sessions before activating the App with a fresh host snapshot.


## Registration constraints

Register each page during activation using exactly the page ID declared in the manifest. The runtime rejects undeclared IDs and duplicate registrations.

Return the unregister function from `activate` for a single contribution, or collect multiple unregister functions and return one disposer:

```js
export function activate(host) {
  const disposers = [
    host.registerPage("overview", mountOverview),
    host.registerPage("settings", mountSettings),
  ];
  return () => {
    for (const dispose of disposers.reverse()) dispose();
  };
}
```

The runtime invokes activation cleanup and registration cleanup when disabling, uninstalling, updating, switching backend, reconnecting, or otherwise replacing the activation inventory. Cleanup errors are logged and do not prevent later cleanup attempts.

## Routing

Canvas mounts a declared page under:

```text
/extensions/{extension-name}/{declared-page-path}
```

For an app `canvas-pulse` and page path `/pulse`, the root URL is:

```text
/extensions/canvas-pulse/pulse
```

A visit to:

```text
/extensions/canvas-pulse/pulse/services/agent_server
```

selects the longest matching declared page path and passes this remainder to the mount callback:

```text
services/agent_server
```

Use the mount callback's `navigate` function, or `host.navigate`, rather than manipulating history directly. Pass a Canvas path, typically an absolute path such as `/extensions/canvas-pulse/pulse`.

The route is base-path aware through React Router. Avoid constructing browser origins or assuming Canvas runs at `/`.

## Agent Server requests

Use `host.agentServer.request` to target the app-owning backend with Canvas authentication. The helper accepts method, root-relative path, body, and headers.

Valid:

```js
const serverInfo = await host.agentServer.request({
  path: "/server_info",
});
```

Invalid:

```js
host.agentServer.request({ path: "server_info" });
host.agentServer.request({ path: "//other-host/path" });
host.agentServer.request({ path: "https://other-host/path" });
```

The current service rejects paths that do not begin with one `/`. It defaults `method` to `GET`.

## Runtime lifecycle

For every enabled installation, Canvas:

1. Fetches authenticated entrypoint text from the owning backend.
2. Imports the self-contained ESM bundle from a Blob URL.
3. Validates the `activate` export.
4. Creates an app-scoped registry and calls `activate`.
5. Admits only page registrations declared by the manifest.
6. Renders contributed pages under a Canvas-owned error boundary.
7. Unmounts pages and invokes cleanup when the activation inventory changes.

A page mount may be synchronous or asynchronous. If an async mount resolves after route disposal, Canvas immediately invokes the returned disposer.

Build app code to tolerate repeated activation and mounting. Guard asynchronous requests against late state updates. Clear intervals, animation frames, observers, event listeners, and DOM/style nodes.

## Management API

The current Canvas frontend service calls:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/canvas-extensions/installed` | List installed apps |
| `POST` | `/api/canvas-extensions/install` | Install disabled from Git or backend-local path |
| `PATCH` | `/api/canvas-extensions/installed/{name}` | Set enabled state |
| `DELETE` | `/api/canvas-extensions/installed/{name}` | Uninstall |
| `GET` | `/api/canvas-extensions/installed/{name}/bundle` | Fetch entrypoint JavaScript text |
| `GET` | `/api/canvas-extensions/installed/{name}/backend` | Read managed-backend status and revision |
| `POST` | `/api/canvas-extensions/installed/{name}/backend/prepare` | Verify and prepare the approved revision |
| `POST` | `/api/canvas-extensions/installed/{name}/backend/start` | Start the prepared approved revision |
| `POST` | `/api/canvas-extensions/installed/{name}/backend/stop` | Stop the owned process group |
| `GET` | `/api/canvas-extensions/installed/{name}/backend/logs` | Read bounded backend logs |
| `DELETE` | `/api/canvas-extensions/installed/{name}/backend/data` | Separately delete preserved mutable data |

Prepare and start bodies are `{"revision":"<exact installed revision>"}`. Status is exactly `missing`, `stopped`, `starting`, `ready`, `unhealthy`, or `unsupported`. Installation, enablement, activation, and page mounting never prepare or start a backend. Updating invalidates approval. Disable and uninstall stop owned processes and revoke bridge access but preserve backend data; data deletion is separate.

The bridge advertises `canvas_app_backend_bridge_v1` and `app_backend_ingress_url` through `GET /server_info`. Its control endpoints are `POST` and `DELETE` on `/app-backends/{name}/session` at the configured ingress, which must be a separate browser origin from Canvas. Session responses contain `ingress_url`, `expires_at`, and `iframe_sandbox`; the credential is an HttpOnly cookie and never appears in the response or URL. The v1 sandbox is `allow-forms allow-modals allow-popups allow-same-origin allow-scripts`. Preserve `allow-same-origin`: the separate ingress origin is the isolation boundary, while an opaque sandbox origin causes Chromium to send `Origin: null` for mutating fetches and WebSockets, omit the partitioned cookie, and reject Worker creation with `SecurityError`.

Install request:

```json
{
  "source": "github:owner/repository",
  "ref": "main",
  "repo_path": "extensions/example-dashboard",
  "force": false
}
```

Interpret backend-local paths on the Agent Server machine, not in the frontend process. For a backend-local source, the current Canvas frontend joins a supplied `repo_path` into `source` before sending the install request and sends `repo_path: null`; select the app package directory as seen by the Agent Server. A repository may hold multiple apps under different `repo_path` values.

Each install request resolves exactly one canvas extension package root. For a remote repository, the directory selected by `repo_path`, or the repository root when `repo_path` is omitted, must contain that app's `canvas-extension.json`. For a backend-local source, the `source` path is already the selected app package directory. The current Add app form submits one install request and does not recursively discover or bulk-install nested app manifests. Install every remote app separately with the same `source` and `ref` when appropriate and a distinct `repo_path`; submit every local app package directory separately.

Treat co-located apps as independent installations: each app has its own manifest name, version, resolved revision record, enabled state, bundle, registrations, and cleanup lifecycle. Shared repository source or build tooling does not combine their runtime identities.

Backend endpoint availability may lag behind the frontend. HTTP 404 means the backend lacks Apps support. On a Cloud backend, Canvas serves the Apps approved for the selected organization through `/api/organizations/{org_id}/canvas-extensions/…`; members enable them. Canvas shows Apps on a Cloud backend only when the instance's web client config sets `feature_flags.enable_canvas_apps`. The organization routes answer HTTP 403 when Apps are not turned on for that organization; Canvas builds with OpenHands/OpenHands#20270 also hide Apps for an organization whose list request (`GET …/installed`) returns 403.

## Current v1 limitations

Do not promise or implement these features without confirming a newer contract:

- header, footer, badge, or arbitrary host slots;
- code-free theme contributions;
- visualizer augmentation or replacement;
- marketplace signing or publisher verification;
- enforceable fine-grained permissions;
- iframe or worker isolation for App-authored frames: an App must not create its own frames or Workers to obtain an isolation boundary. (A panel's preview frame, described under "Conversation panels, workspace and storage", only displays the agent's running app. A host-owned managed-backend view is the one exception and is not App-authored: it is reachable only through the feature-detected `host.appBackendView` helper, which owns the ingress origin, sandbox attributes, and session lifecycle. The App never constructs that frame, picks its URL, or reads its credential.)
- arbitrary install lifecycle scripts;
- automatic agent-driven enablement.

Page contributions and, on Canvas builds that have them, conversation panels are the supported host API 1 ABI. Host compatibility manifest fields and a published Canvas Extensions API SDK or bundler template are not part of the current contract.
