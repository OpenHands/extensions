# Automation Skill

Create and manage OpenHands automations - tasks that run in sandboxes on a cron schedule or triggered by webhook events (GitHub, Jira Data Center, Bitbucket Data Center, Azure DevOps, custom services).

## Triggers

This skill is activated by keywords:
- `automation` / `automations`
- `scheduled task`
- `cron job` / `cron schedule`
- `webhook` / `webhooks`
- `event trigger`
- `worklog` / `worklogs` / `automation factory`
- `github event`
- `pull request automation`
- `issue automation`

## Features

- **Plugin-spec automations (preferred for reusable/code-backed and deterministic work)**: Create automations from a plugin in a chosen local or remote git repo, with a manifest that declares its config schema, runtime profiles, entrypoint, and suggested trigger. For deterministic custom code, use `entrypoint.runner: "script"` so the code is packaged as part of the plugin
- **Prompt-based creation**: Create one-off automations from a natural language prompt, for tasks that benefit from agent reasoning
- **Plugin preset automations**: Use plugin presets for prompt-driven plugin runs when no executable plugin-spec contract exists yet
- **Custom scripts**: Use raw tarball uploads only when the user needs full packaging or SDK lifecycle control outside the preferred plugin-spec path (see [references/custom-automation.md](references/custom-automation.md))
- **Agent Canvas setup form**: When the `automation_form_update` tool is available (an Agent Canvas automation setup session), the agent fills the setup form instead of creating automations through the API, and the user saves, tests or creates the automation from the form
- **Event-triggered automations**: Trigger on events from the built-in sources a deployment delivers (`github`, `jira_dc`, `bitbucket_data_center`, `azure_devops`), as listed by `/api/automation/v1/capabilities`
- **Custom webhooks**: Register webhooks for services without a built-in source (Stripe, Slack, Linear, etc.)
- **JMESPath filters**: Match events based on payload content (labels, mentions, repos)
- **Automation management**: List, update, enable/disable, and delete automations
- **Manual dispatch**: Trigger automation runs on-demand
- **Factories and worklogs (beta)**: Group automations in a factory, and write or read the factory's append-only worklog from a person, an agent or an automation run (see [references/factories-and-worklogs.md](references/factories-and-worklogs.md))

## API Base URL

Use an explicitly provided host first. When a local Agent Canvas automation server is running and no host is provided, use `http://localhost:8001/api/automation/v1`. Otherwise use the cloud default: `https://app.all-hands.dev/api/automation/v1`.

## Quick Start

Prefer plugin-spec automations for reusable, code-backed, or deterministic work. Before creating one, ask which local git repo or remote git repo should be used as the plugin source; if the user wants a local source and no repo exists yet, help initialize and commit one first. For a deterministic task that needs no LLM, package the custom code in the plugin and set `entrypoint.runner` to `"script"`. The examples below use the prompt preset, which still suits one-off tasks that need reasoning or judgment.

### Cron-Triggered Automation

```bash
curl -X POST "https://app.all-hands.dev/api/automation/v1/preset/prompt" \
  -H "Authorization: Bearer ${OPENHANDS_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Daily Report",
    "prompt": "Generate a daily status report and save it to the workspace",
    "trigger": {"type": "cron", "schedule": "0 9 * * 1-5", "timezone": "UTC"}
  }'
```

### Event-Triggered Automation (GitHub)

Respond to @openhands mentions in issue comments:

```bash
curl -X POST "https://app.all-hands.dev/api/automation/v1/preset/prompt" \
  -H "Authorization: Bearer ${OPENHANDS_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Mention Responder",
    "prompt": "Analyze the issue context and respond helpfully",
    "trigger": {
      "type": "event",
      "source": "github",
      "on": "issue_comment.created",
      "filter": "icontains(comment.body, '\''@openhands'\'')"
    }
  }'
```

Auto-review PRs with the "openhands" label:

```bash
curl -X POST "https://app.all-hands.dev/api/automation/v1/preset/prompt" \
  -H "Authorization: Bearer ${OPENHANDS_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Auto Review PRs",
    "prompt": "Review this PR for code quality and best practices",
    "trigger": {
      "type": "event",
      "source": "github",
      "on": "pull_request.labeled",
      "filter": "contains(pull_request.labels[].name, '\''openhands'\'')"
    }
  }'
```

For preset and plugin-spec automations, the service handles SDK/runtime wiring, tarball packaging, upload, and automation creation automatically.

## See Also

- [SKILL.md](SKILL.md) — Full API reference, agent behavior rules, event keys, filters, and examples
- [references/custom-automation.md](references/custom-automation.md) — Reference for raw custom automations with user-provided scripts when plugin spec is not the right packaging path
