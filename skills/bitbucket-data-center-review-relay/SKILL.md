---
name: bitbucket-data-center-review-relay
description: This skill should be used when the user asks to "send Bitbucket Data Center review comments back to the conversation that opened the pull request" or "let the agent answer review feedback on its Bitbucket Data Center pull requests".
triggers:
  - /bitbucket-data-center-review-relay:setup
---

# Bitbucket Data Center review feedback to the original conversation

Choose **Bitbucket Data Center review feedback to the original conversation** in Automations > Templates
and pick the repository. It needs the Bitbucket Data Center integration built into OpenHands Enterprise
(Settings > Integrations) and the repository webhook installed from there.

Before creating it, confirm with the user:

1. The conversations that open pull requests use the built-in `create_bitbucket_data_center_pr` tool.
   It adds the conversation link to the description and records the pull request on the conversation.
   The relay ignores a pull request opened any other way. The **Jira Data Center issue to Bitbucket Data
   Center PR** template already asks for the tool.
2. **Keep sandbox alive** is on for the automation that starts those conversations (its actions menu
   on the automation's page). Without it the sandbox is deleted when that run ends and nothing can
   continue there. A paused sandbox is resumed.
3. The relay is created by the **same user** who owns those conversations. It can only see and message
   that user's conversations.
4. The organization that owns the relay has claimed the repository's Bitbucket project under
   Organization Settings > Git Conversation Routing. Events from an unclaimed project are not delivered.
5. The same repository has no other automation that answers review comments, or each comment is
   handled twice.

Without the template (for example on a release whose gallery does not list it), pack
[`scripts/main.py`](scripts/main.py) with a `config.json` and create a script automation as described in
[README.md](README.md).
