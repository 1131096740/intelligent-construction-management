#!/usr/bin/env bash
# =============================================================================
# PostgreSQL 16 Continuous WAL Archiver to Private Tencent COS (Issue #664)
# Installed on jgzg-prod as: /usr/local/bin/jiangkong-archive-wal.sh
# Invoked by PG16:
#   archive_command = '/usr/local/bin/jiangkong-archive-wal.sh "%p" "%f"'
#
# CRITICAL SAFETY CONTRACT (FAIL-CLOSED):
#   - Safely parses non-secret WAL_ARCHIVE_PREFIX, WAL_ARCHIVE_HOST_TAG, and
#     WAL_ARCHIVE_TIMEOUT_SEC from /etc/jiangkong/wal-archive.env (0600, regular
#     non-symlink, no shell source/eval; process env takes precedence).
#   - Uploads WAL segment to `wal/pg16/<host>/<segment>` in private COS bucket
#     with mandatory `x-cos-server-side-encryption: AES256`, idempotent pre-HEAD
#     check (never overwrites a differing remote segment), and post-HEAD ETag +
#     SHA-256 verification.
#   - Enforces a strict bounded timeout (default 30s; outer timeout has +5s grace
#     so Node's AbortSignal.timeout cleans up first).
#   - Exits NON-ZERO on ANY error so PostgreSQL retains the WAL segment locally
#     and retries automatically — NEVER silently drops a WAL segment!
# =============================================================================
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRY_RUN=false
ENV_PREFIX_SET=false
ENV_HOST_TAG_SET=false
ENV_TIMEOUT_SET=false
if [[ -n "${WAL_ARCHIVE_PREFIX+x}" && -n "${WAL_ARCHIVE_PREFIX}" ]]; then ENV_PREFIX_SET=true; fi
if [[ -n "${WAL_ARCHIVE_HOST_TAG+x}" && -n "${WAL_ARCHIVE_HOST_TAG}" ]]; then ENV_HOST_TAG_SET=true; fi
if [[ -n "${WAL_ARCHIVE_TIMEOUT_SEC+x}" && -n "${WAL_ARCHIVE_TIMEOUT_SEC}" ]]; then ENV_TIMEOUT_SET=true; fi

WAL_ARCHIVE_PREFIX="${WAL_ARCHIVE_PREFIX:-wal/pg16}"
WAL_ARCHIVE_HOST_TAG="${WAL_ARCHIVE_HOST_TAG:-}"
WAL_ARCHIVE_TIMEOUT_SEC="${WAL_ARCHIVE_TIMEOUT_SEC:-30}"
WAL_ARCHIVE_ENV_FILE="${WAL_ARCHIVE_ENV_FILE:-/etc/jiangkong/wal-archive.env}"
WAL_TRANSFER_SCRIPT="${WAL_TRANSFER_SCRIPT:-$SCRIPT_DIR/cos-wal-transfer.mjs}"
WAL_UPLOADER_CMD="${WAL_UPLOADER_CMD:-}"
WAL_SSE_ALGORITHM="AES256"

usage() {
  cat <<'EOF'
用法: archive-wal-to-cos.sh [--dry-run] <wal_path> <wal_filename>

说明:
  供 PostgreSQL 16 archive_command 调用，将 WAL 分段上传至私有 COS 前缀
  wal/pg16/<host>/<segment> 并强制开启 x-cos-server-side-encryption: AES256。
  任何失败均以非零退出码返回，确保 PostgreSQL 安全重试，永不丢段。
EOF
}

err() {
  printf '[archive-wal-to-cos] ERROR: %s\n' "$*" >&2
}

file_mode() {
  if stat -c '%a' "$1" >/dev/null 2>&1; then
    stat -c '%a' "$1"
  else
    stat -f '%Lp' "$1"
  fi
}

