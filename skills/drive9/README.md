# drive9

Persist, mount, and semantically search files across agent sessions and sandboxes using [Drive9](https://drive9.ai) ([mem9-ai/drive9](https://github.com/mem9-ai/drive9), Apache-2.0).

This skill covers:

- Checksum-verified installation of the `drive9` CLI from `https://releases.drive9.ai/latest/`
- Workspace context provisioning (`drive9 create`, `drive9 ctx`) and directory-scoped least-privilege handoff tokens (`drive9 token issue`)
- Remote file operations (`drive9 fs ls/cp/cat/stat/mv/rm`), semantic content search (`drive9 fs grep`), metadata search (`drive9 fs find`), and optional local FUSE mounts (`drive9 mount`)
- Running the built-in stdio MCP server (`drive9 mcp`) with `--root` and `--read-only` guards
- Programmatic file persistence from Node.js / TypeScript via the `drive9` npm SDK (and optional `drive9/just-bash` adapter)

See: [SKILL.md](./SKILL.md)
