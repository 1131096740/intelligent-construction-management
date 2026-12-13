#!/usr/bin/env bash
set -euo pipefail
umask 077

# 建工智管 · 每日只读对账与运行健康主动巡检脚本（Layer 5 运行时护栏）
#
# 职责：
#   1. 核验运行态健康（API liveness / readiness、systemd 服务状态、磁盘占用）；
#   2. 调用后端只读核账脚本（compareProject + 5 项只读资金红线，数据库强制 SET TRANSACTION READ ONLY）；
#   3. 原子写入汇总回执（显式 chmod 0644，确保 ubuntu 用户的 API 在 /系统配置 -> 系统健康 稳定可读）；
#   4. 一旦发现任意项目对账差异、红线告警或运行异常，立即通过 Webhook / SMTP 邮件主动提醒；
#      支持故障指纹去重冷却，差异清零并恢复正常后自动发恢复通知。
#
# 安全默认：默认 --dry-run（只生成回执与输出，绝不外发通知）；显式传 --execute 才发往告警通道。

MODE="dry_run"
JSON_ONLY=false
PROJECT_CODE=""
RECEIPT_FILE="${RECONCILIATION_RECEIPT_FILE:-/var/lib/jiangkong/status/daily-reconciliation.json}"
STATE_DIR="${RECONCILIATION_STATE_DIR:-/var/lib/jiangkong/reconciliation-watchdog}"
ALERT_COOLDOWN_SECONDS="${RECONCILIATION_ALERT_COOLDOWN_SECONDS:-43200}"
NOTIFY_ON_OK="${RECONCILIATION_NOTIFY_ON_OK:-false}"

LIVENESS_URL="${LIVENESS_URL:-http://127.0.0.1:3000/health}"
READINESS_URL="${READINESS_URL:-http://127.0.0.1:3000/health/readiness}"
SERVICE_NAME="${SERVICE_NAME:-jiangkong-api}"
SKIP_SYSTEMCTL="${SKIP_SYSTEMCTL:-false}"
SKIP_HEALTH_PROBES="${SKIP_HEALTH_PROBES:-false}"
DISK_PATH="${DISK_PATH:-/}"
DISK_MAX_USED_PERCENT="${DISK_MAX_USED_PERCENT:-85}"

API_DIST_DIR="${API_DIST_DIR:-/srv/jiangkong/apps/api}"
RECONCILIATION_JS="${RECONCILIATION_JS:-$API_DIST_DIR/dist/scripts/daily-operating-reconciliation.js}"
NODE_BIN="${NODE_BIN:-node}"

usage() {
  cat <<'EOF'
用法: bash scripts/ops/daily-reconciliation-watchdog.sh [选项]

选项:
  --dry-run                只读核查并写回执，不外发告警通知（默认）
  --execute                正式巡检；发现异常或恢复正常时主动推送告警
  --project-code <CODE>    仅核验指定项目编号（默认核验全部已启用经营账项目）
  --receipt-file <PATH>    指定汇总回执 JSON 路径
  --json                   仅输出最终汇总 JSON
  -h, --help               显示帮助信息
EOF
}

while (( $# > 0 )); do
  case "$1" in
    --dry-run)
      MODE="dry_run"
      shift
      ;;
    --execute)
      MODE="execute"
      shift
      ;;
    --json)
      JSON_ONLY=true
      shift
      ;;
    --project-code)
      PROJECT_CODE="${2:-}"
      if [[ -z "$PROJECT_CODE" ]]; then
        echo "参数 --project-code 缺少项目编号" >&2
        exit 2
      fi
      shift 2
      ;;
    --receipt-file)
      RECEIPT_FILE="${2:-}"
      if [[ -z "$RECEIPT_FILE" ]]; then
        echo "参数 --receipt-file 缺少路径" >&2
        exit 2
      fi
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "不支持的参数: $1" >&2
      exit 2
      ;;
  esac
done

