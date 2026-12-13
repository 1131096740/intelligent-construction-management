#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
GIT_BIN="${GIT_BIN:-git}"
SSH_BIN="${SSH_BIN:-ssh}"
SCP_BIN="${SCP_BIN:-scp}"
NODE_BIN="${NODE_BIN:-node}"
RECEIPT_TOOL="$SCRIPT_DIR/local-release-receipt.mjs"
TARGET_SHA=""
RECEIPT_PATH=""
BUNDLE_PATH=""
CONFIRMATION=""
DEPLOY_SCOPE="full"
DEPLOY_CONFIRMATION_MODE="manual"
DEPLOY_CONFIRMATION_TIMEOUT_SECONDS="1800"
DRY_RUN=false

usage() {
  cat <<'USAGE'
Usage: pnpm deploy:mac-direct --target-sha <sha> --receipt <absolute-path> \
  --confirm 'DEPLOY JGZG PRODUCTION' [--bundle <absolute-tar-gz-path>] \
  [--scope full|api-only] [--confirmation-mode manual|immediate] \
  [--confirmation-timeout-seconds <seconds>] [--dry-run]

Required local configuration (never commit these values):
  JGZG_DEPLOY_HOST
  JGZG_DEPLOY_USER
  JGZG_DEPLOY_IDENTITY_FILE
  JGZG_DEPLOY_KNOWN_HOSTS
Optional:
  JGZG_DEPLOY_PORT (defaults to 22)
USAGE
}

fail() {
  echo "local deployment: $*" >&2
  exit 1
}

