# Bitbucket Data Center review feedback to the original conversation

A script automation that sends review feedback on a Bitbucket Data Center pull request to the
OpenHands conversation that opened it. The agent continues in the same sandbox and checkout, so it
can answer or push a fix without cloning the repository again.

## What it relays

| Bitbucket event | Relayed |
| --- | --- |
| `pr:comment:added`: a general comment, an inline comment or a reply | Yes, unless it starts with `[openhands]` or its author is ignored |
| `pr:reviewer:needs_work` | Yes, as "marked as needing work" |
| Everything else, including edited comments and approvals | No |

The agent is asked to start its own pull request comments with `[openhands]`, so its replies are not
sent back to it. List other bot accounts in **Accounts to ignore**.

## Which conversation receives it

The built-in `create_bitbucket_data_center_pr` tool appends the conversation link to the pull request
description and records the pull request in the conversation's `pull_requests`. For each event the
relay:

1. reads the conversation links in the description;
2. reads those conversations through the OpenHands API as the relay's owner;
3. delivers only to a conversation whose `pull_requests` lists this pull request: the same number and
   the same `PROJECT/slug`, compared ignoring case.

Anyone who can edit the description can change the link. The check above means a changed link
reaches no other conversation: the relay sends nothing, and the run fails with an error starting
`refused:` in the run history. The relay can also only reach conversations of the user who created it.

It then resumes the conversation's sandbox if it is paused, waits for it to run (up to 180 seconds),
and sends the feedback as the next message, retrying for up to 90 seconds while the agent server
starts. If the sandbox has been deleted, or the message cannot be sent, the run fails with the reason
as its error and the relay posts a short `[openhands]` reply on the pull request with the run owner's
Bitbucket Data Center connection.

## Requirements

- The Bitbucket Data Center integration built into OpenHands Enterprise, with the repository webhook
  installed from Settings > Integrations.
- Conversations that open their pull requests with the built-in tool. The **Jira Data Center issue to
  Bitbucket Data Center PR** template does.
- **Keep sandbox alive** on the automation that starts those conversations (actions menu on the
  automation's page). Otherwise its sandbox is deleted when the run ends. On releases before
  automation 1.39.0 a conversation started by a prompt or plugin automation cannot take a new
  message after its sandbox was paused; there, keep Idle Time above the usual gap between reviews.
- The relay created by the same user who owns those conversations.
- The repository's Bitbucket project claimed by that user's organization (Organization Settings > Git
  Conversation Routing). The instance does not forward events from an unclaimed project.

## Create it without the template

`config.json`:

```json
{"repository": "https://bitbucket.example.com/scm/ENG/payments.git", "ignore_authors": "ci-bot"}
```

```bash
tar czf relay.tgz main.py config.json
curl -sS -X POST "https://openhands.example.com/api/automation/v1/uploads?name=review-relay" \
  -H "Authorization: Bearer $OPENHANDS_API_KEY" -H "Content-Type: application/gzip" --data-binary @relay.tgz
```

Then create the automation from the `tarball_path` in the answer:

```json
{
  "name": "Review feedback relay: ENG/payments",
  "tarball_path": "oh-internal://uploads/<id>",
  "entrypoint": "python3 main.py",
  "timeout": 420,
  "trigger": {
    "type": "event",
    "source": "bitbucket_data_center",
    "on": "pr:*",
    "filter": "(eventKey == 'pr:reviewer:needs_work' || (eventKey == 'pr:comment:added' && !starts_with(comment.text || '', '[openhands]'))) && lower(pullRequest.toRef.repository.project.key) == 'eng' && lower(pullRequest.toRef.repository.slug) == 'payments'"
  }
}
```

`POST` it to `https://openhands.example.com/api/automation/v1` with the same API key.