validate_alert_webhook_url() {
  local url=${1:-}
  [[ -n "$url" ]] || return 0
  if [[ "$url" =~ [[:cntrl:][:space:]] || ! "$url" =~ ^https://[^[:space:]/]+(/.*)?$ ]]; then
    echo "ALERT_WEBHOOK_URL 仅允许 https:// 协议且不得包含空白或控制字符" >&2
    return 1
  fi
  if ! "$NODE_BIN" -e '
    const u = new URL(process.argv[1]);
    if (u.protocol !== "https:" || !u.hostname) process.exit(1);
  ' "$url" 2>/dev/null; then
    echo "ALERT_WEBHOOK_URL 格式无效，仅接受合法 https:// 地址" >&2
    return 1
  fi
}

if ! validate_alert_webhook_url "${ALERT_WEBHOOK_URL:-}"; then
  exit 2
fi

SENSITIVE_TEMP_FILES=()
LAST_TEMP_FILE=""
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
if [[ "$STATE_DIR" == /* && ! -L "$STATE_DIR" ]]; then
  if mkdir -p "$STATE_DIR" 2>/dev/null && chmod 700 "$STATE_DIR" 2>/dev/null; then
    STATE_AVAILABLE=true
    ALERT_STATE_FILE="$STATE_DIR/active-alert.state"
  fi
fi

alloc_temp_file() {
  local prefix=$1
  local tmp_file
  if [[ "$STATE_AVAILABLE" == true ]]; then
    tmp_file="$(mktemp "$STATE_DIR/.${prefix}.XXXXXX")"
  else
    tmp_file="$(mktemp "${TMPDIR:-/tmp}/.jiangkong-${prefix}.XXXXXX")"
  fi
  chmod 600 "$tmp_file"
  SENSITIVE_TEMP_FILES+=("$tmp_file")
  LAST_TEMP_FILE="$tmp_file"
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

json_webhook_payload() {
  local text=$1
  ALERT_MESSAGE="$text" "$NODE_BIN" -e '
    process.stdout.write(JSON.stringify({
      msgtype: "text",
      text: { content: process.env.ALERT_MESSAGE }
    }));
  '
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
    if validate_alert_webhook_url "$ALERT_WEBHOOK_URL" && escaped_url="$(curl_config_escape "$ALERT_WEBHOOK_URL")"; then
      local payload
      payload="$(json_webhook_payload "$message")"
      alloc_temp_file "curl-webhook"
      curl_config="$LAST_TEMP_FILE"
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
      alloc_temp_file "curl-smtp"
      curl_config="$LAST_TEMP_FILE"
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
  temp_state="$(mktemp "$STATE_DIR/.state.XXXXXX")"
  printf '%s %s\n' "$fingerprint" "$now_epoch" > "$temp_state"
  chmod 600 "$temp_state"
  mv "$temp_state" "$ALERT_STATE_FILE"
}

# --- 步骤 1：运行健康检查 ---
health_failures=()
if [[ "$SKIP_HEALTH_PROBES" != true ]]; then
  if ! curl -fsS --max-time 10 "$LIVENESS_URL" >/dev/null 2>&1; then
    health_failures+=("API 存活探针失败: $LIVENESS_URL")
  fi
  if ! curl -fsS --max-time 10 "$READINESS_URL" >/dev/null 2>&1; then
    health_failures+=("API 数据库就绪探针失败: $READINESS_URL")
  fi
  if [[ "$SKIP_SYSTEMCTL" != true ]] && command -v systemctl >/dev/null 2>&1; then
    if ! systemctl is-active --quiet "$SERVICE_NAME"; then
      health_failures+=("核心服务未处于 active 状态: $SERVICE_NAME")
    fi
  fi
  used_percent="$(df -P "$DISK_PATH" | awk 'NR==2 {gsub("%", "", $5); print $5}')"
  if [[ "$used_percent" =~ ^[0-9]+$ ]] && (( used_percent >= DISK_MAX_USED_PERCENT )); then
    health_failures+=("磁盘占用过高: ${used_percent}% >= ${DISK_MAX_USED_PERCENT}% ($DISK_PATH)")
  fi
fi

# --- 步骤 2：只读 compareProject + 5 项全局资金红线巡检 ---
alloc_temp_file "reconcile-out"
RECONCILE_STDOUT_FILE="$LAST_TEMP_FILE"
alloc_temp_file "reconcile-err"
RECONCILE_STDERR_FILE="$LAST_TEMP_FILE"

reconcile_exit=0
if [[ -n "${RECONCILIATION_FIXTURE_FILE:-}" ]]; then
  if [[ -L "$RECONCILIATION_FIXTURE_FILE" || ! -f "$RECONCILIATION_FIXTURE_FILE" || ! -r "$RECONCILIATION_FIXTURE_FILE" ]]; then
    echo "RECONCILIATION_FIXTURE_FILE 必须是可读的非软链常规文件: $RECONCILIATION_FIXTURE_FILE" >&2
    exit 2
  fi
  fixture_exit="${RECONCILIATION_FIXTURE_EXIT:-0}"
  if [[ ! "$fixture_exit" =~ ^[012]$ ]]; then
    echo "RECONCILIATION_FIXTURE_EXIT 仅允许 0、1 或 2: $fixture_exit" >&2
    exit 2
  fi
  cat -- "$RECONCILIATION_FIXTURE_FILE" >"$RECONCILE_STDOUT_FILE" 2>"$RECONCILE_STDERR_FILE"
  reconcile_exit="$fixture_exit"
else
  reconcile_args=("$RECONCILIATION_JS" "--json")
  if [[ -n "$PROJECT_CODE" ]]; then
    reconcile_args+=("--project-code" "$PROJECT_CODE")
  fi
  set +e
  "$NODE_BIN" "${reconcile_args[@]}" >"$RECONCILE_STDOUT_FILE" 2>"$RECONCILE_STDERR_FILE"
  reconcile_exit=$?
  set -e
fi

# --- 步骤 3：汇总评价、原子写回执、计算指纹与生成中文告警正文 ---
alloc_temp_file "eval-result"
EVAL_RESULT_FILE="$LAST_TEMP_FILE"

HEALTH_FAILURES_JOINED=""
if (( ${#health_failures[@]} > 0 )); then
  HEALTH_FAILURES_JOINED="$(printf '%s\n' "${health_failures[@]}")"
fi

HEALTH_FAILURES_JOINED="$HEALTH_FAILURES_JOINED" \
RECONCILE_STDOUT_FILE="$RECONCILE_STDOUT_FILE" \
RECONCILE_STDERR_FILE="$RECONCILE_STDERR_FILE" \
RECONCILE_EXIT="$reconcile_exit" \
WATCHDOG_MODE="$MODE" \
RECEIPT_FILE="$RECEIPT_FILE" \
EVAL_RESULT_FILE="$EVAL_RESULT_FILE" \
"$NODE_BIN" -e '
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomBytes } = require("node:crypto");

const healthFailures = (process.env.HEALTH_FAILURES_JOINED || "")
  .split("\n")
  .map((s) => s.trim())
  .filter(Boolean);
const reconcileExit = Number(process.env.RECONCILE_EXIT || "0");
const rawStdout = fs.readFileSync(process.env.RECONCILE_STDOUT_FILE, "utf8").trim();
const rawStderr = fs.readFileSync(process.env.RECONCILE_STDERR_FILE, "utf8").trim();

let parsed = null;
let parseError = null;
if (rawStdout) {
  try {
    parsed = JSON.parse(rawStdout);
  } catch (err) {
    parseError = err instanceof Error ? err.message : String(err);
  }
}

const nowIso = new Date().toISOString();
const runtimeHealthStatus = healthFailures.length > 0 ? "failed" : "ok";
const projects = Array.isArray(parsed?.projects) ? parsed.projects : [];
const globalSqlChecks = Array.isArray(parsed?.globalSqlChecks) ? parsed.globalSqlChecks : [];
const totals = parsed?.totals ?? {
  projectsScanned: 0,
  projectsConsistent: 0,
  projectsWithDifferences: 0,
  projectsWithErrors: 0,
  totalFacts: 0,
  totalImpacts: 0,
  totalDifferenceCount: 0,
  criticalSqlViolations: 0,
  warningSqlViolations: 0
};

const runnerFailed = !parsed || parseError !== null || (reconcileExit !== 0 && reconcileExit !== 1);
let overallStatus = "healthy";
if (
  runtimeHealthStatus === "failed" ||
  runnerFailed ||
  parsed?.overallStatus === "critical" ||
  totals.totalDifferenceCount > 0 ||
  totals.projectsWithErrors > 0 ||
  totals.criticalSqlViolations > 0
) {
  overallStatus = "critical";
} else if (parsed?.overallStatus === "warning" || totals.warningSqlViolations > 0) {
  overallStatus = "warning";
}

const summaryParts = [];
if (runtimeHealthStatus === "failed") {
  summaryParts.push(`运行健康异常（${healthFailures.join("；")}）`);
}
if (runnerFailed) {
  summaryParts.push(`只读对账脚本执行失败（exit=${reconcileExit}${rawStderr ? `：${rawStderr.slice(0, 160)}` : ""}）`);
} else if (parsed?.summary) {
  summaryParts.push(parsed.summary);
}
const summary = summaryParts.join("；") || "每日只读对账与运行健康巡检完成";

const receipt = {
  schemaVersion: 1,
  mode: process.env.WATCHDOG_MODE,
  executedAt: parsed?.executedAt || nowIso,
  overallStatus,
  runtimeHealthStatus,
  healthFailures,
  summary,
  totals,
  projects: projects.map((p) => ({
    projectCode: p.projectCode,
    projectName: p.projectName,
    status: p.status,
    expectedFacts: p.expectedFacts,
    actualFacts: p.actualFacts,
    differenceCount: p.differenceCount,
    errorMessage: p.errorMessage ?? null,
    sampleDifferences: Array.isArray(p.differences)
      ? p.differences.slice(0, 5).map((d) => `${d.kind}:${d.sourceType}/${d.sourceBusinessCode}(${d.message})`)
      : []
  })),
  globalSqlChecks
};

const receiptFile = process.env.RECEIPT_FILE;
if (receiptFile) {
  const target = path.resolve(receiptFile);
  const targetDir = path.dirname(target);
  const missingDirs = [];
  let cursor = targetDir;
  while (!fs.existsSync(cursor)) {
    missingDirs.push(cursor);
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  if (missingDirs.length > 0) {
    fs.mkdirSync(targetDir, { recursive: true, mode: 0o755 });
    for (const createdDir of missingDirs.reverse()) {
      fs.chmodSync(createdDir, 0o755);
    }
  }
  const tempPath = path.join(
    targetDir,
    `.${path.basename(target)}.tmp.${process.pid}.${randomBytes(6).toString("hex")}`
  );
  try {
    fs.writeFileSync(tempPath, `${JSON.stringify(receipt, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx"
    });
    fs.chmodSync(tempPath, 0o644);
    fs.renameSync(tempPath, target);
  } catch (err) {
    fs.rmSync(tempPath, { force: true });
    throw err;
  }
}

const fpParts = [];
for (const hf of healthFailures) fpParts.push(`health:${hf}`);
if (runnerFailed) fpParts.push(`runner:${reconcileExit}:${parseError || rawStderr.slice(0, 80)}`);
for (const p of projects) {
  if (p.status !== "consistent") {
    fpParts.push(`proj:${p.projectCode}:${p.status}:${p.differenceCount}`);
  }
}
for (const s of globalSqlChecks) {
  if (s.count > 0) fpParts.push(`sql:${s.key}:${s.count}`);
}
const fingerprint = createHash("sha256").update(fpParts.sort().join("|")).digest("hex");

const dateTag = receipt.executedAt.slice(0, 10);
const badge =
  overallStatus === "critical"
    ? "【紧急告警·存在对账差异或服务异常】"
    : overallStatus === "warning"
      ? "【关注提醒】"
      : "【全项平安】";
const subject = `建工智管每日只读对账巡检（${dateTag}）${badge}`;

const bodyLines = [
  `建工智管 · 每日只读对账与运行健康巡检`,
  `巡检时间：${receipt.executedAt}`,
  `总体结论：${summary}`,
  `运行健康：${runtimeHealthStatus === "ok" ? "正常" : "异常（" + healthFailures.join("；") + "）"}`,
  `项目核账：${totals.projectsConsistent}/${totals.projectsScanned} 个项目 0 差异，累计核验 ${totals.totalFacts} 条经营事实，发现 ${totals.totalDifferenceCount} 处差异`
];

const abnormalProjects = receipt.projects.filter((p) => p.status !== "consistent");
if (abnormalProjects.length > 0) {
  bodyLines.push("", "异常项目明细：");
  for (const p of abnormalProjects) {
    bodyLines.push(`- ${p.projectCode}（${p.projectName}）：状态=${p.status}，差异=${p.differenceCount} 处${p.errorMessage ? `，错误=${p.errorMessage}` : ""}`);
    for (const diff of p.sampleDifferences) {
      bodyLines.push(`    · ${diff}`);
    }
  }
}

const abnormalSql = globalSqlChecks.filter((s) => s.count > 0);
if (abnormalSql.length > 0) {
  bodyLines.push("", "全局只读资金红线触发：");
  for (const s of abnormalSql) {
    const refs = Array.isArray(s.sampleRefs) && s.sampleRefs.length > 0 ? `（单号：${s.sampleRefs.join("、")}）` : "";
    bodyLines.push(`- [${s.severity === "critical" ? "红灯" : "黄灯"}] ${s.title}：${s.count} 条${refs}`);
  }
}

bodyLines.push(
  "",
  "说明：本次巡检全程只读（PostgreSQL SET TRANSACTION READ ONLY），未写入任何业务数据。"
);

fs.writeFileSync(
  process.env.EVAL_RESULT_FILE,
  JSON.stringify({
    overallStatus,
    fingerprint,
    subject,
    message: bodyLines.join("\n"),
    receipt
  }),
  { mode: 0o600 }
);
'

overall_status="$("$NODE_BIN" -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).overallStatus)' "$EVAL_RESULT_FILE")"
fingerprint="$("$NODE_BIN" -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).fingerprint)' "$EVAL_RESULT_FILE")"
subject="$("$NODE_BIN" -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).subject)' "$EVAL_RESULT_FILE")"
message="$("$NODE_BIN" -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).message)' "$EVAL_RESULT_FILE")"

# --- 步骤 4：按模式触发主动提醒 / 冷却去重 / 恢复通知 ---
if [[ "$overall_status" == "healthy" ]]; then
  if [[ "$MODE" == "execute" ]]; then
    if [[ "$STATE_AVAILABLE" == true && -s "$ALERT_STATE_FILE" ]]; then
      recovery_subject="${RECONCILIATION_RECOVERY_SUBJECT:-建工智管每日只读对账巡检【已恢复正常】}"
      recovery_message="建工智管每日只读对账与运行健康已全部恢复正常。"$'\n\n'"$message"
      if send_notification "$recovery_message" "$recovery_subject"; then
        rm -f "$ALERT_STATE_FILE"
      elif [[ -z "${ALERT_WEBHOOK_URL:-}" && ( -z "${ALERT_EMAIL_TO:-}" || -z "${SMTP_USER:-}" || -z "${SMTP_PASSWORD:-}" ) ]]; then
        rm -f "$ALERT_STATE_FILE"
      fi
    elif [[ "$NOTIFY_ON_OK" == true ]]; then
      send_notification "$message" "$subject" || true
    fi
  fi

  if [[ "$JSON_ONLY" == true ]]; then
    "$NODE_BIN" -e 'console.log(JSON.stringify(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).receipt, null, 2))' "$EVAL_RESULT_FILE"
  else
    printf '%s\n' "$message"
  fi
  exit 0
fi

# warning 或 critical
if [[ "$MODE" == "execute" ]]; then
  now_epoch="${RECONCILIATION_NOW_EPOCH:-$(date +%s)}"
  should_notify=true
  if [[ "$STATE_AVAILABLE" == true && -s "$ALERT_STATE_FILE" ]]; then
    prev_fingerprint=""
    prev_epoch=0
    read -r prev_fingerprint prev_epoch < "$ALERT_STATE_FILE" || true
    if [[ "$prev_fingerprint" == "$fingerprint" && "$prev_epoch" =~ ^[0-9]+$ && "$ALERT_COOLDOWN_SECONDS" =~ ^[0-9]+$ ]]; then
      elapsed=$((now_epoch - prev_epoch))
      if (( elapsed >= 0 && elapsed < ALERT_COOLDOWN_SECONDS )); then
        should_notify=false
        echo "daily reconciliation alert suppressed during cooldown (${elapsed}s < ${ALERT_COOLDOWN_SECONDS}s)" >&2
      fi
    fi
  fi

  if [[ "$should_notify" == true ]]; then
    if send_notification "$message" "$subject"; then
      write_alert_state "$fingerprint" "$now_epoch"
    fi
  fi
fi

if [[ "$JSON_ONLY" == true ]]; then
  "$NODE_BIN" -e 'console.log(JSON.stringify(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).receipt, null, 2))' "$EVAL_RESULT_FILE"
else
  printf '%s\n' "$message" >&2
fi

if [[ "$overall_status" == "critical" ]]; then
  exit 1
fi
exit 0