while (( $# > 0 )); do
  case "$1" in
    --target-sha)
      [[ $# -ge 2 ]] || fail "--target-sha requires a 40-character SHA"
      TARGET_SHA=$2
      shift 2
      ;;
    --receipt)
      [[ $# -ge 2 ]] || fail "--receipt requires an absolute path"
      RECEIPT_PATH=$2
      shift 2
      ;;
    --bundle)
      [[ $# -ge 2 ]] || fail "--bundle requires an absolute path"
      BUNDLE_PATH=$2
      shift 2
      ;;
    --confirm)
      [[ $# -ge 2 ]] || fail "--confirm requires the exact production confirmation"
      CONFIRMATION=$2
      shift 2
      ;;
    --scope)
      [[ $# -ge 2 ]] || fail "--scope requires full or api-only"
      DEPLOY_SCOPE=$2
      shift 2
      ;;
    --confirmation-mode)
      [[ $# -ge 2 ]] || fail "--confirmation-mode requires manual or immediate"
      DEPLOY_CONFIRMATION_MODE=$2
      shift 2
      ;;
    --confirmation-timeout-seconds)
      [[ $# -ge 2 ]] || fail "--confirmation-timeout-seconds requires a positive integer"
      DEPLOY_CONFIRMATION_TIMEOUT_SECONDS=$2
      shift 2
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      fail "unknown argument: $1"
      ;;
  esac
done

[[ "$TARGET_SHA" =~ ^[0-9a-f]{40}$ ]] || fail "target SHA must be a lowercase 40-character commit ID"
[[ "$RECEIPT_PATH" == /* ]] || fail "receipt path must be absolute"
[[ "$CONFIRMATION" == "DEPLOY JGZG PRODUCTION" ]] ||
  fail "production confirmation must exactly match DEPLOY JGZG PRODUCTION"
case "$DEPLOY_SCOPE" in
  full|api-only)
    ;;
  *)
    fail "deployment scope must be full or api-only"
    ;;
esac
case "$DEPLOY_CONFIRMATION_MODE" in
  manual|immediate)
    ;;
  *)
    fail "deployment confirmation mode must be manual or immediate"
    ;;
esac
[[ "$DEPLOY_CONFIRMATION_TIMEOUT_SECONDS" =~ ^[1-9][0-9]*$ ]] &&
  (( DEPLOY_CONFIRMATION_TIMEOUT_SECONDS <= 3600 )) ||
  fail "deployment confirmation timeout must be between 1 and 3600 seconds"
[[ "$DEPLOY_SCOPE" != "full" || "$DEPLOY_CONFIRMATION_MODE" == "manual" ]] ||
  fail "full deployments require manual confirmation mode"

: "${JGZG_DEPLOY_HOST:?JGZG_DEPLOY_HOST is required}"
: "${JGZG_DEPLOY_USER:?JGZG_DEPLOY_USER is required}"
: "${JGZG_DEPLOY_IDENTITY_FILE:?JGZG_DEPLOY_IDENTITY_FILE is required}"
: "${JGZG_DEPLOY_KNOWN_HOSTS:?JGZG_DEPLOY_KNOWN_HOSTS is required}"
JGZG_DEPLOY_PORT="${JGZG_DEPLOY_PORT:-22}"

[[ "$JGZG_DEPLOY_HOST" =~ ^[A-Za-z0-9.-]+$ ]] || fail "deployment host is invalid"
[[ "$JGZG_DEPLOY_USER" =~ ^[A-Za-z_][A-Za-z0-9_-]*$ ]] || fail "deployment user is invalid"
[[ "$JGZG_DEPLOY_PORT" =~ ^[1-9][0-9]{0,4}$ ]] && (( JGZG_DEPLOY_PORT <= 65535 )) ||
  fail "deployment port is invalid"
[[ -f "$JGZG_DEPLOY_IDENTITY_FILE" && ! -L "$JGZG_DEPLOY_IDENTITY_FILE" ]] ||
  fail "deployment identity file must be a regular file"
[[ -f "$JGZG_DEPLOY_KNOWN_HOSTS" && ! -L "$JGZG_DEPLOY_KNOWN_HOSTS" ]] ||
  fail "deployment known-hosts file must be a regular file"
[[ -f "$RECEIPT_PATH" && ! -L "$RECEIPT_PATH" ]] || fail "release receipt must be a regular file"

if ! receipt_error="$("$NODE_BIN" "$RECEIPT_TOOL" --validate --receipt "$RECEIPT_PATH" --candidate-sha "$TARGET_SHA" 2>&1)"; then
  fail "$receipt_error"
fi

BUNDLE_FILENAME=""
if [[ -n "$BUNDLE_PATH" ]]; then
  [[ "$BUNDLE_PATH" == /* && "$BUNDLE_PATH" != *$'\n'* && "$BUNDLE_PATH" != *$'\r'* ]] ||
    fail "bundle path must be an absolute single-line path"
  [[ -f "$BUNDLE_PATH" && ! -L "$BUNDLE_PATH" && -r "$BUNDLE_PATH" ]] ||
    fail "release bundle must be a readable non-symlink regular file"
  [[ -f "${BUNDLE_PATH}.sha256" && ! -L "${BUNDLE_PATH}.sha256" && -r "${BUNDLE_PATH}.sha256" ]] ||
    fail "release bundle sidecar .sha256 must exist as a readable non-symlink regular file"
  BUNDLE_FILENAME="$(basename -- "$BUNDLE_PATH")"
  [[ "$BUNDLE_FILENAME" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.tar\.gz$ ]] ||
    fail "release bundle filename is invalid"

  expected_bundle_sha="$(awk 'NR == 1 {print $1}' "${BUNDLE_PATH}.sha256" | tr '[:upper:]' '[:lower:]')"
  [[ "$expected_bundle_sha" =~ ^[0-9a-f]{64}$ ]] ||
    fail "release bundle sidecar .sha256 is invalid"
  if command -v sha256sum >/dev/null 2>&1; then
    actual_bundle_sha="$(sha256sum "$BUNDLE_PATH" | awk '{print $1}' | tr '[:upper:]' '[:lower:]')"
  elif command -v shasum >/dev/null 2>&1; then
    actual_bundle_sha="$(shasum -a 256 "$BUNDLE_PATH" | awk '{print $1}' | tr '[:upper:]' '[:lower:]')"
  else
    fail "neither sha256sum nor shasum is available"
  fi
  [[ "$expected_bundle_sha" == "$actual_bundle_sha" ]] ||
    fail "release bundle .sha256 mismatch"

  manifest_json="$(tar -xOzf "$BUNDLE_PATH" release/release-manifest.json 2>/dev/null)" ||
    fail "release bundle is missing release/release-manifest.json"
  MANIFEST_JSON="$manifest_json" TARGET_SHA="$TARGET_SHA" "$NODE_BIN" - <<'BUNDLE_CHECK'
const manifest = JSON.parse(process.env.MANIFEST_JSON || "{}");
const expectedSha = process.env.TARGET_SHA;
if (manifest.schemaVersion !== 1 || manifest.gitSha !== expectedSha) {
  console.error("release bundle gitSha does not match target SHA");
  process.exit(1);
}
if (manifest.platform !== "linux" || manifest.arch !== "x64") {
  console.error(`release bundle platform/arch (${manifest.platform}/${manifest.arch}) must be linux/x64 for production`);
  process.exit(1);
}
if (manifest.api?.prodDepsPruned !== true || manifest.api?.hasPrismaClient !== true) {
  console.error("release bundle must have prodDepsPruned === true and hasPrismaClient === true");
  process.exit(1);
}
BUNDLE_CHECK
fi

cd "$REPO_ROOT"
[[ "$($GIT_BIN rev-parse HEAD)" == "$TARGET_SHA" ]] ||
  fail "target SHA does not match the local checkout HEAD"
[[ -z "$($GIT_BIN status --porcelain=v1 --untracked-files=all)" ]] ||
  fail "local candidate worktree must be clean"
$GIT_BIN fetch --no-tags origin main:refs/remotes/origin/main
$GIT_BIN cat-file -e "$TARGET_SHA^{commit}"
[[ "$($GIT_BIN rev-parse refs/remotes/origin/main)" == "$TARGET_SHA" ]] ||
  fail "target SHA does not match origin/main"

if [[ "$DRY_RUN" == true ]]; then
  if [[ -n "$BUNDLE_PATH" ]]; then
    printf 'Dry run passed for %s (scope: %s, confirmation: %s, bundle: %s). SSH was not invoked.\n' \
      "$TARGET_SHA" "$DEPLOY_SCOPE" "$DEPLOY_CONFIRMATION_MODE" "$BUNDLE_PATH"
  else
    printf 'Dry run passed for %s (scope: %s, confirmation: %s). SSH was not invoked.\n' \
      "$TARGET_SHA" "$DEPLOY_SCOPE" "$DEPLOY_CONFIRMATION_MODE"
  fi
  exit 0
fi

ssh_common_opts=(
  -i "$JGZG_DEPLOY_IDENTITY_FILE"
  -o ServerAliveInterval=15
  -o ServerAliveCountMax=4
  -o TCPKeepAlive=yes
  -o IdentitiesOnly=yes
  -o StrictHostKeyChecking=yes
  -o "UserKnownHostsFile=$JGZG_DEPLOY_KNOWN_HOSTS"
)

if [[ -n "$BUNDLE_PATH" ]]; then
  "$SSH_BIN" \
    "${ssh_common_opts[@]}" \
    -p "$JGZG_DEPLOY_PORT" \
    "$JGZG_DEPLOY_USER@$JGZG_DEPLOY_HOST" \
    "install -d -m 0700 /srv/jiangkong/.deploy-bundles"

  "$SCP_BIN" \
    "${ssh_common_opts[@]}" \
    -P "$JGZG_DEPLOY_PORT" \
    "$BUNDLE_PATH" \
    "${BUNDLE_PATH}.sha256" \
    "$JGZG_DEPLOY_USER@$JGZG_DEPLOY_HOST:/srv/jiangkong/.deploy-bundles/"
fi

"$SSH_BIN" \
  "${ssh_common_opts[@]}" \
  -p "$JGZG_DEPLOY_PORT" \
  "$JGZG_DEPLOY_USER@$JGZG_DEPLOY_HOST" \
  "env TARGET_SHA=$TARGET_SHA DEPLOY_SCOPE=$DEPLOY_SCOPE DEPLOY_CONFIRMATION_MODE=$DEPLOY_CONFIRMATION_MODE DEPLOY_CONFIRMATION_TIMEOUT_SECONDS=$DEPLOY_CONFIRMATION_TIMEOUT_SECONDS BUNDLE_FILENAME=$BUNDLE_FILENAME bash -s" <<'REMOTE_DEPLOY'
set -euo pipefail

assert_clean_release_tree() {
  local entry status_output
  if ! status_output="$(git status --porcelain=v1 --untracked-files=all)"; then
    echo "unable to inspect the production release tree" >&2
    return 1
  fi
  while IFS= read -r entry; do
    case "$entry" in
      "" | "?? .deploy-backups/"* | "?? deploy.sh" | "?? deploy.sh.bak-20260706")
        ;;
      *)
        echo "release tree contains a non-allowlisted change: $entry" >&2
        exit 1
        ;;
    esac
  done <<< "$status_output"
}

assert_dependency_tree_writable() {
  local path
  for path in \
    /opt/jiangkong \
    /opt/jiangkong/node_modules \
    /opt/jiangkong/node_modules/.bin \
    /opt/jiangkong/services/api/node_modules \
    /opt/jiangkong/apps/web-admin/node_modules; do
    if [[ -e "$path" ]] &&
      { [[ ! -d "$path" ]] || [[ ! -w "$path" ]]; }; then
      echo "deployment dependency path is not writable by $(id -un): $path" >&2
      return 1
    fi
  done
}

# Held by the detached worker too; reject overlapping deployment before checkout.
deploy_umask="$(umask)"
umask 077
exec 9>/srv/jiangkong/.deploy.lock
umask "$deploy_umask"
flock --nonblock 9 || { echo "Another deployment still owns the server lock" >&2; exit 1; }
git config --global --replace-all safe.directory /opt/jiangkong
cd /opt/jiangkong
assert_clean_release_tree
if [[ -z "${BUNDLE_FILENAME:-}" ]]; then
  assert_dependency_tree_writable
fi
git fetch origin main
git cat-file -e "$TARGET_SHA^{commit}"
git merge-base --is-ancestor "$TARGET_SHA" origin/main
git merge --ff-only "$TARGET_SHA"
test "$(git rev-parse HEAD)" = "$TARGET_SHA"
assert_clean_release_tree
git rev-parse HEAD

if [[ -n "${BUNDLE_FILENAME:-}" ]]; then
  bundle_dir="/srv/jiangkong/.deploy-bundles"
  bundle_dir_mode="$(stat -c '%u:%a' "$bundle_dir" 2>/dev/null || stat -f '%u:%Lp' "$bundle_dir")"
  test "$bundle_dir_mode" = "$(id -u):700"
  bundle_path="$bundle_dir/$BUNDLE_FILENAME"
  test -f "$bundle_path" -a ! -L "$bundle_path"
  test -f "${bundle_path}.sha256" -a ! -L "${bundle_path}.sha256"
  (cd "$bundle_dir" && sha256sum -c "${BUNDLE_FILENAME}.sha256")
  if [[ -f /etc/nginx/conf.d/jiangkong-upstream-active.conf && -f /etc/systemd/system/jiangkong-api@.service ]]; then
    bash /opt/jiangkong/deploy/blue-green/deploy-blue-green.sh --bundle "$bundle_path"
  else
    export RELEASE_BUNDLE_PATH="$bundle_path"
    bash /opt/jiangkong/scripts/ops/deploy-production-session.sh
  fi
else
  bash /opt/jiangkong/scripts/ops/deploy-production-session.sh
fi
REMOTE_DEPLOY
