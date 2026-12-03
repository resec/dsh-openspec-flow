#!/bin/sh
# Bootstrap entrypoint. This file must work on a host without a qualifying
# Node: it discovers a host runtime, or downloads and verifies the pinned one
# into the clone before handing the remaining work to scripts/bootstrap.mjs.
set -eu

ROOT=$(CDPATH= cd "$(dirname "$0")/.." && pwd)
MIRROR=${NODE_DIST_MIRROR:-https://nodejs.org/dist}
SHARED=
DEPS_ONLY=0

usage() {
  cat <<'EOF'
Usage: scripts/bootstrap.sh [options] [-- bootstrap options]

Resolve a Node 24 runtime, then install dependencies, Git hooks, the
Playwright Chromium binary and run the lab doctor and tests.

Options:
  --help                 Show this usage and exit.
  --print-node-version   Print the baseline Node version and exit.
  --print-asset          Print the Node tarball name for this platform and exit.
  --print-candidate-paths Print the global Node roots this script inspects.
  --print-shared-root    Print the resolved shared root and exit.
  --deps-only            Prepare tools, dependencies and the record only; skip hooks, the lab doctor and tests.
  --node-mirror URL      Node distribution mirror (default https://nodejs.org/dist).
  --full                 Run verification and the lab instead of the plain test suite.
  --skip-test            Skip npm test.
  --skip-install         Reuse node_modules instead of running npm ci.
  --skip-playwright      Skip the Playwright browser installation.
  --playwright-host URL  Chromium download host (PLAYWRIGHT_DOWNLOAD_HOST).
  --reset-browsers       Remove the current Playwright browser bucket before installing Chromium.
  --force                Continue past the free-disk threshold.
  --registry URL         npm registry for npm ci and npx.

The script never edits shell rc files, global Git configuration or DSH
profiles, and never runs the CLI's init or update commands.
EOF
}

baseline_version() {
  sed -n '/"node"[[:space:]]*:/,/}/p' "$ROOT/coverage.baseline.json" \
    | sed -E -n 's/.*"version"[[:space:]]*:[[:space:]]*"v?([0-9][0-9.]*)".*/\1/p' \
    | head -n 1
}

detect_platform() {
  case "$(uname -s)" in
    Darwin) echo darwin ;;
    Linux) echo linux ;;
    *) echo "bootstrap: unsupported platform $(uname -s); use macOS or Linux" >&2; return 1 ;;
  esac
}

detect_arch() {
  case "$(uname -m)" in
    arm64|aarch64) echo arm64 ;;
    x86_64|amd64) echo x64 ;;
    *) echo "bootstrap: unsupported architecture $(uname -m)" >&2; return 1 ;;
  esac
}

print_asset() {
  version=$(baseline_version)
  [ -n "$version" ] || { echo "bootstrap: coverage.baseline.json has no node.version" >&2; exit 1; }
  platform=$(detect_platform) || exit 1
  arch=$(detect_arch) || exit 1
  echo "node-v${version}-${platform}-${arch}.tar.gz"
}

print_candidate_paths() {
  printf '%s\n' \
    "$HOME/.local/share/fnm/node-versions" \
    "$HOME/.nvm/versions/node" \
    "$HOME/.volta/tools/image/node" \
    "$HOME/.asdf/installs/nodejs" \
    "/opt/homebrew/opt/node@24/bin/node" \
    "/usr/local/opt/node@24/bin/node" \
    "/home/linuxbrew/.linuxbrew/opt/node@24/bin/node"
}

