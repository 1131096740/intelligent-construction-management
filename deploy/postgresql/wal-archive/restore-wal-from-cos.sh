#!/usr/bin/env bash
# =============================================================================
# PostgreSQL 16 WAL Restore Command from Private Tencent COS (Issue #664)
# Installed on jgzg-prod as: /usr/local/bin/jiangkong-restore-wal.sh
# Configured during PITR recovery:
#   restore_command = '/usr/local/bin/jiangkong-restore-wal.sh "%f" "%p"'
#
# Standard PostgreSQL PITR Exit Code Protocol:
#   - exit 0 : WAL segment fetched, SHA-256 verified, and atomically placed at %p.
#   - exit 1 : WAL segment not found in COS (signals PG16 recovery reached archive end).
#   - exit 2 : Integrity / SHA-256 / transport failure (never places unverified WAL at %p).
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
WAL_DOWNLOADER_CMD="${WAL_DOWNLOADER_CMD:-}"
WAL_NOT_FOUND_EXIT_CODE=44

usage() {
  cat <<'EOF'
用法: restore-wal-from-cos.sh [--dry-run] <wal_filename> <dest_path>

说明:
  供 PostgreSQL 16 restore_command 调用，从私有 COS 前缀
  wal/pg16/<host>/<segment> 拉取 WAL 分段并执行 SHA-256 校验。
  分段不存在时按 PG PITR 标准协议干净返回 exit 1。
EOF
}

