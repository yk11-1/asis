# Asis Claude Code plugin

This directory contains the Claude Code plugin and hook server for [Asis](https://github.com/yk11-1/asis), a local-first workspace for plan review, code review, and annotation.

## Build from source

Install [Bun](https://bun.sh/), then from the repository root build the review UI before the hook and compile the standalone CLI:

```sh
bun install
bun run build
bun build apps/hook/server/index.ts --compile --no-compile-autoload-bunfig \
  --define '__CLI_VERSION__="0.1.0"' --outfile ./dist/asis
```

Put `dist/asis` on your `PATH` to run the `asis` CLI directly:

```sh
asis annotate path/to/plan.md --gate --json
asis review
asis inbox
asis daemon --help
asis notes list
asis notes add --title "Auth flow" --body "Tokens stay local."
```

Use `asis --help` and the relevant subcommand's `--help` for options. `inbox` opens the persistent Inbox and Unified Planner; `daemon` manages its listener.

## Install the Claude Code plugin

In Claude Code, add this source checkout as a local marketplace using its absolute path, then install the plugin:

```text
/plugin marketplace add /absolute/path/to/asis
/plugin install asis@asis
```

> **Note on classic fallback hooks (`hooks/hooks.json`):** The bundled `hooks/hooks.json` still invokes `plannotator` and `plannotator improve-context` for compatibility with legacy Claude Code hook setups. On a clean machine where only `asis` is on `PATH`, those fallback entries will not find `dist/asis`; on a machine where upstream `plannotator` is also installed, they would invoke upstream `plannotator` instead. To route classic hooks to your compiled Asis binary without running two hooks in parallel, choose **one** of these setups:
> 1. **With the plugin installed:** place a local `plannotator` wrapper or symlink pointing to `/absolute/path/to/dist/asis` earlier on your `PATH` than any upstream binary.
> 2. **Without installing the plugin:** configure `PreToolUse` (`EnterPlanMode`) and `PermissionRequest` (`ExitPlanMode`) hooks directly in `~/.claude/settings.json` to call `/absolute/path/to/dist/asis improve-context` and `/absolute/path/to/dist/asis`. Do not add those duplicate entries to `~/.claude/settings.json` while the plugin is also installed, because Claude Code runs both plugin hooks and user-settings hooks.

Restart Claude Code for the hooks to take effect. After updating the checkout and rebuilding the CLI, update the marketplace and plugin in Claude Code with `/plugin marketplace update asis` and `/plugin`, then restart Claude Code.

## Configuration

| Variable | Purpose |
| --- | --- |
| `ASIS_DATA_DIR` | Directory for plans, rounds, history, and configuration; `asis data-dir` prints the resolved path. |
| `ASIS_BROWSER` | Browser executable used for review and planner sessions. |
| `ASIS_PORT` | Port for standalone review and annotation sessions. |
| `ASIS_PLANNER_PORT` | Preferred loopback port for the shared Inbox and Unified Planner listener; defaults to `19480`. |

See the [environment guide](../../docs/agent-guides/environment.md) for further settings and the [root README](../../README.md) for development and testing.
