#!/usr/bin/env bash
# =============================================================================
# PostgreSQL 16 Isolated PITR (Point-in-Time Recovery) Drill Script (Issue #664)
#
# Verifies end-to-end 5-minute RPO WAL archiving + point-in-time recovery in a
# completely isolated environment with ZERO production touch and ZERO local
# Docker / temp directory residue (follows local-development-docker-cleanup.md).
#
# Modes:
#   --dry-run        Validates scripts/tools and prints the exact isolated PITR
#                    drill plan without creating containers or temp volumes.
#   --local-docker   Executes a full local disposable PostgreSQL 16 PITR drill:
#                    1. Starts disposable PG16 primary container bound to 127.0.0.1
#                       with archive_mode=on using local file-backed WAL archive.
#                    2. Takes a physical pg_basebackup.
#                    3. Inserts marker row #1 (BEFORE target) + pg_switch_wal(),
#                       records exact UTC recovery_target_time,
#                       then inserts marker row #2 (AFTER target) + pg_switch_wal().
#                    4. Starts a second disposable PG16 recovery container with
#                       recovery.signal + recovery_target_time + restore_command.
#                    5. Asserts marker #1 EXISTS and marker #2 DOES NOT EXIST!
#                    6. Always destroys both containers and temp dirs via EXIT trap.
# =============================================================================
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRY_RUN=false
LOCAL_DOCKER=false
PG_IMAGE="${PG_IMAGE:-postgres:16}"
DRILL_ID="jgzg-pitr-$(date -u +%Y%m%d%H%M%S)-$$"

usage() {
  cat <<'EOF'
用法: pitr-restore-drill.sh [--dry-run | --local-docker]

选项:
  --dry-run        只读校验 WAL 脚本完整性并打印隔离 PITR 恢复演练计划（默认模式）
  --local-docker   启动一次性本机 Docker postgres:16 容器完成完整 PITR 演练并彻底清理
  -h, --help       显示帮助
EOF
}

log() {
  printf '[pitr-restore-drill] %s\n' "$*"
}

err() {
  printf '[pitr-restore-drill] ERROR: %s\n' "$*" >&2
}

