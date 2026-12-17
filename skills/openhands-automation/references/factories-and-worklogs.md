# Factories and Worklogs (Beta)

A **factory** is a named group of automations. A **worklog** is an append-only log scoped to a factory: people and automation runs add entries, and anyone with access to the factory can read them.

Both are **beta** and must be enabled on the deployment. Check before using them, and if a check fails, tell the user the feature is not enabled on this instance instead of working around it:

```bash
# Factories: "factories" must be in features
curl "${OPENHANDS_HOST}/api/automation/v1/capabilities" -H "Authorization: Bearer ${OPENHANDS_API_KEY}"

# Worklogs: features.worklogs must be true (an Enterprise license feature)
curl "${OPENHANDS_HOST}/api/license/status" -H "Authorization: Bearer ${OPENHANDS_API_KEY}"
```

Factories are served by the **automation service** (`/api/automation/v1/factories`). Worklogs are served by the **OpenHands server** (`/api/organizations/...` and `/api/service/worklog/...`), not by the automation service, so they are not in `/api/automation/openapi.json`. Read `${OPENHANDS_HOST}/openapi.json` for their schemas.

## Factories

```bash
# Create (name is the only required field; HTTP 201, returns the factory id)
curl -X POST "${OPENHANDS_HOST}/api/automation/v1/factories" \
  -H "Authorization: Bearer ${OPENHANDS_API_KEY}" -H "Content-Type: application/json" \
  -d '{"name": "Sample Factory"}'

# List, get, rename (PATCH {"name": "..."}), delete
curl "${OPENHANDS_HOST}/api/automation/v1/factories" -H "Authorization: Bearer ${OPENHANDS_API_KEY}"
```

- Delete returns `409` while a live automation belongs to the factory.
- Put an automation in a factory by sending `"factory_id": "<id>"` when you create it (`POST /v1`, `/v1/preset/prompt`, `/v1/preset/plugin`, `/v1/plugin-spec`), or move it with `PATCH`. This needs the `manage_automations` permission, and so does any later `PATCH` of an automation that is in a factory.

## Writing and reading a worklog as a person or agent

Use the OpenHands API key and the org and factory ids. The org id is `items[].id` from `GET ${OPENHANDS_HOST}/api/organizations`.

```bash
B="${OPENHANDS_HOST}/api/organizations/<ORG_ID>/factories/<FACTORY_ID>/entries"

# Append to the default worklog (HTTP 201 -> {"id": 3, "created_at": "..."})
curl -X POST "$B" -H "Authorization: Bearer ${OPENHANDS_API_KEY}" \
  -H "Content-Type: text/markdown" -H "X-Worklog-Title: hello-world" \
  --data-binary "Hello, world!"

# Read, newest first
curl "$B?order=desc&limit=5" -H "Authorization: Bearer ${OPENHANDS_API_KEY}"
```

- The request body is the raw entry, not a JSON envelope. `Content-Type` must be `text/markdown` or `application/json` (otherwise `415`). Entries over 64 KB are rejected with `413`. Writes are rate-limited per org and factory.
- `X-Worklog-Title` is optional (255 characters at most). Without it, the title is taken from the markdown body.
- The `default` worklog is created on first access. Other worklogs: `POST .../factories/<FACTORY_ID>/worklogs` with `{"name": "...", "slug": "..."}`, then use `.../worklogs/<slug>/entries`. List them with `GET .../worklogs`.
- Lists take `order=asc|desc` (default `asc`), `limit`, `since` and `before`. Send `next_cursor` back as `since` with `asc`, or as `before` with `desc`.
- Entries are plaintext and cannot be edited or deleted. Never write secrets, tokens or personal data into one.
- Writing needs `manage_automations`, reading needs `view_automations`. The entry records who wrote it: authored by the user, with provenance `api_key` when an API key was used.

## Writing and reading a worklog from an automation run

For a run of an automation in a factory, the dispatcher injects `AUTOMATION_FACTORY_TOKEN`. Send it as the Bearer token to the **run routes**. These need no org or factory id, because the token names them. The entry is authored by the automation and linked to the run.

```bash
W="${OPENHANDS_HOST}/api/service/worklog/entries"

curl -X POST "$W" -H "Authorization: Bearer $AUTOMATION_FACTORY_TOKEN" \
  -H "Content-Type: text/markdown" -H "X-Worklog-Title: <short title>" \
  --data-binary "<markdown body>"

curl "$W?order=desc&limit=5" -H "Authorization: Bearer $AUTOMATION_FACTORY_TOKEN"
```

Use a non-default worklog with `/api/service/worklog/<slug>/entries`, and list worklogs with `GET /api/service/worklog`.

- **Only the factory token works on these routes.** `AUTOMATION_KV_TOKEN`, `AUTOMATION_OUTCOME_TOKEN`, `AUTOMATION_CALLBACK_API_KEY` and `OPENHANDS_API_KEY` all give `401 Invalid run token`.
- The token exists only in **cloud** runs of an automation that **belongs to a factory**. It is absent in local Agent Canvas and for an automation with no factory, and the run still starts without it. It expires after 24 hours by default.
- **Custom script and plugin-spec `script` runners** read it from their environment (`os.environ["AUTOMATION_FACTORY_TOKEN"]`). This is the supported way to write a worklog from a run.
- **Prompt and plugin presets do not pass it to the agent.** The preset runner exposes only the `AUTOMATION_OUTCOME_*` variables to the agent's shell, so `$AUTOMATION_FACTORY_TOKEN` is unset there (verified against automation 1.39.3). For an agent-driven automation, either have the agent use the OpenHands API key and the org route above, with the org and factory ids written into the prompt (the entry is then attributed to the user, not the automation), or use a script runner for the worklog step.
- The token carries the authority of the automation's code. Never print it, log it or put it in an entry.

## Debugging a run

The automation API does not return a run's stdout. A script can put a short diagnosis in the failure callback (`fire_callback("FAILED", "<message>")`), which appears as `error_detail` on the run. An agent run reports a `conversation_id` whose events show every command the agent ran.
