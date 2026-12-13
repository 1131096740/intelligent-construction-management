#!/usr/bin/env bash
set -euo pipefail

# Monthly automated COS backup restore drill (Issue #676 / M4)
#
# 安全红线：
# 1. 仅在隔离临时 PG16 容器中还原验证，绝不写入生产数据库；
# 2. 遵循 docs/runbooks/local-development-docker-cleanup.md，在创建任何容器/临时目录前即注册 EXIT/INT/TERM 清理钩子，零残留；
# 3. 支持 --dry-run（零容器、零外网写入）与 --local-dump（离线校验本地备份）；
# 4. 原子输出结构化 JSON 回执，供后台「系统健康体检卡」只读展示。

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd -P)"

DRY_RUN="false"
COS_KEY=""
BACKUP_ENV_FILE=""
LOCAL_DUMP=""
EXPECTED_SHA256=""
SHA256_FILE=""
PASSPHRASE_FILE=""
RECEIPT_FILE=""
PG_IMAGE="${MONTHLY_DRILL_PG_IMAGE:-postgres:16-alpine}"
NOTIFY_CMD="${MONTHLY_DRILL_NOTIFY_CMD:-}"

WORK_DIR=""
CONTAINER_NAME=""
DRILL_STARTED_EPOCH="$(date +%s)"
DRILL_STATUS="failed"
DRILL_SUMMARY="月度 COS 恢复演练未完成"
SHA256_VERIFIED="false"
MIGRATION_COUNT="0"
RESTORED_TABLES="0"
FINANCIAL_SANITY_PASSED="false"
BACKUP_LABEL=""

usage() {
  cat <<'EOF'
用法: deploy/ops/monthly-cos-restore-drill.sh [选项]

选项:
  --dry-run                   演练预检模式：校验参数与本地备份 SHA-256，不拉起容器，不下载远程文件
  --local-dump <路径>         指定本地 pg_dump 备份文件（默认读取同目录 <路径>.sha256，或配合 --expected-sha256 / --sha256-file）
  --cos-key <对象键>          指定腾讯云 COS 私有桶中的备份对象键
  --backup-env <路径>         COS 备份凭证环境文件（绝对路径、非软链、0600 权限）
  --expected-sha256 <摘要>    指定备份文件预期的 64 位 SHA-256 摘要（与 COS 下载强校验匹配）
  --sha256-file <路径>        指定包含预期 64 位 SHA-256 摘要的本地校验文件（如 latest.dump.sha256）
  --passphrase-file <路径>    若备份为 .enc 加密包，提供解密口令文件路径（绝不通过命令行传明文口令）
  --receipt-file <路径>       输出结构化 JSON 回执路径（原子写入，供 /system-health/overview 读取）
  --pg-image <镜像>           临时 PG16 镜像（默认 postgres:16-alpine）
  --notify-cmd <命令>         演练结束回调通知命令（通过环境变量传递结果，不泄露凭据）
  --help                      显示此帮助
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY_RUN="true"
      shift
      ;;
    --local-dump)
      LOCAL_DUMP="${2:-}"
      shift 2
      ;;
    --cos-key)
      COS_KEY="${2:-}"
      shift 2
      ;;
    --backup-env)
      BACKUP_ENV_FILE="${2:-}"
      shift 2
      ;;
    --expected-sha256)
      EXPECTED_SHA256="${2:-}"
      shift 2
      ;;
    --sha256-file)
      SHA256_FILE="${2:-}"
      shift 2
      ;;
    --passphrase-file)
      PASSPHRASE_FILE="${2:-}"
      shift 2
      ;;
    --receipt-file)
      RECEIPT_FILE="${2:-}"
      shift 2
      ;;
    --pg-image)
      PG_IMAGE="${2:-}"
      shift 2
      ;;
    --notify-cmd)
      NOTIFY_CMD="${2:-}"
      shift 2
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "不支持的参数: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

sha256_file() {
  local target=$1
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$target" | awk '{print $1}'
    return 0
  fi
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$target" | awk '{print $1}'
    return 0
  fi
  echo "缺少 sha256sum 或 shasum 工具，无法校验备份完整性" >&2
  return 1
}

