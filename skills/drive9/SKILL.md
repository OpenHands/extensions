---
name: drive9
description: Persist, mount, and semantically search files across agent sessions and sandboxes using the Drive9 CLI, built-in MCP server, or TypeScript SDK.
license: Apache-2.0
triggers:
- drive9
- tidb cloud filesystem
---

[Drive9](https://drive9.ai) ([mem9-ai/drive9](https://github.com/mem9-ai/drive9), Apache-2.0) is a persistent, searchable network filesystem for AI agents built on TiDB and S3-compatible object storage. Files stored in Drive9 survive context resets, container restarts, and handoffs between local coding assistants and remote sandboxes.

Read the upstream [llms.txt](https://drive9.ai/llms.txt) for current product pages, or jump directly to:

- [CLI and Skill Reference](https://drive9.ai/skill.md): context setup, file operations, FUSE mounts, and MCP flags.
- [SDK Reference](https://drive9.ai/sdk.html): programmatic access from TypeScript/Node.js (`drive9` on npm).
- [Security Overview](https://drive9.ai/security.html): workspace isolation and scoped token boundaries.

## 1. CLI Setup (Checksum-Verified)

Check whether `drive9` is already installed and configured before downloading anything:

```bash
command -v drive9 && drive9 ctx show
```

If `drive9` is not installed, download the matching binary and verify its SHA-256 digest against `checksums.txt` before making it executable:

```bash
OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64) ARCH="amd64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  *) echo "Unsupported architecture: $ARCH" >&2; exit 1 ;;
esac

BIN="drive9-${OS}-${ARCH}"
TMP_DIR="$(mktemp -d)"
curl -fsSL "https://releases.drive9.ai/latest/${BIN}" -o "${TMP_DIR}/${BIN}"
curl -fsSL "https://releases.drive9.ai/latest/checksums.txt" -o "${TMP_DIR}/checksums.txt"

(
  cd "$TMP_DIR"
  grep "  ${BIN}\$" checksums.txt > "${BIN}.sha256"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -c "${BIN}.sha256"
  else
    shasum -a 256 -c "${BIN}.sha256"
  fi
)

install -m 0755 "${TMP_DIR}/${BIN}" "${HOME}/.local/bin/drive9"
rm -rf "$TMP_DIR"
```

Ensure `${HOME}/.local/bin` is on `PATH`, then verify with `drive9 --version`.

## 2. Workspace Context and Least-Privilege Credentials

- **Existing credentials in automated sandboxes**: Set `DRIVE9_SERVER` and `DRIVE9_API_KEY` in the environment (or register a named context with `drive9 ctx add --api-key "$DRIVE9_API_KEY" --server "$DRIVE9_SERVER" --name sandbox`). If `DRIVE9_API_KEY` is missing in a headless sandbox, ask the user for a scoped token rather than sharing an owner credential.
- **New local workspace**: Run `drive9 create` to provision a workspace and write credentials to `~/.drive9/config`.
- **Scoped handoff tokens**: When delegating work to an unattended sandbox or another agent, issue an `fs_scoped` token restricted to the target prefix, operations (`read,list,search,write,delete` or `pseudoroot`), and TTL instead of sharing an owner key:

```bash
# Read-only access to /deliverables for 1 hour (prints bearer token only)
drive9 token issue --ttl 1h --allow /:pseudoroot --allow /deliverables:read,list,search --print

# Read/write access to /handoff/task-42 for 2 hours
drive9 token issue --ttl 2h --allow /:pseudoroot --allow /handoff/task-42:read,list,search,write --print
```

Never print, log, or commit raw `DRIVE9_API_KEY` values, `~/.drive9/config`, or vault tokens.

## 3. File Operations, Search, and FUSE Mounts

Remote paths in CLI commands use a leading `:` prefix (for example `:/notes/plan.md`). Parent directories are created automatically on write.

```bash
# Inspect active context
drive9 ctx show
drive9 ctx ls

# Read and write files
drive9 fs ls :/
drive9 fs cp ./local-report.md :/reports/summary.md
drive9 fs cp - :/notes/status.md           # stream from stdin
drive9 fs cp --append ./run.log :/logs/agent.log
drive9 fs cat :/reports/summary.md
drive9 fs stat -o json :/reports/summary.md
drive9 fs mv :/reports/summary.md :/reports/final.md
drive9 fs rm :/reports/final.md

# Semantic and structural search
drive9 fs grep "retry backoff policy" /
drive9 fs find / -name "*.md" -tag status=final

# Optional local FUSE mount (requires /dev/fuse on Linux or macFUSE on macOS)
drive9 mount :/workspace ./drive9-mnt
drive9 umount ./drive9-mnt
```

Prefer `drive9 fs grep` for conceptual or content search across workspace files, and `drive9 fs find` when filtering by filename glob, metadata tags, size, or modification time.

## 4. Built-in Stdio MCP Server

For MCP-capable hosts, `drive9` ships a built-in stdio MCP server:

```bash
drive9 mcp --root /workspace --read-only
```

Supported flags:

- `--context <name>`: select a named context from `~/.drive9/config`.
- `--root <dir>`: apply a client-side path prefix to file tool calls. Pair with an `fs_scoped` token (`drive9 token issue`) when server-enforced directory isolation is required.
- `--read-only`: expose only read/search tools (`drive9_ls`, `drive9_stat`, `drive9_read`, `drive9_grep`, `drive9_find`) and disable mutation tools (`drive9_write`, `drive9_append`, `drive9_mkdir`, `drive9_mv`, `drive9_rm`).
- `--max-read-bytes <n>`: cap bytes returned per `drive9_read` call (default `262144`).

Vault secrets and administrative endpoints are not exposed over MCP.

## 5. TypeScript SDK (`drive9`)

For Node.js (>= 18) services and agent tools, install the published npm package:

```bash
npm install drive9
```

`Client.defaultClient()` reads `DRIVE9_SERVER` (or `DRIVE9_BASE`) and `DRIVE9_API_KEY` from the environment first, falling back to `~/.drive9/config`:

```typescript
import { Client } from "drive9";

const client = Client.defaultClient();

await client.write(
  "/handoff/checkpoint.json",
  new TextEncoder().encode(JSON.stringify({ step: "verified" })),
);

const raw = await client.read("/handoff/checkpoint.json");
console.log(new TextDecoder().decode(raw));

const info = await client.stat("/handoff/checkpoint.json");
console.log(`size=${info.size} revision=${info.revision}`);
```

If the project uses `just-bash` (3.6.x on Node.js >= 20.19), `drive9/just-bash` also exports `Drive9Fs` to mount a persistent Drive9 directory inside a virtual `MountableFs` shell.
