#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="${REPO_ROOT_OVERRIDE:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
API_RUNTIME_DIR="${API_RUNTIME_DIR:-/srv/jiangkong/apps/api}"
WEB_RUNTIME_DIR="${WEB_RUNTIME_DIR:-/srv/jiangkong/apps/web-admin}"
DEPLOY_SCOPE="${DEPLOY_SCOPE:-full}"
DEPLOY_CONFIRMATION_MODE="${DEPLOY_CONFIRMATION_MODE:-immediate}"
DEPLOY_CONFIRMATION_DIR="${DEPLOY_CONFIRMATION_DIR:-/run/jiangkong-deploy}"
DEPLOY_CONFIRMATION_FILE="${DEPLOY_CONFIRMATION_FILE:-}"
DEPLOY_CONFIRMATION_TIMEOUT_SECONDS="${DEPLOY_CONFIRMATION_TIMEOUT_SECONDS:-1800}"
TARGET_SHA="${TARGET_SHA:-}"
API_ENV_FILE="${API_ENV_FILE:-/etc/jiangkong/api.env}"
DATABASE_MIGRATION_ENV_FILE="${DATABASE_MIGRATION_ENV_FILE:-/etc/jiangkong/db-migration.env}"
API_SERVICE="${API_SERVICE:-jiangkong-api}"
BACKUP_DIR="${BACKUP_DIR:-/srv/jiangkong-backups/db}"
DB_BACKUP_ENV_FILE="${DB_BACKUP_ENV_FILE:-/etc/jiangkong/db-backup.env}"
DB_BACKUP_DATABASE_ENV_FILE="${DB_BACKUP_DATABASE_ENV_FILE:-/etc/jiangkong/db-backup-database.env}"
BACKUP_RUN_AS_ROOT="${BACKUP_RUN_AS_ROOT:-true}"
DEPLOY_COREPACK_HOME="${DEPLOY_COREPACK_HOME:-${XDG_CACHE_HOME:-$HOME/.cache}/node/corepack}"
STAGING_PARENT_DIR="${STAGING_PARENT_DIR:-/srv/jiangkong}"
ROLLBACK_PARENT_DIR="${ROLLBACK_PARENT_DIR:-/srv/jiangkong}"
LIVENESS_URL="${LIVENESS_URL:-${HEALTH_URL:-http://127.0.0.1:3000/health}}"
READINESS_URL="${READINESS_URL:-http://127.0.0.1:3000/health/readiness}"
HEALTH_ATTEMPTS="${HEALTH_ATTEMPTS:-15}"
BACKUP_SCRIPT="${BACKUP_SCRIPT:-$REPO_ROOT/scripts/ops/db-backup.sh}"
DB_BACKUP_TRANSFER_SCRIPT="${DB_BACKUP_TRANSFER_SCRIPT:-$REPO_ROOT/scripts/ops/cos-backup-transfer.mjs}"
RUNTIME_HEALTH_SCRIPT="${RUNTIME_HEALTH_SCRIPT:-$REPO_ROOT/scripts/ops/check-runtime-health.sh}"
PRUNE_RELEASES_SCRIPT="${PRUNE_RELEASES_SCRIPT:-$REPO_ROOT/deploy/ops/prune-old-releases.sh}"
DEPLOY_AUTO_PRUNE_ENABLED="${DEPLOY_AUTO_PRUNE_ENABLED:-true}"
DEPLOY_RETENTION_KEEP_COUNT="${DEPLOY_RETENTION_KEEP_COUNT:-3}"
EXTERNAL_CANARY_BASE_URL="${EXTERNAL_CANARY_BASE_URL:-https://jgzg.site}"
EXTERNAL_CANARY_READINESS_PATH="${EXTERNAL_CANARY_READINESS_PATH:-/api/health/readiness}"
EXTERNAL_CANARY_AUTH_CHECK_PATH="${EXTERNAL_CANARY_AUTH_CHECK_PATH:-/api/contracts}"
EXTERNAL_CANARY_TIMEOUT_SECONDS="${EXTERNAL_CANARY_TIMEOUT_SECONDS:-10}"
if [[ -z "${EXTERNAL_CANARY_ENABLED:-}" ]]; then
  if [[ -z "${REPO_ROOT_OVERRIDE:-}" ]]; then
    EXTERNAL_CANARY_ENABLED=true
  else
    EXTERNAL_CANARY_ENABLED=false
  fi
fi
RUNTIME_MANIFEST_TOOL="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/runtime-manifest.py"
DEPLOY_EVIDENCE_DIR="${DEPLOY_EVIDENCE_DIR:-}"
RELEASE_BUNDLE_PATH="${RELEASE_BUNDLE_PATH:-}"
HOST_PLATFORM_OVERRIDE="${HOST_PLATFORM_OVERRIDE:-}"
HOST_ARCH_OVERRIDE="${HOST_ARCH_OVERRIDE:-}"
PRISMA_CLI_BIN="${PRISMA_CLI_BIN:-}"
SYSTEMD_UNIT_DIR="${SYSTEMD_UNIT_DIR:-/etc/systemd/system}"
DRAFT_RETENTION_SERVICE_SOURCE="${DRAFT_RETENTION_SERVICE_SOURCE:-$REPO_ROOT/scripts/ops/systemd/jiangkong-draft-retention.service}"
DRAFT_RETENTION_TIMER_SOURCE="${DRAFT_RETENTION_TIMER_SOURCE:-$REPO_ROOT/scripts/ops/systemd/jiangkong-draft-retention.timer}"
PRISTINE_DRAFT_RECEIPT_PURGE_SERVICE_SOURCE="${PRISTINE_DRAFT_RECEIPT_PURGE_SERVICE_SOURCE:-$REPO_ROOT/scripts/ops/systemd/jiangkong-pristine-draft-deletion-receipt-purge.service}"
PRISTINE_DRAFT_RECEIPT_PURGE_TIMER_SOURCE="${PRISTINE_DRAFT_RECEIPT_PURGE_TIMER_SOURCE:-$REPO_ROOT/scripts/ops/systemd/jiangkong-pristine-draft-deletion-receipt-purge.timer}"
BUNDLE_EXTRACT_DIR=""
BUNDLE_RELEASE_DIR=""
STAGING_DIR=""
ROLLBACK_DIR=""
STOP_ATTEMPTED=false
RUNTIME_SNAPSHOT_READY=false
RUNTIME_REPLACEMENT_STARTED=false
DEPLOY_SUCCEEDED=false
DEPLOY_WEB=false