resolve_shared() {
  if [ -n "${OPENSPEC_FLOW_SHARED_ROOT:-}" ]; then
    SHARED=$OPENSPEC_FLOW_SHARED_ROOT
  else
    main=$(git -C "$ROOT" worktree list --porcelain 2>/dev/null | sed -n 's/^worktree //p' | head -n 1 || true)
    [ -n "$main" ] || main=$ROOT
    SHARED="$main/.cache/openspec-flow/shared"
  fi
  case "$SHARED" in
    /*) ;;
    *) echo "bootstrap: the shared root must be absolute: $SHARED" >&2; exit 1 ;;
  esac
  case "$SHARED" in
    *'
'*|*'
'*) echo "bootstrap: the shared root must not contain CR or LF" >&2; exit 1 ;;
  esac
}

NODE_LOCK=
node_lock_acquire() {
  NODE_LOCK="$SHARED/toolchain/node/${VERSION}.install.lock"
  attempts=0
  while ! mkdir "$NODE_LOCK" 2>/dev/null; do
    if [ -f "$NODE_LOCK/pid" ]; then
      owner=$(cat "$NODE_LOCK/pid" 2>/dev/null || true)
      if [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; then
        rm -rf "$NODE_LOCK"
        continue
      fi
    fi
    attempts=$((attempts + 1))
    [ "$attempts" -lt 600 ] || { echo "bootstrap: timed out waiting for the Node ${VERSION} bucket lock" >&2; exit 1; }
    sleep 1
  done
  printf '%s' "$$" > "$NODE_LOCK/pid"
  trap 'rm -rf "$NODE_LOCK"' EXIT
}

node_lock_release() {
  rm -rf "$NODE_LOCK"
  trap - EXIT
}

node_version() {
  "$1" --version 2>/dev/null || true
}

# Whether the candidate runtime meets the primary major and engines.node range
# declared in package.json. bootstrap-lib.mjs owns that comparison so this shell
# and the bootstrap.mjs preflight cannot drift; the candidate runs the check.
# Status 1 means this candidate misses the requirement, and status 3 means the
# candidate's own version string is unusable (an RC or nightly install under a
# version manager); both are candidate misses, so the caller tries the next one.
# Any other status means the requirement itself could not be evaluated (unusable
# engines.node or coverage.config.json), which no candidate can fix: the probe's
# own diagnostic is surfaced and bootstrap stops with that status instead of
# downloading the pinned tarball only to fail in the preflight.
qualifies() {
  qualifies_stderr=$("$1" "$ROOT/scripts/bootstrap-lib.mjs" qualifies "$2" 2>&1 >/dev/null)
  qualifies_status=$?
  case "$qualifies_status" in
    0) return 0 ;;
    1 | 3) return 1 ;;
    *)
      echo "bootstrap: cannot evaluate package.json engines.node" >&2
      [ -z "$qualifies_stderr" ] || printf '%s\n' "$qualifies_stderr" >&2
      exit "$qualifies_status"
      ;;
  esac
}

version_gt() {
  left=${1#v}
  right=${2#v}
  left_major=${left%%.*}; left_rest=${left#*.}; left_minor=${left_rest%%.*}; left_patch=${left_rest#*.}; left_patch=${left_patch%%[!0-9]*}
  right_major=${right%%.*}; right_rest=${right#*.}; right_minor=${right_rest%%.*}; right_patch=${right_rest#*.}; right_patch=${right_patch%%[!0-9]*}
  [ "$left_major" -ne "$right_major" ] && { [ "$left_major" -gt "$right_major" ]; return $?; }
  [ "$left_minor" -ne "$right_minor" ] && { [ "$left_minor" -gt "$right_minor" ]; return $?; }
  [ "$left_patch" -gt "$right_patch" ]
}

BEST_PATH=
BEST_VERSION=
consider() {
  candidate=$1
  [ -n "$candidate" ] || return 0
  [ -x "$candidate" ] || return 0
  version=$(node_version "$candidate")
  [ -n "$version" ] || return 0
  qualifies "$candidate" "$version" || return 0
  if [ -z "$BEST_VERSION" ] || version_gt "$version" "$BEST_VERSION"; then
    BEST_PATH=$candidate
    BEST_VERSION=$version
  fi
}

for arg in "$@"; do
  case "$arg" in
    --help)
      usage
      exit 0
      ;;
    --print-node-version)
      baseline_version
      exit 0
      ;;
    --)
      break
      ;;
    --print-asset)
      print_asset
      exit 0
      ;;
    --print-candidate-paths)
      print_candidate_paths
      exit 0
      ;;
    --print-shared-root)
      resolve_shared
      printf '%s\n' "$SHARED"
      exit 0
      ;;
  esac
done

# Options this file does not handle are moved to the tail of "$@", which then
# holds exactly the arguments for bootstrap.mjs. Moving whole words keeps a
# value containing spaces in one argument instead of splitting it.
pending=$#
while [ "$pending" -gt 0 ]; do
  arg=$1
  shift
  pending=$((pending - 1))
  case "$arg" in
    --)
      while [ "$pending" -gt 0 ]; do
        arg=$1
        shift
        pending=$((pending - 1))
        set -- "$@" "$arg"
      done
      break
      ;;
    --node-mirror)
      [ "$pending" -ge 1 ] || { echo "bootstrap: --node-mirror needs a value" >&2; exit 2; }
      MIRROR=$1
      shift
      pending=$((pending - 1))
      ;;
    --node-mirror=*)
      MIRROR=${arg#*=}
      ;;
    --deps-only)
      DEPS_ONLY=1
      ;;
    *)
      set -- "$@" "$arg"
      ;;
  esac
done

resolve_shared
export OPENSPEC_FLOW_SHARED_ROOT="$SHARED"
export OPENSPEC_FLOW_WORKTREE_ROOT="$ROOT"
if [ "$DEPS_ONLY" = "1" ]; then
  export OPENSPEC_FLOW_DEPS_ONLY=1
fi

consider "$(command -v node 2>/dev/null || true)"
consider "/opt/homebrew/opt/node@24/bin/node"
consider "/usr/local/opt/node@24/bin/node"
consider "/home/linuxbrew/.linuxbrew/opt/node@24/bin/node"
for candidate in "$HOME"/.local/share/fnm/node-versions/*/installation/bin/node \
  "$HOME"/.nvm/versions/node/*/bin/node \
  "$HOME"/.volta/tools/image/node/*/bin/node \
  "$HOME"/.asdf/installs/nodejs/*/bin/node; do
  consider "$candidate"
done

if [ -n "$BEST_PATH" ]; then
  PATH="$(dirname "$BEST_PATH"):$PATH"
  export PATH
  export OPENSPEC_FLOW_NODE_SOURCE=host
  exec "$BEST_PATH" "$ROOT/scripts/bootstrap.mjs" "$@"
fi

VERSION=$(baseline_version)
[ -n "$VERSION" ] || { echo "bootstrap: coverage.baseline.json has no node.version" >&2; exit 1; }
PLATFORM=$(detect_platform) || exit 1
ARCH=$(detect_arch) || exit 1

ASSET="node-v${VERSION}-${PLATFORM}-${ARCH}.tar.gz"
BUCKET="$SHARED/toolchain/node/${VERSION}"
if [ -x "$BUCKET/bin/node" ] && [ -f "$BUCKET/.complete" ]; then
  mkdir -p "$ROOT/.cache/toolchain"
  ln -sfn "$BUCKET" "$ROOT/.cache/toolchain/node"
  PATH="$BUCKET/bin:$PATH"
  export PATH
  export OPENSPEC_FLOW_NODE_SOURCE=bucket
  exec "$BUCKET/bin/node" "$ROOT/scripts/bootstrap.mjs" "$@"
fi

mkdir -p "$SHARED/toolchain/node" "$ROOT/.cache/toolchain"
node_lock_acquire
if [ -x "$BUCKET/bin/node" ] && [ -f "$BUCKET/.complete" ]; then
  node_lock_release
  ln -sfn "$BUCKET" "$ROOT/.cache/toolchain/node"
  PATH="$BUCKET/bin:$PATH"
  export PATH
  export OPENSPEC_FLOW_NODE_SOURCE=bucket
  exec "$BUCKET/bin/node" "$ROOT/scripts/bootstrap.mjs" "$@"
fi
URL="${MIRROR%/}/v${VERSION}/${ASSET}"
SUM_URL="${MIRROR%/}/v${VERSION}/SHASUMS256.txt"
TARBALL="$SHARED/toolchain/node/${VERSION}.tar.gz"
SUMS="$SHARED/toolchain/node/SHASUMS256-${VERSION}.txt"

echo "bootstrap: downloading Node ${VERSION} from $URL"
curl -fsSL "$URL" -o "$TARBALL"
curl -fsSL "$SUM_URL" -o "$SUMS"
EXPECTED=$(awk -v asset="$ASSET" '$2 == asset { print $1; exit }' "$SUMS")
[ -n "$EXPECTED" ] || { echo "bootstrap: no checksum for $ASSET" >&2; exit 1; }
if command -v shasum >/dev/null 2>&1; then
  ACTUAL=$(shasum -a 256 "$TARBALL" | awk '{ print $1 }')
elif command -v sha256sum >/dev/null 2>&1; then
  ACTUAL=$(sha256sum "$TARBALL" | awk '{ print $1 }')
else
  echo "bootstrap: no sha256 tool (shasum or sha256sum)" >&2
  exit 1
fi
[ "$EXPECTED" = "$ACTUAL" ] || { echo "bootstrap: checksum mismatch for $ASSET" >&2; exit 1; }

rm -rf "$BUCKET"
mkdir -p "$BUCKET"
tar -xzf "$TARBALL" -C "$BUCKET" --strip-components=1
[ -x "$BUCKET/bin/node" ] || { echo "bootstrap: extracted Node is missing $BUCKET/bin/node" >&2; exit 1; }
printf '%s\n' "$VERSION" > "$BUCKET/.complete"
node_lock_release
ln -sfn "$BUCKET" "$ROOT/.cache/toolchain/node"
PATH="$BUCKET/bin:$PATH"
export PATH
export OPENSPEC_FLOW_NODE_SOURCE=bucket
exec "$BUCKET/bin/node" "$ROOT/scripts/bootstrap.mjs" "$@"