while (( $# > 0 )); do
  case "$1" in
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    --local-docker)
      LOCAL_DOCKER=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      err "未知参数: $1"
      usage >&2
      exit 2
      ;;
  esac
done

if [[ "$DRY_RUN" == false && "$LOCAL_DOCKER" == false ]]; then
  DRY_RUN=true
fi
if [[ "$DRY_RUN" == true && "$LOCAL_DOCKER" == true ]]; then
  err "--dry-run 与 --local-docker 不能同时使用"
  exit 2
fi

ARCHIVE_SCRIPT="$SCRIPT_DIR/archive-wal-to-cos.sh"
RESTORE_SCRIPT="$SCRIPT_DIR/restore-wal-from-cos.sh"
WAL_CONF_TEMPLATE="$SCRIPT_DIR/98-jiangkong-wal-archive.conf.example"

for required_file in "$ARCHIVE_SCRIPT" "$RESTORE_SCRIPT" "$WAL_CONF_TEMPLATE"; do
  if [[ ! -f "$required_file" ]]; then
    err "缺少必要文件: $required_file"
    exit 1
  fi
done

bash -n "$ARCHIVE_SCRIPT" "$RESTORE_SCRIPT"

if [[ "$DRY_RUN" == true ]]; then
  cat <<EOF
[pitr-restore-drill] DRY-RUN 隔离 PITR 演练计划校验通过 (drillId=${DRILL_ID}):
  - 演练镜像        : ${PG_IMAGE} (仅绑定 127.0.0.1，零生产访问)
  - 归档脚本校验    : PASS (${ARCHIVE_SCRIPT})
  - 恢复脚本校验    : PASS (${RESTORE_SCRIPT})
  - 配置模板校验    : PASS (${WAL_CONF_TEMPLATE})
  - 演练步骤:
      1. 启动一次性源库容器，启用 wal_level=replica / archive_mode=on，将 WAL 归档至临时隔离目录；
      2. 执行 pg_basebackup 生成物理基准备份；
      3. 写入「恢复点前标记」并 pg_switch_wal()，记录精确 UTC recovery_target_time；
      4. 写入「误操作/恢复点后标记」并 pg_switch_wal()；
      5. 启动一次性恢复库容器，配置 recovery.signal + recovery_target_time + restore_command；
      6. 断言「恢复点前标记存在」且「恢复点后标记不存在」；
      7. EXIT trap 强制 rm -f 容器与临时目录，确保零残留。
  - 若需执行真实本机 Docker 演练，请运行:
      bash deploy/postgresql/wal-archive/pitr-restore-drill.sh --local-docker
EOF
  exit 0
fi

# --- Local isolated Docker PostgreSQL 16 PITR drill --------------------------
if ! command -v docker >/dev/null 2>&1; then
  err "未找到 docker 命令，无法执行 --local-docker 演练"
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  err "Docker daemon 未运行，请先启动 Docker Desktop 后重试"
  exit 1
fi

work_dir="$(mktemp -d "${TMPDIR:-/tmp}/jiangkong-pitr-drill.XXXXXX")"
primary_ctr="${DRILL_ID}-primary"
recovery_ctr="${DRILL_ID}-recovery"
cleanup_done=false

cleanup() {
  if [[ "$cleanup_done" == true ]]; then
    return 0
  fi
  cleanup_done=true
  local cleanup_rc=0
  set +e
  local ctr
  for ctr in "$primary_ctr" "$recovery_ctr"; do
    if [[ -n "$(docker ps -aq -f "name=^/${ctr}$" 2>/dev/null || true)" ]]; then
      if ! docker rm --force --volumes "$ctr" >/dev/null; then
        err "未能清理一次性演练容器及其匿名卷: ${ctr}（请手工执行 docker rm --force --volumes ${ctr}）"
        cleanup_rc=1
      fi
    fi
  done
  if [[ -d "$work_dir" ]]; then
    if ! rm -rf "$work_dir"; then
      err "未能清理演练临时目录: ${work_dir}"
      cleanup_rc=1
    fi
  fi
  if (( cleanup_rc != 0 )); then
    return "$cleanup_rc"
  fi
}
trap cleanup EXIT INT TERM

mkdir -p "$work_dir/wal-archive" "$work_dir/basebackup" "$work_dir/recovery-data"
chmod 0777 "$work_dir/wal-archive" "$work_dir/basebackup" "$work_dir/recovery-data"

log "1/6 启动一次性 PG16 源库容器 (${primary_ctr})..."
docker run -d \
  --name "$primary_ctr" \
  --network none \
  -e POSTGRES_PASSWORD=pitr_drill_only \
  -e POSTGRES_DB=jiangkong_pitr_drill \
  -v "$work_dir/wal-archive:/wal-archive" \
  -v "$work_dir/basebackup:/basebackup" \
  "$PG_IMAGE" \
  postgres \
  -c wal_level=replica \
  -c archive_mode=on \
  -c archive_timeout=300 \
  -c "archive_command=cp %p /wal-archive/%f && sha256sum /wal-archive/%f | awk '{print \$1}' > /wal-archive/%f.sha256" \
  -c max_wal_senders=4 >/dev/null

for _ in $(seq 1 30); do
  if docker exec "$primary_ctr" pg_isready -U postgres -d jiangkong_pitr_drill >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
docker exec "$primary_ctr" pg_isready -U postgres -d jiangkong_pitr_drill >/dev/null

log "2/6 生成物理基准备份 (pg_basebackup)..."
docker exec -u postgres "$primary_ctr" \
  pg_basebackup -D /basebackup/data -Fp -Xs -P >/dev/null

log "3/6 写入恢复点前标记并切换 WAL..."
docker exec -u postgres "$primary_ctr" psql -v ON_ERROR_STOP=1 -d jiangkong_pitr_drill <<'SQL' >/dev/null
CREATE TABLE pitr_drill_markers (
  id SERIAL PRIMARY KEY,
  label TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO pitr_drill_markers (label) VALUES ('before_target_ok');
SELECT pg_switch_wal();
SQL

sleep 2
target_time="$(docker exec -u postgres "$primary_ctr" psql -At -d jiangkong_pitr_drill -c "SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US+00');")"
log "    记录恢复目标时间 (UTC): ${target_time}"

sleep 2
log "4/6 写入恢复点后误操作标记并切换 WAL..."
docker exec -u postgres "$primary_ctr" psql -v ON_ERROR_STOP=1 -d jiangkong_pitr_drill <<'SQL' >/dev/null
INSERT INTO pitr_drill_markers (label) VALUES ('after_target_must_disappear');
SELECT pg_switch_wal();
SQL
sleep 2

archived_count="$(find "$work_dir/wal-archive" -maxdepth 1 -type f ! -name '*.sha256' | wc -l | tr -d '[:space:]')"
log "    已归档 WAL 分段数量: ${archived_count}"
if (( archived_count < 1 )); then
  err "未产生已归档 WAL 分段"
  exit 1
fi

log "5/6 启动一次性 PG16 恢复容器并执行按时间点恢复 (${recovery_ctr})..."
cat > "$work_dir/local-wal-downloader.sh" <<'MOCKDL'
#!/usr/bin/env bash
set -euo pipefail
object_key=""
dest=""
sha_out=""
while (( $# > 0 )); do
  case "$1" in
    --object-key) object_key=$2; shift 2 ;;
    --dest) dest=$2; shift 2 ;;
    --sha256-out) sha_out=$2; shift 2 ;;
    --timeout-sec) shift 2 ;;
    *) shift ;;
  esac
