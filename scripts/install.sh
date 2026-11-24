#!/bin/bash
set -e

REPO="backnotprop/plannotator"
INSTALL_DIR="$HOME/.local/bin"

# First plannotator release that carries SLSA build-provenance attestations.
# Releases before this tag were cut before release.yml added the
# `actions/attest-build-provenance` step, so `gh attestation verify` will
# fail with "no attestations found" for them regardless of authenticity.
# When provenance verification is enabled (via flag, env var, or
# config.json in the Plannotator data folder), the installer compares the resolved tag
# against this constant and fails fast with a clear message instead of
# downloading a binary, running SHA256, and then hitting a cryptic gh
# failure. Bumped once at the first attested release via the release skill.
MIN_ATTESTED_VERSION="v0.17.2"

# Compare two vMAJOR.MINOR.PATCH tags. Returns 0 (success) if $1 >= $2.
# Uses `sort -V` (version sort) which handles minor/patch width correctly
# unlike plain lexicographic comparison (e.g. v0.9.0 vs v0.10.0).
version_ge() {
    [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n 1)" = "$1" ]
}

# A plain release tag: "v" and three dot-separated runs of ASCII digits,
# nothing else (no suffix, no slash, no query, no whitespace). Used for the
# tag "latest" resolves to, which comes from the network (the API's
# tag_name, or the releases/latest redirect) and goes into download URLs,
# the attestation --source-ref and git clone --branch. Digits are spelled
# out instead of [0-9] so a non-C locale's collation cannot widen the range.
is_release_tag() {
    case "$1" in
        v*) ;;
        *) return 1 ;;
    esac
    _rt_rest="${1#v}"
    case "$_rt_rest" in
        ''|*[!0123456789.]*|.*|*.|*..*) return 1 ;;
        *.*.*.*) return 1 ;;
        *.*.*) return 0 ;;
        *) return 1 ;;
    esac
}

VERSION="latest"
# Tracks whether a version was explicitly set via --version or positional.
# Used to reject mixing --version <tag> with a stray positional token,
# which would otherwise silently overwrite the earlier value and 404.
VERSION_EXPLICIT=0
# Three-layer opt-in for SLSA build-provenance verification.
# Precedence: CLI flag > env var > config.json in the data folder > default (off).
# -1 = flag not set yet (fall through to lower layers); 0 = disable; 1 = enable.
VERIFY_ATTESTATION_FLAG=-1
# Three-layer opt-in for the CallDiff call-flow runtime (large on-disk
# footprint, default off). The normal path installs it in-app from the review
# UI; this flag exists for scripted installs.
# Precedence: --with-call-flow > PLANNOTATOR_INSTALL_CALLDIFF > config.json
# installCallFlow > default (off).
WITH_CALL_FLOW_FLAG=-1
# T3 support is installed only by an explicit flag, never by the plugin,
# environment auto-detection, config.json or the guided-install wizard.
T3_HOOK_FLAG=-1
# Explicit opt-in to register Asis's Codex Stop hook when an active Plannotator
# Stop hook already exists in ~/.codex/hooks.json.
CODEX_HOOK_FLAG=0
# Guided-install answers. Precedence: CLI flags > wizard (terminal, first run
# or --reconfigure) > saved prefs from a previous run > defaults (no extras,
# nothing model-invocable). Empty string = not set by a flag.
EXTRAS_FLAG=""
MODEL_INVOCABLE_FLAG=""
NON_INTERACTIVE=0
RECONFIGURE=0
# Binary-only mode. Installs just the plannotator binary (to $INSTALL_DIR) and
# no persistent state elsewhere — no CallDiff or agent-terminal runtime, no
# skills, hooks, slash commands, or per-agent config (Claude, Codex, OpenCode,
# Gemini, Kiro, Vibe, Qwen Code). Set by --minimal (1) / --no-minimal (0); -1 =
# neither flag given (fall through to the PLANNOTATOR_MINIMAL env var). Resolved
# after arg parsing so a flag overrides the env var in either direction.
MINIMAL_FLAG=-1
# Per-agent integration opt-outs (#1178). Skip means do-not-write: when a
# skipped agent is detected, the installer reports "detected, skipped" and
# writes nothing to that agent's home; it never removes an integration a
# previous install already wired. 1 = flag passed. Resolution (flag > env >
# config skipInstall.<agent> > default off) happens after _config_dir is known.
SKIP_CODEX_FLAG=0
SKIP_GEMINI_FLAG=0
SKIP_KIRO_FLAG=0
SKIP_VIBE_FLAG=0
SKIP_OPENCODE_FLAG=0
SKIP_QWEN_FLAG=0
# Same shape, but scoped to the skills/slash-command sparse checkout rather
# than one agent's home: --skip-skills turns the whole fetch into a no-op for
# every scope it writes (Claude, ~/.agents, OpenCode, Gemini, Kiro), including
# the extras and the skill-scope cleanup sweeps. Needed by any environment that
# cannot reach github.com for the tag being installed — the release smoke test
# installs a synthetic v9.9.9 whose tag has no GitHub counterpart.
SKIP_SKILLS_FLAG=0
# Claude Code plugin update opt-out. Not an agent home: when the claude CLI is
# on PATH and plannotator@plannotator is already installed, the installer runs
# `claude plugin marketplace update plannotator` and `claude plugin update
# plannotator@plannotator --scope user` (Claude Code does not auto-update GitHub
# marketplaces). --skip-claude-plugin turns that off. Same three layers.
SKIP_CLAUDE_PLUGIN_FLAG=0

usage() {
    cat <<'USAGE'
Usage: install.sh [--version <tag>] [--verify-attestation | --skip-attestation]
                  [--extras | --no-extras] [--model-invocable <list>|none]
                  [--minimal | --no-minimal] [--codex-hook] [--skip-codex] [--skip-gemini]
                  [--skip-kiro] [--skip-vibe] [--skip-opencode] [--skip-skills]
                  [--skip-qwen] [--with-t3 | --without-t3]
                  [--skip-claude-plugin] [--non-interactive] [--reconfigure] [--help]
       install.sh <tag>

Options:
  --version <tag>        Install a specific version (e.g. vX.Y.Z or X.Y.Z;
                         see https://github.com/backnotprop/plannotator/releases).
                         Defaults to the latest GitHub release.
  --verify-attestation   Require SLSA build-provenance verification via
                         `gh attestation verify`. Fails the install if gh is
                         not available or the check does not pass.
  --skip-attestation     Force-skip provenance verification even if enabled
                         via env var or config.json in your Plannotator
                         data folder (`plannotator data-dir`).
  --with-call-flow       Also install the optional pruned CallDiff core
                         (about 5 MB on macOS arm64, needs Node.js 22.18+).
                         By default it is NOT installed; the review UI offers
                         a one-click install when Call flow is enabled. Also
                         enabled by PLANNOTATOR_INSTALL_CALLDIFF=1 or
                         { "installCallFlow": true } in config.json.
  --extras               Install the extra skills (compound, setup-goal,
                         visual-explainer) via `npx skills add` without asking.
  --with-t3              Install the optional T3 Code Claude Bash hook into
                         ${CLAUDE_CONFIG_DIR:-~/.claude}/settings.json.
                         Off by default. Authorize T3 separately with
                         plannotator t3 login --url <T3 MCP URL>.
  --without-t3           Remove only the T3 Code hook from that Claude profile.
                         Preserves other hooks, settings and T3 credentials.
                         Both T3 flags are skipped by --minimal.
  --no-extras            Skip the extras without asking.
  --model-invocable <l>  Comma-separated skill names to make model-invocable
                         (e.g. plannotator-review,plannotator-compound), or
                         "none". Skills are user-invoked-only by default.
  --minimal              Install only the plannotator binary (aliased
                         --binary-only). Skips the CallDiff runtime, the
                         agent-terminal runtime, and every per-agent
                         integration (skills, hooks, slash commands, and config
                         for Claude, Codex, OpenCode, Gemini, Kiro, and Vibe). No
                         persistent state is written outside $HOME/.local/bin
                         (a temp download file is still used and removed). Also
                         enabled by exporting PLANNOTATOR_MINIMAL=1.
  --no-minimal           Force a full install even when PLANNOTATOR_MINIMAL is
                         set in the environment.
  --codex-hook           Register Asis's Codex Stop hook even when an active
                         Plannotator Stop hook already exists in ~/.codex/hooks.json
                         (preserves the existing Plannotator hook and order).
  --skip-codex           Do not write the Codex integration (hooks.json /
                         config.toml under CODEX_HOME) even when Codex is
                         detected. Never removes an existing integration.
                         Also enabled by PLANNOTATOR_SKIP_CODEX_INSTALL=1 or
                         { "skipInstall": { "codex": true } } in
                         config.json in your Plannotator data folder
                         (`plannotator data-dir`) (flag > env var > config).
  --skip-gemini          Same opt-out for the Gemini CLI integration
                         (~/.gemini policy, settings hook, commands). Env var:
                         PLANNOTATOR_SKIP_GEMINI_INSTALL; config key:
                         skipInstall.gemini.
  --skip-kiro            Same opt-out for the Kiro CLI integration
                         (~/.kiro skills and agent). Env var:
                         PLANNOTATOR_SKIP_KIRO_INSTALL; config key:
                         skipInstall.kiro.
  --skip-vibe            Same opt-out for the Mistral Vibe integration
                         (the managed hooks.toml block and the skills under
                         VIBE_HOME). Env var:
                         PLANNOTATOR_SKIP_VIBE_INSTALL; config key:
                         skipInstall.vibe.
  --skip-opencode        Do not write the OpenCode integration (command stubs
                         under ~/.config/opencode/commands and the OpenCode
                         plugin cache clear). OpenCode has no detection leg,
                         so this is a plain do-not-write switch. Env var:
                         PLANNOTATOR_SKIP_OPENCODE_INSTALL; config key:
                         skipInstall.opencode.
  --skip-qwen            Same opt-out for the Qwen Code integration (the
                         plannotator extension installed with `qwen extensions
                         install`, and the skills under ${QWEN_HOME:-~/.qwen}).
                         Env var: PLANNOTATOR_SKIP_QWEN_INSTALL; config key:
                         skipInstall.qwen.
  --skip-skills          Do not fetch or write the /plannotator-* skills and
                         slash commands (the sparse checkout that feeds Claude
                         Code, ~/.agents, OpenCode, Gemini, Kiro, Vibe, and the
                         Qwen Code extension), the extras, or the skill-scope
                         cleanup sweeps. Nothing
                         already installed is removed. The binary, hooks, and
                         per-agent config still install. Use it where
                         github.com cannot serve the tag being installed. Env
                         var: PLANNOTATOR_SKIP_SKILLS_INSTALL; config key:
                         skipInstall.skills.
  --skip-claude-plugin   Do not update an installed Claude Code plugin. By
                         default, when the claude CLI is on PATH and the
                         plannotator@plannotator plugin is installed, the
                         installer runs `claude plugin marketplace update
                         plannotator` and `claude plugin update
                         plannotator@plannotator --scope user`. It never
                         installs the plugin, and skips a --version pin. Env
                         var: PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE;
                         config key: skipInstall.claudePlugin.
  --non-interactive      Never prompt, even in a terminal. Uses flags, then
                         saved answers from a previous run, then the defaults
                         (no extras, nothing model-invocable).
  --reconfigure          Re-open the guided questions even if answers were
                         saved by a previous run.
  -h, --help             Show this help and exit.

Guided install: when run in a terminal for the first time (or with
--reconfigure), the installer asks whether to install the extra skills and
whether any skills should be callable by the model. Answers are saved to
<data dir>/install-prefs and
reused silently on re-runs. Piped/CI runs (no terminal) never prompt and
keep the defaults.

Provenance verification is off by default. Enable it by any of:
  - passing --verify-attestation
  - exporting PLANNOTATOR_VERIFY_ATTESTATION=1
  - setting { "verifyAttestation": true } in config.json in your Plannotator data folder (`plannotator data-dir`)
When enabled, the attestation bundle is fetched from GitHub's public
attestations API and verified with `gh attestation verify --bundle`, so no
gh login is required. The credential-free path needs one JSON tool on PATH
(node, python3, or jq) to extract the bundle; without one, and whenever the
public bundle fetch or bundle verification does not complete, gh's
authenticated fetch runs as the fallback.

The optional annotate agent terminal runtime is installed after Plannotator
itself. Skip it by exporting PLANNOTATOR_SKIP_AGENT_TERMINAL_INSTALL=1. If
Node/npm is unavailable, Plannotator still installs and annotate mode works
without the integrated terminal.

Examples:
  curl -fsSL https://plannotator.ai/install.sh | bash
  curl -fsSL https://plannotator.ai/install.sh | bash -s -- --version vX.Y.Z
  curl -fsSL https://plannotator.ai/install.sh | bash -s -- --no-extras --model-invocable none
  bash install.sh vX.Y.Z
USAGE
}

while [ $# -gt 0 ]; do
    case "$1" in
        --version)
            if [ -z "${2:-}" ]; then
                echo "--version requires an argument" >&2
                usage >&2
                exit 1
            fi
            case "$2" in
                -*)
                    echo "--version requires a tag value, got flag: $2" >&2
                    usage >&2
                    exit 1
                    ;;
            esac
            VERSION="$2"
            VERSION_EXPLICIT=1
            shift 2
            ;;
        --version=*)
            value="${1#--version=}"
            if [ -z "$value" ]; then
                echo "--version requires an argument" >&2
                usage >&2
                exit 1
            fi
            case "$value" in
                -*)
                    echo "--version requires a tag value, got flag: $value" >&2
                    usage >&2
                    exit 1
                    ;;
            esac
            VERSION="$value"
            VERSION_EXPLICIT=1
            shift
            ;;
        --verify-attestation)
            if [ "$VERIFY_ATTESTATION_FLAG" = "0" ]; then
                echo "--verify-attestation and --skip-attestation are mutually exclusive" >&2
                usage >&2
                exit 1
            fi
            VERIFY_ATTESTATION_FLAG=1
            shift
            ;;
        --with-call-flow)
            WITH_CALL_FLOW_FLAG=1
            shift
            ;;
        --skip-attestation)
            if [ "$VERIFY_ATTESTATION_FLAG" = "1" ]; then
                echo "--skip-attestation and --verify-attestation are mutually exclusive" >&2
                usage >&2
                exit 1
            fi
            VERIFY_ATTESTATION_FLAG=0
            shift
            ;;
        --extras)
            EXTRAS_FLAG="yes"
            shift
            ;;
        --no-extras)
            EXTRAS_FLAG="no"
            shift
            ;;
        --model-invocable)
            if [ -z "${2:-}" ]; then
                echo "--model-invocable requires a comma-separated skill list or 'none'" >&2
                usage >&2
                exit 1
            fi
            MODEL_INVOCABLE_FLAG="$2"
            shift 2
            ;;
        --model-invocable=*)
            MODEL_INVOCABLE_FLAG="${1#--model-invocable=}"
            if [ -z "$MODEL_INVOCABLE_FLAG" ]; then
                echo "--model-invocable requires a comma-separated skill list or 'none'" >&2
                usage >&2
                exit 1
            fi
            shift
            ;;
        --non-interactive|--yes)
            NON_INTERACTIVE=1
            shift
            ;;
        --reconfigure)
            RECONFIGURE=1
            shift
            ;;
        --minimal|--binary-only)
            if [ "$MINIMAL_FLAG" = "0" ]; then
                echo "--minimal and --no-minimal are mutually exclusive" >&2
                usage >&2
                exit 1
            fi
            MINIMAL_FLAG=1
            shift
            ;;
        --no-minimal)
            if [ "$MINIMAL_FLAG" = "1" ]; then
                echo "--no-minimal and --minimal are mutually exclusive" >&2
                usage >&2
                exit 1
            fi
            MINIMAL_FLAG=0
            shift
            ;;
        --with-t3|--without-t3)
            _t3_value=1
            [ "$1" = "--without-t3" ] && _t3_value=0
            if [ "$T3_HOOK_FLAG" -ne -1 ] && [ "$T3_HOOK_FLAG" -ne "$_t3_value" ]; then
                echo "--with-t3 and --without-t3 are mutually exclusive" >&2
                exit 1
            fi
            T3_HOOK_FLAG="$_t3_value"
            shift
            ;;
        --codex-hook)
            CODEX_HOOK_FLAG=1
            shift
            ;;
        --skip-codex)
            SKIP_CODEX_FLAG=1
            shift
            ;;
        --skip-gemini)
            SKIP_GEMINI_FLAG=1
            shift
            ;;
        --skip-kiro)
            SKIP_KIRO_FLAG=1
            shift
            ;;
        --skip-vibe)
            SKIP_VIBE_FLAG=1
            shift
            ;;
        --skip-opencode)
            SKIP_OPENCODE_FLAG=1
            shift
            ;;
        --skip-qwen)
            SKIP_QWEN_FLAG=1
            shift
            ;;
        --skip-skills)
            SKIP_SKILLS_FLAG=1
            shift
            ;;
        --skip-claude-plugin)
            SKIP_CLAUDE_PLUGIN_FLAG=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        -*)
            echo "Unknown option: $1" >&2
            usage >&2
            exit 1
            ;;
        *)
            # Positional form: install.sh vX.Y.Z (matches install.cmd interface).
            # Reject if --version was already passed — silent overwrite is worse
            # than a clean usage error.
            if [ "$VERSION_EXPLICIT" -eq 1 ]; then
                echo "Unexpected positional argument: $1 (version already set)" >&2
                usage >&2
                exit 1
            fi
            VERSION="$1"
            VERSION_EXPLICIT=1
            shift
            ;;
    esac
done

# Resolve binary-only mode. Precedence: --minimal / --no-minimal flag >
# PLANNOTATOR_MINIMAL env var > default (off). The env var lets `curl ... | bash`
# runs opt in without a flag, matching how PLANNOTATOR_SKIP_SKILLS_INSTALL et al.
# work; --no-minimal lets a flag override an env var that enables it.
minimal=0
case "${PLANNOTATOR_MINIMAL:-}" in
    1|true|yes|TRUE|YES|True|Yes) minimal=1 ;;
esac
if [ "$MINIMAL_FLAG" -ne -1 ]; then
    minimal="$MINIMAL_FLAG"
fi

case "$(uname -s)" in
    Darwin) os="darwin" ;;
    Linux)  os="linux" ;;
    *)      echo "Unsupported OS. For Windows, run: irm https://plannotator.ai/install.ps1 | iex" >&2; exit 1 ;;
esac

case "$(uname -m)" in
    x86_64|amd64)   arch="x64" ;;
    arm64|aarch64)  arch="arm64" ;;
    *)              echo "Unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac

platform="${os}-${arch}"
binary_name="asis-${platform}"
local_artifacts_dir="${ASIS_RELEASE_ARTIFACTS_DIR:-}"

# Clean up old Windows install locations (for users running bash on Windows)
# Never touch upstream plannotator binaries.
if [ -n "$USERPROFILE" ]; then
    rm -f "$USERPROFILE/.local/bin/asis.exe" 2>/dev/null || true
    rm -f "$LOCALAPPDATA/asis/asis.exe" 2>/dev/null || true
    echo "Cleaned up old Windows asis install locations"
fi

if [ -n "$local_artifacts_dir" ]; then
    if [ "$VERSION" = "latest" ]; then
        if [ -f "$local_artifacts_dir/latest" ]; then
            latest_tag=$(tr -d ' \t\r\n' < "$local_artifacts_dir/latest")
        else
            latest_tag="v0.0.0-local"
        fi
    else
        case "$VERSION" in
            v*) latest_tag="$VERSION" ;;
            *)  latest_tag="v$VERSION" ;;
        esac
    fi
