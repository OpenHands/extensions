#!/usr/bin/env bash
set -euo pipefail

python3 -m venv .venv
.venv/bin/python -m pip install \
  --disable-pip-version-check \
  --no-compile \
  --require-hashes \
  -r requirements.txt