while (( $# > 0 )); do
  case "$1" in
    --bundle)
      if (( $# < 2 )); then
        echo "--bundle requires an archive path" >&2
        exit 1
      fi
      RELEASE_BUNDLE_PATH=$2
      shift 2
      ;;
    *)
      echo "unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

capture_manifest() {
  python3 "$RUNTIME_MANIFEST_TOOL" capture --root "$1" --manifest "$DEPLOY_EVIDENCE_DIR/$2.json"
}

compare_manifest() {
  python3 "$RUNTIME_MANIFEST_TOOL" compare --expected "$DEPLOY_EVIDENCE_DIR/$2.json" \
    --root "$1" --actual-manifest "$DEPLOY_EVIDENCE_DIR/$3.actual.json" \
    --receipt "$DEPLOY_EVIDENCE_DIR/$3.diff.json"
}

case "$DEPLOY_SCOPE" in
  full)
    DEPLOY_WEB=true
    ;;
  api-only)
    ;;
  *)
    echo "DEPLOY_SCOPE must be full or api-only" >&2
    exit 1
    ;;
esac
echo "Deployment scope: $DEPLOY_SCOPE"

case "$DEPLOY_CONFIRMATION_MODE" in
  immediate | manual)
    ;;
  *)
    echo "DEPLOY_CONFIRMATION_MODE must be immediate or manual" >&2
    exit 1
    ;;
esac

if [[ "$DEPLOY_CONFIRMATION_MODE" == manual ]] &&
  { [[ ! "$DEPLOY_CONFIRMATION_TIMEOUT_SECONDS" =~ ^[1-9][0-9]*$ ]] ||
    (( DEPLOY_CONFIRMATION_TIMEOUT_SECONDS > 3600 )); }; then
  echo "DEPLOY_CONFIRMATION_TIMEOUT_SECONDS must be an integer from 1 to 3600" >&2
  exit 1
fi

if [[ -z "${REPO_ROOT_OVERRIDE:-}" && -z "$RELEASE_BUNDLE_PATH" ]]; then
  echo "Production deployment requires an immutable off-host release bundle (--bundle / RELEASE_BUNDLE_PATH); on-host pnpm install is forbidden." >&2
  exit 1
fi

if [[ -z "${REPO_ROOT_OVERRIDE:-}" ]]; then
  BACKUP_SCRIPT="$REPO_ROOT/scripts/ops/db-backup.sh"
  DB_BACKUP_TRANSFER_SCRIPT="$REPO_ROOT/scripts/ops/cos-backup-transfer.mjs"
  DB_BACKUP_ENV_FILE="/etc/jiangkong/db-backup.env"
  BACKUP_RUN_AS_ROOT=true
fi

if [[ "$BACKUP_RUN_AS_ROOT" != true && "$BACKUP_RUN_AS_ROOT" != false ]]; then
  echo "BACKUP_RUN_AS_ROOT must be true or false" >&2
  exit 1
fi

run_pre_migration_backup() {
  if [[ -z "${REPO_ROOT_OVERRIDE:-}" ]]; then
    sudo --non-interactive env BUSINESS_ENV_FILE="$API_ENV_FILE" DB_BACKUP_ENV_FILE="$DB_BACKUP_ENV_FILE" \
      BACKUP_DIR="$BACKUP_DIR" "$REPO_ROOT/scripts/ops/run-production-db-backup.sh"
    return
  fi
  if [[ "$BACKUP_RUN_AS_ROOT" == true ]]; then
    sudo --non-interactive env -u DATABASE_URL -u PG_DATABASE_URL \
      DATABASE_ENV_FILE="$DB_BACKUP_DATABASE_ENV_FILE" \
      BUSINESS_ENV_FILE="$API_ENV_FILE" \
      DB_BACKUP_READ_ONLY_ROLE_REQUIRED=true \
      DB_BACKUP_ENV_FILE="$DB_BACKUP_ENV_FILE" \
      DB_BACKUP_OFFSITE_REQUIRED=true \
      BACKUP_DIR="$BACKUP_DIR" \
      DB_BACKUP_TRANSFER_SCRIPT="$DB_BACKUP_TRANSFER_SCRIPT" \
      "$BACKUP_SCRIPT"
    return
  fi

  DATABASE_ENV_FILE="$DB_BACKUP_DATABASE_ENV_FILE" \
    BUSINESS_ENV_FILE="$API_ENV_FILE" \
    DB_BACKUP_READ_ONLY_ROLE_REQUIRED=true \
    DB_BACKUP_OFFSITE_REQUIRED=true \
    DB_BACKUP_TRANSFER_SCRIPT="$DB_BACKUP_TRANSFER_SCRIPT" \
    "$BACKUP_SCRIPT"
}