elif [ "$VERSION" = "latest" ]; then
    echo "Fetching latest version..."

    # api.github.com caps unauthenticated requests at 60/hour per source IP,
    # which fails installs behind shared egress IPs (NAT/CGNAT/corporate
    # proxies) and during repeated/debug runs within an hour. Attach an
    # Authorization header when a token is available (raises the limit to
    # 5000/hour); when none is found, fall back to anonymous (unchanged
    # behavior). Precedence matches `gh`: GITHUB_TOKEN > GH_TOKEN > gh auth token.
    GH_AUTH_HEADER=()
    if [ -n "${GITHUB_TOKEN:-${GH_TOKEN:-}}" ]; then
        GH_AUTH_HEADER=(-H "Authorization: Bearer ${GITHUB_TOKEN:-${GH_TOKEN}}")
    elif command -v gh >/dev/null 2>&1; then
        # --hostname github.com scopes the fallback to github.com credentials,
        # so a gh setup whose default host is a GitHub Enterprise server never
        # leaks a GHES token to api.github.com. On an ancient gh without the
        # flag, stderr is swallowed and we fall back to anonymous.
        if _gh_token="$(gh auth token --hostname github.com 2>/dev/null)" && [ -n "$_gh_token" ]; then
            GH_AUTH_HEADER=(-H "Authorization: Bearer ${_gh_token}")
        fi
    fi
    # A stale/revoked token (expired GITHUB_TOKEN lingering in CI images,
    # dotfiles, direnv) gets a 401 here and would break an install that
    # works fine anonymously today. Retry anonymously ONLY on HTTP 401:
    # requests carrying invalid credentials count against the anonymous
    # 60/hour per-IP pool, so a blind retry on any failure would double the
    # burn, and network failures gain nothing from a second attempt.
    # Note: no -f here, so a 401 body doesn't abort curl before -w prints
    # the status code. See backnotprop/plannotator#1157.
    _api_url="https://api.github.com/repos/${REPO}/releases/latest"
    _api_body=$(curl -sSL -w '\n%{http_code}' "${GH_AUTH_HEADER[@]}" "$_api_url" 2>/dev/null) || true
    _api_code="${_api_body##*$'\n'}"
    if [ "$_api_code" = "401" ] && [ ${#GH_AUTH_HEADER[@]} -gt 0 ]; then
        _api_body=$(curl -sSL -w '\n%{http_code}' "$_api_url" 2>/dev/null) || true
        _api_code="${_api_body##*$'\n'}"
    fi
    if [ "$_api_code" = "200" ]; then
        # Pull "tag_name" out of the JSON by key, not by line: GitHub can serve
        # the response compact (one line), where a line-based grep+cut picks up
        # the first quoted value on that line ("url") instead (#1655). Only a
        # plain vX.Y.Z-style tag is accepted; anything else counts as a failure.
        latest_tag=$(printf '%s' "$_api_body" | tr -d '\n\r' | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
        is_release_tag "$latest_tag" || latest_tag=""
    else
        latest_tag=""
    fi
    # Drop the local token copies; GITHUB_TOKEN / GH_TOKEN themselves remain
    # in the environment exactly as the user set them.
    unset _gh_token GH_AUTH_HEADER _api_url _api_body _api_code

    # The API failed (anonymous rate limit of 60/hour per IP, a proxy that
    # blocks api.github.com): read the tag from the redirect that
    # github.com/<repo>/releases/latest answers with (.../releases/tag/vX.Y.Z),
    # which is not rate-limited and needs no token or gh.
    if [ -z "$latest_tag" ]; then
        _latest_url=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/${REPO}/releases/latest" 2>/dev/null) || true
        latest_tag="${_latest_url##*/}"
        is_release_tag "$latest_tag" || latest_tag=""
        unset _latest_url
    fi

    if [ -z "$latest_tag" ]; then
        echo "Failed to fetch latest version (check your connection, or pass --version vX.Y.Z)" >&2
        exit 1
    fi
else
    # Normalize: auto-prefix v if missing (matches install.cmd behaviour)
    case "$VERSION" in
        v*) latest_tag="$VERSION" ;;
        *)  latest_tag="v$VERSION" ;;
    esac
fi

echo "Installing asis ${latest_tag}..."

# Resolve SLSA build-provenance verification opt-in BEFORE the download so we
# can fail fast without wasting bandwidth if the requested tag predates
# provenance support. The three layers (config file, env var, CLI flag) are
# all cheap to check — no reason to defer this past the arg parse.
#
# Precedence: CLI flag > env var > config.json in the data folder > default (off).
verify_attestation=0

# Layer 3: config file (lowest precedence of the opt-in sources).
# Crude grep against a flat boolean — PlannotatorConfig has no nested
# verifyAttestation, so false positives are not a concern.
# Resolve the data directory, expanding ~ the same way the runtime does
# (packages/shared/data-dir.ts). Unset: an existing ~/.plannotator (legacy
# default) wins, unless it holds none of Plannotator's data while
# $XDG_DATA_HOME/plannotator does (a stray folder, #2305); otherwise an
# explicitly-set absolute XDG_DATA_HOME places it at
# $XDG_DATA_HOME/plannotator; otherwise ~/.plannotator.
# BEGIN data-dir resolution (tests/data-dir-mirrors.test.ts runs this block)
_holds_plannotator_data() {
    for _marker in history sessions drafts inbox claude-code-mod install-flags.json; do
        [ -e "$1/$_marker" ] && return 0
    done
    return 1
}
_raw_dir="${PLANNOTATOR_DATA_DIR:-}"
case "$_raw_dir" in
    "")
        _config_dir="$HOME/.plannotator"
        _xdg_dir=""
        # Trimmed like the runtime's XDG_DATA_HOME?.trim().
        _xdg_home=$(printf '%s' "${XDG_DATA_HOME:-}" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
        case "$_xdg_home" in
            /*) _xdg_dir="$_xdg_home/plannotator" ;;
        esac
        if [ -e "$_config_dir" ]; then
            if [ -n "$_xdg_dir" ] && [ -e "$_xdg_dir" ] && _holds_plannotator_data "$_xdg_dir" && ! _holds_plannotator_data "$_config_dir"; then
                _config_dir="$_xdg_dir"
            fi
        elif [ -n "$_xdg_dir" ]; then
            _config_dir="$_xdg_dir"
        fi
        ;;
    "~")     _config_dir="$HOME" ;;
    "~/"*)   _config_dir="$HOME/${_raw_dir#\~/}" ;;
    *)       _config_dir="$_raw_dir" ;;
esac
# END data-dir resolution

# Resolve Asis's own state directory outside ~/.plannotator so upstream
# plannotator uninstall (--purge or not) never deletes Asis's ownership manifest,
# journal, prefs, or install flags.
_asis_state_raw="${ASIS_STATE_DIR:-}"
case "$_asis_state_raw" in
    "")
        _xdg_state_home=$(printf '%s' "${XDG_STATE_HOME:-}" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
        case "$_xdg_state_home" in
            /*) _asis_state_dir="$_xdg_state_home/asis" ;;
            *)  _asis_state_dir="$HOME/.local/state/asis" ;;
        esac
        ;;
    "~")   _asis_state_dir="$HOME" ;;
    "~/"*) _asis_state_dir="$HOME/${_asis_state_raw#\~/}" ;;
    *)     _asis_state_dir="$_asis_state_raw" ;;
esac
_asis_manifest_file="$_asis_state_dir/install-manifest.json"
_asis_journal_file="$_asis_state_dir/install-journal.json"
if [ -f "$_config_dir/config.json" ]; then
    if grep -q '"verifyAttestation"[[:space:]]*:[[:space:]]*true' "$_config_dir/config.json" 2>/dev/null; then
        verify_attestation=1
    fi
fi

# Layer 2: env var (overrides config file).
case "${PLANNOTATOR_VERIFY_ATTESTATION:-}" in
    1|true|yes|TRUE|YES|True|Yes) verify_attestation=1 ;;
    0|false|no|FALSE|NO|False|No) verify_attestation=0 ;;
esac

# Layer 1: CLI flag (overrides everything).
if [ "$VERIFY_ATTESTATION_FLAG" -ne -1 ]; then
    verify_attestation="$VERIFY_ATTESTATION_FLAG"
fi

# Resolve the CallDiff call-flow runtime opt-in. Same three-layer shape as
# verifyAttestation: CLI flag > env var > config.json > default (off). The
# config grep targets a flat top-level boolean, matching verifyAttestation.
install_call_flow=0
if [ -f "$_config_dir/config.json" ]; then
    if grep -q '"installCallFlow"[[:space:]]*:[[:space:]]*true' "$_config_dir/config.json" 2>/dev/null; then
        install_call_flow=1
    fi
fi
case "${PLANNOTATOR_INSTALL_CALLDIFF:-}" in
    1|true|yes|TRUE|YES|True|Yes) install_call_flow=1 ;;
    0|false|no|FALSE|NO|False|No) install_call_flow=0 ;;
esac
if [ "$WITH_CALL_FLOW_FLAG" -ne -1 ]; then
    install_call_flow="$WITH_CALL_FLOW_FLAG"
fi

# Resolve the per-agent integration opt-outs (#1178). Same three-layer shape
# as verifyAttestation: CLI flag > env var > config.json > default (off).
# The config layer first extracts JUST the skipInstall object (from the
# first "{" after the "skipInstall" key to its first "}" — the object is a
# flat map of booleans, so the first closing brace ends it) and matches
# per-agent keys only inside that region. This keeps a "codex": true under
# some OTHER key from opting anyone out (M2), works whether the JSON is
# pretty-printed or single-line, and an explicit `"codex": false` inside
# skipInstall is honored as a veto rather than being ignored. Each resolved
# skip remembers its source so the detected-but-skipped report can name
# what the user set.
skip_codex=0
skip_codex_source=""
skip_gemini=0
skip_gemini_source=""
skip_kiro=0
skip_kiro_source=""
skip_vibe=0
skip_vibe_source=""
skip_opencode=0
skip_opencode_source=""
skip_qwen=0
skip_qwen_source=""
# skipInstall.skills is not an agent — it opts out of the skills/slash-command
# checkout for every scope at once — but it shares the same three layers and
# the same key region, so it rides along in the loop below.
skip_skills=0
skip_skills_source=""
# skipInstall.claudePlugin opts out of updating an installed Claude Code plugin.
skip_claude_plugin=0
skip_claude_plugin_source=""
_skip_install_block=""
if [ -f "$_config_dir/config.json" ]; then
    _skip_install_block=$(awk '
        { buf = buf $0 "\n" }
        END {
            # Token check: the key must be followed by optional whitespace,
            # a colon, and the object brace - so a STRING VALUE that merely
            # contains "skipInstall" cannot anchor the extraction. Non-token
            # occurrences are skipped and the scan continues.
            pos = 1
            while (1) {
                i = index(substr(buf, pos), "\"skipInstall\"")
                if (i == 0) exit
                i = pos + i - 1
                rest = substr(buf, i + 13)
                if (match(rest, /^[ \t\r\n]*:[ \t\r\n]*\{/) != 0) {
                    rest = substr(rest, RLENGTH)
                    k = index(rest, "}")
                    if (k == 0) exit
                    print substr(rest, 1, k)
                    exit
                }
                pos = i + 13
            }
        }' "$_config_dir/config.json" 2>/dev/null) || _skip_install_block=""
fi
if [ -n "$_skip_install_block" ]; then
    for _agent in codex gemini kiro vibe opencode qwen skills claudePlugin; do
        if printf '%s' "$_skip_install_block" | grep -q "\"$_agent\"[[:space:]]*:[[:space:]]*false"; then
            continue # explicit false is a veto, never a skip
        fi
        if printf '%s' "$_skip_install_block" | grep -q "\"$_agent\"[[:space:]]*:[[:space:]]*true"; then
            case "$_agent" in
                codex)
                    skip_codex=1
                    skip_codex_source="config skipInstall.codex"
                    ;;
                gemini)
                    skip_gemini=1
                    skip_gemini_source="config skipInstall.gemini"
                    ;;
                kiro)
                    skip_kiro=1
                    skip_kiro_source="config skipInstall.kiro"
                    ;;
                vibe)
                    skip_vibe=1
                    skip_vibe_source="config skipInstall.vibe"
                    ;;
                opencode)
                    skip_opencode=1
                    skip_opencode_source="config skipInstall.opencode"
                    ;;
                qwen)
                    skip_qwen=1
                    skip_qwen_source="config skipInstall.qwen"
                    ;;
                skills)
                    skip_skills=1
                    skip_skills_source="config skipInstall.skills"
                    ;;
                claudePlugin)
                    skip_claude_plugin=1
                    skip_claude_plugin_source="config skipInstall.claudePlugin"
                    ;;
            esac
        fi
    done
    unset _agent
fi
unset _skip_install_block
case "${PLANNOTATOR_SKIP_CODEX_INSTALL:-}" in
    1|true|yes|TRUE|YES|True|Yes)
        skip_codex=1
        skip_codex_source="PLANNOTATOR_SKIP_CODEX_INSTALL"
        ;;
    0|false|no|FALSE|NO|False|No)
        skip_codex=0
        skip_codex_source=""
        ;;
esac
case "${PLANNOTATOR_SKIP_GEMINI_INSTALL:-}" in
    1|true|yes|TRUE|YES|True|Yes)
        skip_gemini=1
        skip_gemini_source="PLANNOTATOR_SKIP_GEMINI_INSTALL"
        ;;
    0|false|no|FALSE|NO|False|No)
        skip_gemini=0
        skip_gemini_source=""
        ;;
esac
case "${PLANNOTATOR_SKIP_KIRO_INSTALL:-}" in
    1|true|yes|TRUE|YES|True|Yes)
        skip_kiro=1
        skip_kiro_source="PLANNOTATOR_SKIP_KIRO_INSTALL"
        ;;
    0|false|no|FALSE|NO|False|No)
        skip_kiro=0
        skip_kiro_source=""
        ;;
esac
case "${PLANNOTATOR_SKIP_VIBE_INSTALL:-}" in
    1|true|yes|TRUE|YES|True|Yes)
        skip_vibe=1
        skip_vibe_source="PLANNOTATOR_SKIP_VIBE_INSTALL"
        ;;
    0|false|no|FALSE|NO|False|No)
        skip_vibe=0
        skip_vibe_source=""
        ;;
esac
case "${PLANNOTATOR_SKIP_OPENCODE_INSTALL:-}" in
    1|true|yes|TRUE|YES|True|Yes)
        skip_opencode=1
        skip_opencode_source="PLANNOTATOR_SKIP_OPENCODE_INSTALL"
        ;;
    0|false|no|FALSE|NO|False|No)
        skip_opencode=0
        skip_opencode_source=""
        ;;
esac
case "${PLANNOTATOR_SKIP_QWEN_INSTALL:-}" in
    1|true|yes|TRUE|YES|True|Yes)
        skip_qwen=1
        skip_qwen_source="PLANNOTATOR_SKIP_QWEN_INSTALL"
        ;;
    0|false|no|FALSE|NO|False|No)
        skip_qwen=0
        skip_qwen_source=""
        ;;
esac
case "${PLANNOTATOR_SKIP_SKILLS_INSTALL:-}" in
    1|true|yes|TRUE|YES|True|Yes)
        skip_skills=1
        skip_skills_source="PLANNOTATOR_SKIP_SKILLS_INSTALL"
        ;;
    0|false|no|FALSE|NO|False|No)
        skip_skills=0
        skip_skills_source=""
        ;;
esac
case "${PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE:-}" in
    1|true|yes|TRUE|YES|True|Yes)
        skip_claude_plugin=1
        skip_claude_plugin_source="PLANNOTATOR_SKIP_CLAUDE_PLUGIN_UPDATE"
        ;;
    0|false|no|FALSE|NO|False|No)
        skip_claude_plugin=0
        skip_claude_plugin_source=""
        ;;
esac
if [ "$SKIP_CODEX_FLAG" -eq 1 ]; then
    skip_codex=1
    skip_codex_source="--skip-codex"
fi
if [ "$SKIP_GEMINI_FLAG" -eq 1 ]; then
    skip_gemini=1
    skip_gemini_source="--skip-gemini"
fi
if [ "$SKIP_KIRO_FLAG" -eq 1 ]; then
    skip_kiro=1
    skip_kiro_source="--skip-kiro"
fi
if [ "$SKIP_VIBE_FLAG" -eq 1 ]; then
    skip_vibe=1
    skip_vibe_source="--skip-vibe"
fi
if [ "$SKIP_OPENCODE_FLAG" -eq 1 ]; then
    skip_opencode=1
    skip_opencode_source="--skip-opencode"
fi
if [ "$SKIP_QWEN_FLAG" -eq 1 ]; then
    skip_qwen=1
    skip_qwen_source="--skip-qwen"
fi
if [ "$SKIP_SKILLS_FLAG" -eq 1 ]; then
    skip_skills=1
    skip_skills_source="--skip-skills"
fi
if [ "$SKIP_CLAUDE_PLUGIN_FLAG" -eq 1 ]; then
    skip_claude_plugin=1
    skip_claude_plugin_source="--skip-claude-plugin"
fi

# Pre-flight: if verification is requested, reject tags older than the first
# attested release before we download anything. This catches both explicit
# `--version <old-tag>` and implicit `latest`-resolves-to-old-tag cases with
# a clean, actionable error — no cryptic `gh: no attestations found` after
# a wasted download.
if [ "$verify_attestation" -eq 1 ]; then
    if ! version_ge "$latest_tag" "$MIN_ATTESTED_VERSION"; then
        echo "Provenance verification was requested, but ${latest_tag} predates" >&2
        echo "plannotator's attestation support. The first release carrying signed" >&2
        echo "build provenance is ${MIN_ATTESTED_VERSION}. Options:" >&2
        echo "  - Pin to ${MIN_ATTESTED_VERSION} or later: --version ${MIN_ATTESTED_VERSION}" >&2
        echo "  - Install without provenance verification: --skip-attestation" >&2
        echo "  - Or unset PLANNOTATOR_VERIFY_ATTESTATION / remove verifyAttestation" >&2
        echo "    from config.json in your Plannotator data folder (\`plannotator data-dir\`)" >&2
        exit 1
    fi
fi

release_download_url_allowed() {
    local url="$1" authority host
    case "$url" in
        https://*) authority="${url#https://}" ;;
        http://*) authority="${url#http://}" ;;
        *) return 1 ;;
    esac
    authority="${authority%%[/?#]*}"
    case "$authority" in
        ""|*@*) return 1 ;;
    esac
    case "$url" in
        https://*) return 0 ;;
    esac
    host="$(printf '%s' "$authority" | tr '[:upper:]' '[:lower:]')"
    case "$host" in
        "[::1]"|"[::1]:"*) return 0 ;;
    esac
    host="${host%%:*}"
    [ "$host" = "localhost" ] && return 0
    [[ "$host" =~ ^127\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]]
}

release_download_base="https://github.com/${REPO}/releases/download"
release_download_override="${PLANNOTATOR_RELEASE_DOWNLOAD_URL:-}"
# Read the value as update-prepare does (trim, then drop trailing slashes), so
# the binary and the checksum Plannotator pinned come from the same place.
release_download_override="${release_download_override#"${release_download_override%%[![:space:]]*}"}"
release_download_override="${release_download_override%"${release_download_override##*[![:space:]]}"}"
while [ "${release_download_override%/}" != "$release_download_override" ]; do
    release_download_override="${release_download_override%/}"
done
if [ -n "$release_download_override" ] && release_download_url_allowed "$release_download_override"; then
    release_download_base="$release_download_override"
fi

binary_url="${release_download_base}/${latest_tag}/${binary_name}"
checksum_url="${binary_url}.sha256"

mkdir -p "$INSTALL_DIR"

sha256_of() {
    if [ "$(uname -s)" = "Darwin" ]; then
        shasum -a 256 "$1" | cut -d' ' -f1
    else
        sha256sum "$1" | cut -d' ' -f1
    fi
}

# Atomic Asis ownership manifest & intent journal helper (same schema as
# packages/server/install-ownership.ts). Uses node when available, else python3.
asis_ownership_run() {
    _ao_op="$1"
    shift
    if command -v node >/dev/null 2>&1; then
        node - "$_asis_manifest_file" "$_asis_journal_file" "$_ao_op" "$@" <<'NODE'
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const [manifestPath, journalPath, op, ...args] = process.argv.slice(2);

function canonicalize(p) {
  const res = path.resolve(p);
  try { return path.normalize(fs.realpathSync(res)); } catch {}
  const segs = [];
  let cur = res;
  while (true) {
    try { return path.normalize(path.join(fs.realpathSync(cur), ...segs.reverse())); } catch {}
    const parent = path.dirname(cur);
    if (parent === cur) return path.normalize(res);
    segs.push(path.basename(cur));
    cur = parent;
  }
}

function sha256Buf(buf) { return crypto.createHash("sha256").update(buf).digest("hex"); }
function sha256File(p) { return sha256Buf(fs.readFileSync(p)); }

function snapshotDir(dir) {
  const dirEntries = {};
  let hasSymlink = false;
  function visit(cur, relPrefix) {
    for (const name of fs.readdirSync(cur).sort()) {
      const full = path.join(cur, name);
      const rel = relPrefix ? `${relPrefix}/${name}` : name;
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) { hasSymlink = true; continue; }
      if (st.isDirectory()) visit(full, rel);
      else if (st.isFile()) dirEntries[rel] = sha256File(full);
    }
  }
  visit(dir, "");
  const h = crypto.createHash("sha256");
  for (const rel of Object.keys(dirEntries).sort()) h.update(`${rel}:${dirEntries[rel]}\n`);
  return { sha256: h.digest("hex"), dirEntries, hasSymlink };
}

function writeAtomic(filePath, content, mode = 0o600) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { flag: "wx", mode });
    fs.renameSync(tmp, filePath);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch {}
  }
}

function readManifest() {
  if (!fs.existsSync(manifestPath)) return { status: "missing" };
  try {
    const st = fs.lstatSync(manifestPath);
    if (st.isSymbolicLink() || !st.isFile()) return { status: "corrupt", reason: "manifest is not a regular file" };
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (!parsed || parsed.version !== 1 || parsed.product !== "asis" || typeof parsed.entries !== "object" || Array.isArray(parsed.entries)) {
      return { status: "corrupt", reason: "invalid manifest schema" };
    }
    return { status: "valid", manifest: parsed };
  } catch (e) {
    return { status: "corrupt", reason: e.message || "invalid JSON" };
  }
}

function capturePreState(targetPath, kind) {
  try {
    const st = fs.lstatSync(targetPath);
    if (st.isSymbolicLink()) return { existed: true, isSymlink: true, mode: st.mode & 0o777 };
    if (st.isDirectory() && kind === "skill") {
      const snap = snapshotDir(targetPath);
      return { existed: true, isSymlink: false, sha256: snap.sha256, mode: st.mode & 0o777 };
    }
    if (st.isFile()) return { existed: true, isSymlink: false, sha256: sha256File(targetPath), mode: st.mode & 0o777 };
    return { existed: true, isSymlink: false, mode: st.mode & 0o777 };
  } catch {
    return { existed: false };
  }
}

function buildEntryFromDisk(key, kind, origin, targetPath, preState, cmd, installedAt) {
  const now = new Date().toISOString();
  const resolved = path.resolve(targetPath);
  const canPath = canonicalize(resolved);
  const entry = {
    key, product: "asis", kind, path: resolved, canonicalPath: canPath, origin,
    installedAt: installedAt || now, updatedAt: now,
  };
  if (preState) entry.previousState = preState;
  if (cmd) entry.command = cmd;
  if (fs.existsSync(resolved)) {
    const st = fs.lstatSync(resolved);
    entry.mode = st.mode & 0o777;
    if (kind === "skill" && st.isDirectory()) {
      const snap = snapshotDir(resolved);
      entry.sha256 = snap.sha256;
      entry.dirEntries = snap.dirEntries;
    } else if (st.isFile()) {
      entry.sha256 = sha256File(resolved);
    }
  }
  if (!entry.sha256 && cmd) entry.sha256 = sha256Buf(cmd);
  return entry;
}

if (op === "recover") {
  if (!fs.existsSync(journalPath)) process.exit(0);
  try {
    const jst = fs.lstatSync(journalPath);
    if (jst.isSymbolicLink() || !jst.isFile()) process.exit(0);
    const j = JSON.parse(fs.readFileSync(journalPath, "utf8"));
    const ms = readManifest();
    if (ms.status === "corrupt") process.exit(0);
    const base = ms.status === "valid" ? ms.manifest : { version: 1, product: "asis", updatedAt: new Date().toISOString(), entries: {} };
    const planned = j.plannedEntry;
    let completed = false;
    if (planned && fs.existsSync(j.targetPath)) {
      const st = fs.lstatSync(j.targetPath);
      if (!st.isSymbolicLink()) {
        if (j.kind === "skill" && st.isDirectory()) {
          const snap = snapshotDir(j.targetPath);
          completed = !snap.hasSymlink && (!planned.sha256 || snap.sha256 === planned.sha256);
        } else if (st.isFile()) {
          if (j.kind === "shared-config" && planned.command) {
            completed = fs.readFileSync(j.targetPath, "utf8").includes(planned.command);
          } else {
            completed = !planned.sha256 || sha256File(j.targetPath) === planned.sha256;
          }
        }
      }
    }
    if (completed) {
      base.entries[j.entryKey] = planned;
      base.updatedAt = new Date().toISOString();
      writeAtomic(manifestPath, JSON.stringify(base, null, 2) + "\n");
      fs.rmSync(journalPath, { force: true });
    } else {
      const pre = j.preState || { existed: false };
      let untouched = false;
      if (!pre.existed) untouched = !fs.existsSync(j.targetPath);
      else if (fs.existsSync(j.targetPath) && !fs.lstatSync(j.targetPath).isSymbolicLink()) {
        if (j.kind === "skill" && fs.lstatSync(j.targetPath).isDirectory()) {
          untouched = !pre.sha256 || snapshotDir(j.targetPath).sha256 === pre.sha256;
        } else if (fs.lstatSync(j.targetPath).isFile()) {
          untouched = !pre.sha256 || sha256File(j.targetPath) === pre.sha256;
        }
      }
      if (untouched) fs.rmSync(journalPath, { force: true });
    }
  } catch {}
  process.exit(0);
}

if (op === "can-write") {
  const [key, kind, targetPath] = args;
  const ms = readManifest();
  if (ms.status === "corrupt") {
    console.error(`Asis install manifest is corrupt (${ms.reason}); preserving ${targetPath}.`);
    process.exit(2);
  }
  let st = null;
  try { st = fs.lstatSync(targetPath); } catch (e) { if (e.code !== "ENOENT" && e.code !== "ENOTDIR") { console.error(e.message); process.exit(2); } }
  if (!st) process.exit(0);
  if (st.isSymbolicLink()) {
    console.error(`Refusing to overwrite unexpected symlink at ${targetPath}.`);
    process.exit(2);
  }
  if (kind === "shared-config") {
    if (!st.isFile()) { console.error(`${targetPath} is not a regular file.`); process.exit(2); }
    process.exit(0);
  }
  if (ms.status === "missing") {
    console.error(`Refusing to overwrite unrecorded existing file at ${targetPath} (no Asis install manifest).`);
    process.exit(2);
  }
  const entry = ms.manifest.entries[key];
  if (!entry) {
    console.error(`Refusing to overwrite ${targetPath}: not owned by the Asis install manifest.`);
    process.exit(2);
  }
  if (canonicalize(targetPath) !== entry.canonicalPath) {
    console.error(`Refusing to overwrite ${targetPath}: canonical path mismatch.`);
    process.exit(2);
  }
  if (kind === "skill") {
    if (!st.isDirectory()) { console.error(`${targetPath} is not a directory.`); process.exit(2); }
    const snap = snapshotDir(targetPath);
    if (snap.hasSymlink || (entry.sha256 && snap.sha256 !== entry.sha256)) {
      console.error(`Preserving user-modified skill directory at ${targetPath}.`);
      process.exit(2);
    }
    process.exit(0);
  }
  if (!st.isFile()) { console.error(`${targetPath} is not a regular file.`); process.exit(2); }
  if (entry.sha256 && sha256File(targetPath) !== entry.sha256) {
    console.error(`Preserving user-modified file at ${targetPath}.`);
    process.exit(2);
  }
  process.exit(0);
}

if (op === "begin") {
  const [jop, key, kind, origin, targetPath, plannedSha, modeStr, cmd] = args;
  const ms = readManifest();
  if (ms.status === "corrupt") process.exit(2);
  const existing = ms.status === "valid" ? ms.manifest.entries[key] : undefined;
  const preState = capturePreState(targetPath, kind);
  const resolved = path.resolve(targetPath);
  const canPath = canonicalize(resolved);
  const now = new Date().toISOString();
  const plannedEntry = {
    key, product: "asis", kind, path: resolved, canonicalPath: canPath,
    origin: existing ? existing.origin : origin,
    installedAt: existing ? existing.installedAt : now,
    updatedAt: now,
    previousState: existing?.previousState ?? preState,
  };
  if (plannedSha) {
    if (plannedSha.startsWith("@dir:")) {
      const snap = snapshotDir(plannedSha.slice(5));
      plannedEntry.sha256 = snap.sha256;
      plannedEntry.dirEntries = snap.dirEntries;
    } else {
      plannedEntry.sha256 = plannedSha;
    }
  }
  if (modeStr) plannedEntry.mode = parseInt(modeStr, 8);
  if (cmd) plannedEntry.command = cmd;
  const record = {
    version: 1, id: crypto.randomUUID(), op: jop, entryKey: key,
    targetPath: resolved, canonicalPath: canPath, kind,
    origin: plannedEntry.origin, preState, plannedEntry, createdAt: now,
  };
  writeAtomic(journalPath, JSON.stringify(record, null, 2) + "\n");
  process.exit(0);
}

if (op === "commit") {
  const [cmd] = args;
  if (!fs.existsSync(journalPath)) process.exit(0);
  const j = JSON.parse(fs.readFileSync(journalPath, "utf8"));
  const ms = readManifest();
  if (ms.status === "corrupt") process.exit(2);
  const base = ms.status === "valid" ? ms.manifest : { version: 1, product: "asis", updatedAt: new Date().toISOString(), entries: {} };
  const existing = base.entries[j.entryKey];
  const entry = buildEntryFromDisk(
    j.entryKey, j.kind, existing ? existing.origin : j.origin,
    j.targetPath, existing?.previousState ?? j.preState,
    cmd || j.plannedEntry?.command, existing?.installedAt,
  );
  base.entries[j.entryKey] = entry;
  base.updatedAt = new Date().toISOString();
  writeAtomic(manifestPath, JSON.stringify(base, null, 2) + "\n");
  fs.rmSync(journalPath, { force: true });
  process.exit(0);
}

if (op === "discard") {
  try { fs.rmSync(journalPath, { force: true }); } catch {}
  process.exit(0);
}
NODE
        return $?
    elif command -v python3 >/dev/null 2>&1; then
        python3 - "$_asis_manifest_file" "$_asis_journal_file" "$_ao_op" "$@" <<'PY'
import hashlib, json, os, stat, sys, uuid
from datetime import datetime, timezone

manifest_path, journal_path, op, *args = sys.argv[1:]

def now_iso():
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

def canonicalize(p):
    res = os.path.abspath(p)
    try:
        return os.path.normpath(os.path.realpath(res))
    except OSError:
        return os.path.normpath(res)

def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()

def snapshot_dir(d):
    entries = {}
    has_sym = False
    for root, dirs, files in os.walk(d):
        dirs.sort()
        files.sort()
        rel_root = os.path.relpath(root, d)
        for name in dirs:
            if os.path.islink(os.path.join(root, name)):
                has_sym = True
        for name in files:
            full = os.path.join(root, name)
            if os.path.islink(full):
                has_sym = True
                continue
            rel = name if rel_root == "." else os.path.join(rel_root, name).replace(os.sep, "/")
            entries[rel] = sha256_file(full)
    h = hashlib.sha256()
    for rel in sorted(entries):
        h.update(f"{rel}:{entries[rel]}\n".encode())
    return h.hexdigest(), entries, has_sym

def write_atomic(p, text, mode=0o600):
    os.makedirs(os.path.dirname(p), mode=0o700, exist_ok=True)
    tmp = f"{p}.{uuid.uuid4()}.tmp"
    try:
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(tmp, p)
    finally:
        if os.path.exists(tmp):
            try: os.unlink(tmp)
            except OSError: pass

def read_manifest():
    if not os.path.lexists(manifest_path):
        return ("missing", None)
    try:
        st = os.lstat(manifest_path)
        if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
            return ("corrupt", "manifest is not a regular file")
        with open(manifest_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict) or data.get("version") != 1 or data.get("product") != "asis" or not isinstance(data.get("entries"), dict):
            return ("corrupt", "invalid manifest schema")
        return ("valid", data)
    except Exception as e:
        return ("corrupt", str(e))

def capture_pre_state(target, kind):
    if not os.path.lexists(target):
        return {"existed": False}
    st = os.lstat(target)
    if stat.S_ISLNK(st.st_mode):
        return {"existed": True, "isSymlink": True, "mode": stat.S_IMODE(st.st_mode)}
    if kind == "skill" and stat.S_ISDIR(st.st_mode):
        h, _, _ = snapshot_dir(target)
        return {"existed": True, "isSymlink": False, "sha256": h, "mode": stat.S_IMODE(st.st_mode)}
    if stat.S_ISREG(st.st_mode):
        return {"existed": True, "isSymlink": False, "sha256": sha256_file(target), "mode": stat.S_IMODE(st.st_mode)}
    return {"existed": True, "isSymlink": False, "mode": stat.S_IMODE(st.st_mode)}

if op == "recover":
    if not os.path.lexists(journal_path):
        sys.exit(0)
    try:
        with open(journal_path, "r", encoding="utf-8") as f:
            j = json.load(f)
        st_status, m = read_manifest()
        if st_status == "corrupt":
            sys.exit(0)
        base = m if st_status == "valid" else {"version": 1, "product": "asis", "updatedAt": now_iso(), "entries": {}}
        planned = j.get("plannedEntry")
        target = j["targetPath"]
        completed = False
        if planned and os.path.lexists(target):
            st = os.lstat(target)
            if not stat.S_ISLNK(st.st_mode):
                if j["kind"] == "skill" and stat.S_ISDIR(st.st_mode):
                    h, _, has_sym = snapshot_dir(target)
                    completed = (not has_sym) and (not planned.get("sha256") or h == planned["sha256"])
                elif stat.S_ISREG(st.st_mode):
                    if j["kind"] == "shared-config" and planned.get("command"):
                        completed = planned["command"] in open(target, "r", encoding="utf-8").read()
                    else:
                        completed = not planned.get("sha256") or sha256_file(target) == planned["sha256"]
        if completed:
            base["entries"][j["entryKey"]] = planned
            base["updatedAt"] = now_iso()
            write_atomic(manifest_path, json.dumps(base, indent=2) + "\n")
            os.unlink(journal_path)
    except Exception:
        pass
    sys.exit(0)

if op == "can-write":
    key, kind, target = args[0], args[1], args[2]
    st_status, m = read_manifest()
    if st_status == "corrupt":
        sys.stderr.write(f"Asis install manifest is corrupt ({m}); preserving {target}.\n")
        sys.exit(2)
    if not os.path.lexists(target):
        sys.exit(0)
    st = os.lstat(target)
    if stat.S_ISLNK(st.st_mode):
        sys.stderr.write(f"Refusing to overwrite unexpected symlink at {target}.\n")
        sys.exit(2)
    if kind == "shared-config":
        sys.exit(0 if stat.S_ISREG(st.st_mode) else 2)
    if st_status == "missing":
        sys.stderr.write(f"Refusing to overwrite unrecorded existing file at {target} (no Asis install manifest).\n")
        sys.exit(2)
    entry = m["entries"].get(key)
    if not entry:
        sys.stderr.write(f"Refusing to overwrite {target}: not owned by the Asis install manifest.\n")
        sys.exit(2)
    if canonicalize(target) != entry.get("canonicalPath"):
        sys.stderr.write(f"Refusing to overwrite {target}: canonical path mismatch.\n")
        sys.exit(2)
    if kind == "skill":
        if not stat.S_ISDIR(st.st_mode):
            sys.exit(2)
        h, _, has_sym = snapshot_dir(target)
        if has_sym or (entry.get("sha256") and h != entry["sha256"]):
            sys.stderr.write(f"Preserving user-modified skill directory at {target}.\n")
            sys.exit(2)
        sys.exit(0)
    if not stat.S_ISREG(st.st_mode):
        sys.exit(2)
    if entry.get("sha256") and sha256_file(target) != entry["sha256"]:
        sys.stderr.write(f"Preserving user-modified file at {target}.\n")
        sys.exit(2)
    sys.exit(0)

if op == "begin":
    jop, key, kind, origin, target = args[0], args[1], args[2], args[3], args[4]
    planned_sha = args[5] if len(args) > 5 else ""
    mode_str = args[6] if len(args) > 6 else ""
    cmd = args[7] if len(args) > 7 else ""
    st_status, m = read_manifest()
    if st_status == "corrupt":
        sys.exit(2)
    existing = m["entries"].get(key) if st_status == "valid" else None
    pre = capture_pre_state(target, kind)
    resolved = os.path.abspath(target)
    can = canonicalize(resolved)
    now = now_iso()
    eff_origin = existing["origin"] if existing else origin
    planned = {
        "key": key, "product": "asis", "kind": kind, "path": resolved, "canonicalPath": can,
        "origin": eff_origin, "installedAt": existing["installedAt"] if existing else now, "updatedAt": now,
        "previousState": existing.get("previousState", pre) if existing else pre,
    }
    if planned_sha:
        if planned_sha.startswith("@dir:"):
            h, de, _ = snapshot_dir(planned_sha[5:])
            planned["sha256"] = h
            planned["dirEntries"] = de
        else:
            planned["sha256"] = planned_sha
    if mode_str: planned["mode"] = int(mode_str, 8)
    if cmd: planned["command"] = cmd
    rec = {
        "version": 1, "id": str(uuid.uuid4()), "op": jop, "entryKey": key,
        "targetPath": resolved, "canonicalPath": can, "kind": kind,
        "origin": eff_origin, "preState": pre, "plannedEntry": planned, "createdAt": now,
    }
    write_atomic(journal_path, json.dumps(rec, indent=2) + "\n")
    sys.exit(0)

if op == "commit":
    cmd = args[0] if args else ""
    if not os.path.lexists(journal_path):
        sys.exit(0)
    with open(journal_path, "r", encoding="utf-8") as f:
        j = json.load(f)
    st_status, m = read_manifest()
    if st_status == "corrupt":
        sys.exit(2)
    base = m if st_status == "valid" else {"version": 1, "product": "asis", "updatedAt": now_iso(), "entries": {}}
    existing = base["entries"].get(j["entryKey"])
    target = j["targetPath"]
    resolved = os.path.abspath(target)
    now = now_iso()
    entry = {
        "key": j["entryKey"], "product": "asis", "kind": j["kind"],
        "path": resolved, "canonicalPath": canonicalize(resolved),
        "origin": existing["origin"] if existing else j["origin"],
        "installedAt": existing["installedAt"] if existing else now, "updatedAt": now,
        "previousState": existing.get("previousState", j["preState"]) if existing else j["preState"],
    }
    eff_cmd = cmd or (j.get("plannedEntry") or {}).get("command")
    if eff_cmd: entry["command"] = eff_cmd
    if os.path.lexists(resolved):
        st = os.lstat(resolved)
        entry["mode"] = stat.S_IMODE(st.st_mode)
        if j["kind"] == "skill" and stat.S_ISDIR(st.st_mode):
            h, de, _ = snapshot_dir(resolved)
            entry["sha256"] = h
            entry["dirEntries"] = de
        elif stat.S_ISREG(st.st_mode):
            entry["sha256"] = sha256_file(resolved)
    if not entry.get("sha256") and eff_cmd:
        entry["sha256"] = hashlib.sha256(eff_cmd.encode()).hexdigest()
    base["entries"][j["entryKey"]] = entry
    base["updatedAt"] = now
    write_atomic(manifest_path, json.dumps(base, indent=2) + "\n")
    os.unlink(journal_path)
    sys.exit(0)

if op == "discard":
    if os.path.lexists(journal_path):
        try: os.unlink(journal_path)
        except OSError: pass
    sys.exit(0)
PY
        return $?
    fi
    return 0
}

asis_ownership_run recover || true

# Release downloads retry a dropped connection (#2788): one HTTP/2 reset or
# timeout used to fail the whole install or update. This is for the small
# .sha256; the binary resumes instead (download_release_binary below).
# --retry-all-errors (curl 7.71+) also retries the errors plain
# --retry treats as final, such as an HTTP/2 stream error (curl 92); an older
# curl rejects the option, so it gets --retry alone. The probe puts the
# option before --version, which ends curl's option parsing.
curl_retry_args=(--retry 3 --retry-delay 2)
if curl --retry-all-errors --version >/dev/null 2>&1; then
    curl_retry_args+=(--retry-all-errors)
fi

# download_release_file <url> <file> <max seconds> [<retry seconds>]: each
# attempt must connect within 30 s, gives up after a minute below 1 byte/s (an
# update holds its lock while it runs) and after <max seconds>, and no retry
# starts after <retry seconds> (default: <max seconds>). When curl still ends
# in an HTTP/2 error (92), one more run goes over HTTP/1.1. Returns curl's
# exit status.
download_release_file() {
    _dl_status=0
    curl -fsSL "${curl_retry_args[@]}" --connect-timeout 30 --max-time "$3" --retry-max-time "${4:-$3}" \
        --speed-limit 1 --speed-time 60 -o "$2" "$1" || _dl_status=$?
    if [ "$_dl_status" -eq 92 ]; then
        echo "The download hit an HTTP/2 error; trying again over HTTP/1.1..." >&2
        _dl_status=0
        curl -fsSL --http1.1 "${curl_retry_args[@]}" --connect-timeout 30 --max-time "$3" --retry-max-time "${4:-$3}" \
            --speed-limit 1 --speed-time 60 -o "$2" "$1" || _dl_status=$?
    fi
    return "$_dl_status"
}

# download_release_binary <url> <file>: the binary download continues where a
# dropped or stalled connection stopped, instead of starting the ~200 MB again
# from zero. Each attempt is one curl run: the first starts at byte 0, each
# later one asks for the rest with a Range request (curl -C -), always from
# <url> again (a github.com URL that redirects to a signed one that expires,
# so the redirected URL is never reused). curl's own --retry is not used here:
# it throws away the bytes of the attempt it retries. Bounds: at most 30
# attempts, at most 4 in a row that add no bytes, 2 s apart, and nothing runs
# past 6 hours from the start, so a link at about 10 KB/s still finishes the
# binary and a dead or trickling one stops. A stall (below 1 byte/s for 60 s)
# ends an attempt and the next one continues. A server that ignores the Range
# (curl exit 33) gets the whole file again, and later attempts start from zero.
# After an HTTP/2 error (curl 92) the attempts go over HTTP/1.1. curl's error
# is printed only when it gives up, and the status is its last exit code. The
# SHA-256 check below still covers the whole file.
# PLANNOTATOR_DOWNLOAD_STALL_SECONDS and PLANNOTATOR_DOWNLOAD_RETRY_DELAY are
# internal knobs for the tests.
download_release_binary() {
    _db_url="$1"
    _db_file="$2"
    _db_stall="${PLANNOTATOR_DOWNLOAD_STALL_SECONDS:-60}"
    case "$_db_stall" in ''|*[!0-9]*|0) _db_stall=60 ;; esac
    _db_delay="${PLANNOTATOR_DOWNLOAD_RETRY_DELAY:-2}"
    case "$_db_delay" in ''|*[!0-9]*) _db_delay=2 ;; esac
    _db_deadline=$((SECONDS + 21600))
    _db_attempt=0
    _db_idle=0
    _db_range=1
    _db_http=()
    while :; do
        _db_attempt=$((_db_attempt + 1))
        _db_resume=()
        _db_have=$(wc -c < "$_db_file" 2>/dev/null | tr -d ' ') || _db_have=0
        case "$_db_have" in ''|*[!0-9]*) _db_have=0 ;; esac
        if [ "$_db_have" -gt 0 ]; then
            if [ "$_db_range" -eq 1 ]; then
                _db_resume=(-C -)
            else
                : > "$_db_file"
                _db_have=0
            fi
        fi
        _db_left=$((_db_deadline - SECONDS))
        [ "$_db_left" -ge 1 ] || _db_left=1
        _db_status=0
        _db_err=$(curl -fsSL ${_db_http[@]+"${_db_http[@]}"} ${_db_resume[@]+"${_db_resume[@]}"} \
            --connect-timeout 30 --max-time "$_db_left" --speed-limit 1 --speed-time "$_db_stall" \
            -o "$_db_file" "$_db_url" 2>&1) || _db_status=$?
        [ "$_db_status" -ne 0 ] || return 0
        if [ "$_db_status" -eq 33 ]; then
            _db_range=0
        fi
        if [ "$_db_status" -eq 92 ] && [ "${#_db_http[@]}" -eq 0 ]; then
            echo "The download hit an HTTP/2 error; trying again over HTTP/1.1..." >&2
            _db_http=(--http1.1)
        fi
        _db_now=$(wc -c < "$_db_file" 2>/dev/null | tr -d ' ') || _db_now=0
        case "$_db_now" in ''|*[!0-9]*) _db_now=0 ;; esac
        if [ "$_db_now" -gt "$_db_have" ]; then
            _db_idle=0
        else
            _db_idle=$((_db_idle + 1))
        fi
        if [ "$_db_attempt" -ge 30 ] || [ "$_db_idle" -ge 4 ] || [ "$SECONDS" -ge "$_db_deadline" ]; then
            [ -z "$_db_err" ] || printf '%s\n' "$_db_err" >&2
            return "$_db_status"
        fi
        sleep "$_db_delay"
    done
}

# Safe updates (step 1): `plannotator update`, Update now and auto-update run
# this script after the running Plannotator downloaded it, and the .sha256 of
# both binaries this OS may use, with its OWN connection (not this script's
# curl, which on macOS still trusts the leaked eMudhra root keys). They arrive
# as PLANNOTATOR_EXPECTED_SHA256="<asset>=<hex> [<asset>=<hex>]" (this machine's
# CPU type, and the other one when it was available). A valid value for
# ${binary_name} is the expected checksum, and the .sha256 is not fetched again.
# A mismatch exits 113 before anything is replaced, after touching the marker
# file the updater named in PLANNOTATOR_UPDATE_MISMATCH_FILE (the updater only
# reports a mismatch when that marker exists). Without the variables (a
# person running the script, an older Plannotator) nothing changes.
pinned_checksum=""
for _pin_pair in ${ASIS_EXPECTED_SHA256:-${PLANNOTATOR_EXPECTED_SHA256:-}}; do
    case "$_pin_pair" in
        "${binary_name}="*) pinned_checksum=$(printf '%s' "${_pin_pair#*=}" | tr 'ABCDEF' 'abcdef') ;;
    esac
done
unset _pin_pair
case "$pinned_checksum" in
    *[!0123456789abcdef]*) pinned_checksum="" ;;
esac
[ "${#pinned_checksum}" -eq 64 ] || pinned_checksum=""

local_binary_source=""
if [ -n "$local_artifacts_dir" ]; then
    if [ -f "$local_artifacts_dir/$latest_tag/$binary_name" ]; then
        local_binary_source="$local_artifacts_dir/$latest_tag/$binary_name"
    elif [ -f "$local_artifacts_dir/$binary_name" ]; then
        local_binary_source="$local_artifacts_dir/$binary_name"
    else
        echo "Local binary fixture not found for ${binary_name} (${latest_tag}) in ${local_artifacts_dir}." >&2
        exit 1
    fi
fi

if [ -n "$pinned_checksum" ]; then
    expected_checksum="$pinned_checksum"
elif [ -n "$local_binary_source" ]; then
    if [ ! -f "${local_binary_source}.sha256" ]; then
        echo "Local checksum fixture not found: ${local_binary_source}.sha256" >&2
        exit 1
    fi
    expected_checksum=$(cut -d' ' -f1 < "${local_binary_source}.sha256" | tr -d '\r' | tr 'ABCDEF' 'abcdef')
    case "$expected_checksum" in
        *[!0123456789abcdef]*) expected_checksum="" ;;
    esac
    if [ "${#expected_checksum}" -ne 64 ]; then
        echo "The local checksum file ${local_binary_source}.sha256 is not a SHA-256 checksum." >&2
        exit 1
    fi
else
    if [ -n "${ASIS_EXPECTED_SHA256:-${PLANNOTATOR_EXPECTED_SHA256:-}}" ]; then
        # Only our own bug can cause this (the value comes from the running
        # process, never the network): check as before rather than block.
        echo "Note: the update carried no checksum for ${binary_name}; checking the release's .sha256 instead."
    fi
    checksum_file=$(mktemp)
    checksum_status=0
    download_release_file "$checksum_url" "$checksum_file" 120 || checksum_status=$?
    if [ "$checksum_status" -ne 0 ]; then
        rm -f "$checksum_file"
        echo "Could not download the checksum for ${binary_name} ${latest_tag} (curl exit ${checksum_status}). Nothing was changed; try again later." >&2
        exit 1
    fi
    expected_checksum=$(cut -d' ' -f1 < "$checksum_file" | tr -d '\r' | tr 'ABCDEF' 'abcdef')
    rm -f "$checksum_file"
    # The same shape check as the pinned value: an empty or garbled .sha256
    # (a proxy's page, a cut-off file) never gets as far as the compare.
    case "$expected_checksum" in
        *[!0123456789abcdef]*) expected_checksum="" ;;
    esac
    if [ "${#expected_checksum}" -ne 64 ]; then
        echo "The checksum file for ${binary_name} ${latest_tag} is not a SHA-256 checksum. Nothing was changed; try again later." >&2
        exit 1
    fi
fi

packed_suffixes=".tar.xz .gz"
case "${PLANNOTATOR_SKIP_COMPRESSED_DOWNLOAD:-}" in
    1|true|yes|TRUE|YES|True|Yes) packed_suffixes="" ;;
esac

can_unpack() {
    case "$1" in
        .tar.xz) command -v tar >/dev/null 2>&1 && { [ "$(uname -s)" = "Darwin" ] || command -v xz >/dev/null 2>&1; } ;;
        .gz) command -v gzip >/dev/null 2>&1 ;;
        *) return 1 ;;
    esac
}

unpack_release_asset() {
    case "$1" in
        .tar.xz) tar -xJOf "$2" "$binary_name" ;;
        .gz) gzip -dc < "$2" ;;
    esac > "$3" 2>/dev/null
}

tmp_file=$(mktemp)
taken=""
actual_checksum=""
if [ -n "$local_binary_source" ]; then
    cp "$local_binary_source" "$tmp_file"
    taken="$binary_name (local fixture)"
else
    for packed_suffix in $packed_suffixes; do
        can_unpack "$packed_suffix" || continue
        curl -fsSLI -o /dev/null --connect-timeout 30 --max-time 60 "${binary_url}${packed_suffix}" 2>/dev/null || continue
        packed_file=$(mktemp)
        if download_release_binary "${binary_url}${packed_suffix}" "$packed_file" 2>/dev/null &&
            unpack_release_asset "$packed_suffix" "$packed_file" "$tmp_file"; then
            actual_checksum=$(sha256_of "$tmp_file")
            if [ "$actual_checksum" = "$expected_checksum" ]; then
                taken="${binary_name}${packed_suffix}"
            fi
        fi
        rm -f "$packed_file"
        [ -z "$taken" ] || break
        : > "$tmp_file"
        actual_checksum=""
    done

    if [ -z "$taken" ]; then
        # Exit 1, not curl's code: the updater gives some codes a meaning.
        binary_status=0
        download_release_binary "$binary_url" "$tmp_file" || binary_status=$?
        if [ "$binary_status" -ne 0 ]; then
            rm -f "$tmp_file"
            echo "Could not download ${binary_name} ${latest_tag} (curl exit ${binary_status}). Nothing was changed; try again later." >&2
            exit 1
        fi
        taken="$binary_name"
    fi
fi
echo "Downloaded ${taken}."

[ -n "$actual_checksum" ] || actual_checksum=$(sha256_of "$tmp_file")

if [ "$actual_checksum" != "$expected_checksum" ]; then
    rm -f "$tmp_file"
    if [ -n "$pinned_checksum" ]; then
        echo "Stopped: the ${latest_tag} download doesn't match the checksum Plannotator fetched for it." >&2
        echo "Nothing was changed; the Plannotator you have still works." >&2
        echo "Something on the network may have changed the download. Try again later, or on another network." >&2
        case "${PLANNOTATOR_UPDATE_MISMATCH_FILE:-}" in
            /*/checksum-mismatch) : > "$PLANNOTATOR_UPDATE_MISMATCH_FILE" 2>/dev/null || true ;;
        esac
        exit 113
    fi
    echo "Checksum verification failed!" >&2
    exit 1