unquote_env_value() {
  local value=$1
  if [[ "$value" == \"* ]]; then
    if [[ "$value" != *\" || ${#value} -lt 2 ]]; then return 1; fi
    value="${value:1:${#value}-2}"
  elif [[ "$value" == \'* ]]; then
    if [[ "$value" != *\' || ${#value} -lt 2 ]]; then return 1; fi
    value="${value:1:${#value}-2}"
  fi
  printf '%s' "$value"
}

load_wal_routing_from_env_file() {
  local env_file=$1
  if [[ -z "$env_file" || ! -e "$env_file" ]]; then
    return 0
  fi
  if [[ "$env_file" != /* || ! -f "$env_file" || -L "$env_file" ]]; then
    err "WAL_ARCHIVE_ENV_FILE must be an absolute regular non-symlink file: $env_file"
    exit 1
  fi
  local mode
  mode="$(file_mode "$env_file")"
  if [[ ! "$mode" =~ ^[0-7]{3,4}$ ]] || (( (8#$mode & 8#077) != 0 )); then
    err "WAL_ARCHIVE_ENV_FILE must not grant group or other permissions (expected 0600): $env_file"
    exit 1
  fi

  local line key raw_val parsed_val
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    line="${line#export }"
    [[ "$line" != *=* ]] && continue
    key="${line%%=*}"
    raw_val="${line#*=}"
    case "$key" in
      WAL_ARCHIVE_PREFIX)
        if [[ "$ENV_PREFIX_SET" == false ]]; then
          parsed_val="$(unquote_env_value "$raw_val")" || { err "invalid quoted WAL_ARCHIVE_PREFIX in env file"; exit 1; }
          if [[ -n "$parsed_val" ]]; then WAL_ARCHIVE_PREFIX="$parsed_val"; fi
        fi
        ;;
      WAL_ARCHIVE_HOST_TAG)
        if [[ "$ENV_HOST_TAG_SET" == false ]]; then
          parsed_val="$(unquote_env_value "$raw_val")" || { err "invalid quoted WAL_ARCHIVE_HOST_TAG in env file"; exit 1; }
          if [[ -n "$parsed_val" ]]; then WAL_ARCHIVE_HOST_TAG="$parsed_val"; fi
        fi
        ;;
      WAL_ARCHIVE_TIMEOUT_SEC)
        if [[ "$ENV_TIMEOUT_SET" == false ]]; then
          parsed_val="$(unquote_env_value "$raw_val")" || { err "invalid quoted WAL_ARCHIVE_TIMEOUT_SEC in env file"; exit 1; }
          if [[ -n "$parsed_val" ]]; then WAL_ARCHIVE_TIMEOUT_SEC="$parsed_val"; fi
        fi
        ;;
    esac
  done < "$env_file"
}

sha256_file() {
  local file=$1
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}'
  else
    err "neither sha256sum nor shasum is available"
    return 1
  fi
}

is_valid_wal_filename() {
  local name=$1
  if [[ "$name" =~ ^[0-9A-Fa-f]{24}(\.[0-9A-Fa-f]{8}\.backup|\.partial)?$ ]]; then
    return 0
  fi
  if [[ "$name" =~ ^[0-9A-Fa-f]{8}\.history$ ]]; then
    return 0
  fi
  return 1
}

sanitize_host_tag() {
  local raw=$1
  local cleaned
  cleaned="$(printf '%s' "$raw" | tr -cd 'A-Za-z0-9._-')"
  if [[ -z "$cleaned" ]]; then
    cleaned="jgzg-prod"
  fi
  printf '%s' "$cleaned"
}

run_with_timeout() {
  local seconds=$1
  shift
  if command -v timeout >/dev/null 2>&1; then
    timeout "${seconds}s" "$@"
  else
    "$@"
  fi
}

while (( $# > 0 )); do
  case "$1" in
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    --)
      shift
      break
      ;;
    -*)
      err "unsupported option: $1"
      exit 2
      ;;
    *)
      break
      ;;
  esac
done

if (( $# != 2 )); then
  err "expected exactly 2 positional arguments: <wal_path> <wal_filename>"
  exit 2
fi

wal_path=$1
wal_filename=$2

# Load non-secret routing keys (WAL_ARCHIVE_PREFIX / HOST_TAG / TIMEOUT_SEC) from env file first
load_wal_routing_from_env_file "$WAL_ARCHIVE_ENV_FILE"

if [[ ! "$WAL_ARCHIVE_TIMEOUT_SEC" =~ ^[1-9][0-9]*$ ]] || (( WAL_ARCHIVE_TIMEOUT_SEC > 120 )); then
  err "WAL_ARCHIVE_TIMEOUT_SEC must be an integer between 1 and 120"
  exit 2
fi

if ! is_valid_wal_filename "$wal_filename"; then
  err "rejected unsafe or non-WAL filename: $wal_filename"
  exit 1
fi

if [[ ! -f "$wal_path" || -L "$wal_path" || ! -r "$wal_path" ]]; then
  err "WAL source file does not exist or is not a readable regular file: $wal_path"
  exit 1
fi

if [[ ! -s "$wal_path" ]]; then
  err "WAL source file is empty: $wal_path"
  exit 1
fi

if [[ -z "$WAL_ARCHIVE_HOST_TAG" ]]; then
  WAL_ARCHIVE_HOST_TAG="$(hostname -s 2>/dev/null || hostname 2>/dev/null || echo jgzg-prod)"
fi
host_tag="$(sanitize_host_tag "$WAL_ARCHIVE_HOST_TAG")"
prefix_trimmed="${WAL_ARCHIVE_PREFIX#/}"
prefix_trimmed="${prefix_trimmed%/}"
object_key="${prefix_trimmed}/${host_tag}/${wal_filename}"

local_sha256="$(sha256_file "$wal_path" | tr '[:upper:]' '[:lower:]')"
if [[ ! "$local_sha256" =~ ^[0-9a-f]{64}$ ]]; then
  err "failed to compute valid SHA-256 for $wal_path"
  exit 1
fi

if [[ "$DRY_RUN" == true ]]; then
  printf '{"dryRun":true,"action":"archive-wal","walPath":"%s","walFilename":"%s","objectKey":"%s","sha256":"%s","headers":{"x-cos-server-side-encryption":"%s"},"timeoutSec":%s}\n' \
    "$wal_path" "$wal_filename" "$object_key" "$local_sha256" "$WAL_SSE_ALGORITHM" "$WAL_ARCHIVE_TIMEOUT_SEC"
  exit 0
fi

# Give outer shell timeout a +5s grace cushion so Node's AbortSignal.timeout fires & cleans up first
outer_timeout_sec=$((WAL_ARCHIVE_TIMEOUT_SEC + 5))

# Hook for isolated automated tests (or custom COS uploader)
if [[ -n "$WAL_UPLOADER_CMD" ]]; then
  if ! run_with_timeout "$outer_timeout_sec" \
    "$WAL_UPLOADER_CMD" \
    --file "$wal_path" \
    --object-key "$object_key" \
    --sha256 "$local_sha256" \
    --sse "$WAL_SSE_ALGORITHM" \
    --timeout-sec "$WAL_ARCHIVE_TIMEOUT_SEC"; then
    err "WAL upload failed via WAL_UPLOADER_CMD for ${wal_filename} (exit non-zero so PG16 retries safely)"
    exit 1
  fi
  exit 0
fi

# Default production path: zero-dependency Node 20 Tencent COS XML API transfer
if [[ ! -f "$WAL_TRANSFER_SCRIPT" ]]; then
  if [[ -f "/usr/local/lib/jiangkong-wal-archive/cos-wal-transfer.mjs" ]]; then
    WAL_TRANSFER_SCRIPT="/usr/local/lib/jiangkong-wal-archive/cos-wal-transfer.mjs"
  else
    err "COS WAL transfer script not found: $WAL_TRANSFER_SCRIPT"
    exit 1
  fi
fi

timeout_ms=$((WAL_ARCHIVE_TIMEOUT_SEC * 1000))
transfer_args=(
  upload
  --file "$wal_path"
  --object-key "$object_key"
  --sha256 "$local_sha256"
  --timeout-ms "$timeout_ms"
)
if [[ -n "$WAL_ARCHIVE_ENV_FILE" && -f "$WAL_ARCHIVE_ENV_FILE" ]]; then
  transfer_args+=(--env-file "$WAL_ARCHIVE_ENV_FILE")
fi

# Enforce x-cos-server-side-encryption: AES256 inside cos-wal-transfer.mjs
if ! run_with_timeout "$outer_timeout_sec" node "$WAL_TRANSFER_SCRIPT" "${transfer_args[@]}" >/dev/null; then
  err "COS WAL upload failed for ${object_key}; returning non-zero so PG16 retries safely"
  exit 1
fi