run_prisma_migrations() {
  sudo --non-interactive env \
    COREPACK_HOME="$DEPLOY_COREPACK_HOME" \
    PRISMA_CLI_BIN="$PRISMA_CLI_BIN" \
    bash -s -- "$API_ENV_FILE" "$DATABASE_MIGRATION_ENV_FILE" "$REPO_ROOT" "$BUNDLE_RELEASE_DIR" <<'ROOT_MIGRATION'
set -euo pipefail

api_env_file=$1
migration_env_file=$2
repo_root=$3
bundle_release=${4:-}

read_single_env_value() {
  local env_file=$1
  local variable_name=$2
  local env_file_label=$3
  local value=""
  local value_count=0
  local line=""

  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    case "$line" in
      "$variable_name"=*)
        value_count=$((value_count + 1))
        value="${line#*=}"
        ;;
      *)
        continue
        ;;
    esac
    if [[ "$value" == \"* ]]; then
      if [[ "$value" != *\" || ${#value} -lt 2 ]]; then
        echo "$env_file_label contains an invalid quoted $variable_name" >&2
        exit 1
      fi
      value="${value:1:${#value}-2}"
    elif [[ "$value" == \'* ]]; then
      if [[ "$value" != *\' || ${#value} -lt 2 ]]; then
        echo "$env_file_label contains an invalid quoted $variable_name" >&2
        exit 1
      fi
      value="${value:1:${#value}-2}"
    fi
  done < "$env_file"

  if [[ "$value_count" != 1 || -z "$value" ]]; then
    echo "$env_file_label must contain exactly one non-empty $variable_name" >&2
    exit 1
  fi
  printf '%s' "$value"
}

if [[ ! -r "$api_env_file" ]]; then
  echo "API_ENV_FILE is not readable" >&2
  exit 1
fi
if [[ ! -r "$migration_env_file" ]]; then
  echo "DATABASE_MIGRATION_ENV_FILE is not readable" >&2
  exit 1
fi
migration_env_metadata="$(stat -c '%u:%g:%a' "$migration_env_file" 2>/dev/null || stat -f '%u:%g:%Lp' "$migration_env_file")" || {
  echo "DATABASE_MIGRATION_ENV_FILE metadata cannot be read" >&2
  exit 1
}
if [[ "$migration_env_metadata" != "0:0:600" ]]; then
  echo "DATABASE_MIGRATION_ENV_FILE must be root:root with mode 0600" >&2
  exit 1
fi
if grep -Eq '^[[:space:]]*(export[[:space:]]+)?DATABASE_MIGRATION_URL[[:space:]]*=' "$api_env_file"; then
  echo "API_ENV_FILE must not contain DATABASE_MIGRATION_URL; use DATABASE_MIGRATION_ENV_FILE" >&2
  exit 1
fi

database_url="$(read_single_env_value "$api_env_file" "DATABASE_URL" "API_ENV_FILE")"
operating_ledger_runtime_role="$(read_single_env_value "$api_env_file" "OPERATING_LEDGER_RUNTIME_ROLE" "API_ENV_FILE")"
database_migration_url="$(read_single_env_value "$migration_env_file" "DATABASE_MIGRATION_URL" "DATABASE_MIGRATION_ENV_FILE")"

runtime_database_target="$(DATABASE_URL="$database_url" node - <<'NODE'
try {
  const url = new URL(process.env.DATABASE_URL);
  const user = decodeURIComponent(url.username);
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  const port = url.port || "5432";
  const database = decodeURIComponent(url.pathname.replace(/^\//u, ""));
  if (!user || !host || !database || /[\t\r\n]/u.test(`${user}${host}${port}${database}`)) process.exit(1);
  process.stdout.write([user, host, port, database].join("\t"));
} catch {
  process.exit(1);
}
NODE
)" || {
  echo "API_ENV_FILE DATABASE_URL must be a valid PostgreSQL URL with a user" >&2
  exit 1
}
IFS=$'\t' read -r runtime_database_user runtime_database_host runtime_database_port runtime_database_name <<< "$runtime_database_target"
migration_database_target="$(DATABASE_URL="$database_migration_url" node - <<'NODE'
try {
  const url = new URL(process.env.DATABASE_URL);
  const user = decodeURIComponent(url.username);
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  const port = url.port || "5432";
  const database = decodeURIComponent(url.pathname.replace(/^\//u, ""));
  if (!user || !host || !database || /[\t\r\n]/u.test(`${user}${host}${port}${database}`)) process.exit(1);
  process.stdout.write([user, host, port, database].join("\t"));
} catch {
  process.exit(1);
}
NODE
)" || {
  echo "DATABASE_MIGRATION_ENV_FILE DATABASE_MIGRATION_URL must be a valid PostgreSQL URL with a user" >&2
  exit 1
}
IFS=$'\t' read -r migration_database_user migration_database_host migration_database_port migration_database_name <<< "$migration_database_target"
if [[ "$runtime_database_user" != "$operating_ledger_runtime_role" ||
  "$runtime_database_user" == "$migration_database_user" ||
  "$runtime_database_host" != "$migration_database_host" ||
  "$runtime_database_port" != "$migration_database_port" ||
  "$runtime_database_name" != "$migration_database_name" ||
  "$runtime_database_user" == "postgres" ||
  "$migration_database_user" == "" ]]; then
  echo "DATABASE_URL and DATABASE_MIGRATION_URL must target the same server/database with distinct runtime and owner roles" >&2
  exit 1
fi

if [[ -n "$bundle_release" ]]; then
  prisma_bin="${PRISMA_CLI_BIN:-$bundle_release/api/node_modules/.bin/prisma}"
  if [[ ! -x "$prisma_bin" ]]; then
    echo "Release bundle is missing executable prisma CLI: $prisma_bin" >&2
    exit 1
  fi
  cd "$bundle_release/api"
  CHECKPOINT_DISABLE=1 DATABASE_URL="$database_migration_url" \
    "$prisma_bin" migrate deploy --schema="$bundle_release/api/prisma/schema.prisma"
  ops_dir="$bundle_release/scripts/ops"
  prisma_dir="$bundle_release/api/prisma"
else
  cd "$repo_root"
  DATABASE_URL="$database_migration_url" pnpm --filter @jiangkong/api exec prisma migrate deploy
  ops_dir="$repo_root/scripts/ops"
  prisma_dir="$repo_root/services/api/prisma"
fi
DATABASE_OWNER_URL="$database_migration_url" OPERATING_LEDGER_RUNTIME_ROLE="$operating_ledger_runtime_role" \
  "$ops_dir/operating-ledger-owner-psql.sh" --set=ON_ERROR_STOP=1 \
  --file="$prisma_dir/employee-onboarding-runtime-grants.sql"
DATABASE_OWNER_URL="$database_migration_url" OPERATING_LEDGER_RUNTIME_ROLE="$operating_ledger_runtime_role" \
  "$ops_dir/operating-ledger-owner-psql.sh" --set=ON_ERROR_STOP=1 \
  --file="$prisma_dir/general-procurement-runtime-grants.sql"
DATABASE_OWNER_URL="$database_migration_url" OPERATING_LEDGER_RUNTIME_ROLE="$operating_ledger_runtime_role" \
  "$ops_dir/operating-ledger-owner-psql.sh" --set=ON_ERROR_STOP=1 \
  --file="$prisma_dir/contract-bank-verification-runtime-grants.sql"
DATABASE_OWNER_URL="$database_migration_url" \
  OPERATING_LEDGER_RUNTIME_ROLE="$operating_ledger_runtime_role" \
  ALLOW_PROJECT_PARTICIPANT_FENCE_ROLE_GRANT=true \
  "$ops_dir/grant-project-participating-company-fence-runtime-role.sh"
DATABASE_OWNER_URL="$database_migration_url" OPERATING_LEDGER_RUNTIME_ROLE="$operating_ledger_runtime_role" \
  "$ops_dir/operating-ledger-owner-psql.sh" --set=ON_ERROR_STOP=1 \
  --file="$prisma_dir/operating-ledger-v2-runtime-grants.sql"
DATABASE_OWNER_URL="$database_migration_url" OPERATING_LEDGER_RUNTIME_ROLE="$operating_ledger_runtime_role" \
  "$ops_dir/verify-operating-ledger-runtime-role.sh"
ROOT_MIGRATION
}

install_draft_retention_units() {
  if [[ ! -f "$DRAFT_RETENTION_SERVICE_SOURCE" || ! -f "$DRAFT_RETENTION_TIMER_SOURCE" ]]; then
    echo "Contract draft retention systemd units are missing" >&2
    return 1
  fi
  sudo --non-interactive install -m 0644 \
    "$DRAFT_RETENTION_SERVICE_SOURCE" \
    "$SYSTEMD_UNIT_DIR/jiangkong-draft-retention.service"
  sudo --non-interactive install -m 0644 \
    "$DRAFT_RETENTION_TIMER_SOURCE" \
    "$SYSTEMD_UNIT_DIR/jiangkong-draft-retention.timer"
  sudo --non-interactive systemctl daemon-reload
  echo "Installed contract draft retention units without enabling or starting the timer."
}

install_pristine_draft_receipt_purge_units() {
  if [[ ! -f "$PRISTINE_DRAFT_RECEIPT_PURGE_SERVICE_SOURCE" || ! -f "$PRISTINE_DRAFT_RECEIPT_PURGE_TIMER_SOURCE" ]]; then
    echo "Pristine draft deletion receipt purge systemd units are missing" >&2
    return 1
  fi
  sudo --non-interactive install -m 0644 \
    "$PRISTINE_DRAFT_RECEIPT_PURGE_SERVICE_SOURCE" \
    "$SYSTEMD_UNIT_DIR/jiangkong-pristine-draft-deletion-receipt-purge.service"
  sudo --non-interactive install -m 0644 \
    "$PRISTINE_DRAFT_RECEIPT_PURGE_TIMER_SOURCE" \
    "$SYSTEMD_UNIT_DIR/jiangkong-pristine-draft-deletion-receipt-purge.timer"
  sudo --non-interactive systemctl daemon-reload
  echo "Installed pristine draft deletion receipt purge units without enabling or starting the timer."
}

verified_backup_artifacts_exist() {
  local backup_file=$1
  if [[ "$BACKUP_RUN_AS_ROOT" == true ]]; then
    sudo --non-interactive test -s "$backup_file" &&
      sudo --non-interactive test -s "$backup_file.sha256" &&
      sudo --non-interactive test -s "$backup_file.offsite.json"
    return
  fi

  [[ -s "$backup_file" && -s "$backup_file.sha256" && -s "$backup_file.offsite.json" ]]
}

wait_for_url() {
  local url=$1
  local attempt
  for ((attempt = 1; attempt <= HEALTH_ATTEMPTS; attempt += 1)); do
    if curl -fsS "$url" >/dev/null; then
      return 0
    fi
    if (( attempt < HEALTH_ATTEMPTS )); then
      sleep 2
    fi
  done
  return 1
}

wait_for_liveness() {
  wait_for_url "$LIVENESS_URL"
}

wait_for_readiness() {
  wait_for_url "$READINESS_URL"
}

run_external_canary() {
  if [[ "$EXTERNAL_CANARY_ENABLED" != true ]]; then
    return 0
  fi

  local base_url="${EXTERNAL_CANARY_BASE_URL%/}"
  local timeout="$EXTERNAL_CANARY_TIMEOUT_SECONDS"

  if [[ "$DEPLOY_WEB" == true ]]; then
    local html_body=""
    if ! html_body="$(curl -fsS --max-time "$timeout" "${base_url}/")"; then
      echo "外网金丝雀验收失败：无法拉取外网首页 HTML（${base_url}/），即将自动回滚" >&2
      return 1
    fi
    local entry_js=""
    entry_js="$(
      printf '%s' "$html_body" | python3 -c '
import re, sys
html = sys.stdin.read()
match = re.search(r"<script[^>]+src=[\"'\''](/assets/[^\"'\'']+\.js)[\"'\'']", html)
print(match.group(1) if match else "")
'
    )"
    if [[ -z "$entry_js" ]]; then
      echo "外网金丝雀验收失败：首页 HTML 未引用预期的 /assets/*.js 入口脚本，即将自动回滚" >&2
      return 1
    fi
    local asset_status=""
    asset_status="$(curl -sS -o /dev/null -w '%{http_code}' --max-time "$timeout" "${base_url}${entry_js}" || echo "000")"
    if [[ "$asset_status" != "200" ]]; then
      echo "外网金丝雀验收失败：新版入口脚本 ${entry_js} 返回 HTTP ${asset_status}（预期 200），即将自动回滚" >&2
      return 1
    fi
  fi

  local readiness_body=""
  if ! readiness_body="$(curl -fsS --max-time "$timeout" "${base_url}${EXTERNAL_CANARY_READINESS_PATH}")"; then
    echo "外网金丝雀验收失败：外网就绪检查 ${EXTERNAL_CANARY_READINESS_PATH} 未返回 200，即将自动回滚" >&2
    return 1
  fi
  if ! printf '%s' "$readiness_body" | grep -Eiq '"?(status|ok|ready)"?\s*:\s*("?(ok|ready)"?|true)|ready'; then
    echo "外网金丝雀验收失败：外网就绪检查响应不包含就绪标识，即将自动回滚" >&2
    return 1
  fi

  local auth_status=""
  auth_status="$(curl -sS -o /dev/null -w '%{http_code}' --max-time "$timeout" "${base_url}${EXTERNAL_CANARY_AUTH_CHECK_PATH}" || echo "000")"
  if [[ "$auth_status" != "401" ]]; then
    echo "外网金丝雀验收失败：受保护接口 ${EXTERNAL_CANARY_AUTH_CHECK_PATH} 未鉴权返回 HTTP ${auth_status}（预期 401），即将自动回滚" >&2
    return 1
  fi

  echo "External canary passed: ${base_url} (readiness=200, unauth=${auth_status})"
  return 0
}

prune_old_deploy_snapshots() {
  if [[ "$DEPLOY_AUTO_PRUNE_ENABLED" != true ]]; then
    return 0
  fi
  if [[ ! -f "$PRUNE_RELEASES_SCRIPT" ]]; then
    return 0
  fi
  local apps_parent
  apps_parent="$(dirname "$API_RUNTIME_DIR")"
  local prune_args=(
    --apply
    --root "$STAGING_PARENT_DIR"
    --apps-dir "$apps_parent"
    --keep "$DEPLOY_RETENTION_KEEP_COUNT"
    --protect "$API_RUNTIME_DIR"
    --protect "$WEB_RUNTIME_DIR"
  )
  if [[ -n "$DEPLOY_EVIDENCE_DIR" ]]; then
    prune_args+=(--protect "$DEPLOY_EVIDENCE_DIR")
  fi
  bash "$PRUNE_RELEASES_SCRIPT" "${prune_args[@]}" || echo "警告：自动清理历史部署快照失败（不影响本次已生效发布）" >&2
  if [[ "$ROLLBACK_PARENT_DIR" != "$STAGING_PARENT_DIR" ]]; then
    local rollback_prune_args=(
      --apply
      --root "$ROLLBACK_PARENT_DIR"
      --apps-dir "$apps_parent"
      --keep "$DEPLOY_RETENTION_KEEP_COUNT"
      --protect "$API_RUNTIME_DIR"
      --protect "$WEB_RUNTIME_DIR"
    )
    if [[ -n "$DEPLOY_EVIDENCE_DIR" ]]; then
      rollback_prune_args+=(--protect "$DEPLOY_EVIDENCE_DIR")
    fi
    bash "$PRUNE_RELEASES_SCRIPT" "${rollback_prune_args[@]}" || true
  fi
}

compute_sha256() {
  local file=$1
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}'
  else
    echo "Neither sha256sum nor shasum is available to verify release bundle checksum" >&2
    return 1
  fi
}

verify_bundle_sha256_sidecar() {
  local bundle_file=$1
  local checksum_file="${bundle_file}.sha256"
  if [[ "$bundle_file" != /* || "$bundle_file" == *$'\n'* || "$bundle_file" == *$'\r'* ]]; then
    echo "RELEASE_BUNDLE_PATH must be an absolute single-line path" >&2
    return 1
  fi
  if [[ ! -f "$bundle_file" || -L "$bundle_file" || ! -r "$bundle_file" ]]; then
    echo "Release bundle does not exist as a readable non-symlink regular file: $bundle_file" >&2
    return 1
  fi
  if [[ ! -f "$checksum_file" || -L "$checksum_file" || ! -r "$checksum_file" ]]; then
    echo "Release bundle external .sha256 sidecar is missing or invalid: $checksum_file" >&2
    return 1
  fi
  local expected_sha actual_sha
  expected_sha="$(awk 'NR == 1 {print $1}' "$checksum_file" | tr '[:upper:]' '[:lower:]')"
  if [[ ! "$expected_sha" =~ ^[0-9a-f]{64}$ ]]; then
    echo "Release bundle .sha256 sidecar does not contain a valid SHA-256 digest: $checksum_file" >&2
    return 1
  fi
  actual_sha="$(compute_sha256 "$bundle_file" | tr '[:upper:]' '[:lower:]')"
  if [[ "$expected_sha" != "$actual_sha" ]]; then
    echo "Release bundle external .sha256 mismatch: expected=$expected_sha actual=$actual_sha" >&2
    return 1
  fi
}

verify_extracted_sha256sums() {
  local release_dir=$1
  if [[ ! -f "$release_dir/SHA256SUMS" || -L "$release_dir/SHA256SUMS" ]]; then
    echo "Release bundle is missing regular SHA256SUMS file" >&2
    return 1
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$release_dir" && sha256sum -c SHA256SUMS >/dev/null)
  elif command -v shasum >/dev/null 2>&1; then
    (cd "$release_dir" && shasum -a 256 -c SHA256SUMS >/dev/null)
  else
    echo "Neither sha256sum nor shasum is available to verify SHA256SUMS" >&2
    return 1
  fi
}

assert_dependency_tree_writable() {
  local path
  for path in \
    "$REPO_ROOT" \
    "$REPO_ROOT/node_modules" \
    "$REPO_ROOT/node_modules/.bin" \
    "$REPO_ROOT/services/api/node_modules" \
    "$REPO_ROOT/apps/web-admin/node_modules"; do
    if [[ -e "$path" ]] &&
      { [[ ! -d "$path" ]] || [[ ! -w "$path" ]]; }; then
      echo "deployment dependency path is not writable by $(id -un): $path" >&2
      return 1
    fi
  done
}

await_deployment_confirmation() {
  if [[ "$DEPLOY_CONFIRMATION_MODE" == immediate ]]; then
    return 0
  fi

  local elapsed=0
  local interval=2
  local decision=""
  echo "Deployment is healthy and awaiting an explicit smoke-test decision."
  echo "Decision file: $DEPLOY_CONFIRMATION_FILE"
  echo "Expected content: CONFIRM $TARGET_SHA or ROLLBACK $TARGET_SHA"

  while (( elapsed <= DEPLOY_CONFIRMATION_TIMEOUT_SECONDS )); do
    if sudo --non-interactive test -f "$DEPLOY_CONFIRMATION_FILE"; then
      if sudo --non-interactive test -L "$DEPLOY_CONFIRMATION_FILE"; then
        echo "Deployment decision file must not be a symbolic link" >&2
        return 1
      fi
      decision="$(sudo --non-interactive cat "$DEPLOY_CONFIRMATION_FILE")"
      sudo --non-interactive rm -f "$DEPLOY_CONFIRMATION_FILE"
      case "$decision" in
        "CONFIRM $TARGET_SHA")
          echo "Deployment confirmed after the smoke-test window."
          return 0
          ;;
        "ROLLBACK $TARGET_SHA")
          echo "Deployment rollback requested after the smoke-test window." >&2
          return 1
          ;;
        *)
          echo "Deployment decision content is invalid; starting runtime recovery" >&2
          return 1
          ;;
      esac
    fi

    if (( elapsed == DEPLOY_CONFIRMATION_TIMEOUT_SECONDS )); then
      break
    fi
    if (( DEPLOY_CONFIRMATION_TIMEOUT_SECONDS - elapsed < interval )); then
      interval=$((DEPLOY_CONFIRMATION_TIMEOUT_SECONDS - elapsed))
    fi
    sleep "$interval"
    elapsed=$((elapsed + interval))
  done

  echo "Deployment confirmation timed out; starting runtime recovery" >&2
  return 1
}

cleanup() {
  local exit_code=$?
  local recovery_failed=false
  trap - EXIT
  set +e

  if [[ "$DEPLOY_SUCCEEDED" != true && "$STOP_ATTEMPTED" == true ]]; then
    echo "Deployment failed after the API stop was attempted; starting runtime recovery" >&2
    if [[ "$RUNTIME_REPLACEMENT_STARTED" == true && "$RUNTIME_SNAPSHOT_READY" == true ]]; then
      # A healthy candidate may already be running when manual acceptance fails.
      # Never restore files underneath that process or reactivate an unverified tree.
      if ! sudo systemctl stop "$API_SERVICE"; then
        echo "Failed to stop the API before restoring its runtime" >&2
        recovery_failed=true
      fi
    fi
    if [[ "$RUNTIME_REPLACEMENT_STARTED" == true && "$RUNTIME_SNAPSHOT_READY" == true && "$recovery_failed" == false ]]; then
      mkdir -p "$API_RUNTIME_DIR"
      if ! sudo --non-interactive rsync -ac --delete "$ROLLBACK_DIR/api/" "$API_RUNTIME_DIR/"; then
        echo "Failed to restore the previous API runtime snapshot" >&2
        recovery_failed=true
      fi
      if [[ "$DEPLOY_WEB" == true ]]; then
        mkdir -p "$WEB_RUNTIME_DIR"
        if ! sudo --non-interactive rsync -ac --delete "$ROLLBACK_DIR/web-admin/" "$WEB_RUNTIME_DIR/"; then
          echo "Failed to restore the previous Web runtime snapshot" >&2
          recovery_failed=true
        fi
      fi
    fi

    if [[ "$RUNTIME_REPLACEMENT_STARTED" == true && "$RUNTIME_SNAPSHOT_READY" == true ]]; then
      if ! compare_manifest "$API_RUNTIME_DIR" old-api recovered-api; then
        echo "Recovered API differs from its original runtime manifest" >&2
        recovery_failed=true
      fi
      if [[ "$DEPLOY_WEB" == true ]] && ! compare_manifest "$WEB_RUNTIME_DIR" old-web recovered-web; then
        echo "Recovered Web differs from its original runtime manifest" >&2
        recovery_failed=true
      fi
    fi
    if [[ "$recovery_failed" == false ]]; then
      if ! sudo systemctl restart "$API_SERVICE"; then
        echo "Failed to restart the API service during recovery" >&2
        recovery_failed=true
      fi
      if ! sudo nginx -t || ! sudo systemctl reload nginx; then
        echo "Failed to validate or reload Nginx during recovery" >&2
        recovery_failed=true
      fi
      if ! wait_for_liveness; then
        echo "Recovered runtime did not pass the API health check" >&2
        recovery_failed=true
      fi
    fi
    if [[ "$recovery_failed" == true ]]; then
      # Nginx serves static files without a reload: prevent an unverified Web
      # restore from remaining reachable, as well as stopping any running API.
      sudo systemctl stop "$API_SERVICE" || echo "Failed to keep API stopped" >&2
      if [[ "$DEPLOY_WEB" == true ]]; then
        sudo systemctl stop nginx || echo "Failed to keep Nginx stopped" >&2
      fi
      exit_code=1
      echo "Deployment recovery requires immediate operator attention" >&2
    else
      echo "Previous runtime recovered and passed the API health check" >&2
    fi
  fi

  if [[ -n "$STAGING_DIR" && -d "$STAGING_DIR" ]]; then
    mv "$STAGING_DIR" "$DEPLOY_EVIDENCE_DIR/staged-runtime" || exit 1
  fi
  if [[ -n "$ROLLBACK_DIR" && -d "$ROLLBACK_DIR" ]]; then
    mv "$ROLLBACK_DIR" "$DEPLOY_EVIDENCE_DIR/previous-runtime" || exit 1
  fi
  if [[ -n "$BUNDLE_EXTRACT_DIR" && -d "$BUNDLE_EXTRACT_DIR" ]]; then
    chmod -R u+w "$BUNDLE_EXTRACT_DIR" 2>/dev/null || true
    rm -rf "$BUNDLE_EXTRACT_DIR"
  fi
  if [[ "$DEPLOY_SUCCEEDED" == true ]]; then
    prune_old_deploy_snapshots
  fi
  exit "$exit_code"
}
trap cleanup EXIT

cd "$REPO_ROOT"

if [[ ! "$TARGET_SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "TARGET_SHA must be the approved 40-character lowercase SHA" >&2
  exit 1
fi
actual_candidate_sha="$(git rev-parse HEAD)"
if [[ "$actual_candidate_sha" != "$TARGET_SHA" ]]; then
  echo "TARGET_SHA does not match the checked out HEAD" >&2
  exit 1
fi
if [[ -n "$(git status --porcelain --untracked-files=normal)" ]]; then
  echo "Candidate worktree must be clean before production deployment" >&2
  exit 1
fi

# This compatibility deployer migrates and may recover the previous API. Neither
# action is permitted in POL-25B. Reject maintenance/freeze before creating a
# decision directory, building, backing up, migrating or touching a runtime.
sudo --non-interactive node - "$API_ENV_FILE" <<'REGULAR_DEPLOY_FREEZE'
const { lstatSync, readFileSync } = require("node:fs");
function fail() {
  console.error("Regular deployment requires an unfrozen environment; use the POL-25B maintenance activation runbook. No deployment was started.");
  process.exit(1);
}
try {
  const file = process.argv[2];
  if (!file.startsWith("/") || !lstatSync(file).isFile() || lstatSync(file).isSymbolicLink()) fail();
  const values = new Map();
  for (const line of readFileSync(file, "utf8").split(/\r?\n/u)) {
    const match = /^\s*(?:export\s+)?(OPERATIONAL_WRITE_FREEZE_MODE|OPERATIONAL_WRITE_FREEZE_MODULES)\s*=\s*(.*)$/u.exec(line);
    if (!match) continue;
    if (values.has(match[1])) fail();
    // Parse only the two control keys. Never source the file or print values.
    const parsed = /^(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s#]*))(?:\s*(?:#.*)?)$/u.exec(match[2]);
    if (!parsed) fail();
    values.set(match[1], parsed[1] ?? parsed[2] ?? parsed[3]);
  }
  const mode = values.get("OPERATIONAL_WRITE_FREEZE_MODE") ?? "off";
  const modules = values.get("OPERATIONAL_WRITE_FREEZE_MODULES") ?? "";
  if (mode !== "off" || modules !== "") fail();
} catch {
  fail();
}
REGULAR_DEPLOY_FREEZE
if ! sudo systemctl is-active --quiet "$API_SERVICE"; then
  echo "Regular deployment requires an active API; POL-25B must preserve the maintenance state." >&2
  exit 1
fi

if [[ "$DEPLOY_CONFIRMATION_MODE" == manual ]]; then
  if [[ "$DEPLOY_CONFIRMATION_DIR" != /* ]] ||
    [[ -L "$DEPLOY_CONFIRMATION_DIR" ]]; then
    echo "DEPLOY_CONFIRMATION_DIR must be an absolute non-symbolic-link directory" >&2
    exit 1
  fi
  sudo --non-interactive install -d -m 0750 "$DEPLOY_CONFIRMATION_DIR"
  DEPLOY_CONFIRMATION_FILE="${DEPLOY_CONFIRMATION_FILE:-$DEPLOY_CONFIRMATION_DIR/$TARGET_SHA.decision}"
  if [[ "$(dirname -- "$DEPLOY_CONFIRMATION_FILE")" != "$DEPLOY_CONFIRMATION_DIR" ]] ||
    [[ -e "$DEPLOY_CONFIRMATION_FILE" ]] ||
    [[ -L "$DEPLOY_CONFIRMATION_FILE" ]] ||
    sudo --non-interactive test -e "$DEPLOY_CONFIRMATION_FILE"; then
    echo "Deployment decision file must be absent and inside DEPLOY_CONFIRMATION_DIR" >&2
    exit 1
  fi
fi

if [[ -L "$API_RUNTIME_DIR" ]] || { [[ "$DEPLOY_WEB" == true ]] && [[ -L "$WEB_RUNTIME_DIR" ]]; }; then
  echo "selected production runtime directories must not be symbolic links" >&2
  exit 1
fi
if [[ ! -d "$API_RUNTIME_DIR" ]] ||
  { [[ "$DEPLOY_WEB" == true ]] && [[ ! -d "$WEB_RUNTIME_DIR" ]]; }; then
  echo "selected production runtime directories must exist before an in-place deployment" >&2
  exit 1
fi

if [[ -z "$RELEASE_BUNDLE_PATH" ]]; then
  assert_dependency_tree_writable
fi

# Persist evidence outside the staging/snapshot directories removed by cleanup.
if [[ -z "$DEPLOY_EVIDENCE_DIR" ]]; then
  DEPLOY_EVIDENCE_DIR="$(mktemp -d "$STAGING_PARENT_DIR/.deploy-evidence.XXXXXXXX")"
else
  [[ "$DEPLOY_EVIDENCE_DIR" == /* && ! -e "$DEPLOY_EVIDENCE_DIR" && ! -L "$DEPLOY_EVIDENCE_DIR" ]] || {
    echo "Deployment evidence directory must be a new absolute non-symlink path" >&2
    exit 1
  }
  mkdir -m 0700 "$DEPLOY_EVIDENCE_DIR"
fi
chmod 0700 "$DEPLOY_EVIDENCE_DIR"
echo "Private runtime evidence: $DEPLOY_EVIDENCE_DIR"
printf '{"schemaVersion":1,"targetSha":"%s","scope":"%s"}\n' "$TARGET_SHA" "$DEPLOY_SCOPE" \
  > "$DEPLOY_EVIDENCE_DIR/release.json"
chmod 0600 "$DEPLOY_EVIDENCE_DIR/release.json"

STAGING_DIR="$(mktemp -d "$STAGING_PARENT_DIR/.deploy-stage.XXXXXX")"
mkdir -p "$STAGING_DIR/api"

if [[ -n "$RELEASE_BUNDLE_PATH" ]]; then
  verify_bundle_sha256_sidecar "$RELEASE_BUNDLE_PATH"
  BUNDLE_EXTRACT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/jiangkong-bundle-extract.XXXXXX")"
  chmod 0700 "$BUNDLE_EXTRACT_DIR"
  tar -xzf "$RELEASE_BUNDLE_PATH" -C "$BUNDLE_EXTRACT_DIR"
  BUNDLE_RELEASE_DIR="$BUNDLE_EXTRACT_DIR/release"
  if [[ ! -d "$BUNDLE_RELEASE_DIR" || -L "$BUNDLE_RELEASE_DIR" ]]; then
    echo "Release bundle does not contain a non-symlink release/ directory" >&2
    exit 1
  fi
  verify_extracted_sha256sums "$BUNDLE_RELEASE_DIR"

  if [[ ! -f "$BUNDLE_RELEASE_DIR/release-manifest.json" || -L "$BUNDLE_RELEASE_DIR/release-manifest.json" ]]; then
    echo "Release bundle is missing regular release-manifest.json" >&2
    exit 1
  fi
  HOST_PLATFORM_OVERRIDE="$HOST_PLATFORM_OVERRIDE" HOST_ARCH_OVERRIDE="$HOST_ARCH_OVERRIDE" \
    TARGET_SHA="$TARGET_SHA" node - "$BUNDLE_RELEASE_DIR/release-manifest.json" <<'MANIFEST_VERIFY'
const { readFileSync } = require("node:fs");
const manifest = JSON.parse(readFileSync(process.argv[2], "utf8"));
const expectedSha = process.env.TARGET_SHA;
const hostPlatform = process.env.HOST_PLATFORM_OVERRIDE || process.platform;
const hostArch = process.env.HOST_ARCH_OVERRIDE || process.arch;
if (manifest.schemaVersion !== 1) {
  console.error(`Unsupported release manifest schemaVersion: ${manifest.schemaVersion}`);
  process.exit(1);
}
if (manifest.gitSha !== expectedSha) {
  console.error(`Release bundle gitSha mismatch: ${manifest.gitSha} !== ${expectedSha}`);
  process.exit(1);
}
if (manifest.platform !== hostPlatform || manifest.arch !== hostArch) {
  console.error(`Release bundle platform/arch (${manifest.platform}/${manifest.arch}) does not match host (${hostPlatform}/${hostArch})`);
  process.exit(1);
}
if (manifest.api?.prodDepsPruned !== true || manifest.api?.hasPrismaClient !== true) {
  console.error("Release bundle must have prodDepsPruned === true and hasPrismaClient === true");
  process.exit(1);
}
MANIFEST_VERIFY

  if [[ ! -f "$BUNDLE_RELEASE_DIR/api/dist/main.js" ||
        ! -f "$BUNDLE_RELEASE_DIR/api/prisma/schema.prisma" ||
        ! -d "$BUNDLE_RELEASE_DIR/api/node_modules" ||
        -L "$BUNDLE_RELEASE_DIR/api/node_modules" ]]; then
    echo "Release bundle is missing required pruned API artifacts or uses symlinked node_modules" >&2
    exit 1
  fi
  if [[ -z "$PRISMA_CLI_BIN" && ! -x "$BUNDLE_RELEASE_DIR/api/node_modules/.bin/prisma" ]]; then
    echo "Release bundle is missing executable api/node_modules/.bin/prisma CLI" >&2
    exit 1
  fi
  if [[ ! -x "$BUNDLE_RELEASE_DIR/scripts/ops/operating-ledger-owner-psql.sh" ||
        ! -x "$BUNDLE_RELEASE_DIR/scripts/ops/grant-project-participating-company-fence-runtime-role.sh" ||
        ! -x "$BUNDLE_RELEASE_DIR/scripts/ops/verify-operating-ledger-runtime-role.sh" ]]; then
    echo "Release bundle is missing required scripts/ops runtime-role helpers" >&2
    exit 1
  fi
  if [[ "$DEPLOY_WEB" == true && ! -f "$BUNDLE_RELEASE_DIR/web-admin/dist/index.html" ]]; then
    echo "Release bundle is missing web-admin/dist/index.html for full deployment" >&2
    exit 1
  fi

  for component in dist prisma scripts; do
    if [[ -d "$BUNDLE_RELEASE_DIR/api/$component" ]]; then
      capture_manifest "$BUNDLE_RELEASE_DIR/api/$component" "build-api-$component"
      sudo --non-interactive rsync -ac --delete "$BUNDLE_RELEASE_DIR/api/$component/" "$STAGING_DIR/api/$component/"
      compare_manifest "$STAGING_DIR/api/$component" "build-api-$component" "stage-api-$component"
    fi
  done
  if [[ -f "$BUNDLE_RELEASE_DIR/api/package.json" && ! -L "$BUNDLE_RELEASE_DIR/api/package.json" ]]; then
    sudo --non-interactive cp -p "$BUNDLE_RELEASE_DIR/api/package.json" "$STAGING_DIR/api/package.json"
  fi
  if [[ -d "$BUNDLE_RELEASE_DIR/api/assets" ]]; then
    capture_manifest "$BUNDLE_RELEASE_DIR/api/assets" build-api-assets
    sudo --non-interactive rsync -ac --delete "$BUNDLE_RELEASE_DIR/api/assets/" "$STAGING_DIR/api/assets/"
    compare_manifest "$STAGING_DIR/api/assets" build-api-assets stage-api-assets
  fi
  capture_manifest "$BUNDLE_RELEASE_DIR/api/node_modules" build-api-node-modules
  sudo --non-interactive rsync -ac --delete "$BUNDLE_RELEASE_DIR/api/node_modules/" "$STAGING_DIR/api/node_modules/"
  compare_manifest "$STAGING_DIR/api/node_modules" build-api-node-modules stage-api-node-modules
  if [[ "$DEPLOY_WEB" == true ]]; then
    mkdir -p "$STAGING_DIR/web-admin"
    capture_manifest "$BUNDLE_RELEASE_DIR/web-admin/dist" build-web
    sudo --non-interactive rsync -ac --delete "$BUNDLE_RELEASE_DIR/web-admin/dist/" "$STAGING_DIR/web-admin/dist/"
    compare_manifest "$STAGING_DIR/web-admin/dist" build-web stage-web
  fi
else
  # Fixture-only build mode for local self-test (REPO_ROOT_OVERRIDE is set).
  # Production hosts never enter this branch and never run pnpm install.
  pnpm --filter @jiangkong/api exec prisma generate
  pnpm --filter @jiangkong/api build
  if [[ "$DEPLOY_WEB" == true ]]; then
    pnpm --filter @jiangkong/web-admin build
  fi

  for component in dist prisma scripts; do
    capture_manifest "$REPO_ROOT/services/api/$component" "build-api-$component"
    sudo --non-interactive rsync -ac --delete "$REPO_ROOT/services/api/$component/" "$STAGING_DIR/api/$component/"
    compare_manifest "$STAGING_DIR/api/$component" "build-api-$component" "stage-api-$component"
  done
  if [[ -d "$REPO_ROOT/services/api/assets" ]]; then
    capture_manifest "$REPO_ROOT/services/api/assets" build-api-assets
    sudo --non-interactive rsync -ac --delete "$REPO_ROOT/services/api/assets/" "$STAGING_DIR/api/assets/"
    compare_manifest "$STAGING_DIR/api/assets" build-api-assets stage-api-assets
  fi
  ln -sfn "$REPO_ROOT/services/api/node_modules" "$STAGING_DIR/api/node_modules"
  if [[ "$DEPLOY_WEB" == true ]]; then
    mkdir -p "$STAGING_DIR/web-admin"
    capture_manifest "$REPO_ROOT/apps/web-admin/dist" build-web
    sudo --non-interactive rsync -ac --delete "$REPO_ROOT/apps/web-admin/dist/" "$STAGING_DIR/web-admin/dist/"
    compare_manifest "$STAGING_DIR/web-admin/dist" build-web stage-web
  fi
fi
capture_manifest "$STAGING_DIR/api" candidate-api
if [[ "$DEPLOY_WEB" == true ]]; then capture_manifest "$STAGING_DIR/web-admin" candidate-web; fi

ROLLBACK_DIR="$(mktemp -d "$ROLLBACK_PARENT_DIR/.deploy-rollback.XXXXXX")"
mkdir -p "$ROLLBACK_DIR/api"
capture_manifest "$API_RUNTIME_DIR" old-api
sudo --non-interactive rsync -ac --delete "$API_RUNTIME_DIR/" "$ROLLBACK_DIR/api/"
compare_manifest "$ROLLBACK_DIR/api" old-api snapshot-api
if [[ "$DEPLOY_WEB" == true ]]; then
  mkdir -p "$ROLLBACK_DIR/web-admin"
  capture_manifest "$WEB_RUNTIME_DIR" old-web
  sudo --non-interactive rsync -ac --delete "$WEB_RUNTIME_DIR/" "$ROLLBACK_DIR/web-admin/"
  compare_manifest "$ROLLBACK_DIR/web-admin" old-web snapshot-web
fi
RUNTIME_SNAPSHOT_READY=true

sudo nginx -t
sudo systemctl is-active --quiet "$API_SERVICE"

PRE_MIGRATION_BACKUP="$(run_pre_migration_backup)"
if ! verified_backup_artifacts_exist "$PRE_MIGRATION_BACKUP"; then
  echo "Pre-migration backup did not produce a verified local dump, checksum, and offsite receipt" >&2
  exit 1
fi
echo "Verified local and offsite pre-migration backup: $PRE_MIGRATION_BACKUP"
echo "Only backward-compatible database migrations are allowed; migrations are never rolled back automatically."

STOP_ATTEMPTED=true
sudo systemctl stop "$API_SERVICE"

run_prisma_migrations

RUNTIME_REPLACEMENT_STARTED=true
mkdir -p "$API_RUNTIME_DIR"
sudo --non-interactive rsync -ac --delete "$STAGING_DIR/api/" "$API_RUNTIME_DIR/"
compare_manifest "$API_RUNTIME_DIR" candidate-api installed-api
if [[ "$DEPLOY_WEB" == true ]]; then
  mkdir -p "$WEB_RUNTIME_DIR"
  sudo --non-interactive rsync -ac --delete "$STAGING_DIR/web-admin/" "$WEB_RUNTIME_DIR/"
  compare_manifest "$WEB_RUNTIME_DIR" candidate-web installed-web
fi

sudo systemctl restart "$API_SERVICE"
sudo nginx -t
sudo systemctl reload nginx

if ! wait_for_liveness; then
  echo "production API liveness check did not recover after restart" >&2
  exit 1
fi

if ! wait_for_readiness; then
  echo "production API readiness check did not recover after restart" >&2
  exit 1
fi

LOG_SINCE="2 minutes ago" \
  "$RUNTIME_HEALTH_SCRIPT"

if ! run_external_canary; then
  exit 1
fi

if ! await_deployment_confirmation; then
  exit 1
fi

install_draft_retention_units
install_pristine_draft_receipt_purge_units

DEPLOY_SUCCEEDED=true