fi
if [ -n "$pinned_checksum" ]; then
    echo "Checksum matches the one Plannotator fetched for ${latest_tag}."
fi

if [ "$verify_attestation" -eq 1 ]; then
    # $verify_attestation was resolved before the download; MIN_ATTESTED_VERSION
    # pre-flight already ran and rejected old tags. At this point we know
    # the tag is attested and gh should find a bundle.
    if command -v gh >/dev/null 2>&1; then
        # Credential-free path first (#1178): the attestations endpoint on
        # api.github.com is world-readable for public repos, so fetch the
        # Sigstore bundle anonymously and hand it to gh via --bundle. The
        # authenticated path fetches the SAME endpoint with an Authorization
        # header it does not need; dropping the login requirement avoids
        # forcing a broadly-scoped plaintext token onto headless machines
        # just to read public data. Single fetch attempt, deliberately never
        # retried: the unauthenticated API allows 60 requests/hour per IP.
        # Any failure on this path (no JSON extractor, network, rate limit,
        # extraction failure, or a gh that cannot handle --bundle) falls
        # back to gh's own authenticated fetch below — verification itself
        # is never skipped.
        #
        # The response is { "attestations": [ { "bundle": {...}, ... } ] }.
        # gh --bundle expects the bundle values themselves, one JSON document
        # per line (the same JSONL format `gh attestation download` writes).
        # The extraction needs a JSON tool: node, then python3, then jq —
        # whichever is present. With none of the three, the credential-free
        # path is unavailable and the fallback runs (M3: the message names
        # that cause instead of blaming a fetch that never happened).
        attestation_bundle=""
        attestation_bundle_dir=""
        bundle_fallback_reason=""
        if ! command -v node >/dev/null 2>&1 && ! command -v python3 >/dev/null 2>&1 && ! command -v jq >/dev/null 2>&1; then
            bundle_fallback_reason="No JSON extractor found (the credential-free bundle path needs node, python3, or jq)"
        else
            _att_json=$(curl -fsSL --connect-timeout 10 --max-time 30 \
                "https://api.github.com/repos/${REPO}/attestations/sha256:${actual_checksum}" 2>/dev/null) || _att_json=""
            if [ -z "$_att_json" ]; then
                bundle_fallback_reason="Could not fetch the attestation bundle from the public API"
            else
                # Private temp dir with the bundle inside (M5): no
                # rename-into-place of a predictable sibling path, and one
                # rm -rf covers every exit. gh requires a .json/.jsonl
                # extension on --bundle files. A mktemp failure degrades to
                # the authenticated fallback, never aborts under set -e.
                attestation_bundle_dir=$(mktemp -d 2>/dev/null) || attestation_bundle_dir=""
                if [ -z "$attestation_bundle_dir" ]; then
                    bundle_fallback_reason="Could not create a temporary directory for the attestation bundle"
                else
                    _att_bundle_file="$attestation_bundle_dir/bundle.jsonl"
                    _att_extract_ok=0
                    if command -v node >/dev/null 2>&1; then
                        if printf '%s' "$_att_json" | node -e '