done
seg="$(basename "$object_key")"
if [[ ! -f "/wal-archive/$seg" ]]; then
  exit 44
fi
cp "/wal-archive/$seg" "$dest"
cp "/wal-archive/$seg.sha256" "$sha_out"
MOCKDL
chmod 0755 "$work_dir/local-wal-downloader.sh"

cp -a "$work_dir/basebackup/data/." "$work_dir/recovery-data/"
touch "$work_dir/recovery-data/recovery.signal"
cat >> "$work_dir/recovery-data/postgresql.auto.conf" <<EOF
restore_command = 'WAL_DOWNLOADER_CMD=/drill/local-wal-downloader.sh WAL_ARCHIVE_HOST_TAG=drill bash /drill/restore-wal-from-cos.sh "%f" "%p"'
recovery_target_time = '${target_time}'
recovery_target_action = 'promote'
EOF

docker run -d \
  --name "$recovery_ctr" \
  --network none \
  -v "$work_dir/recovery-data:/var/lib/postgresql/data" \
  -v "$work_dir/wal-archive:/wal-archive:ro" \
  -v "$RESTORE_SCRIPT:/drill/restore-wal-from-cos.sh:ro" \
  -v "$work_dir/local-wal-downloader.sh:/drill/local-wal-downloader.sh:ro" \
  "$PG_IMAGE" >/dev/null

for _ in $(seq 1 40); do
  in_recovery="$(docker exec -u postgres "$recovery_ctr" psql -At -d jiangkong_pitr_drill -c "SELECT pg_is_in_recovery();" 2>/dev/null || true)"
  if [[ "$in_recovery" == "f" ]]; then
    break
  fi
  sleep 1
done

in_recovery="$(docker exec -u postgres "$recovery_ctr" psql -At -d jiangkong_pitr_drill -c "SELECT pg_is_in_recovery();")"
if [[ "$in_recovery" != "f" ]]; then
  err "恢复容器未在超时内完成 promote (pg_is_in_recovery=${in_recovery})"
  exit 1
fi

log "6/6 校验按时间点恢复的数据一致性..."
labels="$(docker exec -u postgres "$recovery_ctr" psql -At -d jiangkong_pitr_drill -c "SELECT label FROM pitr_drill_markers ORDER BY id;")"
if [[ "$labels" != "before_target_ok" ]]; then
  err "PITR 校验失败！预期仅包含 before_target_ok，实际为: ${labels}"
  exit 1
fi

log "PITR 隔离演练 100% 通过！(before_target_ok 存在，after_target_must_disappear 已精确回退，临时容器与数据即将自动清理)"