err() {
  printf '[restore-wal-from-cos] ERROR: %s\n' "$*" >&2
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
    exit 2
  fi
  local mode
  mode="$(file_mode "$env_file")"
  if [[ ! "$mode" =~ ^[0-7]{3,4}$ ]] || (( (8#$mode & 8#077) != 0 )); then
    err "WAL_ARCHIVE_ENV_FILE must not grant group or other permissions (expected 0600): $env_file"
    exit 2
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
          parsed_val="$(unquote_env_value "$raw_val")" || { err "invalid quoted WAL_ARCHIVE_PREFIX in env file"; exit 2; }
          if [[ -n "$parsed_val" ]]; then WAL_ARCHIVE_PREFIX="$parsed_val"; fi
        fi
        ;;
      WAL_ARCHIVE_HOST_TAG)
        if [[ "$ENV_HOST_TAG_SET" == false ]]; then
          parsed_val="$(unquote_env_value "$raw_val")" || { err "invalid quoted WAL_ARCHIVE_HOST_TAG in env file"; exit 2; }
          if [[ -n "$parsed_val" ]]; then WAL_ARCHIVE_HOST_TAG="$parsed_val"; fi
        fi
        ;;
      WAL_ARCHIVE_TIMEOUT_SEC)
        if [[ "$ENV_TIMEOUT_SET" == false ]]; then
          parsed_val="$(unquote_env_value "$raw_val")" || { err "invalid quoted WAL_ARCHIVE_TIMEOUT_SEC in env file"; exit 2; }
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
  err "expected exactly 2 positional arguments: <wal_filename> <dest_path>"
  exit 2
fi

wal_filename=$1
dest_path=$2

# Load non-secret routing keys (WAL_ARCHIVE_PREFIX / HOST_TAG / TIMEOUT_SEC) from env file first
load_wal_routing_from_env_file "$WAL_ARCHIVE_ENV_FILE"

if [[ ! "$WAL_ARCHIVE_TIMEOUT_SEC" =~ ^[1-9][0-9]*$ ]] || (( WAL_ARCHIVE_TIMEOUT_SEC > 120 )); then
  err "WAL_ARCHIVE_TIMEOUT_SEC must be an integer between 1 and 120"
  exit 2
fi

if ! is_valid_wal_filename "$wal_filename"; then
  err "rejected unsafe or non-WAL filename: $wal_filename"
  exit 2
fi

if [[ -z "$WAL_ARCHIVE_HOST_TAG" ]]; then
  WAL_ARCHIVE_HOST_TAG="$(hostname -s 2>/dev/null || hostname 2>/dev/null || echo jgzg-prod)"
fi
host_tag="$(sanitize_host_tag "$WAL_ARCHIVE_HOST_TAG")"
prefix_trimmed="${WAL_ARCHIVE_PREFIX#/}"
prefix_trimmed="${prefix_trimmed%/}"
object_key="${prefix_trimmed}/${host_tag}/${wal_filename}"

if [[ "$DRY_RUN" == true ]]; then
  printf '{"dryRun":true,"action":"restore-wal","walFilename":"%s","destPath":"%s","objectKey":"%s","timeoutSec":%s}\n' \
    "$wal_filename" "$dest_path" "$object_key" "$WAL_ARCHIVE_TIMEOUT_SEC"
  exit 0
fi

dest_dir="$(dirname "$dest_path")"
if [[ ! -d "$dest_dir" ]]; then
  err "destination directory does not exist: $dest_dir"
  exit 2
fi
if [[ -e "$dest_path" || -L "$dest_path" ]]; then
  err "refusing to overwrite existing destination file: $dest_path"
  exit 2
fi

# Give outer shell timeout a +5s grace cushion so Node's AbortSignal.timeout fires & unlinks tempPath first
outer_timeout_sec=$((WAL_ARCHIVE_TIMEOUT_SEC + 5))

# Mock/custom downloader hook (supports unit testing and isolated local PITR drills)
if [[ -n "$WAL_DOWNLOADER_CMD" ]]; then
  tmp_dest="${dest_dir}/.$(basename "$dest_path").restore.$$.tmp"
  sha_sidecar="${tmp_dest}.sha256"
  cleanup_tmp() {
    rm -f "$tmp_dest" "$sha_sidecar"
  }
  trap cleanup_tmp EXIT

  set +e
  run_with_timeout "$outer_timeout_sec" \
    "$WAL_DOWNLOADER_CMD" \
    --object-key "$object_key" \
    --dest "$tmp_dest" \
    --sha256-out "$sha_sidecar" \
    --timeout-sec "$WAL_ARCHIVE_TIMEOUT_SEC"
  dl_status=$?
  set -e

  if (( dl_status == WAL_NOT_FOUND_EXIT_CODE )); then
    # Segment not found in archive: standard PostgreSQL PITR end-of-archive signal
    exit 1
  fi
  if (( dl_status != 0 )); then
    err "WAL download failed via WAL_DOWNLOADER_CMD (status=${dl_status}) for ${object_key}"
    exit 2
  fi
  if [[ ! -s "$tmp_dest" ]]; then
    err "downloaded WAL file is missing or empty: ${object_key}"
    exit 2
  fi
  if [[ ! -s "$sha_sidecar" ]]; then
    err "missing expected SHA-256 digest sidecar from WAL_DOWNLOADER_CMD for ${object_key}"
    exit 2
  fi
  expected_sha="$(tr -d '[:space:]' < "$sha_sidecar" | tr '[:upper:]' '[:lower:]')"
  actual_sha="$(sha256_file "$tmp_dest" | tr '[:upper:]' '[:lower:]')"
  if [[ ! "$expected_sha" =~ ^[0-9a-f]{64}$ || "$expected_sha" != "$actual_sha" ]]; then
    err "WAL SHA-256 verification failed for ${object_key}: expected=${expected_sha}, actual=${actual_sha}"
    exit 2
  fi
  # Atomic non-overwriting placement via hardlink + unlink
  ln "$tmp_dest" "$dest_path"
  rm -f "$tmp_dest" "$sha_sidecar"
  trap - EXIT
  exit 0
fi

# Default production path: zero-dependency Node 20 Tencent COS XML API transfer
if [[ ! -f "$WAL_TRANSFER_SCRIPT" ]]; then
  if [[ -f "/usr/local/lib/jiangkong-wal-archive/cos-wal-transfer.mjs" ]]; then
    WAL_TRANSFER_SCRIPT="/usr/local/lib/jiangkong-wal-archive/cos-wal-transfer.mjs"
  else
    err "COS WAL transfer script not found: $WAL_TRANSFER_SCRIPT"
    exit 2
  fi
fi

timeout_ms=$((WAL_ARCHIVE_TIMEOUT_SEC * 1000))
transfer_args=(
  download
  --file "$dest_path"
  --object-key "$object_key"
  --timeout-ms "$timeout_ms"
)
if [[ -n "$WAL_ARCHIVE_ENV_FILE" && -f "$WAL_ARCHIVE_ENV_FILE" ]]; then
  transfer_args+=(--env-file "$WAL_ARCHIVE_ENV_FILE")
fi

set +e
run_with_timeout "$outer_timeout_sec" node "$WAL_TRANSFER_SCRIPT" "${transfer_args[@]}" >/dev/null
status=$?
set -e

if (( status == WAL_NOT_FOUND_EXIT_CODE )); then
  # Segment not found in COS: standard PG PITR protocol requires clean exit 1
  exit 1
fi
if (( status != 0 )); then
  err "COS WAL restore failed for ${object_key} (status=${status})"
  exit 2
fi