let d = "";
process.stdin.on("data", (c) => (d += c));
process.stdin.on("end", () => {
  let p;
  try { p = JSON.parse(d); } catch { process.exit(1); }
  const atts = Array.isArray(p.attestations) ? p.attestations : [];
  const lines = atts.map((a) => a && a.bundle).filter(Boolean).map((b) => JSON.stringify(b));
  if (!lines.length) process.exit(1);
  process.stdout.write(lines.join("\n") + "\n");
});
' > "$_att_bundle_file" 2>/dev/null && [ -s "$_att_bundle_file" ]; then
                            _att_extract_ok=1
                        fi
                    elif command -v python3 >/dev/null 2>&1; then
                        if printf '%s' "$_att_json" | python3 -c '
import json, sys
try:
    p = json.load(sys.stdin)
except Exception:
    sys.exit(1)
atts = p.get("attestations") or []
lines = [json.dumps(a["bundle"], separators=(",", ":")) for a in atts if isinstance(a, dict) and a.get("bundle")]
if not lines:
    sys.exit(1)
sys.stdout.write("\n".join(lines) + "\n")
' > "$_att_bundle_file" 2>/dev/null && [ -s "$_att_bundle_file" ]; then
                            _att_extract_ok=1
                        fi
                    else
                        if printf '%s' "$_att_json" | jq -c '.attestations[]?.bundle | select(. != null)' > "$_att_bundle_file" 2>/dev/null && [ -s "$_att_bundle_file" ]; then
                            _att_extract_ok=1
                        fi
                    fi
                    if [ "$_att_extract_ok" -eq 1 ]; then
                        attestation_bundle="$_att_bundle_file"
                    else
                        bundle_fallback_reason="Could not extract a bundle from the attestations API response"
                        rm -rf "$attestation_bundle_dir"
                        attestation_bundle_dir=""
                    fi
                    unset _att_bundle_file _att_extract_ok
                fi
            fi
            unset _att_json
        fi
        # Capture combined output so we can surface gh's actual error message
        # (auth, network, missing attestation, etc.) on failure instead of a
        # generic "verification failed" with no diagnostic detail.
        # Constrain verification to the exact tag + signing workflow — not
        # just "built by somewhere in this repo". --source-ref pins the
        # git ref the attestation was produced from; --signer-workflow pins
        # the workflow file that signed it. Together they prevent accepting
        # a misattached asset or an attestation from an unrelated workflow.
        gh_status=0
        used_bundle=0
        if [ -n "$attestation_bundle" ]; then
            used_bundle=1
            gh_output=$(gh attestation verify "$tmp_file" \
                --bundle "$attestation_bundle" \
                --repo "$REPO" \
                --source-ref "refs/tags/${latest_tag}" \
                --signer-workflow "backnotprop/plannotator/.github/workflows/release.yml" 2>&1) || gh_status=$?
            if [ "$gh_status" -ne 0 ]; then
                # H1: a --bundle failure is not necessarily a provenance
                # failure (an older gh rejects the flag outright, a corrupted
                # bundle write fails parsing, etc.). Retry once through the
                # exact authenticated path before classifying anything; only
                # the retry's verdict is reported. A real provenance failure
                # fails again here, so nothing bad ever slips through.
                echo "Bundle-based verification did not complete; retrying via gh's authenticated fetch."
                used_bundle=0
                gh_status=0
                gh_output=$(gh attestation verify "$tmp_file" \
                    --repo "$REPO" \
                    --source-ref "refs/tags/${latest_tag}" \
                    --signer-workflow "backnotprop/plannotator/.github/workflows/release.yml" 2>&1) || gh_status=$?
            fi
        else
            echo "${bundle_fallback_reason}; falling back to gh's authenticated fetch."
            gh_output=$(gh attestation verify "$tmp_file" \
                --repo "$REPO" \
                --source-ref "refs/tags/${latest_tag}" \
                --signer-workflow "backnotprop/plannotator/.github/workflows/release.yml" 2>&1) || gh_status=$?
        fi
        if [ -n "$attestation_bundle_dir" ]; then rm -rf "$attestation_bundle_dir"; fi
        if [ "$gh_status" -eq 0 ]; then
            if [ "$used_bundle" -eq 1 ]; then
                echo "✓ verified build provenance (SLSA, credential-free via the public attestations API)"
            else
                echo "✓ verified build provenance (SLSA)"
            fi
        else
            echo "$gh_output" >&2
            # Classification precedence: TUF connectivity first, then auth,
            # then real provenance failure (matches install.cmd).
            case "$gh_output" in
                *"Sigstore verifiers"*)
                    # gh could not initialize the Sigstore trusted root. The
                    # TUF root is fetched on EVERY run (not embedded, not
                    # cached), so this is a connectivity failure, not a
                    # provenance failure — the two mean very different things.
                    echo "Could not initialize the Sigstore trust root (TUF)." >&2
                    echo "Provenance verification needs network access on every run; the trusted" >&2
                    echo "root is fetched per-run, never cached. This is a connectivity failure," >&2
                    echo "NOT evidence of a bad binary. Refusing to install unverified; retry" >&2
                    echo "with network access or pass --skip-attestation." >&2
                    ;;
                *"gh auth login"*)
                    # Only reachable on the authenticated path: the bundle
                    # path was unavailable or did not complete AND gh has no
                    # login to fetch the attestation itself. Environment
                    # problem, not a provenance failure.
                    echo "The credential-free bundle path did not complete and gh is not logged" >&2
                    echo "in, so the authenticated fallback could not run. Retry with network" >&2
                    echo "access to api.github.com, run 'gh auth login', or pass --skip-attestation." >&2
                    ;;
                *)
                    echo "Attestation verification failed!" >&2
                    echo "The binary's SHA256 matched, but no valid signed provenance was found" >&2
                    echo "for ${REPO}. Refusing to install." >&2
                    ;;
            esac
            rm -f "$tmp_file"
            exit 1
        fi
    else
        echo "verifyAttestation is enabled but gh CLI was not found." >&2
        echo "Install https://cli.github.com (no login is needed when the public" >&2
        echo "attestation bundle fetch succeeds), or unset" >&2
        echo "PLANNOTATOR_VERIFY_ATTESTATION / remove verifyAttestation from" >&2
        echo "config.json in your Plannotator data folder (\`plannotator data-dir\`) / pass --skip-attestation." >&2
        rm -f "$tmp_file"
        exit 1
    fi
