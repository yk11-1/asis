# asis

Local-first plan review, code review, and annotation for agent workflows.

## What Asis adds

1. **Unified Planner.** Review plans across repositories and linked Git worktrees in one `/planner` tab. For example, run the Inbox with `ASIS_PLANNER_PORT=45283` to use `http://localhost:45283/planner`.
2. **One active gate per plan.** The Planner rejects stale decisions with HTTP `409`. A newer gate returns `gate_superseded`, an outdated revision returns `version_conflict`, and an already closed gate returns `gate_closed`.
3. **One plan per thread across agent handoffs.** The plan and its rounds live on disk under a stable `planId`. Copy the Checkpoint from the plan and use `asis plan bind <planId>` in the replacement thread to continue after switching accounts or models.
4. **Direct feedback to T3 Code.** Planner can deliver feedback to the bound T3 Code thread. SHA-256 deduplicates identical plan rounds, idempotent feedback requests avoid repeat delivery, and `--applied-feedback <ref>` records which feedback a revision addresses.
5. **Pinned Plan Timeline and Context Tree v2.** The Plan Timeline stays pinned in the Planner. The bottom-up Context Tree uses [`.asis/tree.json`](.asis/tree.json) and [`.asis/TREE.md`](.asis/TREE.md), with zoom anchored to the cursor.
6. **Local-first privacy.** Local plan review and offline export run without external requests. Telemetry and upstream automatic updates are disabled. A Guided Review exports as one self-contained HTML file.
7. **Papel Puro and Iconoir.** The default theme is high-contrast and monochrome. Planner controls use Iconoir throughout, with zero emoji in the interface chrome.
8. **Isolated installation and ownership.** The Asis installer keeps its state under `~/.local/share/asis`, records owned artifacts in an installation manifest, and generates deterministic `asis-*` skills for coexistence with other installs.

## Quick usage

```sh
asis annotate path/to/plan.md --gate --json
asis plan bind 'YOUR_PLAN_ID'
asis review
asis inbox
asis generate-asis-skills --out ./asis-skills
```

Replace `YOUR_PLAN_ID` with the ID from the Planner. Pass `--thread <id>` if the CLI cannot detect the current thread.

## Configuration

| Variable | Purpose | Compatibility fallback |
| --- | --- | --- |
| `ASIS_DATA_DIR` | Directory for plans, history, and configuration | `PLANNOTATOR_DATA_DIR` |
| `ASIS_BROWSER` | Browser executable used to open sessions | `PLANNOTATOR_BROWSER` |
| `ASIS_PORT` | Port for standalone review and annotation sessions | `PLANNOTATOR_PORT` |
| `ASIS_PLANNER_PORT` | Preferred port for the shared Inbox and Planner listener. Defaults to `19480` for a fresh listener. | |

## Development and build

From the repository root, use Bun and build review before the hook.

```sh
bun install
bun run --cwd apps/review build && bun run build:hook
bun build apps/hook/server/index.ts --compile --no-compile-autoload-bunfig \
  --define '__CLI_VERSION__="0.29.3"' --outfile ./dist/asis
bun run typecheck
bun run test:sandbox packages/server/planner/router.test.ts
```

## Repository structure

| Directory | Contents |
| --- | --- |
| `apps/` (5) | `guides-show` (offline viewer build), `hook`, `inbox`, `review`, `skills` |
| `packages/` (12) | `ai`, `core`, `editor`, `guide-viewer`, `inbox`, `review-editor`, `server`, `shared`, `system`, `t3-code`, `ui`, `vendor-pierre-layouts` |

## License and attribution

Asis is a fork of Plannotator v0.29.3, dual-licensed under Apache-2.0 OR MIT. See [LICENSE-APACHE](LICENSE-APACHE), [LICENSE-MIT](LICENSE-MIT), and [NOTICE](NOTICE).
