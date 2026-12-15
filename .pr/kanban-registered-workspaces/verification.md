# Kanban Manager: directly registered workspaces

Issue of record: OpenHands/OpenHands#20401.
Fix: `fitzss/extensions` `f720e79754a6612e507f3672e4f213ebb7cdd72f`, `apps/kanban-manager/`.
Compared with the released app: `OpenHands/extensions` `76c7aa6fdc45bbc6e8e4f93a38370886f44d690b` (main when the branch was cut).

## Automated checks

- `npm ci --ignore-scripts` and `npm run check` on unmodified main: 42 passed, 2 skipped (the live automation tests, without a session key).
- New tests with `store.js` unchanged: 43 passed, 3 failed, 2 skipped, exit 1. The registry-only test fails with the empty picker (`+ []` against the three registered workspaces), the dedupe test with the directory name and a missing registered entry, the onboarded test with the missing "available" entry. The `/api/workspaces` failure test pins today's fallback and passes before and after.
- With the fix: 46 passed, 0 failed, 2 skipped, exit 0. `extension.js` is rebuilt, `git diff --exit-code -- apps/kanban-manager/extension.js` stays clean after another build, `node skills/canvas-extension-api/scripts/validate-extension.mjs apps/kanban-manager` passes, and `tests/test_apps_catalog.py` passes (2).

## Real Canvas walkthrough

Unmodified Agent Canvas `245b7a15933d0b8d8b25321ecdff76d79d989e32` (1.49.0), launched with `control-openhands launch --new` from `.agents/skills/verify-openhands`: isolated private HOME, Agent Server and SDK 1.66.0, Playwright Chromium 159 headless. `doctor` passed before driving. No request mocks or interception, no model key; first-run setup skipped with telemetry off.

1. Arrange a disposable git repo `qa-kanban` and register it with `POST /api/workspaces`. `GET /api/workspaces` returns it with `"workspaceParents": []`.
2. Released app: Apps > Add app with `https://github.com/OpenHands/extensions/tree/76c7aa6fdc45bbc6e8e4f93a38370886f44d690b/apps/kanban-manager`. The card's Ref is that commit. Enable through the trust confirmation, reload `/extensions/kanban-manager/board`: the picker offers only "Choose a workspace". The issue reproduces.
3. Uninstall it from its card. Add app with `https://github.com/fitzss/extensions/tree/f720e79754a6612e507f3672e4f213ebb7cdd72f/apps/kanban-manager`; Ref `f720e79...`; enable; reload the board: the picker offers `qa-kanban` under "available" (`after-picker.png`).
4. Choose it: the route becomes `/extensions/kanban-manager/board/qa-kanban`, the board opens, the picker lists it under "active" only, and `index.json` holds it (`after-onboarded.png`).
5. Register a second folder `qa-notes` as "QA notes (registered)" and add their common directory as a workspace parent (its subdirectories: `qa-kanban`, `qa-notes`). Reload: "active" `qa-kanban` once and "available" "QA notes (registered)" once, not `qa-notes` (`after-merged-picker.png`).
6. Make the Agent Server fail `GET /api/workspaces` with its own answer for an unreadable registry file (409 "Workspaces file is corrupted"; the file was restored right after). Reload: the board opens with the onboarded `qa-kanban`, the picker has no "available" group, the setup screen stays hidden, and there are no page errors. Once restored, "QA notes (registered)" is offered again.
7. Upgrade: uninstall, install the released app again (it lists `qa-notes` under its directory name, ignoring the registry), onboard `qa-notes` and create a ticket. Take the sha256 of every file under `.openhands/vibe-manager/` (`index.json` and one `ticket.json`). Uninstall, install the fix, reload: the same board with its ticket, both workspaces under "active", and both files byte-for-byte unchanged (`after-upgrade.png`).

The "before" picture (`before-picker.png`) was retaken on a second fresh run with the same arrangement as steps 1 and 2: one registered workspace, no parent, the released app.

Picker pictures: a headless screenshot cannot capture a native `<select>` pop-up, so in `before-picker.png`, `after-picker.png` and `after-merged-picker.png` the same element is shown as a list box (its `size` attribute set in the page, which was reloaded right after); the `*-closeup.png` files crop the picker out of those three. The option lists were also read from the DOM at every step.

Errors seen: 404s on `index.json` until the first workspace was onboarded (the store reads it with a fallback), the 409s of step 6, and one board poll answered 502 "socket hang up" by the ingress between steps 5 and 6 (the Agent Server logged no request; the next poll succeeded). The reloads closing steps 5 and 7 logged no app errors.

## Limits

Manager runs, worker dispatch, Cloud backends and the canvas-apps rewrite were not exercised. Start manager was never clicked and no model was used. Both runs were stopped and their ports closed.