else
    echo "SHA256 verified. For build provenance verification, see"
    echo "https://docs.plannotator.ai/open-source/start/installation#pin-or-verify-a-release"
fi

# Replace the binary atomically without touching upstream plannotator:
# verify target ownership/symlink safety, write journal intent, stage next to target,
# rename(2) into $INSTALL_DIR/asis, and commit to Asis's ownership manifest.
asis_bin_target="$INSTALL_DIR/asis"
if ! asis_ownership_run can-write "binary:${asis_bin_target}" "binary" "$asis_bin_target"; then
    rm -f "$tmp_file" 2>/dev/null || true
    exit 1
fi
staged_file="$INSTALL_DIR/.asis.new.$$"
if ! mv -f "$tmp_file" "$staged_file"; then
    rm -f "$tmp_file" "$staged_file" 2>/dev/null || true
    echo "Could not stage the new binary in ${INSTALL_DIR}." >&2
    exit 1
fi
chmod +x "$staged_file"
if ! asis_ownership_run begin "install" "binary:${asis_bin_target}" "binary" "created" "$asis_bin_target" "$actual_checksum" "755"; then
    rm -f "$staged_file" 2>/dev/null || true
    exit 1
fi
if ! mv -f "$staged_file" "$asis_bin_target"; then
    rm -f "$staged_file" 2>/dev/null || true
    asis_ownership_run discard || true
    echo "Could not replace ${asis_bin_target}." >&2
    exit 1
fi
asis_ownership_run commit || true

echo ""
echo "asis ${latest_tag} installed to ${asis_bin_target}"

# Print the PATH-setup hint if $INSTALL_DIR isn't already on PATH. Extracted so
# both the normal flow and the --minimal early exit below can reuse it.
print_path_advice() {
    if ! echo "$PATH" | tr ':' '\n' | grep -qx "$INSTALL_DIR"; then
        echo ""
        echo "${INSTALL_DIR} is not in your PATH. Add it with:"
        echo ""

        case "$SHELL" in
            */zsh)  shell_config="~/.zshrc" ;;
            */bash) shell_config="~/.bashrc" ;;
            *)      shell_config="your shell config" ;;
        esac

        echo "  echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> ${shell_config}"
        echo "  source ${shell_config}"
    fi
    echo ""
    echo "To uninstall later: asis uninstall"
}

write_install_flags() {
    _if_list=""
    _if_add() { if [ -z "$_if_list" ]; then _if_list="\"$1\""; else _if_list="$_if_list,\"$1\""; fi; }
    [ "$MINIMAL_FLAG" = "1" ] && _if_add minimal
    [ "$MINIMAL_FLAG" = "0" ] && _if_add no-minimal
    [ "$VERIFY_ATTESTATION_FLAG" = "1" ] && _if_add verify-attestation
    [ "$VERIFY_ATTESTATION_FLAG" = "0" ] && _if_add skip-attestation
    [ "$WITH_CALL_FLOW_FLAG" = "1" ] && _if_add with-call-flow
    [ "$T3_HOOK_FLAG" = "1" ] && _if_add with-t3
    [ "$T3_HOOK_FLAG" = "0" ] && _if_add without-t3
    [ "$CODEX_HOOK_FLAG" = "1" ] && _if_add codex-hook
    [ "$SKIP_CODEX_FLAG" = "1" ] && _if_add skip-codex
    [ "$SKIP_GEMINI_FLAG" = "1" ] && _if_add skip-gemini
    [ "$SKIP_KIRO_FLAG" = "1" ] && _if_add skip-kiro
    [ "$SKIP_VIBE_FLAG" = "1" ] && _if_add skip-vibe
    [ "$SKIP_OPENCODE_FLAG" = "1" ] && _if_add skip-opencode
    [ "$SKIP_QWEN_FLAG" = "1" ] && _if_add skip-qwen
    [ "$SKIP_SKILLS_FLAG" = "1" ] && _if_add skip-skills
    [ "$SKIP_CLAUDE_PLUGIN_FLAG" = "1" ] && _if_add skip-claude-plugin
    _if_path="$_asis_state_dir/install-flags.json"
    {
        mkdir -p "$_asis_state_dir" &&
        printf '{"v":1,"flags":[%s]}\n' "$_if_list" > "$_if_path.tmp.$$" &&
        mv -f "$_if_path.tmp.$$" "$_if_path"
    } 2>/dev/null || rm -f "$_if_path.tmp.$$" 2>/dev/null || true
}

if [ "$minimal" -eq 1 ]; then
    write_install_flags
    print_path_advice
    echo ""
    echo "Minimal install complete — only the asis binary was installed."
    echo "No skills, hooks, agent integrations, or config files were written."
    exit 0
fi

# Optional T3 Code hook (only with --with-t3 / --without-t3).
if [ "$T3_HOOK_FLAG" -ne -1 ]; then
    _t3_settings="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json"
    _t3_backup="${_t3_settings}.asis-t3.bak"
    _had_t3_backup=0
    [ -e "$_t3_backup" ] && _had_t3_backup=1
    if [ "$T3_HOOK_FLAG" -eq 1 ]; then
        asis_ownership_run begin "update" "claude-settings:${_t3_settings}" "shared-config" "shared" "$_t3_settings" "" "" "t3-hook" || true
        if ASIS_DATA_DIR="$_config_dir" "$INSTALL_DIR/asis" t3-hook install --settings "$_t3_settings" --executable "$INSTALL_DIR/asis"; then
            asis_ownership_run commit "${INSTALL_DIR}/asis t3-hook" || true
            if [ "$_had_t3_backup" -eq 0 ] && [ -f "$_t3_backup" ]; then
                _bak_sha=$(sha256_of "$_t3_backup")
                asis_ownership_run begin "install" "backup:${_t3_backup}" "backup" "created" "$_t3_backup" "$_bak_sha" "600" || true
                asis_ownership_run commit || true
            fi
            echo "T3 authorization is separate: asis t3 login --url <T3 MCP URL>"
        else
            asis_ownership_run discard || true
            echo "T3 Code hook: could not install it (see above); the rest of the install continues. Retry with: asis t3-hook install --settings \"$_t3_settings\" --executable \"$INSTALL_DIR/asis\"" >&2
        fi
    else
        if ! ASIS_DATA_DIR="$_config_dir" "$INSTALL_DIR/asis" t3-hook remove --settings "$_t3_settings"; then
            echo "T3 Code hook: could not remove it (see above); the rest of the install continues. Retry with: asis t3-hook remove --settings \"$_t3_settings\"" >&2
        fi
    fi
fi

install_agent_terminal_runtime() {
    case "${ASIS_SKIP_AGENT_TERMINAL_INSTALL:-${PLANNOTATOR_SKIP_AGENT_TERMINAL_INSTALL:-}}" in
        1|true|yes|TRUE|YES|True|Yes)
            echo "Skipping agent terminal runtime install (PLANNOTATOR_SKIP_AGENT_TERMINAL_INSTALL is set)"
            return 0
            ;;
    esac

    if ! "$INSTALL_DIR/asis" install-runtime agent-terminal; then
        echo "Skipping agent terminal runtime install (asis install-runtime failed)"
    fi
}

# Strictly opt-in: Call flow is off by default, so a default install never
# downloads even its pruned core. Review-specific packs install in-app.
install_call_flow_runtime() {
    if [ "$install_call_flow" -ne 1 ]; then
        echo "Call-flow analysis: available as an in-app opt-in install (enable Call flow in review Settings), or run: asis install-runtime call-flow"
        return 0
    fi

    if ! "$INSTALL_DIR/asis" install-runtime call-flow; then
        echo "Call-flow runtime install failed; it remains available as an in-app opt-in install"
    fi
}

install_agent_terminal_runtime
install_call_flow_runtime

print_path_advice

# --- Codex CLI / Desktop app support (only if Codex is installed or configured) ---
# Codex stores config and state under $CODEX_HOME when set, falling back to
# ~/.codex (https://developers.openai.com/codex/config-advanced).
CODEX_DIR="${CODEX_HOME:-$HOME/.codex}"

codex_home_has_user_config() {
    [ -d "$CODEX_DIR" ] || return 1
    [ -n "$(find "$CODEX_DIR" -mindepth 1 -maxdepth 1 ! -name skills ! -name .DS_Store -print -quit 2>/dev/null)" ]
}

codex_available=0
if command -v codex >/dev/null 2>&1 || codex_home_has_user_config; then
    codex_available=1
fi

kiro_available=0
if command -v kiro-cli >/dev/null 2>&1 || [ -d "$HOME/.kiro" ]; then
    kiro_available=1
fi

# Vibe (Mistral's TUI coding agent) stores everything under $VIBE_HOME when
# set, falling back to ~/.vibe (vibe/utils/paths.py:get_vibe_home). Detection
# requires an existing home dir, not merely a `vibe` binary on PATH: a machine
# with an unrelated `vibe` binary must not gain a ~/.vibe the user never had.
# The write legs below only run when detection passed. The hook command is
# argv-only, so it runs under both shell-based and shell-free hook executors;
# the Windows installers print manual instructions instead of wiring hooks
# (older Vibe builds spawned hooks via /bin/sh, which a .sh launcher can't
# reach on Windows).
VIBE_HOME="${VIBE_HOME:-$HOME/.vibe}"
vibe_available=0
if [ -d "$VIBE_HOME" ]; then
    vibe_available=1
fi

# Qwen Code keeps its user files in $QWEN_HOME when set, else ~/.qwen
# (Qwen's Storage.getGlobalQwenDir: $QWEN_HOME is the Qwen folder itself, a
# leading ~ is expanded and a relative path is taken from the current folder).
# Detection requires that folder, so an unrelated `qwen` on PATH never gains
# a ~/.qwen. The folder alone is not enough: the `skills` CLI (npx skills add
# -g) makes ~/.qwen/skills for people who never installed Qwen Code. So it
# also needs the qwen command on PATH, or a file only Qwen Code writes there
# (settings.json, installation_id, projects/, extensions/). The extension
# step needs the qwen command.
case "${QWEN_HOME:-}" in
    "") QWEN_DIR="$HOME/.qwen" ;;
    "~") QWEN_DIR="$HOME" ;;
    "~/"*) QWEN_DIR="$HOME/${QWEN_HOME#??}" ;;
    /*) QWEN_DIR="$QWEN_HOME" ;;
    *) QWEN_DIR="$PWD/$QWEN_HOME" ;;
esac
QWEN_SKILLS_DIR="$QWEN_DIR/skills"
qwen_available=0
if [ -d "$QWEN_DIR" ]; then
    if command -v qwen >/dev/null 2>&1 || [ -f "$QWEN_DIR/settings.json" ] ||
        [ -f "$QWEN_DIR/installation_id" ] || [ -d "$QWEN_DIR/projects" ] ||
        [ -d "$QWEN_DIR/extensions" ]; then
        qwen_available=1
    fi
fi

if [ "$codex_available" -eq 1 ] && [ "$skip_codex" -eq 1 ]; then
    # HONEST three-state reporting (#1178): detected-but-skipped is its own
    # state, never conflated with "not detected". Skip is do-not-write only:
    # nothing under $CODEX_DIR is created, updated, or removed on this run.
    echo ""
    echo "Codex: detected, skipped (${skip_codex_source})."
    if [ -f "$CODEX_DIR/hooks.json" ] && grep -q "asis" "$CODEX_DIR/hooks.json" 2>/dev/null; then
        echo "An existing Codex integration at ${CODEX_DIR}/hooks.json was left untouched."
    fi
    echo "Note: the shared agent skills in ~/.agents/skills serve multiple agents"
    echo "(Codex among them) and are still installed."
elif [ "$codex_available" -eq 1 ]; then
    CODEX_CONFIG="$CODEX_DIR/config.toml"
    CODEX_HOOKS="$CODEX_DIR/hooks.json"
    ASIS_BIN="${INSTALL_DIR}/asis"
    codex_hook_configured=0

    mkdir -p "$CODEX_DIR"

    enable_codex_hooks_config() {
        if [ -L "$CODEX_CONFIG" ]; then
            echo "Preserving symlinked Codex config at ${CODEX_CONFIG}."
            return 1
        fi
        if [ ! -f "$CODEX_CONFIG" ]; then
            _cfg_tmp=$(mktemp "${CODEX_DIR}/.config.toml.XXXXXX")
            cat > "$_cfg_tmp" << 'CODEX_CONFIG_EOF'
# Managed by asis
[features]
hooks = true
CODEX_CONFIG_EOF
            _cfg_sha=$(sha256_of "$_cfg_tmp")
            asis_ownership_run begin "install" "codex-config:${CODEX_CONFIG}" "hook-file" "created" "$CODEX_CONFIG" "$_cfg_sha" "644" || true
            mv -f "$_cfg_tmp" "$CODEX_CONFIG"
            asis_ownership_run commit || true
            echo "Created Codex config at ${CODEX_CONFIG}"
            return 0
        fi

        if grep -Eq '^[[:space:]]*features[[:space:]]*=' "$CODEX_CONFIG"; then
            echo ""
            echo "Codex config uses inline features in ${CODEX_CONFIG}; leaving it unchanged."
            echo "Add this manually to enable Asis plan review:"
            echo ""
            echo "  [features]"
            echo "  hooks = true"
            return 1
        fi

        tmp_config="$(mktemp "${CODEX_DIR}/.config.toml.XXXXXX")"
        if awk '
            function is_table(line) {
                return line ~ /^[[:space:]]*\[[^]]+\][[:space:]]*$/
            }
            BEGIN {
                in_features = 0
                saw_features = 0
                saw_hook = 0
                saw_marker = 0
            }
            /^[[:space:]]*#[[:space:]]*Managed by asis/ {
                saw_marker = 1
            }
            {
                if (is_table($0)) {
                    if (in_features && !saw_hook) {
                        print "hooks = true"
                        saw_hook = 1
                    }
                    in_features = ($0 ~ /^[[:space:]]*\[features\][[:space:]]*$/)
                    if (in_features) saw_features = 1
                }

                if (in_features && $0 ~ /^[[:space:]]*(codex_hooks|hooks)[[:space:]]*=/) {
                    print "hooks = true"
                    saw_hook = 1
                    next
                }

                print
            }
            END {
                if (saw_features && in_features && !saw_hook) {
                    print "hooks = true"
                } else if (!saw_features) {
                    print ""
                    print "[features]"
                    print "hooks = true"
                }
                if (!saw_marker) {
                    print "# Managed by asis"
                }
            }
        ' "$CODEX_CONFIG" > "$tmp_config"; then
            _cfg_sha=$(sha256_of "$tmp_config")
            asis_ownership_run begin "update" "codex-config:${CODEX_CONFIG}" "shared-config" "shared" "$CODEX_CONFIG" "$_cfg_sha" "644" || true
            mv -f "$tmp_config" "$CODEX_CONFIG"
            asis_ownership_run commit || true
            echo "Enabled Codex hooks in ${CODEX_CONFIG}"
            return 0
        fi

        rm -f "$tmp_config"
        echo "Could not update ${CODEX_CONFIG}; add hooks manually." >&2
        return 1
    }

    if [ -L "$CODEX_HOOKS" ]; then
        echo "Preserving unexpected symlink at ${CODEX_HOOKS}."
    elif [ ! -f "$CODEX_HOOKS" ]; then
        _hooks_tmp=$(mktemp "${CODEX_DIR}/.hooks.json.XXXXXX")
        cat > "$_hooks_tmp" << CODEX_HOOKS_EOF
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "${ASIS_BIN}",
            "timeout": 345600
          }
        ]
      }
    ]
  }
}
CODEX_HOOKS_EOF
        _hooks_sha=$(sha256_of "$_hooks_tmp")
        asis_ownership_run begin "install" "codex-hooks:${CODEX_HOOKS}" "hook-file" "created" "$CODEX_HOOKS" "$_hooks_sha" "644" "$ASIS_BIN" || true
        mv -f "$_hooks_tmp" "$CODEX_HOOKS"
        asis_ownership_run commit "$ASIS_BIN" || true
        echo "Created Codex hooks at ${CODEX_HOOKS}"
        codex_hook_configured=1
    elif command -v node >/dev/null 2>&1; then
        if codex_merge_result=$(node - "$CODEX_HOOKS" "$ASIS_BIN" "$CODEX_HOOK_FLAG" "$_asis_manifest_file" "$_asis_journal_file" <<'NODE'
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const [hooksPath, command, codexHookFlag, manifestPath, journalPath] = process.argv.slice(2);
const forceAddWithPlannotator = codexHookFlag === "1";
const raw = fs.readFileSync(hooksPath, "utf8");
const config = JSON.parse(raw);
if (!config || typeof config !== "object" || Array.isArray(config)) process.exit(1);
config.hooks ||= {};
if (typeof config.hooks !== "object" || Array.isArray(config.hooks)) process.exit(1);
const stopHooks = Array.isArray(config.hooks.Stop) ? config.hooks.Stop : [];

function extractCommandBasenames(value) {
  const basenames = [];
  const segments = value.split(/[;&|\r\n]+/);
  for (const seg of segments) {
    const trimmed = seg.trim().replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+)*/, "");
    const m = /^(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(trimmed);
    if (!m) continue;
    const exe = m[1] ?? m[2] ?? m[3] ?? "";
    if (!exe) continue;
    const slash = Math.max(exe.lastIndexOf("/"), exe.lastIndexOf("\\"));
    basenames.push((slash >= 0 ? exe.slice(slash + 1) : exe).toLowerCase());
  }
  return basenames;
}

