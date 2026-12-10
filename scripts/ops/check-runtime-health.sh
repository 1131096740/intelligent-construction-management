#!/usr/bin/env bash
set -euo pipefail

LIVENESS_URL="${LIVENESS_URL:-${HEALTH_URL:-http://127.0.0.1:3000/health}}"
READINESS_URL="${READINESS_URL:-http://127.0.0.1:3000/health/readiness}"
SERVICE_NAME="${SERVICE_NAME:-jiangkong-api}"
DISK_PATH="${DISK_PATH:-/}"
DISK_MAX_USED_PERCENT="${DISK_MAX_USED_PERCENT:-85}"
LOG_SINCE="${LOG_SINCE:-15 minutes ago}"
RUNTIME_HEALTH_STATE_DIR="${RUNTIME_HEALTH_STATE_DIR:-/var/lib/jiangkong-runtime-health}"
RUNTIME_HEALTH_DEDUP_ENABLED="${RUNTIME_HEALTH_DEDUP_ENABLED:-true}"
RUNTIME_HEALTH_ALERT_COOLDOWN_SECONDS="${RUNTIME_HEALTH_ALERT_COOLDOWN_SECONDS:-3600}"

SENSITIVE_TEMP_FILES=()
LAST_TEMP_CONFIG_FILE=""
cleanup_sensitive_temp_files() {
  local file
  if (( ${#SENSITIVE_TEMP_FILES[@]} > 0 )); then
    for file in "${SENSITIVE_TEMP_FILES[@]}"; do
      if [[ -n "$file" ]]; then
        rm -f "$file"
      fi
    done
  fi
}
trap cleanup_sensitive_temp_files EXIT

STATE_AVAILABLE=false
ALERT_STATE_FILE=""
if [[ "$RUNTIME_HEALTH_DEDUP_ENABLED" == true && "$RUNTIME_HEALTH_STATE_DIR" == /* && ! -L "$RUNTIME_HEALTH_STATE_DIR" ]]; then
  if mkdir -p "$RUNTIME_HEALTH_STATE_DIR" 2>/dev/null && chmod 700 "$RUNTIME_HEALTH_STATE_DIR" 2>/dev/null; then
    STATE_AVAILABLE=true
    ALERT_STATE_FILE="$RUNTIME_HEALTH_STATE_DIR/active-alert.state"
  fi
fi

alloc_temp_config_file() {
  local tmp_file
  if [[ "$STATE_AVAILABLE" == true ]]; then
    tmp_file="$(mktemp "$RUNTIME_HEALTH_STATE_DIR/.curl-config.XXXXXX")"
  else
    tmp_file="$(mktemp "${TMPDIR:-/tmp}/.jiangkong-health-curl.XXXXXX")"
  fi
  chmod 600 "$tmp_file"
  SENSITIVE_TEMP_FILES+=("$tmp_file")
  LAST_TEMP_CONFIG_FILE="$tmp_file"
}

curl_config_escape() {
  local value=$1
  if [[ "$value" == *$'\n'* || "$value" == *$'\r'* ]]; then
    return 1
  fi
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  printf '%s' "$value"
}

sha256_text() {
  local text=$1
  if command -v sha256sum >/dev/null 2>&1; then
    printf '%s' "$text" | sha256sum | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    printf '%s' "$text" | shasum -a 256 | awk '{print $1}'
  else
    printf '%s' "$text" | node -e '
      const fs = require("node:fs");
      const { createHash } = require("node:crypto");
      process.stdout.write(createHash("sha256").update(fs.readFileSync(0)).digest("hex"));
    '
  fi
}

json_webhook_payload() {
  local text=$1
  if command -v node >/dev/null 2>&1; then
    ALERT_MESSAGE="$text" node -e '
      process.stdout.write(JSON.stringify({
        msgtype: "text",
        text: { content: process.env.ALERT_MESSAGE }
      }));
    '
  else
    local escaped="${text//\\/\\\\}"
    escaped="${escaped//\"/\\\"}"
    escaped="${escaped//$'\n'/\\n}"
    printf '{"msgtype":"text","text":{"content":"%s"}}' "$escaped"
  fi
}

send_notification() {
  local message=$1
  local subject=$2
  local delivered=false
  local curl_config=""
  local escaped_url=""
  local escaped_user=""
  local escaped_password=""

  subject="${subject//$'\n'/ }"
  subject="${subject//$'\r'/ }"

  if [[ -n "${ALERT_WEBHOOK_URL:-}" ]]; then
    if escaped_url="$(curl_config_escape "$ALERT_WEBHOOK_URL")"; then
      local payload
      payload="$(json_webhook_payload "$message")"
      alloc_temp_config_file
      curl_config="$LAST_TEMP_CONFIG_FILE"
      printf 'url = "%s"\n' "$escaped_url" > "$curl_config"
      if curl -fsS -X POST --config "$curl_config" \
        -H "Content-Type: application/json" \
        -d "$payload" >/dev/null; then
        delivered=true
      fi
      rm -f "$curl_config"
    fi
  fi

  if [[ -n "${ALERT_EMAIL_TO:-}" && -n "${SMTP_USER:-}" && -n "${SMTP_PASSWORD:-}" ]]; then
    local email_from="${ALERT_EMAIL_FROM:-$SMTP_USER}"
    local smtp_url="${SMTP_URL:-smtps://smtp.qq.com:465}"
    local smtp_curl_args=()

    if [[ "$email_from" != *$'\n'* && "$email_from" != *$'\r'* &&
      "$ALERT_EMAIL_TO" != *$'\n'* && "$ALERT_EMAIL_TO" != *$'\r'* ]] &&
      escaped_url="$(curl_config_escape "$smtp_url")" &&
      escaped_user="$(curl_config_escape "$SMTP_USER")" &&
      escaped_password="$(curl_config_escape "$SMTP_PASSWORD")"; then
      alloc_temp_config_file
      curl_config="$LAST_TEMP_CONFIG_FILE"
      printf 'url = "%s"\nuser = "%s:%s"\n' \
        "$escaped_url" \
        "$escaped_user" \
        "$escaped_password" > "$curl_config"

      smtp_curl_args=(
        -fsS
        --ssl-reqd
        --config "$curl_config"
        --mail-from "$email_from"
        --mail-rcpt "$ALERT_EMAIL_TO"
        --upload-file -
      )
      if [[ -n "${SMTP_LOGIN_OPTIONS:-}" ]]; then
        smtp_curl_args+=(--login-options "$SMTP_LOGIN_OPTIONS")
      fi

      if printf "From: %s\nTo: %s\nSubject: %s\nContent-Type: text/plain; charset=UTF-8\n\n%s\n" \
        "$email_from" \
        "$ALERT_EMAIL_TO" \
        "$subject" \
        "$message" \
        | curl "${smtp_curl_args[@]}" >/dev/null; then
        delivered=true
      fi
      rm -f "$curl_config"
    fi
  fi

  [[ "$delivered" == true ]]
}

write_alert_state() {
  local fingerprint=$1
  local now_epoch=$2
  [[ "$STATE_AVAILABLE" == true ]] || return 0
  local temp_state
  temp_state="$(mktemp "$RUNTIME_HEALTH_STATE_DIR/.state.XXXXXX")"
  printf '%s %s\n' "$fingerprint" "$now_epoch" > "$temp_state"
  chmod 600 "$temp_state"
  mv "$temp_state" "$ALERT_STATE_FILE"
}

failures=()
fingerprint_keys=()

if ! curl -fsS "$LIVENESS_URL" >/dev/null; then
  failures+=("liveness check failed: $LIVENESS_URL")
  fingerprint_keys+=("liveness:$LIVENESS_URL")
fi

if ! curl -fsS "$READINESS_URL" >/dev/null; then
  failures+=("readiness check failed: $READINESS_URL")
  fingerprint_keys+=("readiness:$READINESS_URL")
fi

if command -v systemctl >/dev/null 2>&1 && ! systemctl is-active --quiet "$SERVICE_NAME"; then
  failures+=("systemd service not active: $SERVICE_NAME")
  fingerprint_keys+=("systemd:$SERVICE_NAME")
fi

used_percent="$(df -P "$DISK_PATH" | awk 'NR==2 {gsub("%", "", $5); print $5}')"
if [[ "$used_percent" =~ ^[0-9]+$ ]] && (( used_percent >= DISK_MAX_USED_PERCENT )); then
  failures+=("disk usage ${used_percent}% >= ${DISK_MAX_USED_PERCENT}% on $DISK_PATH")
  fingerprint_keys+=("disk:$DISK_PATH")
fi

if command -v journalctl >/dev/null 2>&1; then
  warning_count="$(journalctl -u "$SERVICE_NAME" --since "$LOG_SINCE" -p warning --no-pager 2>/dev/null | awk '$0 != "-- No entries --" { count++ } END { print count + 0 }')"
  if [[ "$warning_count" =~ ^[0-9]+$ ]] && (( warning_count > 0 )); then
    failures+=("$warning_count warning/error log lines for $SERVICE_NAME since $LOG_SINCE")
    fingerprint_keys+=("journal:$SERVICE_NAME")
  fi
fi

if (( ${#failures[@]} == 0 )); then
  if [[ "$STATE_AVAILABLE" == true && -s "$ALERT_STATE_FILE" ]]; then
    recovery_subject="${ALERT_RECOVERY_EMAIL_SUBJECT:-JiangKong runtime health recovered}"
    recovery_message="建工智管运行健康已恢复（接口健康检查、服务状态、磁盘与日志巡检均已恢复正常）。"
    if send_notification "$recovery_message" "$recovery_subject"; then
      rm -f "$ALERT_STATE_FILE"
    elif [[ -z "${ALERT_WEBHOOK_URL:-}" && ( -z "${ALERT_EMAIL_TO:-}" || -z "${SMTP_USER:-}" || -z "${SMTP_PASSWORD:-}" ) ]]; then
      rm -f "$ALERT_STATE_FILE"
    fi
  fi
  echo "runtime health ok"
  exit 0
fi

message="JiangKong runtime health failed: ${failures[*]}"
echo "$message" >&2

now_epoch="${RUNTIME_HEALTH_NOW_EPOCH:-$(date +%s)}"
fingerprint="$(sha256_text "${fingerprint_keys[*]}")"
should_notify=true

if [[ "$STATE_AVAILABLE" == true && -s "$ALERT_STATE_FILE" ]]; then
  prev_fingerprint=""
  prev_epoch=0
  read -r prev_fingerprint prev_epoch < "$ALERT_STATE_FILE" || true
  if [[ "$prev_fingerprint" == "$fingerprint" && "$prev_epoch" =~ ^[0-9]+$ && "$RUNTIME_HEALTH_ALERT_COOLDOWN_SECONDS" =~ ^[0-9]+$ ]]; then
    elapsed=$((now_epoch - prev_epoch))
    if (( elapsed >= 0 && elapsed < RUNTIME_HEALTH_ALERT_COOLDOWN_SECONDS )); then
      should_notify=false
      echo "runtime health alert suppressed during cooldown (${elapsed}s < ${RUNTIME_HEALTH_ALERT_COOLDOWN_SECONDS}s)" >&2
    fi
  fi
fi

if [[ "$should_notify" == true ]]; then
  email_subject="${ALERT_EMAIL_SUBJECT:-JiangKong runtime health failed}"
  if send_notification "$message" "$email_subject"; then
    write_alert_state "$fingerprint" "$now_epoch"
  fi
fi

exit 1
