# Product Design Harness

Product Design Harness is an opt-in skill for reviewing a product direction, feature, workflow, experiment, launch, or investment decision before execution.

It uses the bundled UX3 resources to review User, Evidence, and Business flows. The skill returns a structured decision, a bounded next action, and explicit execution boundaries. Its JSON Schema validators run locally from the skill directory.

## Use

Read SKILL.md for the loading order and review modes. The canonical validators are:

- resources/scripts/check_review.py
- resources/scripts/check_override.py

The examples and schemas under resources/ are part of the skill and are intended to be used without network access. The validators require Python and the jsonschema package.

This skill is opt-in and does not register a hook, tool, MCP server, or global agent context.

## Source and license

Imported from cis2042/ux3-product-design-harness at commit 48965c6b501f61ebbb8130c9c2e4f9af08922b9f. The original MIT license is preserved in LICENSE.