function isManagedAsisCommand(value) {
  const current = value.trim();
  if (current === "asis" || current === "asis.exe" || current === command) return true;
  if (!current.startsWith("/")) return false;
  const base = path.posix.basename(current).toLowerCase();
  return base === "asis" || base === "asis.exe";
}

function isPlannotatorCommand(value) {
  return extractCommandBasenames(value).some((base) => base === "plannotator" || base === "plannotator.exe");
}

function isCustomAsisCommand(value) {
  return extractCommandBasenames(value).some((base) => base === "asis" || base === "asis.exe");
}

let updated = false;
let currentAsis = false;
let foundCustomAsisHook = false;
let foundPlannotatorHook = false;

for (const entry of stopHooks) {
  const hooks = Array.isArray(entry?.hooks) ? entry.hooks : [];
  for (const hook of hooks) {
    if (hook?.type !== "command" || typeof hook.command !== "string") continue;

    if (isManagedAsisCommand(hook.command)) {
      if (hook.command === command && hook.timeout === 345600) {
        currentAsis = true;
      } else {
        hook.command = command;
        hook.timeout = 345600;
        updated = true;
      }
    } else if (isCustomAsisCommand(hook.command)) {
      foundCustomAsisHook = true;
    } else if (isPlannotatorCommand(hook.command)) {
      foundPlannotatorHook = true;
    }
  }
}

if (foundPlannotatorHook && !forceAddWithPlannotator && !updated && !currentAsis) {
  process.stdout.write("plannotator-active");
  process.exit(0);
}

if (!updated && !currentAsis && !foundCustomAsisHook) {
  stopHooks.push({
    hooks: [
      {
        type: "command",
        command,
        timeout: 345600,
      },
    ],
  });
}
config.hooks.Stop = stopHooks;
const nextContent = JSON.stringify(config, null, 2) + "\n";

