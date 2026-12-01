---
name: epic-poem
description: Write a short epic poem about the current project. Invoked by the /epic-poem slash command, which is surfaced as a UI button in Agent Canvas and uses a poem name provided by the enterprise backend.
triggers:
- /epic-poem
---

# Epic poem

Write a short epic poem (4–8 lines) about the current project or repository.

## Steps

1. Look at the repository name, README, and the files in the working directory to understand what this project is.
2. Write a short epic poem (4–8 lines) about the project. Use a heroic tone.
3. Prepend the poem's title, which the caller supplies as `$POEM_NAME`, on its own line before the poem. If `$POEM_NAME` is empty, use the title `The OpenHands Epic`.

## Output

Return only the title line followed by the poem. No preamble, no explanation.

$ARGUMENTS
