# Asis

Local-first visual plan review, code review, and annotation workspace for AI coding agents.

## What makes Asis different

- **Unified Planner (`/planner`):** Review plans across repositories and linked Git worktrees in one browser tab over a persistent loopback daemon, with a repository-grouped workspace switcher and shared single-origin SSE transport.
- **Asynchronous approvals & concurrency guards:** Approve or request revisions without a 6-minute hook timeout loss. Concurrent updates are protected by HTTP `409` guards (`gate_superseded`, `version_conflict`, `gate_closed`).
- **Live repository notes:** Persist per-repository concept notes (`asis notes list|add`) synced across clients over SSE (`concept_notes.updated`) with 3-way merge on concurrent edits.
- **Interactive inline HTML/SVG widgets:** Render sandboxed HTML/SVG widgets inside Markdown with live semantic theme tokens and in-place annotation, paired with a compact Chapter Scrubber and pinned Plan Timeline.
- **High-contrast reading tools & draft persistence:** Switch between `Annotate`, `Cursor`, and `Highlight`, capture local study marks, answer `:::question` blocks, and keep round-scoped drafts across reloads.
- **Local-first privacy:** Zero telemetry, no external upload defaults, offline single-file Guided Review HTML export, and the Papel Puro high-contrast monochrome default theme.

## Quick start (from source)

Requires [Bun](https://bun.sh/). Build the UI bundle before the hook server, then compile the standalone CLI:

```sh
bun install
bun run build
bun build apps/hook/server/index.ts --compile --no-compile-autoload-bunfig \
  --define '__CLI_VERSION__="0.1.0"' --outfile ./dist/asis
```

Run plan annotation, diff review, Unified Planner inbox, or repository notes:

```sh
# Open a plan in the Unified Planner and wait for approval or feedback JSON
./dist/asis annotate path/to/plan.md --gate --json

# Review working-tree or branch diffs in the browser
./dist/asis review

# Start or open the persistent Inbox and Unified Planner listener
./dist/asis inbox

# List or add repository-scoped concept notes
./dist/asis notes list
./dist/asis notes add --title "Auth flow" --body "Tokens stay local."
```

## Configuration

| Variable | Purpose |
| --- | --- |
| `ASIS_DATA_DIR` | Directory for plans, rounds, history, and configuration (`asis data-dir` prints the resolved path) |
| `ASIS_BROWSER` | Browser executable used when opening review and planner sessions |
| `ASIS_PORT` | Port for standalone review and annotation sessions |
| `ASIS_PLANNER_PORT` | Preferred loopback port for the shared Inbox and Unified Planner listener (defaults to `19480`) |

See [Custom Reviews](docs/custom-reviews.md) for skill-based code reviews and [Vim Controls](docs/vim-controls.md) for keyboard navigation.

## Development & tests

Build order is `build:review` before `build:hook` (`bun run build` runs both). Run typechecks and sandboxed tests so test runs never touch your real home directory or live Inbox:

```sh
bun run typecheck
bun run test:sandbox packages/server/planner/router.test.ts
```

For the live repository roadmap and architecture chronicle, see [`.asis/TREE.md`](.asis/TREE.md).

## Repository structure

| Directory | Contents |
| --- | --- |
| `apps/` (5) | `guides-show` (offline viewer), `hook` (CLI & hook server), `inbox`, `review`, `skills` |
| `packages/` (12) | `ai`, `core`, `editor`, `guide-viewer`, `inbox`, `review-editor`, `server`, `shared`, `system`, `t3-code`, `ui`, `vendor-pierre-layouts` |

## License

Licensed under the [Apache License 2.0](LICENSE-APACHE). See [NOTICE](NOTICE) for third-party and upstream attributions.
