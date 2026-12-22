# LintLang instruction review

Enable **LintLang instruction review** in the OpenHands Skills catalog, then name one instruction file in your request. For example, ask “Run a LintLang review of `.agents/skills/release/SKILL.md`.” The review returns a structural verdict and any rule codes, severities, and available line numbers. It leaves the file as-is.

Use a local OpenHands workspace with a POSIX shell and Python 3.10 or newer. Install the official LintLang 0.9.0 CLI in a dedicated Python environment and put its bin directory on the terminal PATH before requesting a review. LintLang is an Apache-2.0 project by Hermes Labs. The CLI and source are pinned to [LintLang 0.9.0 on PyPI](https://pypi.org/project/lintlang/0.9.0/) and the corresponding [v0.9.0 source release](https://github.com/hermes-labs-ai/lintlang/releases/tag/v0.9.0).

For example, install with `uv tool install lintlang==0.9.0` in your own shell. Check that `lintlang --version` prints `lintlang 0.9.0` in the workspace terminal.

The scan uses local static analysis and needs no credentials, model calls, or network access. Its terminal output contains only the verdict, number of lines inspected, and finding codes, severities, and line numbers. An incomplete review has no verdict. A completed verdict covers the rules and content the scanner inspected.

OpenHands may pass the summary to the conversation's configured model. OpenHands can also load workspace context, including a root `AGENTS.md`, independently of the scan. See [OpenHands Skills Overview](https://docs.openhands.dev/overview/skills#choose-the-right-mechanism).
