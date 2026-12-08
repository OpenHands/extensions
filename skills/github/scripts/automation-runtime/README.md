# Automation worker runtime dependencies

The GitHub Developer and Reviewer bundles run in the Agent Server workspace,
separate from the Automation service's Python environment. This directory pins
the SDK and tool packages required by those bundle workers.

`pyproject.toml` is the dependency source, `uv.lock` records the complete
resolution, and `requirements.txt` is the hash-pinned file installed by each
bundle's `setup.sh`. Runtime installation uses Python's `venv` and `pip`; it
does not require `uv` in the Agent Server image. The workspace needs Python
3.12 or 3.13 and access to PyPI when a bundle first installs its environment.

Regenerate the lock and export after changing the SDK or tool pins:

```bash
uv lock --project skills/github/scripts/automation-runtime
uv export \
  --project skills/github/scripts/automation-runtime \
  --locked \
  --no-dev \
  --no-emit-project \
  --format requirements.txt \
  --output-file skills/github/scripts/automation-runtime/requirements.txt
```