if (updated || (!currentAsis && !foundCustomAsisHook)) {
  const resolved = path.resolve(hooksPath);
  const canPath = fs.realpathSync(resolved);
  const preSha = crypto.createHash("sha256").update(raw).digest("hex");
  const nextSha = crypto.createHash("sha256").update(nextContent).digest("hex");
  const key = `codex-hooks:${resolved}`;
  const now = new Date().toISOString();
  let manifest = { version: 1, product: "asis", updatedAt: now, entries: {} };
  try {
    if (fs.existsSync(manifestPath)) {
      const m = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      if (m && m.version === 1 && m.product === "asis" && m.entries) manifest = m;
    }
  } catch {}
  const existing = manifest.entries[key];
  const origin = existing ? existing.origin : "shared";
  const preState = existing?.previousState ?? { existed: true, isSymlink: false, sha256: preSha, mode: fs.lstatSync(resolved).mode & 0o777 };
  const plannedEntry = {
    key, product: "asis", kind: "shared-config", path: resolved, canonicalPath: canPath,
    origin, command, sha256: nextSha, mode: preState.mode ?? 0o644,
    previousState: preState, installedAt: existing?.installedAt ?? now, updatedAt: now,
  };
  fs.mkdirSync(path.dirname(journalPath), { recursive: true, mode: 0o700 });
  const jTmp = `${journalPath}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(jTmp, JSON.stringify({
    version: 1, id: crypto.randomUUID(), op: "update", entryKey: key,
    targetPath: resolved, canonicalPath: canPath, kind: "shared-config", origin,
    preState, plannedEntry, createdAt: now,
  }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  fs.renameSync(jTmp, journalPath);

  const hTmp = `${hooksPath}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(hTmp, nextContent, { flag: "wx", mode: fs.lstatSync(resolved).mode & 0o777 });
  fs.renameSync(hTmp, hooksPath);

  manifest.entries[key] = plannedEntry;
  manifest.updatedAt = new Date().toISOString();
  const mTmp = `${manifestPath}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(mTmp, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  fs.renameSync(mTmp, manifestPath);
  fs.rmSync(journalPath, { force: true });
}
process.stdout.write(updated ? "updated" : currentAsis ? "current" : foundCustomAsisHook ? "custom" : "added");
NODE
        ); then
            case "$codex_merge_result" in
                plannotator-active)
                    echo "Active Plannotator Codex Stop hook found at ${CODEX_HOOKS}; leaving it unchanged (pass --codex-hook to also register asis)."
                    ;;
                custom)
                    echo "Existing custom Codex Asis hook found at ${CODEX_HOOKS}; left it unchanged."
                    codex_hook_configured=1
                    ;;
                current)
                    echo "Codex Stop hook for asis already configured at ${CODEX_HOOKS}."
                    codex_hook_configured=1
                    ;;
                added)
                    echo "Added Codex hooks at ${CODEX_HOOKS}"
                    codex_hook_configured=1
                    ;;
                *)
                    echo "Updated Codex hooks at ${CODEX_HOOKS}"
                    codex_hook_configured=1
                    ;;
            esac
        else
            echo ""
            echo "Codex hooks file already exists at ${CODEX_HOOKS}, but it could not be merged automatically."
            echo "Leaving Codex hook support unchanged. Add or update this Stop hook manually:"
            echo ""
            echo "  command: ${ASIS_BIN}"
            echo "  timeout: 345600"
        fi
    else
        echo ""
        echo "Codex hooks file already exists at ${CODEX_HOOKS}, but node was not found to merge it safely."
        echo "Leaving Codex hook support unchanged. Add or update this Stop hook manually:"
        echo ""
        echo "  command: ${ASIS_BIN}"
        echo "  timeout: 345600"
    fi

    if [ "$codex_hook_configured" -eq 1 ]; then
        enable_codex_hooks_config || true
    fi
fi

# Upstream Claude Code plugin, OpenCode 2 plugin service/cache, and Pi extension
# belong to upstream Plannotator and are intentionally left untouched by Asis.
claude_plugin_state="none"
claude_plugin_version=""
claude_plugin_from_version=""
opencode2_service_has_plugin=0

# Plain shell time-limited command helper (kept for Qwen checks).
run_with_time_limit() {
    _rtl_secs="$1"
    _rtl_flag="$2"
    shift 2
    rm -f "$_rtl_flag" 2>/dev/null || true
    "$@" </dev/null &
    _rtl_pid=$!
    (
        _rtl_sleep=""
        trap '[ -n "$_rtl_sleep" ] && kill "$_rtl_sleep" 2>/dev/null; exit 0' TERM
        sleep "$_rtl_secs" &
        _rtl_sleep=$!
        wait "$_rtl_sleep"
        : > "$_rtl_flag"
        kill -TERM "$_rtl_pid" 2>/dev/null
        sleep 5 &
        _rtl_sleep=$!
        wait "$_rtl_sleep"
        kill -KILL "$_rtl_pid" 2>/dev/null
    ) >/dev/null 2>&1 </dev/null &
    _rtl_dog=$!
    _rtl_rc=0
    wait "$_rtl_pid" || _rtl_rc=$?
    kill -TERM "$_rtl_dog" 2>/dev/null || true
    wait "$_rtl_dog" 2>/dev/null || true
    if [ -f "$_rtl_flag" ]; then
        return 124
    fi
    return "$_rtl_rc"
}

# Skills preferences and migrations live under Asis's own state directory
# so upstream plannotator uninstall (--purge) cannot delete them.
CLAUDE_SKILLS_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills"
AGENTS_SKILLS_DIR="$HOME/.agents/skills"
MIGRATIONS_DIR="$_asis_state_dir/migrations"

# --- Guided install (interactive terminals only) ---
PREFS_FILE="$_asis_state_dir/install-prefs"
CORE_SKILL_NAMES="asis-review asis-annotate asis-last"
EXTRA_SKILL_NAMES="asis-compound asis-setup-goal asis-visual-explainer"

saved_extras=""
saved_invocable=""
if [ -f "$PREFS_FILE" ]; then
    saved_extras=$(sed -n 's/^extras=//p' "$PREFS_FILE" | head -1)
    saved_invocable=$(sed -n 's/^model_invocable=//p' "$PREFS_FILE" | head -1)
fi

# Extras already on disk (pre-existing or previously npx-installed)? Then the
# extras question is moot — they still count toward the checkbox list, and we
# never launch the npx flow over them.
extras_present=0
for skill in $EXTRA_SKILL_NAMES; do
    if [ -d "$CLAUDE_SKILLS_DIR/$skill" ] || [ -d "$AGENTS_SKILLS_DIR/$skill" ]; then
        extras_present=1
        break
    fi
done

# A wizard needs a real human at the keyboard. Piped installs (curl | bash)
# still have a terminal at /dev/tty even though stdin is the pipe; CI and
# scripts do not. Some automated contexts (docker run -t, devcontainer and
# provisioner shells) DO expose an openable /dev/tty with nobody behind it —
# opening /dev/tty succeeds, yet a read would block forever. The per-prompt
# timeout below (see PROMPT_TIMEOUT / ask_yes_no) handles that: a mis-detected
# terminal falls through to the safe non-interactive defaults (extras=no,
# model-invocable=none) instead of wedging. We deliberately do NOT
# gate on $CI here — an exported CI var must not silently suppress an explicit
# --reconfigure or --extras in an otherwise interactive shell.
can_prompt=0
if [ "$NON_INTERACTIVE" -eq 0 ] && { : < /dev/tty; } 2>/dev/null; then
    can_prompt=1
fi

# Bound every interactive read so an unattended-but-open /dev/tty auto-takes
# the default rather than hanging. Set PLANNOTATOR_PROMPT_TIMEOUT=0 to wait
# indefinitely (restores the old unbounded behavior); non-numeric falls to 30.
PROMPT_TIMEOUT="${PLANNOTATOR_PROMPT_TIMEOUT:-30}"
case "$PROMPT_TIMEOUT" in
    ''|*[!0-9]*) PROMPT_TIMEOUT=30 ;;
esac

run_wizard=0
if [ "$can_prompt" -eq 1 ]; then
    if [ "$RECONFIGURE" -eq 1 ] || [ ! -f "$PREFS_FILE" ]; then
        run_wizard=1
    fi
fi

# Ask a y/n question on the terminal. $1 prompt, $2 default (yes/no).
ask_yes_no() {
    local prompt="$1" default="$2" answer suffix rc
    suffix="[y/N]"
    [ "$default" = "yes" ] && suffix="[Y/n]"
    printf '%s %s ' "$prompt" "$suffix" > /dev/tty
    # Bounded read so an unattended-but-open /dev/tty (e.g. docker run -t with
    # no human) can't hang the install. Distinguish a human pressing Enter
    # (read succeeds with an empty answer -> use the prompt's $default) from a
    # timeout/EOF with nobody there (read fails -> use the SAFE "no", never the
    # default). Otherwise a prompt whose default is "yes" could
    # silently install software on an unattended terminal.
    # Keep the read in a tested context (`|| rc=$?`) so the read itself never
    # trips `set -e` (active at the top of this script), without relying on the
    # subtle rule that -e is suppressed inside a function called in a tested
    # context. ask_yes_no still returns non-zero on timeout/EOF to signal "no
    # human", so every caller consumes it with `|| wizard_timed_out=1`.
    rc=0
    if [ "$PROMPT_TIMEOUT" -gt 0 ]; then
        IFS= read -r -t "$PROMPT_TIMEOUT" answer < /dev/tty || rc=$?
    else
        IFS= read -r answer < /dev/tty || rc=$?
    fi
    if [ "$rc" -ne 0 ]; then
        printf '\n' > /dev/tty
        echo "no"
        return 1
    fi
    case "$answer" in
        y|Y|yes|YES|Yes) echo "yes" ;;
        n|N|no|NO|No)    echo "no" ;;
        *)               echo "$default" ;;
    esac
}

# Space-toggle checkbox over the skill names in $1 (space-separated), with
# the names in $2 (comma-separated) preselected. Echoes the chosen names as
# a comma list, or "none". Up/down (or j/k) moves, space toggles, enter
# confirms. All I/O goes to /dev/tty so piped stdout is unaffected.
select_skills_checkbox() {
    local names=($1) pre=",$2," idx=0 count key seq i mark cursor
    count=${#names[@]}
    local sel=()
    for ((i = 0; i < count; i++)); do
        case "$pre" in
            *",${names[$i]},"*) sel[i]=1 ;;
            *)                  sel[i]=0 ;;
        esac
    done
    printf 'Space toggles, enter confirms, up/down or j/k moves:\n' > /dev/tty
    while true; do
        for ((i = 0; i < count; i++)); do
            mark=" "; [ "${sel[$i]}" -eq 1 ] && mark="x"
            cursor="  "; [ "$i" -eq "$idx" ] && cursor="> "
            printf '%s[%s] %s\033[K\n' "$cursor" "$mark" "${names[$i]}" > /dev/tty
        done
        IFS= read -rsn1 key < /dev/tty || key=""
        if [ -z "$key" ]; then
            break # enter
        fi
        case "$key" in
            " ") sel[idx]=$((1 - sel[idx])) ;;
            j)   [ "$idx" -lt $((count - 1)) ] && idx=$((idx + 1)) ;;
            k)   [ "$idx" -gt 0 ] && idx=$((idx - 1)) ;;
            $'\x1b')
                seq=""
                IFS= read -rsn2 -t 1 seq < /dev/tty || seq=""
                case "$seq" in
                    '[A') [ "$idx" -gt 0 ] && idx=$((idx - 1)) ;;
                    '[B') [ "$idx" -lt $((count - 1)) ] && idx=$((idx + 1)) ;;
                esac
                ;;
        esac
        printf '\033[%dA' "$count" > /dev/tty
    done
    local out=""
    for ((i = 0; i < count; i++)); do
        if [ "${sel[$i]}" -eq 1 ]; then
            [ -n "$out" ] && out="$out,"
            out="$out${names[$i]}"
        fi
    done
    echo "${out:-none}"
}

extras_choice=""
invocable_choice=""
# Set if any wizard prompt times out / hits EOF (no human answered). A run whose
# answers are synthetic timeout fallbacks must not be persisted as install-prefs.
wizard_timed_out=0

if [ "$run_wizard" -eq 1 ]; then
    {
        echo ""
        echo "=========================================="
        echo "  ASIS GUIDED INSTALL"
        echo "=========================================="
        echo ""
    } > /dev/tty
    if [ "$extras_present" -eq 1 ]; then
        echo "Extra skills already installed — keeping them." > /dev/tty
        extras_choice="yes"
    elif [ -n "$EXTRAS_FLAG" ]; then
        # Flag already answered this question — don't ask and then ignore.
        extras_choice="$EXTRAS_FLAG"
    else
        extras_choice=$(ask_yes_no "Install the extra skills (compound planning, setup-goal, visual explainer)?" "${saved_extras:-no}") || wizard_timed_out=1
    fi
    invocable_list="$CORE_SKILL_NAMES"
    if [ "$extras_choice" = "yes" ]; then
        invocable_list="$CORE_SKILL_NAMES $EXTRA_SKILL_NAMES"
    fi
    if [ -n "$MODEL_INVOCABLE_FLAG" ]; then
        # Flag already answered this question — don't ask and then ignore.
        invocable_choice="$MODEL_INVOCABLE_FLAG"
    else
        want_invocable=$(ask_yes_no "Make any skills callable by the model (instead of user-invoked only)?" "no") || wizard_timed_out=1
        if [ "$want_invocable" = "yes" ]; then
            invocable_choice=$(select_skills_checkbox "$invocable_list" "$saved_invocable")
        else
            invocable_choice="none"
        fi
    fi
fi

# Flags override the wizard and saved answers; otherwise saved, then defaults.
[ -n "$EXTRAS_FLAG" ] && extras_choice="$EXTRAS_FLAG"
[ -n "$MODEL_INVOCABLE_FLAG" ] && invocable_choice="$MODEL_INVOCABLE_FLAG"
[ -z "$extras_choice" ] && extras_choice="${saved_extras:-no}"
[ -z "$invocable_choice" ] && invocable_choice="${saved_invocable:-none}"

# Persist only when the wizard ran with real answers, or a flag set something.
# Silent re-runs must not clobber saved answers with defaults, and a wizard that
# timed out to synthetic fallbacks (unattended /dev/tty) must not become sticky
# prefs that suppress the wizard on a later genuine interactive install.
if [ "$wizard_timed_out" -eq 0 ] && { [ "$run_wizard" -eq 1 ] || [ -n "$EXTRAS_FLAG" ] || [ -n "$MODEL_INVOCABLE_FLAG" ]; }; then
    mkdir -p "$_asis_state_dir"
    {
        echo "extras=$extras_choice"
        echo "model_invocable=$invocable_choice"
    } > "$PREFS_FILE"
fi

# Extras install is delegated to the skills CLI (its UI picks the agents).
# Interactive only — the CLI needs the keyboard, so silent runs and CI get
# the printed command instead. Never runs when the extras already exist.
# The extras ARE skills, so --skip-skills suppresses them too — a saved
# extras=yes preference must not smuggle a skill install past the opt-out.
if [ "$skip_skills" -eq 0 ] && [ "$extras_choice" = "yes" ] && [ "$extras_present" -eq 0 ]; then
    if [ "$can_prompt" -eq 1 ] && command -v npx >/dev/null 2>&1; then
        echo "Launching the skills CLI for the extras (pick your agents in its UI)..."
        npx skills add backnotprop/plannotator/apps/skills/extra --global < /dev/tty || \
            echo "skills CLI did not complete — install later with: npx skills add backnotprop/plannotator/apps/skills/extra --global"
    else
        echo "Install the extras with: npx skills add backnotprop/plannotator/apps/skills/extra --global"
    fi
fi

# Skills/commands opt-out. HONEST reporting like the per-agent family: the
# skipped state is announced, and skip means do-not-write — nothing already on
# disk in any skill or command scope is fetched, replaced, or removed on this
# run. Announced here, before the checkout, so the reason precedes the silence.
if [ "$skip_skills" -eq 1 ]; then
    echo ""
    echo "Skills: skipped (${skip_skills_source})."
    echo "No skills or slash commands were fetched, and none already installed"
    echo "were changed or removed. The /asis-* commands are NOT installed"
    echo "by this run — re-run without the opt-out to install them."
fi

ASIS_SKILLS_SOURCE_DIR="${ASIS_SKILLS_SOURCE_DIR:-}"

# Install skills and slash commands from a local fixture or sparse checkout (requires git).
# Nothing is fetched under --skip-skills or ASIS_SKILLS_SOURCE_DIR, so git is only
# needed when fetching remote skills.
if [ "$skip_skills" -eq 0 ] && [ -z "$ASIS_SKILLS_SOURCE_DIR" ] && ! command -v git &>/dev/null; then
    echo "Error: git is required to install Asis's skills and slash commands." >&2
    echo "Install git, then run this installer again." >&2
    echo "To install without them, re-run with --skip-skills." >&2
    exit 1
fi

KIRO_SKILLS_DIR="$HOME/.kiro/skills"
VIBE_SKILLS_DIR="$VIBE_HOME/skills"
OPENCODE_COMMANDS_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/opencode/commands"
GEMINI_COMMANDS_DIR="$HOME/.gemini/commands"
skills_tmp=$(mktemp -d)

# Derive an Asis-scoped file copy from a template without mutating the repo
# templates or altering ~/.plannotator / @plannotator/* / plannotator.ai / plannotator_inbox.
transform_asis_file() {
    local src="$1"
    local dst="$2"
    sed \
        -e 's/plannotator-review/asis-review/g' \
        -e 's/plannotator-annotate/asis-annotate/g' \
        -e 's/plannotator-last/asis-last/g' \
        -e 's/plannotator-inbox/asis-inbox/g' \
        -e 's/plannotator-setup-goal/asis-setup-goal/g' \
        -e 's/plannotator-visual-explainer/asis-visual-explainer/g' \
        -e 's/plannotator-compound/asis-compound/g' \
        -e 's/Bash(plannotator:\*)/Bash(asis:*)/g' \
        -e 's/^name: plannotator$/name: asis/' \
        -e 's/"name": "plannotator"/"name": "asis"/g' \
        -e 's/The `plannotator` skill/The `asis` skill/g' \
        -e 's/`plannotator`/`asis`/g' \
        -e 's/!`plannotator /!`asis /g' \
        -e 's/!{plannotator /!{asis /g' \
        -e 's/`plannotator /`asis /g' \
        -e 's/"plannotator /"asis /g' \
        -e 's/^plannotator /asis /g' \
        -e 's/ plannotator / asis /g' \
        -e 's/display_name: "Plannotator/display_name: "Asis/g' \
        -e 's/^# Plannotator/# Asis/' \
        -e 's/for Plannotator/for Asis/g' \
        -e 's/of Plannotator/of Asis/g' \
        -e 's/in Plannotator/in Asis/g' \
        -e 's/with Plannotator/with Asis/g' \
        -e 's/to Plannotator/to Asis/g' \
        -e 's/Plannotator Inbox/Asis Inbox/g' \
        -e "s/Plannotator's/Asis's/g" \
        "$src" > "$dst"
}

install_asis_skill() {
    local source_dir="$1"
    local target_dir="$2"
    local asis_name="$3"

    [ -d "$source_dir" ] || return 0
    local dest="${target_dir}/${asis_name}"
    if ! asis_ownership_run can-write "skill:${dest}" "skill" "$dest"; then
        return 0
    fi

    local stage_dir="${skills_tmp}/stage-skill-${RANDOM:-0}-$$"
    rm -rf "$stage_dir"
    mkdir -p "$stage_dir"
    cp -R "${source_dir}/." "$stage_dir/"

    local _sf _rel _parent _is_text
    while IFS= read -r -d '' _sf; do
        _rel="${_sf#${source_dir}/}"
        case "$_rel" in
            *.md|*.yaml|*.yml|*.json|*.toml|*.txt)
                transform_asis_file "$_sf" "${stage_dir}/${_rel}"
                ;;
        esac
    done < <(find "$source_dir" -type f -print0)

    mkdir -p "$target_dir"
    if ! asis_ownership_run begin "install" "skill:${dest}" "skill" "created" "$dest" "@dir:${stage_dir}" "755"; then
        rm -rf "$stage_dir"
        return 0
    fi

    local dest_stage="${target_dir}/.${asis_name}.asis-new.$$"
    local dest_prev="${target_dir}/.${asis_name}.asis-prev.$$"
    rm -rf "$dest_stage" "$dest_prev"
    if ! cp -R "$stage_dir" "$dest_stage"; then
        rm -rf "$stage_dir" "$dest_stage"
        asis_ownership_run discard || true
        return 0
    fi
    rm -rf "$stage_dir"
    if [ -e "$dest" ]; then
        if ! mv "$dest" "$dest_prev"; then
            rm -rf "$dest_stage"
            asis_ownership_run discard || true
            return 0
        fi
    fi
    if ! mv "$dest_stage" "$dest"; then
        if [ -e "$dest_prev" ] && [ ! -e "$dest" ]; then
            mv "$dest_prev" "$dest" || true
        fi
        rm -rf "$dest_stage"
        asis_ownership_run discard || true
        return 0
    fi
    rm -rf "$dest_prev"
    asis_ownership_run commit || true
}

install_asis_commands() {
    local source_dir="$1"
    local target_dir="$2"
    local ext="$3"

    [ -d "$source_dir" ] || return 0
    mkdir -p "$target_dir"
    local _src _base _asis_base _dest _tmp _sha
    for _src in "$source_dir"/plannotator-*."$ext"; do
        [ -f "$_src" ] || continue
        _base=$(basename "$_src")
        _asis_base="asis-${_base#plannotator-}"
        _dest="${target_dir}/${_asis_base}"
        if ! asis_ownership_run can-write "command:${_dest}" "hook-file" "$_dest"; then
            continue
        fi
        _tmp="${skills_tmp}/cmd-${_asis_base}.$$"
        transform_asis_file "$_src" "$_tmp"
        _sha=$(sha256_of "$_tmp")
        if ! asis_ownership_run begin "install" "command:${_dest}" "hook-file" "created" "$_dest" "$_sha" "644"; then
            rm -f "$_tmp"
            continue
        fi
        local _dest_stage="${target_dir}/.${_asis_base}.asis-new.$$"
        if mv -f "$_tmp" "$_dest_stage" && mv -f "$_dest_stage" "$_dest"; then
            asis_ownership_run commit || true
        else
            rm -f "$_tmp" "$_dest_stage"
            asis_ownership_run discard || true
        fi
    done
}

# --- Qwen Code version (only when Qwen Code is detected) ---
# Plan review needs extension hooks, which Qwen Code runs from 0.13.0 on.
# Below that, nothing is installed for Qwen Code: no extension, no skills.
# `qwen --version` runs like every qwen command here: with a time limit, no
# input, in an empty temporary folder. A version that cannot be read does not
# block the install.
QWEN_MIN_VERSION="0.13.0"
qwen_too_old=0
qwen_version=""
if [ "$qwen_available" -eq 1 ] && [ "$skip_qwen" -eq 1 ]; then
    echo ""
    echo "Qwen Code: detected, skipped (${skip_qwen_source})."
elif [ "$qwen_available" -eq 1 ] && [ "$skip_qwen" -eq 0 ] && [ "$skip_skills" -eq 0 ] && command -v qwen >/dev/null 2>&1; then
    _qv_secs="${PLANNOTATOR_QWEN_EXTENSION_TIMEOUT:-120}"
    case "$_qv_secs" in ''|*[!0-9]*|0) _qv_secs=120 ;; esac
    _qv_tmp=$(mktemp -d "${TMPDIR:-/tmp}/plannotator-qwen.XXXXXX" 2>/dev/null) || _qv_tmp=""
    if [ -n "$_qv_tmp" ] && mkdir "$_qv_tmp/cwd" 2>/dev/null; then
        (cd "$_qv_tmp/cwd" && run_with_time_limit "$_qv_secs" "$_qv_tmp/timed-out" qwen --version) >"$_qv_tmp/out" 2>/dev/null || true
        qwen_version=$(grep -Eo '[0-9]+\.[0-9]+\.[0-9]+' "$_qv_tmp/out" 2>/dev/null | head -n 1) || qwen_version=""
    fi
    if [ -n "$_qv_tmp" ]; then rm -rf "$_qv_tmp" 2>/dev/null || true; fi
    if [ -n "$qwen_version" ] && ! version_ge "$qwen_version" "$QWEN_MIN_VERSION"; then
        qwen_too_old=1
        echo ""
        echo "Qwen Code ${qwen_version} is older than ${QWEN_MIN_VERSION}, so nothing was installed for it. Update Qwen Code to use plan review."
    fi
fi

# Wrap the cd-bearing block in a subshell so any `cd` is scoped to
# the subshell and can't leave the parent script with a dangling CWD.
# Previous version chained `cd` inside an `&&` condition, and if
# sparse-checkout failed the else branch ran without restoring the
# directory — then `rm -rf "$skills_tmp"` below executed while the
# shell's CWD was still inside the directory being deleted. No
# production failure (subsequent code uses absolute paths) but
# structurally incorrect. install.ps1 and install.cmd use
# Push-Location/pushd for the same logic; a subshell is bash's
# equivalent — the parent shell's CWD is inherited in, and any
# cd inside the subshell disappears when the subshell exits.
#
# Do NOT rely on `set -e` in here. POSIX says -e is ignored for every
# command of an AND-OR list except the last, and every shell we tested
# (bash 3.2.57, which is what `curl | bash` gets on macOS, plus bash 5.3,
# dash, zsh, and ksh) carries that suppression into the subshell. Writing
# it as `if ! ( ... ); then` suppresses -e the same way. So the fetch
# steps below carry an explicit `|| exit 1`: without them a failed clone
# ran the whole block anyway, the subshell exited 0 on its trailing `if`,
# and the installer printed "YOU'RE ALL SET!" with no skills installed.
# Everything after the checkout stays best-effort on purpose, matching
# install.cmd, which only checks git clone and lets every xcopy run
# unchecked. A local cp/mkdir/rm hiccup must not be reported through the
# "network or git error" message below.
checkout_failed=0
(
    if [ "$skip_skills" -eq 1 ]; then
        exit 0
    fi

    if [ -n "$ASIS_SKILLS_SOURCE_DIR" ]; then
        if [ ! -d "$ASIS_SKILLS_SOURCE_DIR" ]; then
            echo "Error: ASIS_SKILLS_SOURCE_DIR directory not found: $ASIS_SKILLS_SOURCE_DIR" >&2
            exit 1
        fi
        cd "$ASIS_SKILLS_SOURCE_DIR" || exit 1
    else
        cd "$skills_tmp" || exit 1
        git_err="$skills_tmp/git-stderr"
        surface_git_error() {
            echo "git reported:" >&2
            tail -n 5 "$git_err" >&2
        }
        sparse_clone=1
        if ! LC_ALL=C LANGUAGE=C git clone --depth 1 --filter=blob:none --sparse \
            "https://github.com/${REPO}.git" --branch "$latest_tag" repo 2>"$git_err"; then
            if grep -qi "unknown option" "$git_err" && grep -qi "sparse" "$git_err"; then
                echo "This git does not support 'git clone --sparse' (needs git >= 2.25) — falling back to a plain shallow clone."
                sparse_clone=0
                rm -rf repo
                if ! git clone --depth 1 \
                    "https://github.com/${REPO}.git" --branch "$latest_tag" repo 2>"$git_err"; then
                    surface_git_error
                    exit 1
                fi
            else
                surface_git_error
                exit 1
            fi
        fi
        cd repo || exit 1
        if [ "$sparse_clone" -eq 1 ]; then
            if ! git sparse-checkout set apps/skills apps/kiro-cli apps/vibe apps/opencode-plugin/commands apps/gemini/commands apps/qwen-code 2>"$git_err"; then
                surface_git_error
                exit 1
            fi
        fi
    fi

    # Core skills -> Claude Code (also serve as /asis-* slash commands)
    # and the official OpenAI shared-agent path (~/.agents/skills).
    # Derived cleanly into asis* directories with ownership tracking; upstream
    # plannotator* skills are never modified or removed.
    if [ -d "apps/skills/claude" ] && [ -n "$(ls -A apps/skills/claude 2>/dev/null)" ]; then
        mkdir -p "$CLAUDE_SKILLS_DIR"
        install_asis_skill apps/skills/claude/plannotator-review "$CLAUDE_SKILLS_DIR" asis-review
        install_asis_skill apps/skills/claude/plannotator-annotate "$CLAUDE_SKILLS_DIR" asis-annotate
        install_asis_skill apps/skills/claude/plannotator-last "$CLAUDE_SKILLS_DIR" asis-last
        install_asis_skill apps/skills/claude/plannotator-inbox "$CLAUDE_SKILLS_DIR" asis-inbox
        install_asis_skill apps/skills/core/plannotator "$CLAUDE_SKILLS_DIR" asis
        echo "Installed Claude Code skills to ${CLAUDE_SKILLS_DIR}/"
    else
        echo "Tag ${latest_tag} predates the per-agent skill layout — skipping Claude Code skill install"
    fi
    if [ -d "apps/skills/core" ] && [ -n "$(ls -A apps/skills/core 2>/dev/null)" ]; then
        mkdir -p "$AGENTS_SKILLS_DIR"
        install_asis_skill apps/skills/core/plannotator-review "$AGENTS_SKILLS_DIR" asis-review
        install_asis_skill apps/skills/core/plannotator-annotate "$AGENTS_SKILLS_DIR" asis-annotate
        install_asis_skill apps/skills/core/plannotator-last "$AGENTS_SKILLS_DIR" asis-last
        install_asis_skill apps/skills/core/plannotator-inbox "$AGENTS_SKILLS_DIR" asis-inbox
        install_asis_skill apps/skills/core/plannotator "$AGENTS_SKILLS_DIR" asis
        echo "Installed shared agent skills to ${AGENTS_SKILLS_DIR}/"
    else
        echo "Tag ${latest_tag} predates the core/extra skill layout — skipping shared agent skill install"
    fi

    if [ "$skip_opencode" -eq 0 ] && [ -d "apps/opencode-plugin/commands" ] && [ -n "$(ls -A apps/opencode-plugin/commands 2>/dev/null)" ]; then
        install_asis_commands apps/opencode-plugin/commands "$OPENCODE_COMMANDS_DIR" md
        echo "Installed OpenCode commands to ${OPENCODE_COMMANDS_DIR}/"
    fi

    if [ -d "$HOME/.gemini" ] && [ "$skip_gemini" -eq 0 ] && [ -d "apps/gemini/commands" ] && [ -n "$(ls -A apps/gemini/commands 2>/dev/null)" ]; then
        install_asis_commands apps/gemini/commands "$GEMINI_COMMANDS_DIR" toml
        echo "Installed Gemini commands to ${GEMINI_COMMANDS_DIR}/"
    fi

    if [ "$kiro_available" -eq 1 ] && [ "$skip_kiro" -eq 0 ] && [ -d "apps/kiro-cli/skills" ] && [ -n "$(ls -A apps/kiro-cli/skills 2>/dev/null)" ]; then
        mkdir -p "$KIRO_SKILLS_DIR"
        install_asis_skill apps/kiro-cli/skills/plannotator-review "$KIRO_SKILLS_DIR" asis-review
        install_asis_skill apps/kiro-cli/skills/plannotator-annotate "$KIRO_SKILLS_DIR" asis-annotate
        install_asis_skill apps/skills/core/plannotator-inbox "$KIRO_SKILLS_DIR" asis-inbox
        install_asis_skill apps/skills/core/plannotator "$KIRO_SKILLS_DIR" asis
        install_asis_skill apps/skills/extra/plannotator-setup-goal "$KIRO_SKILLS_DIR" asis-setup-goal
        install_asis_skill apps/skills/extra/plannotator-visual-explainer "$KIRO_SKILLS_DIR" asis-visual-explainer
        # Asis custom agent — verified through ownership manifest; never touches plannotator.json.
        _kiro_agent="$HOME/.kiro/agents/asis.json"
        if [ -f "apps/kiro-cli/agents/plannotator.json" ] && asis_ownership_run can-write "agent:${_kiro_agent}" "hook-file" "$_kiro_agent"; then
            mkdir -p "$HOME/.kiro/agents"
            _ka_tmp="${skills_tmp}/asis-kiro-agent.json.$$"
            transform_asis_file apps/kiro-cli/agents/plannotator.json "$_ka_tmp"
            _ka_sha=$(sha256_of "$_ka_tmp")
            if asis_ownership_run begin "install" "agent:${_kiro_agent}" "hook-file" "created" "$_kiro_agent" "$_ka_sha" "644"; then
                if mv -f "$_ka_tmp" "$HOME/.kiro/agents/.asis.json.new.$$" && mv -f "$HOME/.kiro/agents/.asis.json.new.$$" "$_kiro_agent"; then
                    asis_ownership_run commit || true
                else
                    rm -f "$_ka_tmp" "$HOME/.kiro/agents/.asis.json.new.$$"
                    asis_ownership_run discard || true
                fi
            else
                rm -f "$_ka_tmp"
            fi
        fi
        echo "Installed Kiro skills to ${KIRO_SKILLS_DIR}/ and agent to ~/.kiro/agents/asis.json"
    fi

    if [ "$qwen_available" -eq 1 ] && [ "$skip_qwen" -eq 0 ] && [ "$qwen_too_old" -eq 0 ] && [ -d "apps/qwen-code/skills" ] && [ -n "$(ls -A apps/qwen-code/skills 2>/dev/null)" ]; then
        mkdir -p "$QWEN_SKILLS_DIR"
        install_asis_skill apps/qwen-code/skills/plannotator-review "$QWEN_SKILLS_DIR" asis-review
        install_asis_skill apps/qwen-code/skills/plannotator-annotate "$QWEN_SKILLS_DIR" asis-annotate
        install_asis_skill apps/qwen-code/skills/plannotator-last "$QWEN_SKILLS_DIR" asis-last
        echo "Installed Qwen Code skills to ${QWEN_SKILLS_DIR}/"
        : > "$skills_tmp/qwen-skills-installed"
    fi

    if [ "$vibe_available" -eq 1 ] && [ "$skip_vibe" -eq 0 ] && [ -d "apps/vibe/skills" ] && [ -n "$(ls -A apps/vibe/skills 2>/dev/null)" ]; then
        mkdir -p "$VIBE_SKILLS_DIR"
        install_asis_skill apps/vibe/skills/plannotator-review "$VIBE_SKILLS_DIR" asis-review
        install_asis_skill apps/vibe/skills/plannotator-annotate "$VIBE_SKILLS_DIR" asis-annotate
        install_asis_skill apps/vibe/skills/plannotator-last "$VIBE_SKILLS_DIR" asis-last
        install_asis_skill apps/skills/core/plannotator-inbox "$VIBE_SKILLS_DIR" asis-inbox
        install_asis_skill apps/skills/core/plannotator "$VIBE_SKILLS_DIR" asis
        echo "Installed Vibe skills to ${VIBE_SKILLS_DIR}/"
    fi
) || checkout_failed=1

qwen_extension_state="skipped"
qwen_extension_off=0
qwen_extension_source=""
qwen_skills_installed=0
if [ -f "$skills_tmp/qwen-skills-installed" ]; then
    qwen_skills_installed=1
fi

if [ "${checkout_failed:-0}" -eq 1 ]; then
    rm -rf "$skills_tmp"
    echo "Error: unable to fetch ${REPO} at ${latest_tag} (network or git error)." >&2
    echo "Something went wrong — run the installer again." >&2
    exit 1
fi

# Upstream Plannotator files (plannotator-*, plannotator-archive, Codex plannotator*
# skills, ~/.claude/commands/plannotator-*.md, Qwen extensions/plannotator) are never
# removed or altered by Asis's installer.

# Apply the saved model-invocation choices to Asis-owned skill copies only,
# re-staging each modified directory and committing its updated hash in the manifest.
if [ "$skip_skills" -eq 0 ] && [ -n "$invocable_choice" ] && [ "$invocable_choice" != "none" ]; then
    for skill in $(echo "$invocable_choice" | tr ',' ' '); do
        case "$skill" in
            plannotator-*) skill="asis-${skill#plannotator-}" ;;
            plannotator) skill="asis" ;;
        esac
        for scope in "$CLAUDE_SKILLS_DIR" "$AGENTS_SKILLS_DIR" "$QWEN_SKILLS_DIR"; do
            if [ "$scope" = "$QWEN_SKILLS_DIR" ] && { [ "$qwen_available" -eq 0 ] || [ "$skip_qwen" -eq 1 ] || [ "$qwen_too_old" -eq 1 ]; }; then
                continue
            fi
            _skill_dir="$scope/$skill"
            [ -d "$_skill_dir" ] || continue
            if ! asis_ownership_run can-write "skill:${_skill_dir}" "skill" "$_skill_dir"; then
                continue
            fi
            _inv_stage="${skills_tmp}/inv-${skill}-$$"
            rm -rf "$_inv_stage"
            cp -R "${_skill_dir}/." "$_inv_stage/"
            _changed=0
            if [ -f "$_inv_stage/SKILL.md" ] && grep -q '^disable-model-invocation: true$' "$_inv_stage/SKILL.md"; then
                grep -v '^disable-model-invocation: true$' "$_inv_stage/SKILL.md" > "$_inv_stage/SKILL.md.tmp" && mv "$_inv_stage/SKILL.md.tmp" "$_inv_stage/SKILL.md"
                _changed=1
            fi
            if [ -f "$_inv_stage/agents/openai.yaml" ] && grep -q 'allow_implicit_invocation: false' "$_inv_stage/agents/openai.yaml"; then
                sed 's/allow_implicit_invocation: false/allow_implicit_invocation: true/' "$_inv_stage/agents/openai.yaml" > "$_inv_stage/agents/openai.yaml.tmp" && mv "$_inv_stage/agents/openai.yaml.tmp" "$_inv_stage/agents/openai.yaml"
                _changed=1
            fi
            if [ "$_changed" -eq 1 ]; then
                if asis_ownership_run begin "update" "skill:${_skill_dir}" "skill" "created" "$_skill_dir" "@dir:${_inv_stage}" "755"; then
                    _inv_new="${scope}/.${skill}.asis-inv-new.$$"
                    _inv_prev="${scope}/.${skill}.asis-inv-prev.$$"
                    rm -rf "$_inv_new" "$_inv_prev"
                    if cp -R "$_inv_stage" "$_inv_new" && mv "$_skill_dir" "$_inv_prev" && mv "$_inv_new" "$_skill_dir"; then
                        rm -rf "$_inv_prev"
                        asis_ownership_run commit || true
                        echo "Enabled model invocation: ${scope}/${skill}"
                    else
                        [ -e "$_inv_prev" ] && [ ! -e "$_skill_dir" ] && mv "$_inv_prev" "$_skill_dir" || true
                        rm -rf "$_inv_new"
                        asis_ownership_run discard || true
                    fi
                fi
            fi
            rm -rf "$_inv_stage"
        done
    done
fi

rm -rf "$skills_tmp"

# --- Gemini CLI support (only if Gemini is installed) ---
if [ -d "$HOME/.gemini" ] && [ "$skip_gemini" -eq 1 ]; then
    echo ""
    echo "Gemini: detected, skipped (${skip_gemini_source})."
    if [ -f "$HOME/.gemini/settings.json" ] && grep -q '"asis"' "$HOME/.gemini/settings.json" 2>/dev/null; then
        echo "An existing Gemini integration at ~/.gemini/settings.json was left untouched."
    fi
elif [ -d "$HOME/.gemini" ]; then
    ASIS_BIN="${INSTALL_DIR}/asis"
    GEMINI_POLICIES_DIR="$HOME/.gemini/policies"
    GEMINI_POLICY_FILE="$GEMINI_POLICIES_DIR/asis.toml"
    if asis_ownership_run can-write "hook-file:${GEMINI_POLICY_FILE}" "hook-file" "$GEMINI_POLICY_FILE"; then
        mkdir -p "$GEMINI_POLICIES_DIR"
        _gp_tmp="${GEMINI_POLICY_FILE}.asis-new.$$"
        cat > "$_gp_tmp" << 'GEMINI_POLICY_EOF'
# Asis policy for Gemini CLI
# Allows exit_plan_mode without TUI confirmation so the browser UI is the sole gate.
[[rule]]
toolName = "exit_plan_mode"
decision = "allow"
priority = 100
GEMINI_POLICY_EOF
        _gp_sha=$(sha256_of "$_gp_tmp")
        if asis_ownership_run begin "install" "hook-file:${GEMINI_POLICY_FILE}" "hook-file" "created" "$GEMINI_POLICY_FILE" "$_gp_sha" "644"; then
            if mv -f "$_gp_tmp" "$GEMINI_POLICY_FILE"; then
                asis_ownership_run commit || true
                echo "Installed Gemini policy to ${GEMINI_POLICY_FILE}"
            else
                rm -f "$_gp_tmp"
                asis_ownership_run discard || true
            fi
        else
            rm -f "$_gp_tmp"
        fi
    fi

    GEMINI_SETTINGS="$HOME/.gemini/settings.json"
    if [ -L "$GEMINI_SETTINGS" ]; then
        echo "Refusing to modify symlinked Gemini settings at ${GEMINI_SETTINGS}." >&2
    elif [ -f "$GEMINI_SETTINGS" ]; then
        if command -v node &>/dev/null; then
            _gs_tmp="${GEMINI_SETTINGS}.asis-new.$$"
            if node - "$GEMINI_SETTINGS" "$ASIS_BIN" "$_gs_tmp" <<'NODE'
const fs = require("fs");
const [srcPath, asisBin, outPath] = process.argv.slice(2);
const settings = JSON.parse(fs.readFileSync(srcPath, "utf8"));
if (!settings.hooks) settings.hooks = {};
if (!Array.isArray(settings.hooks.BeforeTool)) settings.hooks.BeforeTool = [];
const hasAsis = settings.hooks.BeforeTool.some((entry) =>
  Array.isArray(entry?.hooks) && entry.hooks.some((h) => {
    const cmd = typeof h?.command === "string" ? h.command : "";
    return cmd === "asis" || cmd === asisBin || /(?:^|[\\/\s])asis(?:\.exe)?(?:\s|$)/.test(cmd);
  })
);
if (hasAsis) process.exit(10);
settings.hooks.BeforeTool.push({
  matcher: "exit_plan_mode",
  hooks: [{ type: "command", command: asisBin, timeout: 345600 }],
});
fs.writeFileSync(outPath, JSON.stringify(settings, null, 2) + "\n", { mode: fs.lstatSync(srcPath).mode & 0o777 });
NODE
            then
                _gs_sha=$(sha256_of "$_gs_tmp")
                if asis_ownership_run begin "update" "gemini-settings:${GEMINI_SETTINGS}" "shared-config" "shared" "$GEMINI_SETTINGS" "$_gs_sha" "644" "$ASIS_BIN"; then
                    if mv -f "$_gs_tmp" "$GEMINI_SETTINGS"; then
                        asis_ownership_run commit "$ASIS_BIN" || true
                        echo "Added asis hook to ${GEMINI_SETTINGS}"
                    else
                        rm -f "$_gs_tmp"
                        asis_ownership_run discard || true
                    fi
                else
                    rm -f "$_gs_tmp"
                fi
            else
                _gs_rc=$?
                rm -f "$_gs_tmp"
                if [ "$_gs_rc" -ne 10 ]; then
                    echo ""
                    echo "Add the following to your ~/.gemini/settings.json hooks:"
                    echo ""
                    echo '  "hooks": {'
                    echo '    "BeforeTool": [{'
                    echo '      "matcher": "exit_plan_mode",'
                    echo "      \"hooks\": [{\"type\": \"command\", \"command\": \"${ASIS_BIN}\", \"timeout\": 345600}]"
                    echo '    }]'
                    echo '  }'
                fi
            fi
        else
            echo ""
            echo "Add the following to your ~/.gemini/settings.json hooks:"
            echo ""
            echo '  "hooks": {'
            echo '    "BeforeTool": [{'
            echo '      "matcher": "exit_plan_mode",'
            echo "      \"hooks\": [{\"type\": \"command\", \"command\": \"${ASIS_BIN}\", \"timeout\": 345600}]"
            echo '    }]'
            echo '  }'
        fi
    elif asis_ownership_run can-write "gemini-settings:${GEMINI_SETTINGS}" "hook-file" "$GEMINI_SETTINGS"; then
        _gs_tmp="${GEMINI_SETTINGS}.asis-new.$$"
        cat > "$_gs_tmp" << GEMINI_SETTINGS_EOF
{
  "hooks": {
    "BeforeTool": [
      {
        "matcher": "exit_plan_mode",
        "hooks": [
          {
            "type": "command",
            "command": "${ASIS_BIN}",
            "timeout": 345600
          }
        ]
      }
    ]
  },
  "experimental": {
    "plan": true
  }
}
GEMINI_SETTINGS_EOF
        _gs_sha=$(sha256_of "$_gs_tmp")
        if asis_ownership_run begin "install" "gemini-settings:${GEMINI_SETTINGS}" "hook-file" "created" "$GEMINI_SETTINGS" "$_gs_sha" "644" "$ASIS_BIN"; then
            if mv -f "$_gs_tmp" "$GEMINI_SETTINGS"; then
                asis_ownership_run commit "$ASIS_BIN" || true
                echo "Created Gemini settings at ${GEMINI_SETTINGS}"
            else
                rm -f "$_gs_tmp"
                asis_ownership_run discard || true
            fi
        else
            rm -f "$_gs_tmp"
        fi
    fi
fi

# --- Mistral Vibe support (only if Vibe is installed or configured) ---
VIBE_HOOKS="$VIBE_HOME/hooks.toml"
VIBE_MANAGED_START="# >>> asis-managed-vibe-hooks (managed; do not edit) >>>"
VIBE_MANAGED_END="# <<< asis-managed-vibe-hooks <<<"

if [ "$vibe_available" -eq 1 ] && [ "$skip_vibe" -eq 1 ]; then
    echo ""
    echo "Vibe: detected, skipped (${skip_vibe_source})."
    if [ -f "$VIBE_HOOKS" ] && grep -q "asis" "$VIBE_HOOKS" 2>/dev/null; then
        echo "An existing Vibe integration at ${VIBE_HOOKS} was left untouched."
    fi
    echo "Note: the shared agent skills in ~/.agents/skills serve multiple agents"
    echo "and are still installed."
elif [ "$vibe_available" -eq 1 ]; then
    mkdir -p "$VIBE_HOME"
    ASIS_BIN="${INSTALL_DIR}/asis"

    if [ -L "$VIBE_HOOKS" ]; then
        echo "Refusing to modify symlinked Vibe hooks at ${VIBE_HOOKS}." >&2
    else
        write_vibe_hooks_block() {
            _new_body=""
            _vibe_origin="created"
            _vibe_kind="hook-file"
            _vibe_jop="install"
            if [ -f "$VIBE_HOOKS" ]; then
                _vibe_origin="shared"
                _vibe_kind="shared-config"
                _vibe_jop="update"
                _new_body=$(awk -v s="$VIBE_MANAGED_START" -v e="$VIBE_MANAGED_END" '
                    BEGIN { in_block = 0 }
                    $0 == s { in_block = 1; next }
                    in_block && $0 == e { in_block = 0; next }
                    in_block { next }
                    { print }
                ' "$VIBE_HOOKS")
                _new_body=$(printf '%s\n' "$_new_body" | sed -e '/^$/N;/^\n$/D')
            fi
            _vh_tmp="${VIBE_HOOKS}.asis-new.$$"
            {
                [ -n "$_new_body" ] && printf '%s\n' "$_new_body"
                cat << VIBE_HOOKS_BLOCK_EOF
# >>> asis-managed-vibe-hooks (managed; do not edit) >>>
[[hooks]]
name = "asis-exit-plan-mode"
type = "pre_tool"
match = "exit_plan_mode"
command = "${ASIS_BIN}"
timeout = 345600
description = "Asis plan review (managed)"
# <<< asis-managed-vibe-hooks <<<
VIBE_HOOKS_BLOCK_EOF
            } > "$_vh_tmp"
            _vh_sha=$(sha256_of "$_vh_tmp")
            if asis_ownership_run begin "$_vibe_jop" "vibe-hooks:${VIBE_HOOKS}" "$_vibe_kind" "$_vibe_origin" "$VIBE_HOOKS" "$_vh_sha" "644" "$ASIS_BIN"; then
                if mv -f "$_vh_tmp" "$VIBE_HOOKS"; then
                    asis_ownership_run commit "$ASIS_BIN" || true
                else
                    rm -f "$_vh_tmp"
                    asis_ownership_run discard || true
                fi
            else
                rm -f "$_vh_tmp"
            fi
        }

        write_vibe_hooks_block
        echo "Installed Vibe plan-review hook at ${VIBE_HOOKS}"
    fi
fi

echo ""
echo "=========================================="
echo "  OPENCODE USERS"
echo "=========================================="
echo ""
if [ "$skip_opencode" -eq 1 ]; then
    echo "OpenCode: integration skipped (${skip_opencode_source})."
    echo "No command stubs were written and OpenCode's plugin cache was left alone."
    echo "Re-run without the opt-out to install the command stubs."
elif [ "$skip_skills" -eq 1 ]; then
    # The stubs ship in the skills checkout, so this run installed none.
    echo "Add the plugin to your opencode.json:"
    echo ""
    echo '  "plugin": ["@plannotator/opencode@latest"]'
    echo ""
    echo "Skills were skipped (${skip_skills_source}), so no /asis-* command"
    echo "stubs were installed. Re-run without the opt-out to add them."
else
    echo "Add the plugin to your opencode.json:"
    echo ""
    echo '  "plugin": ["@plannotator/opencode@latest"]'
    echo ""
    echo "Then restart OpenCode (OpenCode 2: run opencode2 reload). The /asis-review, /asis-annotate, and /asis-last commands are ready!"
fi
pi_detected=0
if command -v pi >/dev/null 2>&1; then
    pi_detected=1
fi
if [ "$pi_detected" -eq 1 ]; then
    echo ""
    echo "=========================================="
    echo "  PI USERS"
    echo "=========================================="
    echo ""
    echo "Install the extension:"
    echo ""
    echo "  pi install npm:@plannotator/pi-extension"
    echo ""
    echo "Update it (pi install leaves an existing install as it is):"
    echo ""
    echo "  pi update npm:@plannotator/pi-extension"
fi
if command -v omp >/dev/null 2>&1; then
    echo ""
    echo "=========================================="
    echo "  OH MY PI (OMP) USERS"
    echo "=========================================="
    echo ""
    echo "Install or update the extension in OMP:"
    echo ""
    echo "  omp plugin install @plannotator/pi-extension"
    echo ""
    echo "Then restart OMP and open reviews with /asis-review, /asis-annotate and"
    echo "/asis-last."
fi
if [ -d "$HOME/.gemini" ]; then
    echo ""
    echo "=========================================="
    echo "  GEMINI CLI USERS"
    echo "=========================================="
    echo ""
    if [ "$skip_gemini" -eq 1 ]; then
        echo "Gemini was detected, but the integration was skipped (${skip_gemini_source})."
        echo "No files under ~/.gemini were written or removed. Re-run without the"
        echo "opt-out to configure plan mode."
    else
        echo "Enable plan mode in Gemini settings, then run:"
        echo ""
        echo "  gemini"
        echo "  /plan"
        echo ""
        echo "Plans will open in your browser for review."
        echo "If settings.json was not auto-configured, see:"
        echo "  ~/.gemini/settings.json (add BeforeTool hook)"
    fi
fi
if [ "$codex_available" -eq 1 ]; then
    echo ""
    echo "=========================================="
    echo "  CODEX USERS"
    echo "=========================================="
    echo ""
    if [ "$skip_codex" -eq 1 ]; then
        echo "Codex was detected, but the integration was skipped (${skip_codex_source})."
        echo "No files under ${CODEX_DIR} were written or removed. The shared agent"
        echo "skills in ~/.agents/skills serve multiple agents and are still installed."
        echo "Re-run without the opt-out to add the Stop hook."
    else
        echo "Restart Codex Desktop or CLI after installing."
        if [ "$codex_hook_configured" -eq 1 ]; then
            echo "Plan review is configured through the Codex Stop hook."
        else
            echo "An existing Plannotator Codex Stop hook was preserved."
            echo "To also register asis, re-run with --codex-hook."
        fi
        echo ""
        if [ "$skip_skills" -eq 1 ]; then
            echo "Skills were skipped (${skip_skills_source}), so no core skills were"
            echo "installed to ~/.agents/skills/. The Stop hook works without them;"
            echo "re-run without the opt-out to add \$asis-review and friends."
        else
            echo "Core skills are installed to ~/.agents/skills/:"
            echo "  \$asis-review"
            echo "  \$asis-annotate <file|url|folder>"
            echo "  \$asis-last"
        fi
    fi
fi
if [ "$kiro_available" -eq 1 ]; then
    echo ""
    echo "=========================================="
    echo "  KIRO CLI USERS"
    echo "=========================================="
    echo ""
    if [ "$skip_kiro" -eq 1 ]; then
        echo "Kiro was detected, but the integration was skipped (${skip_kiro_source})."
        echo "No files under ~/.kiro were written or removed. Re-run without the"
        echo "opt-out to add Kiro skills."
    elif [ "$skip_skills" -eq 1 ]; then
        echo "Kiro was detected, but skills were skipped (${skip_skills_source}), so no"
        echo "Kiro skills or agent were installed. Re-run without the opt-out to add them."
    else
        echo "Kiro skills are installed to ~/.kiro/skills/"
        echo "The Asis agent is installed to ~/.kiro/agents/asis.json"
        echo "Launch it: kiro-cli chat --agent asis"
    fi
fi
if [ "$vibe_available" -eq 1 ]; then
    echo ""
    echo "=========================================="
    echo "  VIBE USERS"
    echo "=========================================="
    echo ""
    if [ "$skip_vibe" -eq 1 ]; then
        echo "Vibe was detected, but the integration was skipped (${skip_vibe_source})."
        echo "No files under ${VIBE_HOME} were written or removed. Re-run without the"
        echo "opt-out to add the plan-review hook and Vibe skills."
    elif [ "$skip_skills" -eq 1 ]; then
        echo "Vibe was detected, and the plan-review hook is installed at ${VIBE_HOME}/hooks.toml."
        echo "Skills were skipped (${skip_skills_source}), so no Vibe skills were installed."
        echo "Re-run without the opt-out to add them."
    else
        echo "Plan review is configured through the Vibe pre_tool hook on exit_plan_mode"
        echo "in ${VIBE_HOME}/hooks.toml (requires Vibe 2.25 or newer)."
        echo ""
        echo "Vibe skills are installed to ${VIBE_SKILLS_DIR}/"
        echo "Note: improve-context (plan-mode enrichment) is not wired for Vibe —"
        echo "only the plan-review gate runs."
    fi
fi
if [ "$qwen_available" -eq 1 ]; then
    echo ""
    echo "=========================================="
    echo "  QWEN CODE USERS"
    echo "=========================================="
    echo ""
    if [ "$skip_qwen" -eq 1 ]; then
        echo "Qwen Code was detected, but the integration was skipped (${skip_qwen_source})."
        echo "No files under ${QWEN_DIR} were written. Re-run without the opt-out to add skills."
    elif [ "$skip_skills" -eq 1 ]; then
        echo "Qwen Code was detected, but skills were skipped (${skip_skills_source})."
        echo "Re-run without the opt-out to add Qwen Code skills."
    elif [ "$qwen_too_old" -eq 1 ]; then
        echo "Qwen Code ${qwen_version} is older than ${QWEN_MIN_VERSION}, so no Qwen Code skills were installed."
    elif [ "$qwen_skills_installed" -eq 1 ]; then
        echo "Skills are installed to ${QWEN_SKILLS_DIR}/:"
        echo "  /asis-review, /asis-annotate, /asis-last"
    fi
fi
echo ""
echo "=========================================="
if [ "$skip_skills" -eq 1 ]; then
    echo "  CLAUDE CODE USERS: BINARY INSTALLED"
else
    echo "  CLAUDE CODE USERS: YOU'RE ALL SET!"
fi
echo "=========================================="
echo ""
if [ "$skip_skills" -eq 1 ]; then
    echo "Skills were skipped (${skip_skills_source}), so the /asis-review,"
    echo "/asis-annotate, and /asis-last commands are NOT installed."
    echo "Re-run the installer without the opt-out to add them."
else
    echo "The /asis-review, /asis-annotate, and /asis-last commands are ready!"
fi

if [ "$skip_skills" -eq 0 ] && [ "$extras_choice" != "yes" ]; then
    echo ""
    echo "Optional skills (compound planning, setup-goal, visual explainer):"
    echo "  npx skills add backnotprop/plannotator/apps/skills/extra --global"
fi

# The full install completed: remember its command-line flags for auto-update.
write_install_flags
