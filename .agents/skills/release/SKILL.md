---
name: release-asis
description: Prepare an Asis release for yk11-1/asis by drafting release notes, bumping the version, building the standalone binary, running sandboxed Planner checks, and creating a local version tag.
---

# Release Asis

## Release notes and version

1. Use the last Asis release tag reachable from the release branch as the baseline for `git log`. For the first Asis release, use the agreed starting commit. Draft notes for user-visible changes, fixes, and upgrade instructions. Credit contributors from the commits and linked pull requests.
2. Set the agreed version in the root `package.json` and the Asis plugin manifest at `apps/hook/.claude-plugin/plugin.json`. Update version fields in the lockfile when they track changed manifests. Use the root version as the compiled CLI version.

## Build the local binary

Build the review app before the hook so the hook embeds the review page from this checkout. Compile to a temporary directory for verification.

```bash
version=$(bun -p 'require("./package.json").version')
release_dir=$(mktemp -d)
bun scripts/require-bun.ts &&
  bun run --cwd apps/review build &&
  bun run build:hook &&
  bun build apps/hook/server/index.ts --compile --no-compile-autoload-bunfig \
    --define "__CLI_VERSION__=\"$version\"" --outfile "$release_dir/asis" &&
  test "$("$release_dir/asis" --version)" = "asis $version" &&
  bun scripts/check-bun-runtime-trust.ts "$release_dir/asis"
```

## Sandbox checks

Run the repository checks for the release diff. Run the Planner server and UI suites separately so DOM globals stay out of the server suite.

```bash
bun test packages/server/planner/ packages/editor/hooks/useAsisPlanner.test.ts &&
  DOM_TESTS=1 bun test packages/editor/components/asis-v2/ &&
  bun run scripts/planner-block1-canary.ts &&
  bun run scripts/planner-block2-ui-canary.ts
```

The canaries start loopback servers on ephemeral ports in scratch data
directories. Block 1 checks the SHA-256 of the source README against stored and
served bytes before and after restart, then verifies scratch cleanup. Block 2
checks the built Planner page and its assets along with the gate API.

## Tag locally

Once the checks pass, commit the release version, verify the commit and create
the annotated tag on it with `git tag -a "v$version" -m "Asis $version"`.
Report the tag, commit SHA, binary path, and check results. Publishing requires
a separate instruction.