write_receipt_atomic() {
  if [[ -z "$RECEIPT_FILE" ]]; then
    return 0
  fi
  local finished_epoch duration executed_at receipt_dir tmp_receipt
  finished_epoch="$(date +%s)"
  duration="$(( finished_epoch - DRILL_STARTED_EPOCH ))"
  executed_at="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
  receipt_dir="$(dirname -- "$RECEIPT_FILE")"
  mkdir -p -- "$receipt_dir"
  tmp_receipt="$(mktemp "$receipt_dir/.drill-receipt.XXXXXX")"

  DRILL_RECEIPT_STATUS="$DRILL_STATUS" \
  DRILL_RECEIPT_EXECUTED_AT="$executed_at" \
  DRILL_RECEIPT_BACKUP_KEY="$BACKUP_LABEL" \
  DRILL_RECEIPT_SHA256_VERIFIED="$SHA256_VERIFIED" \
  DRILL_RECEIPT_MIGRATION_COUNT="$MIGRATION_COUNT" \
  DRILL_RECEIPT_RESTORED_TABLES="$RESTORED_TABLES" \
  DRILL_RECEIPT_FINANCIAL_SANITY="$FINANCIAL_SANITY_PASSED" \
  DRILL_RECEIPT_DURATION_SECONDS="$duration" \
  DRILL_RECEIPT_SUMMARY="$DRILL_SUMMARY" \
  node -e '
    const fs = require("node:fs");
    const payload = {
      status: process.env.DRILL_RECEIPT_STATUS,
      executedAt: process.env.DRILL_RECEIPT_EXECUTED_AT,
      backupKey: process.env.DRILL_RECEIPT_BACKUP_KEY || null,
      sha256Verified: process.env.DRILL_RECEIPT_SHA256_VERIFIED === "true",
      migrationCount: Number(process.env.DRILL_RECEIPT_MIGRATION_COUNT || 0),
      restoredTables: Number(process.env.DRILL_RECEIPT_RESTORED_TABLES || 0),
      financialSanityPassed: process.env.DRILL_RECEIPT_FINANCIAL_SANITY === "true",
      durationSeconds: Number(process.env.DRILL_RECEIPT_DURATION_SECONDS || 0),
      summary: process.env.DRILL_RECEIPT_SUMMARY || ""
    };
    fs.writeFileSync(process.argv[1], `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o644 });
    fs.chmodSync(process.argv[1], 0o644);
  ' "$tmp_receipt"

  mv -f -- "$tmp_receipt" "$RECEIPT_FILE"
}

validate_notify_cmd() {
  local cmd=${1:-}
  if [[ -z "$cmd" ]]; then
    return 0
  fi
  if [[ "$cmd" =~ [[:space:][:cntrl:]] ]]; then
    echo "NOTIFY_CMD 不得包含空白或控制字符" >&2
    return 1
  fi
  if [[ "$cmd" != */* ]]; then
    echo "NOTIFY_CMD 必须指定明确的脚本路径（含 /），禁止裸命令名" >&2
    return 1
  fi
  if [[ -L "$cmd" || ! -f "$cmd" || ! -x "$cmd" ]]; then
    echo "NOTIFY_CMD 必须是存在的可执行非软链常规文件: $cmd" >&2
    return 1
  fi
}

if ! validate_notify_cmd "$NOTIFY_CMD"; then
  NOTIFY_CMD=""
  exit 2
fi

send_notification() {
  if [[ -z "$NOTIFY_CMD" ]]; then
    return 0
  fi
  if ! validate_notify_cmd "$NOTIFY_CMD" >/dev/null 2>&1; then
    return 0
  fi
  JG_DRILL_STATUS="$DRILL_STATUS" \
  JG_DRILL_SUMMARY="$DRILL_SUMMARY" \
  JG_DRILL_BACKUP_KEY="$BACKUP_LABEL" \
  "$NOTIFY_CMD" >/dev/null 2>&1 || true
}

cleanup() {
  local exit_code=$?
  if [[ -n "$CONTAINER_NAME" ]]; then
    docker rm --force --volumes "$CONTAINER_NAME" >/dev/null 2>&1 || true
  fi
  if [[ -n "$WORK_DIR" && -d "$WORK_DIR" ]]; then
    rm -rf -- "$WORK_DIR"
  fi
  write_receipt_atomic || true
  send_notification || true
  exit "$exit_code"
}

trap cleanup EXIT INT TERM

normalize_and_validate_sha256() {
  local raw=$1
  local normalized
  normalized="$(printf '%s' "$raw" | awk '{print $1}' | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
  if [[ ! "$normalized" =~ ^[0-9a-f]{64}$ ]]; then
    DRILL_SUMMARY="备份校验摘要格式无效，期望 64 位十六进制 SHA-256"
    echo "$DRILL_SUMMARY" >&2
    return 1
  fi
  printf '%s\n' "$normalized"
  return 0
}

resolve_expected_sha256() {
  if [[ -n "$EXPECTED_SHA256" ]]; then
    normalize_and_validate_sha256 "$EXPECTED_SHA256"
    return $?
  fi
  if [[ -n "$SHA256_FILE" ]]; then
    if [[ ! -f "$SHA256_FILE" ]]; then
      DRILL_SUMMARY="未找到指定的 SHA-256 校验文件：$(basename -- "$SHA256_FILE")"
      echo "$DRILL_SUMMARY" >&2
      return 1
    fi
    normalize_and_validate_sha256 "$(cat "$SHA256_FILE")"
    return $?
  fi
  return 0
}

verify_dump_sha256() {
  local dump_path=$1
  local explicit_expected=${2:-}
  if [[ ! -f "$dump_path" ]]; then
    DRILL_SUMMARY="未找到备份文件：$(basename -- "$dump_path")"
    echo "$DRILL_SUMMARY" >&2
    return 1
  fi
  local expected actual
  if [[ -n "$explicit_expected" ]]; then
    expected="$(normalize_and_validate_sha256 "$explicit_expected")" || return 1
  else
    local checksum_path="${dump_path}.sha256"
    if [[ ! -f "$checksum_path" ]]; then
      DRILL_SUMMARY="缺少备份校验文件：$(basename -- "$checksum_path")"
      echo "$DRILL_SUMMARY" >&2
      return 1
    fi
    expected="$(normalize_and_validate_sha256 "$(cat "$checksum_path")")" || return 1
  fi
  actual="$(sha256_file "$dump_path" | tr '[:upper:]' '[:lower:]')"
  if [[ "$expected" != "$actual" ]]; then
    DRILL_SUMMARY="备份文件 SHA-256 校验不匹配，已中止还原演练"
    echo "$DRILL_SUMMARY" >&2
    return 1
  fi
  SHA256_VERIFIED="true"
  return 0
}

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/jg-monthly-cos-drill.XXXXXX")"

RESOLVED_EXPECTED_SHA256=""
if [[ -n "$EXPECTED_SHA256" || -n "$SHA256_FILE" ]]; then
  RESOLVED_EXPECTED_SHA256="$(resolve_expected_sha256)"
fi

if [[ -n "$LOCAL_DUMP" ]]; then
  BACKUP_LABEL="$(basename -- "$LOCAL_DUMP")"
  verify_dump_sha256 "$LOCAL_DUMP" "$RESOLVED_EXPECTED_SHA256"
else
  BACKUP_LABEL="${COS_KEY:-cos-latest-backup}"
fi

if [[ "$DRY_RUN" == "true" ]]; then
  DRILL_STATUS="dry_run"
  if [[ "$SHA256_VERIFIED" == "true" ]]; then
    DRILL_SUMMARY="月度 COS 恢复演练预检通过（本地备份 SHA-256 校验一致，干跑模式未启动容器）"
  else
    DRILL_SUMMARY="月度 COS 恢复演练预检通过（干跑模式：未下载 COS 对象、未启动临时容器）"
  fi
  echo "[DRY-RUN] $DRILL_SUMMARY"
  echo "[DRY-RUN] 计划校验项：SHA-256 完整性、临时 PG16 还原、_prisma_migrations 计数、核心业务表行数与应付/实付资金一致性。"
  exit 0
fi

ACTIVE_DUMP="$LOCAL_DUMP"
if [[ -z "$ACTIVE_DUMP" ]]; then
  if [[ -z "$BACKUP_ENV_FILE" || -z "$COS_KEY" || -z "$RESOLVED_EXPECTED_SHA256" ]]; then
    DRILL_SUMMARY="正式演练模式下必须提供 --local-dump，或同时提供 --backup-env、--cos-key 及 --expected-sha256（或 --sha256-file）"
    echo "$DRILL_SUMMARY" >&2
    exit 2
  fi
  cos_helper="$REPO_ROOT/scripts/ops/cos-backup-transfer.mjs"
  if [[ ! -f "$cos_helper" ]]; then
    DRILL_SUMMARY="缺少 COS 备份传输脚本 scripts/ops/cos-backup-transfer.mjs"
    echo "$DRILL_SUMMARY" >&2
    exit 1
  fi
  ACTIVE_DUMP="$WORK_DIR/$(basename -- "$COS_KEY")"
  node "$cos_helper" download \
    --env-file "$BACKUP_ENV_FILE" \
    --object-key "$COS_KEY" \
    --file "$ACTIVE_DUMP" \
    --sha256 "$RESOLVED_EXPECTED_SHA256"
  verify_dump_sha256 "$ACTIVE_DUMP" "$RESOLVED_EXPECTED_SHA256"
fi

RESTORE_SOURCE="$ACTIVE_DUMP"
if [[ "$ACTIVE_DUMP" == *.enc ]]; then
  if [[ -z "$PASSPHRASE_FILE" || ! -f "$PASSPHRASE_FILE" || -L "$PASSPHRASE_FILE" ]]; then
    DRILL_SUMMARY="加密备份需要有效的非软链 --passphrase-file"
    echo "$DRILL_SUMMARY" >&2
    exit 1
  fi
  command -v openssl >/dev/null 2>&1 || {
    DRILL_SUMMARY="缺少 openssl 工具，无法解密 .enc 备份"
    echo "$DRILL_SUMMARY" >&2
    exit 1
  }
  RESTORE_SOURCE="$WORK_DIR/decrypted.dump"
  openssl enc -d -aes-256-cbc -pbkdf2 \
    -in "$ACTIVE_DUMP" \
    -out "$RESTORE_SOURCE" \
    -pass "file:$PASSPHRASE_FILE"
fi

command -v docker >/dev/null 2>&1 || {
  DRILL_SUMMARY="缺少 docker 工具，无法拉起隔离临时 PG16 容器"
  echo "$DRILL_SUMMARY" >&2
  exit 1
}

STAMP="$(date -u +%Y%m%d%H%M%S)"
RESTORE_DB="jiangkong_restore_monthly_${STAMP}"
CONTAINER_NAME="jiangkong-cos-restore-drill-${STAMP}-$$"
EPHEMERAL_PASS="drill_${STAMP}_$$"

POSTGRES_PASSWORD="$EPHEMERAL_PASS" docker run -d \
  --name "$CONTAINER_NAME" \
  --network none \
  --label "jiangkong.ephemeral=true" \
  --label "jiangkong.purpose=monthly-cos-restore-drill" \
  -e "POSTGRES_USER=postgres" \
  -e POSTGRES_PASSWORD \
  -e "POSTGRES_DB=${RESTORE_DB}" \
  "$PG_IMAGE" >/dev/null

ready="false"
for _ in $(seq 1 45); do
  if docker exec "$CONTAINER_NAME" pg_isready -U postgres -d "$RESTORE_DB" >/dev/null 2>&1; then
    ready="true"
    break
  fi
  sleep 1
done

if [[ "$ready" != "true" ]]; then
  DRILL_SUMMARY="临时 PG16 容器启动超时"
  echo "$DRILL_SUMMARY" >&2
  exit 1
fi

docker cp "$RESTORE_SOURCE" "${CONTAINER_NAME}:/tmp/drill.dump"
docker exec "$CONTAINER_NAME" pg_restore \
  --username=postgres \
  --dbname="$RESTORE_DB" \
  --no-owner \
  --no-privileges \
  --exit-on-error \
  /tmp/drill.dump

MIGRATION_COUNT="$(docker exec "$CONTAINER_NAME" psql -U postgres -d "$RESTORE_DB" -tAq -c \
  "SELECT COUNT(*) FROM \"_prisma_migrations\" WHERE \"finished_at\" IS NOT NULL AND \"rolled_back_at\" IS NULL;")"
RESTORED_TABLES="$(docker exec "$CONTAINER_NAME" psql -U postgres -d "$RESTORE_DB" -tAq -c \
  "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE';")"

OVERPAID_SETTLEMENTS="$(docker exec "$CONTAINER_NAME" psql -U postgres -d "$RESTORE_DB" -tAq -c \
  "SELECT COUNT(*) FROM \"Settlement\" WHERE \"paidAmountCents\" > \"payableAmountCents\";")"
OVERPAID_PAYMENTS="$(docker exec "$CONTAINER_NAME" psql -U postgres -d "$RESTORE_DB" -tAq -c \
  "SELECT COUNT(*) FROM \"PaymentRequest\" WHERE \"status\" IN ('approved_pending_payment','partially_paid','paid') AND \"paidAmountCents\" > COALESCE(\"approvedAmountCents\", \"requestedAmountCents\");")"

if [[ "${MIGRATION_COUNT:-0}" -gt 0 && "${RESTORED_TABLES:-0}" -gt 0 && "${OVERPAID_SETTLEMENTS:-1}" -eq 0 && "${OVERPAID_PAYMENTS:-1}" -eq 0 ]]; then
  FINANCIAL_SANITY_PASSED="true"
  DRILL_STATUS="passed"
  DRILL_SUMMARY="月度 COS 恢复演练通过（还原 ${RESTORED_TABLES} 张业务表、${MIGRATION_COUNT} 项结构升级，资金超付核对 0 异常）"
  echo "[PASS] $DRILL_SUMMARY"
  exit 0
else
  FINANCIAL_SANITY_PASSED="false"
  DRILL_STATUS="failed"
  DRILL_SUMMARY="月度 COS 恢复演练核对发现异常（表数=${RESTORED_TABLES}，迁移=${MIGRATION_COUNT}，超付结算=${OVERPAID_SETTLEMENTS}，超付付款=${OVERPAID_PAYMENTS}）"
  echo "[FAIL] $DRILL_SUMMARY" >&2
  exit 1
fi
