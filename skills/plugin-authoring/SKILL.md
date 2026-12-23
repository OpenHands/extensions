---
name: plugin-authoring
description: Guides an agent to inspect, install, validate, and troubleshoot OpenHands plugins and their boundaries with MCP servers, skills, and Apps.
triggers:
- OpenHands plugin
- plugin.json
- Claude plugin
- Codex plugin
- plugin manifest
- plugin installation
- plugin troubleshooting
---

# OpenHands plugin authoring

Use this skill to inspect a plugin before it is enabled or loaded. Plugins can contain executable hooks and scripts, so review their source and resolved revision before activation.

## Keep the categories distinct

- A plugin is a package for agent runtime capabilities. It can bundle skills, commands, hooks, and scripts.
- An MCP server provides tools or resources through an MCP transport. OpenHands catalog entries for MCP servers live under integrations/catalog/.
- A skill provides agent instructions and domain knowledge through SKILL.md. Skills are discovered from the marketplace and loaded progressively.
- An App provides a trusted browser interface for Agent Canvas. Use the maintained skills/canvas-extension-api guidance for App packages and host API behavior.

A plugin can include a skill. That does not turn the plugin into an App or an MCP server.

## Inspect before enabling

Record the source and resolved revision first. Then inspect the package in this order.

1. Read .plugin/plugin.json.
2. Check .claude-plugin and .codex-plugin. In this repository they point to .plugin.
3. Read the optional SKILL.md and every referenced file.
4. Inspect commands/, hooks/, and scripts/.
5. Check shell commands, imports, environment variables, network endpoints, file writes, and subprocesses.
6. Confirm the package has no credentials, hidden downloads, private paths, or unsupported host adapters.

The canonical manifest in this repository is plugins/<name>/.plugin/plugin.json. A plugin manifest needs name, version, description, and an author object with a name. Marketplace entries belong in marketplaces/openhands-extensions.json. A skill package under skills/ follows the same manifest and vendor-link convention when it is also loadable as a plugin.

A minimal manifest contains name, version, description, and an author object. Marketplace entries identify the package source, description, category, and optional keywords.

## Load through supported SDK APIs

The released OpenHands SDK exposes PluginSource from openhands.sdk.plugin. The following example was checked against OpenHands SDK 1.73.1.

    from openhands.sdk import Conversation
    from openhands.sdk.plugin import PluginSource

    source = PluginSource(
        source="github:owner/repository",
        ref="v1.0.0",
        repo_path="plugins/example-plugin",
    )
    conversation = Conversation(agent=agent, plugins=[source])

source can be a github:owner/repository reference, a supported Git URL, or a local path. ref selects a branch, tag, or commit for a Git source. repo_path selects a relative directory inside a repository. Keep repo_path relative and free of .. segments. Pin a tag or commit for repeatable review when the source is remote.

Use the host or deployment installation flow when the plugin is being registered for Agent Canvas or an automation. The host owns marketplace discovery, activation, credentials, and runtime permissions. An agent can prepare the package and validation evidence. It must not claim that the host installed or enabled the plugin without a host result.

## Use Superpowers as a layout example

The obra/superpowers repository is a useful interoperability example. Its layout includes .claude-plugin/plugin.json, a skills directory with one directory per bundled skill, and hooks for lifecycle behavior. Inspect the pinned repository revision before trusting any hook or script. The layout is an example of a plugin package. It is not a dependency of OpenHands and its implementation should not be copied into a new plugin.

## Review the trust boundary

Enabling a plugin may run code in the agent workspace or in a host-managed process. Review every hook, script, command, bundled skill, and adapter file before enabling it. Keep secrets in the host secret mechanism. Do not place credentials in manifests, prompts, examples, or shell commands.

A plugin may ask an agent to run a command. The host still controls whether the command runs, which workspace it uses, and which confirmation policy applies. Plugin instructions do not grant new permissions.

Do not assume these features are supported in every host.

- Arbitrary manifest fields
- Host-specific adapter files
- Automatic installation of nested plugins
- Hooks that require a private service
- A plugin browser UI running as an Agent Canvas App

When a plugin depends on one of these features, report the exact host and release that supports it. Keep unsupported behavior out of portable instructions.

## Relate plugins to the existing guidance

- For MCP connection setup, use the integration catalog and current MCP documentation. Do not add an MCP server to a plugin manifest when the integration catalog owns that entry.
- For standalone skills, use the skills marketplace and skills/add-skill for workspace-local imports. Keep the skill SKILL.md and marketplace entry synchronized.
- For Apps, use skills/canvas-extension-api. Apps run trusted browser JavaScript through the Canvas Extensions API. They are a separate package type.

## Validate a plugin package

For a repository plugin, run the existing checks from the repository root.

    python scripts/sync_extensions.py --check
    uv run pytest -q tests/test_plugin_manifest.py tests/test_skill_plugin_loading.py tests/test_sdk_loading.py

For a new skill package, also run npm run build:skills and check that a second run produces no diff. Verify that the package has valid frontmatter, a non-empty README when the repository requires one, a marketplace entry, and both vendor links.

For an SDK load check, use the released package and a local or pinned source. Inspect the loaded plugin manifest before allowing hooks or scripts to run. A successful import or manifest parse proves loading only. It does not prove that a hook, command, or external service works.

## Troubleshoot by failure class

- Discovery failure. Check the marketplace source, the package directory name, frontmatter, and generated catalog files.
- Registration failure. Check that the source, ref, and relative repo_path identify the intended package and that the host supports the requested source form.
- Loading failure. Check .plugin/plugin.json, required fields, vendor links, duplicate names, and unsupported manifest fields.
- Skill activation failure. Check SKILL.md frontmatter, trigger wording, referenced paths, and whether the host loads the skill progressively.
- Hook or script failure. Run the command in an isolated workspace, inspect the first diagnostic, verify environment variables and executable permissions, and check that the script does not assume a private path.
- Runtime failure. Separate plugin loading from external service access. Verify endpoints, transport, credentials, and host permissions independently.

Stop at the first failed command when a setup or validation chain is used. Preserve the diagnostic and report what was tested, what was not tested, and which host action remains.
